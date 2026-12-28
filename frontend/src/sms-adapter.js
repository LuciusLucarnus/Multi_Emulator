// @ts-check
// Real Master System / Game Gear adapter: bridges the pure-JS core in
// systems/sms/ to the frontend's v1 core interface (see core-interface.md §9).
//
//   - One adapter class for both models: `system.id` ('sms' / 'gg') or the
//     `model` option ('sms' / 'gg') selects the model; otherwise the Sega
//     header in the ROM decides (headerless files fall back to the descriptor).
//   - The core's Sms.saveState()/loadState() are wrapped in a versioned
//     envelope (`format: 'polycore-sms-state'`) with model, ROM hash and
//     frames/ticks; loadState validates before it touches the running core.
//   - runFrame drives Sms.step() itself so breakpoints can stop mid-frame and
//     the Z80's HALT (waiting for IRQ/NMI) simply keeps producing cycles. HALT
//     is not a fatal halt: isHalted() is false, the Z80 tab shows HALT.
//   - The frontend's 12-bit mask maps to the Sega joystick (A -> button 1,
//     B -> button 2, START -> Pause on SMS or Start on Game Gear; X/Y/L/R and
//     SELECT are ignored). Pause/Start trigger the core's edge-detected NMI.
//   - Audio: SMS is mono; the Game Gear core emits stereo (L, R per sample).
//     `drainAudio()` returns the raw core order (mono SMS, interleaved L/R for
//     GG) and `drainAudioStereo()` splits GG into separate left/right arrays
//     for the stereo frontend audio engine. No downmix happens here.
//   - getGraphicsSnapshot() returns copies of VRAM, CRAM, VDP/PSG/Z80 state,
//     link cable, lightgun, 3D glasses and ROM info without side effects; the
//     debugger renders the VDP, PSG, Z80 and System tabs from it.
//     getDebugSnapshot() returns arch: 'z80'.
//   - Round-4/5 core options and APIs are passed through: sms1Quirks, PAL
//     region, 224/240-line VDP modes, lcdGhosting/ghostStrength,
//     threeDGlasses, setLightgun(x, y), setLinkCable/connectLink link peer,
//     psgLowPassHz/psgNonlinearDac (dacCurve) and vramStall/stallCycles.
//   - Round 46: optional SMS FM add-on (YM2413, `fmEnabled: true`, default
//     off) passed to the core; `setFmEnabled(on)` switches it live, the
//     snapshots expose `fm` (enabled, audio control, rhythm mode, model
//     values: 72 CPU T-states per update, no analog network) and the PSG
//     stereo pairs `channelStereoLevels`/`channelStereoGains` per channel.

import { Sms, Ym2413, YM2413_MODEL, YM2413_OUTPUT_DIVIDER, YM2413_CHANNELS, YM2413_MIX_GAIN, parseSmsRom, SMS_BUTTONS, CPU_CLOCK_NTSC, CPU_CLOCK_PAL, LINE_IRQ_DELAY_DOTS } from '../../systems/sms/index.js';
import { dacCurve, PSG_ANALOG_MODEL } from '../../systems/sms/Psg.js';
import { INPUT_BITS } from './input.js';
import { fnv1a32, hashHex } from './bytes.js';
import { disassembleZ80, disassembleAroundZ80 } from './sms-disasm.js';

export { dacCurve };

export const SMS_ADAPTER_MEMORY_SIZE = 0x10000;

const MODEL_NAMES = { sms: 'Master System', gg: 'Game Gear' };

// Round 45: model values of the PSG analog output path (PSG_ANALOG_MODEL from
// systems/sms/Psg.js) together with the live filter alpha and GG volume.
// These are documented model values, not hardware measurements.
function psgAnalogSnapshot(psg, sampleRate) {
  const model = PSG_ANALOG_MODEL;
  const lowPassHz = Number.isFinite(psg.lowPassHz) ? psg.lowPassHz : null;
  const alpha = lowPassHz !== null && lowPassHz > 0 && typeof psg.filterAlpha === 'function'
    ? psg.filterAlpha(sampleRate)
    : null;
  return {
    source: model.source,
    mixing: { kind: model.mixing.kind, note: model.mixing.note, divisor: 4 },
    nonlinearDac: {
      kind: model.nonlinearDac.kind,
      note: model.nonlinearDac.note,
      enabled: psg.nonlinearDac !== false,
      curve: 'v*(1.5-0.5*v^3)',
    },
    lowPass: {
      kind: model.lowPass.kind,
      note: model.lowPass.note,
      hz: lowPassHz,
      alpha,
    },
    ggVolume: {
      kind: model.ggVolume.kind,
      note: model.ggVolume.note,
      value: Number.isFinite(psg.ggVolume) ? psg.ggVolume & 0x0f : null,
    },
    stereo: { kind: model.stereo.kind, note: model.stereo.note },
    attenuation: { kind: model.attenuation.kind, note: model.attenuation.note },
  };
}

// Round 46: FM add-on state and model values (YM2413_MODEL from
// systems/sms/Fm.js). Model values are marked as such, never measured facts.
function smsFmSnapshot(sys) {
  const model = YM2413_MODEL;
  const fm = sys && sys.fm ? sys.fm : null;
  const control = fm ? (sys.fmAudioControl & 0x03) : null;
  return {
    enabled: !!(sys && sys.fmEnabled),
    present: !!fm,
    audioControl: control,
    fmOn: fm ? (control & 1) !== 0 : false,
    psgMuted: fm ? (sys.model === 'sms' && sys.consoleRegion === 'jp' && (control & 2) !== 0) : false,
    rhythmMode: fm ? !!fm.rhythmMode : false,
    channels: fm && fm.chOut && typeof fm.chOut.length === 'number' ? Array.from(fm.chOut) : null,
    model: {
      kind: model.output.kind,
      source: model.source,
      tStatesPerUpdate: 72,
      outputDivider: YM2413_OUTPUT_DIVIDER,
      channels: YM2413_CHANNELS,
      rhythmVoices: 5,
      mixGain: YM2413_MIX_GAIN,
      registerInterface: model.registerInterface.note,
      output: model.output.note,
      analogKind: model.analog.kind,
      analog: model.analog.note,
    },
  };
}

// Frontend input bit -> Sega joystick mask (SMS_BUTTONS).
const SMS_BUTTON_BITS = [
  [INPUT_BITS.UP, SMS_BUTTONS.UP],
  [INPUT_BITS.DOWN, SMS_BUTTONS.DOWN],
  [INPUT_BITS.LEFT, SMS_BUTTONS.LEFT],
  [INPUT_BITS.RIGHT, SMS_BUTTONS.RIGHT],
  [INPUT_BITS.A, SMS_BUTTONS.BUTTON1],
  [INPUT_BITS.B, SMS_BUTTONS.BUTTON2],
  [INPUT_BITS.START, SMS_BUTTONS.START],
];

/** Convert the frontend's 12-bit button mask to the Sega joystick byte. */
export function toSmsButtons(mask) {
  let byte = 0;
  for (const [bit, smsBit] of SMS_BUTTON_BITS) {
    if (mask & bit) byte |= smsBit;
  }
  return byte & 0xff;
}

function toBytes(rom) {
  if (rom instanceof Uint8Array) return rom;
  if (ArrayBuffer.isView(rom)) return new Uint8Array(rom.buffer, rom.byteOffset, rom.byteLength);
  if (rom instanceof ArrayBuffer) return new Uint8Array(rom);
  throw new TypeError('ROM must be a Uint8Array');
}

function ascii(bytes, offset, length) {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

/** Human-readable foreign format, or null when the bytes look like an SMS/GG ROM. */
export function detectForeignRom(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x4e && bytes[1] === 0x45 && bytes[2] === 0x53 && bytes[3] === 0x1a) {
    return 'NES ROM (.nes)';
  }
  if (bytes.length >= 0x110
    && bytes[0x104] === 0xce && bytes[0x105] === 0xed && bytes[0x106] === 0x66
    && bytes[0x107] === 0x66 && bytes[0x108] === 0xcc && bytes[0x109] === 0x0d) {
    return 'Game Boy ROM (.gb/.gbc)';
  }
  if (bytes.length >= 0x104 && ascii(bytes, 0x100, 4) === 'SEGA') {
    return 'Mega Drive / Genesis ROM (.md/.gen)';
  }
  return null;
}

export class SmsAdapter {
  static coreInfo = Object.freeze({
    id: 'sms',
    name: 'Sega Master System / Game Gear',
    description: 'Real Sega Master System / Game Gear core (Z80 CPU, VDP, SN76489 PSG, Sega mapper) from systems/sms/.',
    mock: false,
    capabilities: Object.freeze({
      debugger: true,
      graphics: true,
      saveStates: true,
      audio: true,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
    }),
  });

  /**
   * @param {{ system: object, rom?: Uint8Array|null, model?: 'sms'|'gg'|null,
   *           region?: 'ntsc'|'pal'|null, pal?: boolean|null,
   *           audio?: boolean, sampleRate?: number,
   *           sms1Quirks?: boolean, quirkSms1?: boolean|null,
   *           lcdGhosting?: boolean|number, ghostStrength?: number|null,
   *           threeDGlasses?: boolean, glasses3d?: boolean|null,
   *           psgLowPassHz?: number|null, psgNonlinearDac?: boolean|null,
   *           dacCurve?: boolean|null, vramStall?: boolean|null,
   *           fmEnabled?: boolean, fm?: boolean,
   *           stallCycles?: number|null, tvTuner?: boolean,
   *           mapper?: 'sega'|'codemasters'|null, flash?: boolean,
   *           cartRam?: boolean|null, battery?: boolean|null,
   *           lightgun?: { x: number, y: number, player?: 1|2 }|null,
   *           onSerialByte?: ((sent: number, received: number) => void)|null }} options
   */
  constructor({
    system, rom = null, model = null, region = null, pal = null,
    audio = true, sampleRate = 44100,
    sms1Quirks = false, quirkSms1 = null,
    lcdGhosting = false, ghostStrength = null,
    threeDGlasses = false, glasses3d = null,
    psgLowPassHz = null, psgNonlinearDac = null, dacCurve: dacCurveOption = null,
    fmEnabled = false, fm = null,
    vramStall = null, stallCycles = null, tvTuner = false,
    mapper = null, flash = false, cartRam = null, battery = null,
    lightgun = null,
    onSerialByte = null,
  } = /** @type {any} */ ({})) {
    if (!system || typeof system !== 'object') throw new TypeError('SmsAdapter needs a system descriptor');
    if (model !== null && model !== undefined && model !== 'sms' && model !== 'gg') {
      throw new Error(`model must be "sms" or "gg" (got ${String(model)})`);
    }
    this.coreInfo = SmsAdapter.coreInfo;
    this.system = system;
    this.modelOption = model ?? null;
    this.region = region === 'pal' || pal === true ? 'pal' : 'ntsc';
    this.audio = audio !== false;
    this.sampleRate = sampleRate || 44100;
    this.onSerialByte = typeof onSerialByte === 'function' ? onSerialByte : null;
    const ghostOpt = (lcdGhosting === false || lcdGhosting === null || lcdGhosting === undefined)
      && ghostStrength !== null && ghostStrength !== undefined && Number(ghostStrength) > 0
      ? true : lcdGhosting;
    const nonlinear = dacCurveOption !== null ? dacCurveOption : psgNonlinearDac;
    this.romOptions = { region: this.region };
    if (mapper) this.romOptions.mapper = mapper;
    if (flash) this.romOptions.flash = true;
    if (cartRam !== null && cartRam !== undefined) this.romOptions.cartRam = !!cartRam;
    if (battery !== null && battery !== undefined) this.romOptions.battery = !!battery;
    this.coreOptions = {
      ...this.romOptions,
      sms1Quirks: !!(quirkSms1 !== null ? quirkSms1 : sms1Quirks),
      lcdGhosting: ghostOpt,
      ghostStrength: ghostStrength !== null && ghostStrength !== undefined ? Number(ghostStrength) : undefined,
      threeDGlasses: !!(threeDGlasses || glasses3d),
      psgLowPassHz: psgLowPassHz !== null && psgLowPassHz !== undefined ? Number(psgLowPassHz) : undefined,
      psgNonlinearDac: nonlinear !== null && nonlinear !== undefined ? !!nonlinear : undefined,
      fmEnabled: fmEnabled === true || fm === true,
      vramStall: vramStall !== null && vramStall !== undefined ? !!vramStall : undefined,
      stallCycles: stallCycles !== null && stallCycles !== undefined ? Number(stallCycles) : undefined,
      tvTuner: !!tvTuner,
    };
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.sms = null;
    this.model = 'sms';
    this.header = null;
    this.romBytes = new Uint8Array(0);
    this.romHash = '';
    this._serialPeer = null;
    this._serialTxSeen = 0;
    this._serialRxSeen = 0;
    this._lightgun = null;
    if (!rom) throw new Error('SMS/GG core needs a Sega Master System or Game Gear ROM image (.sms/.gg)');
    this.loadROM(rom);
    if (lightgun && /** @type {any} */ (lightgun).enabled !== false) {
      this.setLightgun(lightgun.x ?? lightgun[0], lightgun.y ?? lightgun[1], lightgun.player ?? 1);
    }
  }

  // --- ROM / reset -----------------------------------------------------------

  loadROM(rom) {
    const bytes = toBytes(rom);
    if (bytes.length === 0) throw new Error('ROM file is empty');
    if (bytes.length < 0x400) throw new Error('ROM file is too small for a Master System / Game Gear ROM');
    const foreign = detectForeignRom(bytes);
    if (foreign) {
      throw new Error(`Unsupported ROM format: looks like a ${foreign}, not a Master System / Game Gear ROM`);
    }
    if (this._serialPeer) this.disconnectSerial();
    const parsed = parseSmsRom(bytes, this.romOptions);
    let model = this.modelOption;
    if (!model) model = parsed.header ? /** @type {'sms'|'gg'} */ (parsed.header.model) : (this.system && this.system.id === 'gg' ? 'gg' : 'sms');
    const cartridge = parseSmsRom(bytes, { ...this.romOptions, model });
    const sys = new Sms(cartridge, { ...this.coreOptions, model, region: this.region, sampleRate: this.sampleRate });
    /** @type {any} */ (this).model = model;
    this.cartridge = cartridge;
    this.header = cartridge.header;
    this.sms = sys;
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.fb = new Uint8ClampedArray(sys.width * sys.height * 4);
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.breakpoints = new Set();
    this._serialTxSeen = 0;
    this._serialRxSeen = 0;
    this._lightgun = null;
    this._syncFramebuffer();
  }

  reset() {
    const peer = this._serialPeer;
    const linked = !!(peer && this.sms && peer.sms && this.sms.linkPeer === peer.sms);
    this.sms.reset();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._serialTxSeen = 0;
    this._serialRxSeen = 0;
    if (linked && peer.sms) this.sms.connectLink(peer.sms);
    if (this._lightgun) this.sms.setLightgun(this._lightgun.x, this._lightgun.y, this._lightgun.player);
    this._syncFramebuffer();
  }

  destroy() {
    if (this.sms && this._serialPeer) this.disconnectSerial();
  }

  // --- round 4/5 peripherals and link cable ---------------------------------

  setLightgun(x, y, player = 1) {
    this.sms.setLightgun(x, y, player);
    const lg = this.sms.vdp.lightgun;
    if (lg) this._lightgun = { x: lg.x, y: lg.y, player: lg.player };
  }
  clearLightgun() { this._lightgun = null; this.sms.clearLightgun(); }
  set3DGlasses(connected = true) { this.sms.set3DGlasses(connected); }
  glasses3dInfo() { return this.sms.glasses3dInfo(); }

  /** Round 46: SMS FM (YM2413) switch; same state as `fmEnabled` on load.
   *  Toggling resets the core so ROMs that configure FM only at boot see the new option. */
  setFmEnabled(enabled = true) {
    const on = enabled === true;
    if (this.sms && (this.sms.model === 'gg' || (this.system && this.system.id === 'gg'))) {
      if (this.sms) {
        this.sms.fm = null;
        this.sms.fmAudioControl = 0;
        this.sms.fmEnabled = false;
      }
      return false;
    }
    this.coreOptions.fmEnabled = on;
    if (!this.sms) return on;
    if (on) {
      if (!this.sms.fm) {
        this.sms.fm = new Ym2413();
        this.sms.fmAudioControl = 0;
      }
      this.sms.fmEnabled = true;
    } else {
      this.sms.fm = null;
      this.sms.fmAudioControl = 0;
      this.sms.fmEnabled = false;
    }
    this.reset();
    return on;
  }

  getFmEnabled() {
    return !!(this.sms && this.sms.fmEnabled);
  }

  /** Live PAL/NTSC switch (no ROM reload; updates CPU clock, VDP timing and fps). */
  setRegion(region) {
    this.region = region === 'pal' || region === true ? 'pal' : 'ntsc';
    this.romOptions.region = this.region;
    this.coreOptions.region = this.region;
    if (this.sms) {
      const sys = this.sms;
      sys.region = this.region;
      sys.cpuClock = this.region === 'pal' ? CPU_CLOCK_PAL : CPU_CLOCK_NTSC;
      sys.vdp.pal = this.region;
      sys.vdp.linesPerFrame = this.region === 'pal' ? 313 : 262;
      if (sys.vdp.line >= sys.vdp.linesPerFrame) sys.vdp.line = 0;
      if (sys.vdp.lightgun) sys.setLightgun(sys.vdp.lightgun.x, sys.vdp.lightgun.y, sys.vdp.lightgun.player);
      this._syncFramebuffer();
    }
    return this.region;
  }

  setPal(enabled = true) { return this.setRegion(enabled === true || String(enabled) === 'pal' ? 'pal' : 'ntsc'); }

  /** Live SMS1 quirks switch; recomputes the VDP mode geometry. */
  setSms1Quirks(enabled = true) {
    const on = enabled === true;
    this.coreOptions.sms1Quirks = on;
    if (this.sms) {
      this.sms.vdp.quirkSms1 = on;
      this.sms.vdp.syncMode();
      this._syncFramebuffer();
    }
    return on;
  }

  /** Live GG LCD ghosting switch/strength (0 disables it and frees the buffer). */
  setLcdGhosting(enabled = false, strength = null) {
    let value;
    if (typeof enabled === 'number') value = enabled;
    else if (enabled) value = strength === null || strength === undefined ? 0.25 : Number(strength);
    else value = 0;
    value = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    this.coreOptions.lcdGhosting = value > 0;
    this.coreOptions.ghostStrength = value;
    if (this.sms) {
      const vdp = this.sms.vdp;
      vdp.ghostStrength = value;
      if (value > 0) {
        if (!vdp.ghostBuffer || vdp.ghostBuffer.length !== vdp.framebuffer.length) {
          vdp.ghostBuffer = new Uint8ClampedArray(vdp.framebuffer.length);
        }
      } else {
        vdp.ghostBuffer = null;
      }
    }
    return value;
  }

  /** Apply a bundle of round-4/5 options live to the running core. */
  /** @param {any} options */
  applyOptions(options = {}) {
    if ('region' in options || 'pal' in options) {
      this.setRegion('region' in options ? options.region : options.pal);
    }
    if ('sms1Quirks' in options || 'quirkSms1' in options) {
      this.setSms1Quirks(options.sms1Quirks ?? options.quirkSms1);
    }
    if ('lcdGhosting' in options) {
      this.setLcdGhosting(options.lcdGhosting, 'ghostStrength' in options ? options.ghostStrength : null);
    } else if ('ghostStrength' in options) {
      this.setLcdGhosting(Number(options.ghostStrength) > 0, options.ghostStrength);
    }
    if ('threeDGlasses' in options || 'glasses3d' in options) {
      this.set3DGlasses(!!(options.threeDGlasses ?? options.glasses3d));
    }
    if ('lightgun' in options) {
      const lg = options.lightgun;
      if (lg && lg.enabled !== false) this.setLightgun(lg.x, lg.y, lg.player ?? 1);
      else this.clearLightgun();
    }
    if ('fmEnabled' in options || 'fm' in options) {
      if (!this.system || this.system.id !== 'gg') this.setFmEnabled(!!(options.fmEnabled ?? options.fm));
    }
    return this;
  }
  setLinkCable(connected, peerPowered = true) { this.sms.setLinkCable(connected, peerPowered); }

  /** Adapter peer coupled through connectSerial/connectLink (or null). */
  get linkPeer() { return this._serialPeer; }

  get serialLinked() {
    return !!(this._serialPeer && this._serialPeer.sms && this.sms
      && (this._serialPeer.sms === this.sms || this.sms.linkPeer === this._serialPeer.sms));
  }

  /** Couple two SMS/GG adapters (Gear-to-Gear 8N1 link between the cores). */
  connectSerial(other) {
    if (!this.sms) throw new Error('SMS/GG core is destroyed');
    if (!other || !other.sms) throw new TypeError('connectSerial needs another SmsAdapter');
    if (other === this) throw new Error('cannot connect an SMS/GG core to itself');
    const oldPeer = this._serialPeer;
    if (oldPeer && oldPeer !== other && oldPeer._serialPeer === this) oldPeer._serialPeer = null;
    const otherOld = other._serialPeer;
    if (otherOld && otherOld !== this && otherOld._serialPeer === other) otherOld._serialPeer = null;
    this.sms.connectLink(other.sms);
    this._serialPeer = other;
    other._serialPeer = this;
    this._serialTxSeen = this.sms.linkCable.txCount;
    this._serialRxSeen = this.sms.linkCable.rxCount;
    other._serialTxSeen = other.sms.linkCable.txCount;
    other._serialRxSeen = other.sms.linkCable.rxCount;
    return true;
  }

  /** Alias for connectSerial, also accepts a raw Sms core. */
  connectLink(peer) {
    if (peer instanceof SmsAdapter) return this.connectSerial(peer);
    if (peer && peer.vdp && peer.cpu && peer.linkCable) { this.sms.connectLink(peer); return true; }
    throw new TypeError('connectLink needs another SmsAdapter or Sms core');
  }

  disconnectSerial() {
    if (!this.sms) return false;
    const peer = this._serialPeer;
    this.sms.disconnectLink();
    if (peer && peer._serialPeer === this) peer._serialPeer = null;
    this._serialPeer = null;
    return true;
  }

  disconnectLink() { return this.disconnectSerial(); }

  /** Side-effect-free snapshot of the Gear-to-Gear link and counters. */
  getSerialState() {
    const sys = this.sms;
    if (!sys) return null;
    const lc = sys.linkCable;
    return {
      model: sys.model,
      connected: !!lc.connected,
      peerPowered: lc.peerPowered !== false,
      linked: this.serialLinked && !!lc.connected,
      peer: !!this._serialPeer,
      serialEnabled: sys.serialEnabled(),
      baud: sys.serialBaud(),
      txBusy: sys.serialTxBusy(),
      txCount: lc.txCount | 0,
      rxCount: lc.rxCount | 0,
      rxFull: !!lc.rxFull,
      rxByte: lc.rxByte & 0xff,
      lastTxByte: sys.ggRegs ? sys.ggRegs[3] & 0xff : 0,
      lastRxByte: lc.lastRxFrame ? lc.lastRxFrame.byte & 0xff : null,
      frer: !!lc.frer,
      framingErrors: lc.framingErrors | 0,
      overrunErrors: lc.overrunErrors | 0,
    };
  }

  _trackSerial() {
    if (!this.onSerialByte || !this.sms) return;
    const lc = this.sms.linkCable;
    const tx = lc.txCount | 0;
    const rx = lc.rxCount | 0;
    const dTx = Math.max(0, tx - this._serialTxSeen);
    const dRx = Math.max(0, rx - this._serialRxSeen);
    this._serialTxSeen = tx;
    this._serialRxSeen = rx;
    const n = Math.max(dTx, dRx);
    if (!n) return;
    const sentByte = this.sms.ggRegs ? this.sms.ggRegs[3] & 0xff : 0;
    const receivedByte = lc.lastRxFrame ? lc.lastRxFrame.byte & 0xff : 0;
    for (let i = 0; i < n; i++) {
      this.onSerialByte(dTx > i ? sentByte : 0, dRx > i ? receivedByte : 0);
    }
  }

  /** Z80 HALT waits for interrupts and keeps running; it is not a fatal stop. */
  isHalted() {
    return false;
  }

  get fps() {
    const clock = this.sms.region === 'pal' ? CPU_CLOCK_PAL : CPU_CLOCK_NTSC;
    const lines = this.sms.region === 'pal' ? 313 : 262;
    return clock / (228 * lines);
  }

  // --- input -----------------------------------------------------------------

  _applyInput(mask) {
    const sys = this.sms;
    const buttons = toSmsButtons(mask);
    sys.setButtons(0, buttons);
    sys.setButtons(1, 0);
    if (sys.model === 'sms') sys.setPause((buttons & SMS_BUTTONS.START) !== 0);
    // Game Gear: setButtons(0, ...) already applies the edge-detected Start NMI.
  }

  // --- running ---------------------------------------------------------------

  runFrame(inputMask = 0) {
    const sys = this.sms;
    const mask = inputMask & 0xfff;
    this.inputMask = mask;
    this._applyInput(mask);

    const startFrame = sys.vdp.frame;
    let cycles = 0;
    let instructions = 0;
    let stopped = 'frame';
    let breakpoint = null;
    let guard = 0;

    while (sys.vdp.frame === startFrame) {
      const pc = sys.cpu.pc & 0xffff;
      if (this.breakpoints.has(pc) && pc !== this.ignoreBreakpoint) {
        stopped = 'breakpoint';
        breakpoint = pc;
        this.ignoreBreakpoint = pc;
        break;
      }
      this.ignoreBreakpoint = -1;
      cycles += sys.step();
      instructions += 1;
      if (++guard > 5_000_000) throw new Error('SMS/GG frame did not complete');
    }
    if (stopped === 'frame') sys.frames += 1;
    if (!this.audio) sys.drainSamples();
    this._trackSerial();
    this._syncFramebuffer();
    return {
      stopped,
      breakpoint,
      brk: null,
      cycles,
      instructions,
      frames: sys.frames,
      ticks: sys.cpu.cycles,
    };
  }

  stepInstruction() {
    const sys = this.sms;
    const cycles = sys.step();
    sys.drainSamples(); // discard samples produced while paused/stepping
    this.ignoreBreakpoint = -1;
    this._trackSerial();
    this._syncFramebuffer();
    const cpu = sys.cpu;
    const line = disassembleZ80((address) => this._readByte(address), cpu.pc & 0xffff);
    return {
      executed: true,
      halted: false,
      brk: false,
      brkAddress: null,
      z80Halted: !!cpu.halted,
      pc: cpu.pc & 0xffff,
      cycles,
      ticks: cpu.cycles,
      text: line.text,
    };
  }

  // --- breakpoints -----------------------------------------------------------

  setBreakpoints(addresses) {
    const next = new Set();
    for (const addr of addresses || []) {
      const value = Number(addr);
      if (Number.isInteger(value) && value >= 0 && value <= 0xffff) next.add(value);
    }
    this.breakpoints = next;
    if (!next.has(this.ignoreBreakpoint)) this.ignoreBreakpoint = -1;
  }

  getBreakpoints() {
    return [...this.breakpoints].sort((a, b) => a - b);
  }

  // --- video / audio ---------------------------------------------------------

  _syncFramebuffer() {
    if (!this.sms) return;
    const fb = this.sms.framebuffer;
    if (!this.fb || this.fb.length !== fb.length) this.fb = new Uint8ClampedArray(fb.length);
    this.fb.set(fb);
  }

  getFramebuffer() {
    this._syncFramebuffer();
    return this.fb;
  }

  getScreenSize() {
    return { width: this.sms.width, height: this.sms.height };
  }

  /** Raw core sample order: mono for SMS, interleaved L/R for Game Gear. */
  drainAudio() {
    return this.sms.drainSamples();
  }

  /** Split samples into separate left/right channels (no mono downmix). */
  drainAudioStereo() {
    const raw = this.sms.drainSamples();
    if (this.sms.model !== 'gg') {
      const left = Float32Array.from(raw);
      return { left, right: Float32Array.from(left), mono: true };
    }
    const pairs = raw.length >> 1;
    const left = new Float32Array(pairs);
    const right = new Float32Array(pairs);
    for (let i = 0; i < pairs; i++) {
      left[i] = raw[i * 2];
      right[i] = raw[i * 2 + 1];
    }
    return { left, right, mono: false };
  }

  getAudioSampleRate() {
    return this.sms.sampleRate;
  }

  // --- save states -----------------------------------------------------------

  saveState() {
    const sys = this.sms;
    return {
      format: 'polycore-sms-state',
      version: 1,
      system: this.model,
      model: this.model,
      region: sys.region,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      core: sys.saveState(),
    };
  }

  loadState(state) {
    if (!state || typeof state !== 'object' || state.format !== 'polycore-sms-state') {
      throw new Error('Not a Master System / Game Gear save state');
    }
    if (state.version !== 1) {
      throw new Error(`Unsupported Master System / Game Gear save state version: ${state.version}`);
    }
    const core = state.core;
    const bad = (msg) => { throw new Error(`SMS/GG save state is incomplete: ${msg}`); };
    if (!core || typeof core !== 'object') bad('core');
    if (!core.cpu || typeof core.cpu !== 'object') bad('CPU');
    if (!core.vdp || typeof core.vdp !== 'object') bad('VDP');
    if (!core.psg || typeof core.psg !== 'object') bad('PSG');
    if (!core.mapper || typeof core.mapper !== 'object') bad('mapper');
    const model = core.model || state.model;
    if (model !== this.model) {
      throw new Error(`Save state is for ${MODEL_NAMES[model] || model}, not ${MODEL_NAMES[this.model]}`);
    }
    const arr = (v, len) => Array.isArray(v) && v.length === len;
    const sys = this.sms;
    if (!arr(core.vdp.vram, 16384)) bad('VRAM');
    if (!arr(core.vdp.cram, 64)) bad('CRAM');
    if (!arr(core.vdp.regs, 16)) bad('VDP registers');
    if (!arr(core.vdp.framebuffer, sys.width * sys.height * 4)) bad('framebuffer');
    if (!arr(core.psg.volume, 4) || !arr(core.psg.tone, 3)) bad('PSG');
    if (!arr(core.mapper.ram, 0x2000) || !arr(core.mapper.cartRam, 0x4000)) bad('mapper RAM');
    if (!Array.isArray(core.sampleBuffer) || !Array.isArray(core.ggRegs)) bad('audio/GG registers');
    try {
      sys.loadState(core);
    } catch (error) {
      throw new Error(`Invalid SMS/GG save state: ${error.message}`);
    }
    const peer = this._serialPeer;
    this._serialPeer = null;
    if (peer && peer._serialPeer === this) peer._serialPeer = null;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._serialTxSeen = 0;
    this._serialRxSeen = 0;
    this._syncFramebuffer();
  }

  // --- debugger --------------------------------------------------------------

  getMemorySize() {
    return SMS_ADAPTER_MEMORY_SIZE;
  }

  /** Side-effect-free read through the mapper (no I/O port access). */
  _readByte(address) {
    return this.sms.read8(address & 0xffff) & 0xff;
  }

  readMemory(address, length) {
    const start = Math.max(0, Math.min(0xffff, address | 0));
    const len = Math.max(0, Math.min(SMS_ADAPTER_MEMORY_SIZE - start, length | 0));
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = this._readByte(start + i);
    return out;
  }

  disassemble(address, count = 8) {
    const out = [];
    let pc = address & 0xffff;
    const n = Math.max(1, Math.min(256, count | 0));
    const read = (value) => this._readByte(value);
    for (let i = 0; i < n; i++) {
      const line = disassembleZ80(read, pc);
      out.push(line);
      pc = (pc + line.length) & 0xffff;
    }
    return out;
  }

  disassembleAround(pc, before = 3, after = 9) {
    return disassembleAroundZ80((value) => this._readByte(value), pc, before, after);
  }

  /** Round-35 IO/BIOS fields straight from the core (side-effect free). */
  _ioSnapshot() {
    const sys = this.sms;
    return {
      consoleRegion: sys.consoleRegion === 'jp' ? 'jp' : 'export',
      biosPresent: !!sys.bios,
      biosBanks: Array.isArray(sys.biosBanks) ? sys.biosBanks.slice(0, 3) : null,
      biosWriteDetected: !!sys.biosWriteDetected,
      biosWrites: sys.biosWrites | 0,
      biosSlotWrites: sys.biosSlotWrites | 0,
      biosMapperWrites: sys.biosMapperWrites | 0,
    };
  }

  _z80State() {
    const cpu = this.sms.cpu;
    const f = cpu.f & 0xff;
    return {
      registers: {
        A: cpu.a & 0xff, F: f, B: cpu.b & 0xff, C: cpu.c & 0xff,
        D: cpu.d & 0xff, E: cpu.e & 0xff, H: cpu.h & 0xff, L: cpu.l & 0xff,
        PC: cpu.pc & 0xffff, SP: cpu.sp & 0xffff,
        IX: cpu.ix & 0xffff, IY: cpu.iy & 0xffff, I: cpu.i & 0xff, R: cpu.r & 0xff,
      },
      flags: {
        s: (f & 0x80) !== 0,
        z: (f & 0x40) !== 0,
        h: (f & 0x10) !== 0,
        pv: (f & 0x04) !== 0,
        n: (f & 0x02) !== 0,
        c: (f & 0x01) !== 0,
      },
      pairs: {
        BC: ((cpu.b << 8) | cpu.c) & 0xffff,
        DE: ((cpu.d << 8) | cpu.e) & 0xffff,
        HL: ((cpu.h << 8) | cpu.l) & 0xffff,
        IX: cpu.ix & 0xffff,
        IY: cpu.iy & 0xffff,
        "AF'": ((cpu.a2 << 8) | cpu.f2) & 0xffff,
        "BC'": ((cpu.b2 << 8) | cpu.c2) & 0xffff,
        "DE'": ((cpu.d2 << 8) | cpu.e2) & 0xffff,
        "HL'": ((cpu.h2 << 8) | cpu.l2) & 0xffff,
      },
      alt: {
        A: cpu.a2, F: cpu.f2, B: cpu.b2, C: cpu.c2,
        D: cpu.d2, E: cpu.e2, H: cpu.h2, L: cpu.l2,
      },
      interrupt: {
        im: cpu.im,
        iff1: !!cpu.iff1,
        iff2: !!cpu.iff2,
        halted: !!cpu.halted,
        eiDelay: !!cpu.eiDelay,
        irqLine: !!cpu.irqLine,
        nmiPending: !!cpu.nmiPending,
      },
      cycles: cpu.cycles,
    };
  }

  getDebugSnapshot() {
    const sys = this.sms;
    const vdp = sys.vdp;
    const psg = sys.psg;
    const z = this._z80State();
    const regs = Array.from(vdp.regs);
    return {
      core: 'sms',
      coreName: 'SMS/GG Z80',
      arch: 'z80',
      system: this.system ? this.system.id : this.model,
      model: this.model,
      region: sys.region,
      lightgun: vdp.lightgun ? { ...vdp.lightgun } : null,
      glasses3d: sys.glasses3dInfo(),
      link: this.getSerialState(),
      registers: z.registers,
      flags: z.flags,
      pairs: z.pairs,
      alt: z.alt,
      interrupt: z.interrupt,
      im: z.interrupt.im,
      iff1: z.interrupt.iff1,
      iff2: z.interrupt.iff2,
      z80Halted: z.interrupt.halted,
      frames: sys.frames,
      ticks: sys.cpu.cycles,
      halted: false,
      haltReason: null,
      inputMask: this.inputMask,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      memorySize: SMS_ADAPTER_MEMORY_SIZE,
      mapper: {
        id: 'sega',
        name: 'Sega Mapper',
        registers: { fffc: /** @type {any} */ (sys.mapper).fffc, fffd: /** @type {any} */ (sys.mapper).fffd, fffe: /** @type {any} */ (sys.mapper).fffe, ffff: /** @type {any} */ (sys.mapper).ffff },
      },
      header: this.header ? { ...this.header } : null,
      vdp: {
        width: vdp.width,
        height: vdp.height,
        line: vdp.line,
        dot: vdp.dot,
        frame: vdp.frame,
        linesPerFrame: vdp.linesPerFrame,
        dotsPerLine: vdp.dotsPerLine,
        activeLines: vdp.activeLines,
        pal: vdp.pal,
        sms1Quirks: !!vdp.quirkSms1,
        ghostStrength: vdp.ghostStrength,
        regs,
        scrollX: regs[8],
        scrollY: regs[9],
        scrollYLatch: vdp.scrollYLatch,
        framePending: !!vdp.framePending,
        linePending: !!vdp.linePending,
        lineCounter: vdp.lineCounter,
        lineIrqCountdown: vdp.lineIrqCountdown,
        lineIrqDelayDots: LINE_IRQ_DELAY_DOTS,
        overflowFlag: !!vdp.overflowFlag,
        collisionFlag: !!vdp.collisionFlag,
        collisionPair: vdp.collisionPair ? { ...vdp.collisionPair } : null,
        lastOverflowLine: vdp.lastOverflowLine,
        readBuffer: vdp.readBuffer,
        address: vdp.address,
        code: vdp.code,
        toggle: !!vdp.toggle,
        ggCramLatch: vdp.ggCramLatch,
      },
      io: this._ioSnapshot(),
      psg: {
        tone: psg.tone.slice(),
        volume: psg.volume.slice(),
        noise: psg.noise,
        stereo: psg.stereo,
        noisePhase: psg.noisePhase,
        ggVolume: psg.ggVolume,
        lfsr: psg.lfsr,
        lowPassHz: psg.lowPassHz,
        nonlinearDac: psg.nonlinearDac !== false,
        analog: psgAnalogSnapshot(psg, this.sampleRate),
        channelLevels: [0, 1, 2, 3].map((ch) => psg.channelOutput(ch)),
        channelStereo: [0, 1, 2, 3].map((ch) => psg.channelStereo(ch)),
        channelStereoLevels: [0, 1, 2, 3].map((ch) => psg.channelStereoLevels(ch)),
        channelStereoGains: [0, 1, 2, 3].map((ch) => psg.channelStereoGains(ch)),
        mix: psg.mixStereo(),
      },
      fm: smsFmSnapshot(sys),
    };
  }

  /**
   * Side-effect-free copies of the live VDP/PSG/Z80 state for the debugger.
   * No bus accesses: arrays are copied straight from the pure-JS core.
   */
  getGraphicsSnapshot() {
    const sys = this.sms;
    const vdp = sys.vdp;
    const psg = sys.psg;
    const regs = Array.from(vdp.regs);
    const mode4 = (regs[0] & 0x04) !== 0;
    // Same mode-bit layout as systems/sms/Vdp.js: M3 = R1.3, M2 = R0.1, M1 = R1.4.
    const mode = mode4 ? 4 : ((regs[1] & 0x08) ? 3 : (regs[0] & 0x02) ? 2 : (regs[1] & 0x10) ? 1 : 0);
    const satBase = mode4 ? ((regs[5] & 0x7e) << 7) : ((regs[5] & 0x7f) << 7);
    const z = this._z80State();
    const lineEnabled = (regs[0] & 0x10) !== 0;
    const vblankEnabled = (regs[1] & 0x20) !== 0;
    return {
      kind: 'sms',
      model: this.model,
      region: sys.region,
      width: vdp.width,
      height: vdp.height,
      vram: vdp.vram.slice(),
      cram: vdp.cram.slice(),
      registers: Uint8Array.from(regs),
      mode,
      mode4,
      displayOn: (regs[1] & 0x40) !== 0,
      satBase,
      vdpState: {
        line: vdp.line, dot: vdp.dot, frame: vdp.frame, framesRendered: vdp.framesRendered,
        linesPerFrame: vdp.linesPerFrame, dotsPerLine: vdp.dotsPerLine, activeLines: vdp.activeLines,
        pal: vdp.pal, sms1Quirks: !!vdp.quirkSms1, ghostStrength: vdp.ghostStrength,
        lcdGhosting: vdp.ghostStrength > 0, nametableHeight: vdp.nametableHeight,
        vramStall: vdp.vramStall !== false, stallCyclesPerAccess: vdp.stallCyclesPerAccess,
        framePending: !!vdp.framePending, linePending: !!vdp.linePending,
        overflowFlag: !!vdp.overflowFlag, collisionFlag: !!vdp.collisionFlag,
        collisionPair: vdp.collisionPair ? { ...vdp.collisionPair } : null,
        lastOverflowLine: vdp.lastOverflowLine,
        lineCounter: vdp.lineCounter, lineIrqCountdown: vdp.lineIrqCountdown,
        lineIrqDelayDots: LINE_IRQ_DELAY_DOTS,
        ggCramLatch: vdp.ggCramLatch,
        scrollYLatch: vdp.scrollYLatch,
        readBuffer: vdp.readBuffer, address: vdp.address, code: vdp.code, toggle: !!vdp.toggle,
      },
      scroll: {
        x: regs[8] & 0xff,
        y: regs[9] & 0xff,
        yLatch: vdp.scrollYLatch & 0xff,
        hScrollLock: (regs[0] & 0x40) !== 0,
        vScrollLock: (regs[0] & 0x80) !== 0,
        nameBase: (regs[2] & 0x0e) << 10,
      },
      lineIrq: {
        enabled: lineEnabled,
        pending: !!vdp.linePending,
        lineCounter: vdp.lineCounter & 0xff,
        reload: regs[10] & 0xff,
        countdown: vdp.lineIrqCountdown,
        delayDots: LINE_IRQ_DELAY_DOTS,
        collisionPair: vdp.collisionPair ? { ...vdp.collisionPair } : null,
        framePending: !!vdp.framePending,
        vblankEnabled,
        irqLine: !!vdp.irqPending(),
      },
      lightgun: vdp.lightgun ? { ...vdp.lightgun } : null,
      glasses3d: sys.glasses3dInfo(),
      link: this.getSerialState(),
      io: this._ioSnapshot(),
      psg: {
        tone: psg.tone.slice(),
        volume: psg.volume.slice(),
        noise: psg.noise & 0x07,
        stereo: psg.stereo & 0xff,
        noisePhase: psg.noisePhase,
        ggVolume: psg.ggVolume,
        lowPassHz: psg.lowPassHz,
        nonlinearDac: psg.nonlinearDac !== false,
        analog: psgAnalogSnapshot(psg, this.sampleRate),
        channelLevels: [0, 1, 2, 3].map((ch) => psg.channelOutput(ch)),
        channelStereo: [0, 1, 2, 3].map((ch) => psg.channelStereo(ch)),
        channelStereoLevels: [0, 1, 2, 3].map((ch) => psg.channelStereoLevels(ch)),
        channelStereoGains: [0, 1, 2, 3].map((ch) => psg.channelStereoGains(ch)),
        mix: psg.mixStereo(),
        toneOutput: psg.toneOutput.slice(),
        toneCounter: psg.toneCounter.slice(),
        noiseOutput: psg.noiseOutput,
        noiseCounter: psg.noiseCounter,
        lfsr: psg.lfsr & 0xffff,
        latchedChannel: psg.latchedChannel,
        latchedType: psg.latchedType,
        clockAcc: psg.clockAcc,
      },
      z80: z,
      saveState: {
        format: 'polycore-sms-state',
        envelopeVersion: 1,
        coreVersion: 3,
      },
      sms35: { format: 'SMS35', version: 1 },
      fm: smsFmSnapshot(sys),
      mapper: {
        fffc: /** @type {any} */ (sys.mapper).fffc, fffd: /** @type {any} */ (sys.mapper).fffd, fffe: /** @type {any} */ (sys.mapper).fffe, ffff: /** @type {any} */ (sys.mapper).ffff,
      },
      rom: {
        model: this.model,
        region: sys.region,
        size: this.romBytes.length,
        hash: this.romHash,
        header: this.header ? { ...this.header } : null,
      },
    };
  }
}
