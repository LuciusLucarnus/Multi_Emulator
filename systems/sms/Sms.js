// Unified Sega Master System / Game Gear core (pure JS, no boot ROM).
// Model option: 'sms' (256x192, mono PSG, Pause button NMI) or
// 'gg' (160x144 crop, stereo PSG port $06, Start button register port $00 / NMI).
// Options: region 'ntsc'|'pal', mapper 'sega'|'codemasters', flash, cartRam,
// battery, sms1Quirks, lcdGhosting, ghostStrength, vramStall, stallCycles,
// tvTuner, threeDGlasses, psgLowPassHz, psgNonlinearDac, consoleRegion
// ('jp'|'export'), bios/biosRom (Uint8Array/Array), ggVolume, fmEnabled (optional
// YM2413 FM add-on, default false; ports $F0/$F1/$F2 and audio control).
// Without a BIOS the SMS starts in the post-BIOS state (as left by the real
// Master System BIOS); the Game Gear starts with its power-on register state.
// With a BIOS the SMS/GG starts at $0000 with the BIOS mapped at reset.

import { Z80 } from './Z80.js';
import { Vdp } from './Vdp.js';
import { Psg } from './Psg.js';
import { Ym2413 } from './Fm.js';
import { SegaMapper, CodemastersMapper } from './Mapper.js';

export const SMS_BUTTONS = {
  UP: 0x01, DOWN: 0x02, LEFT: 0x04, RIGHT: 0x08,
  BUTTON1: 0x10, BUTTON2: 0x20, START: 0x40
};

export const CPU_CLOCK_NTSC = 3579545;
export const CPU_CLOCK_PAL = 3546893;
// Sega's Game Gear Hardware Reference Manual fixes the GG CPU clock at
// 3.579545 MHz in every region (32.215905 MHz crystal); only the VDP frame
// line count changes to 313 lines in PAL mode. The SMS PAL machine uses the
// separate 3.546893 MHz PAL clock.
export const GG_CPU_CLOCK = CPU_CLOCK_NTSC;

const HEADER_SIG = 'TMR SEGA';

// Sega product-code convention: a second digit of 5 (55xx, 75xx, 95xx) marks
// a Plus cartridge with battery-backed RAM.
export function detectBattery(productCode) {
  const s = String(productCode | 0).padStart(4, '0').slice(-4);
  return /^[579]5/.test(s);
}

function normalizeBios(input) {
  if (!input) return null;
  let bytes = null;
  if (input instanceof Uint8Array) bytes = Uint8Array.from(input);
  else if (ArrayBuffer.isView(input)) {
    bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice();
  } else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input).slice();
  else if (Array.isArray(input)) bytes = Uint8Array.from(input);
  if (!bytes || bytes.length < 0x400) return null;
  return bytes;
}

function freshLinkCable() {
  return {
    connected: false, peerPowered: true, rxFull: false, rxByte: 0, frer: false,
    txEnd: 0, rxQueue: [], txCount: 0, rxCount: 0, framingErrors: 0,
    overrunErrors: 0, lastRxFrame: null
  };
}

function cloneLinkCable(lc = {}) {
  const src = { ...freshLinkCable(), ...lc };
  return {
    ...src,
    rxQueue: (src.rxQueue || []).map((f) => ({
      ...f,
      bits: f.bits ? f.bits.slice() : [],
      sampleTimes: f.sampleTimes ? f.sampleTimes.slice() : [],
      bitsSeen: f.bitsSeen ? f.bitsSeen.slice() : []
    })),
    lastRxFrame: src.lastRxFrame ? { ...src.lastRxFrame, bits: (src.lastRxFrame.bits || []).slice() } : null
  };
}

export function detectCodemasters(bytes) {
  if (bytes.length < 0x8000) return false;
  // Codemasters header: $7FE0 = number of 16 KiB banks (1..64), a non-zero
  // checksum at $7FE6/$7FE7 completed to $10000 by $7FE8/$7FE9. The six zero
  // bytes at $7FEA-$7FEF are common but not required for detection.
  const banks = bytes[0x7fe0];
  if (banks < 1 || banks > 64) return false;
  const sum = bytes[0x7fe6] | (bytes[0x7fe7] << 8);
  if (sum === 0) return false;
  const comp = bytes[0x7fe8] | (bytes[0x7fe9] << 8);
  return ((sum + comp) & 0xffff) === 0;
}

export function parseSmsRom(input, options = {}) {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  // Strip optional 512-byte copier header.
  if (bytes.length > 512 && bytes.length % 16384 === 512) {
    bytes = bytes.subarray(512);
  }
  let header = null;
  if (bytes.length >= 0x8000) {
    let sig = '';
    for (let i = 0; i < 8; i++) sig += String.fromCharCode(bytes[0x7ff0 + i]);
    if (sig === HEADER_SIG) {
      const regionByte = bytes[0x7fff];
      const regionCode = (regionByte >> 4) & 0x0f;
      const sizeCode = regionByte & 0x0f;
      const checksum = bytes[0x7ffa] | (bytes[0x7ffb] << 8);
      const productCode = ((bytes[0x7ffc] >> 4) & 0x0f) * 1000 + (bytes[0x7ffc] & 0x0f) * 100 +
        ((bytes[0x7ffd] >> 4) & 0x0f) * 10 + (bytes[0x7ffd] & 0x0f);
      header = {
        signature: sig,
        checksum,
        productCode,
        version: bytes[0x7ffe] & 0x0f,
        regionCode,
        sizeCode,
        battery: detectBattery(productCode),
        model: (regionCode === 5 || regionCode === 6 || regionCode === 7) ? 'gg' : 'sms',
        region: (regionCode === 3 || regionCode === 5) ? 'jp' : 'export',
        title: 'SMS'
      };
    }
  }
  const model = options.model === 'gg' || options.model === 'sms'
    ? options.model
    : (header ? header.model : 'sms');
  const detectedMapper = detectCodemasters(bytes) ? 'codemasters' : 'sega';
  const mapper = options.mapper === 'codemasters' || options.mapper === 'sega'
    ? options.mapper : detectedMapper;
  const battery = options.battery !== undefined ? !!options.battery : !!(header && header.battery);
  const consoleRegion = options.consoleRegion === 'jp' ? 'jp'
    : (options.consoleRegion === 'export' ? 'export' : (header ? header.region : 'export'));
  const bios = normalizeBios(options.bios ?? options.biosRom);
  if (header) header.mapper = mapper;
  return {
    system: 'sms',
    prgRom: bytes,
    header,
    model,
    mapper,
    battery,
    codemasters: detectedMapper === 'codemasters',
    region: options.region === 'pal' ? 'pal' : 'ntsc',
    consoleRegion,
    bios
  };
}

export class Sms {
  constructor(cartridge, options = {}) {
    if (!cartridge || !cartridge.prgRom) {
      cartridge = parseSmsRom(cartridge, options);
    }
    this.cartridge = cartridge;
    this.options = options;
    this.model = (options.model === 'gg' || options.model === 'sms') ? options.model : (cartridge.model || 'sms');
    this.region = options.region === 'pal' || (options.region == null && cartridge.region === 'pal') ? 'pal' : 'ntsc';
    this.cpuClock = this.model === 'gg'
      ? GG_CPU_CLOCK
      : (this.region === 'pal' ? CPU_CLOCK_PAL : CPU_CLOCK_NTSC);
    this.sampleRate = options.sampleRate || 44100;
    this.mapperKind = options.mapper === 'codemasters' || options.mapper === 'sega'
      ? options.mapper : (cartridge.mapper || 'sega');
    this.consoleRegion = options.consoleRegion === 'jp' ? 'jp'
      : (options.consoleRegion === 'export' ? 'export' : (cartridge.consoleRegion || cartridge.header?.region || 'export')) === 'jp' ? 'jp' : 'export';
    this.bios = cartridge.bios ?? normalizeBios(options.bios ?? options.biosRom);
    this.hasBios = !!this.bios;

    this.battery = options.battery !== undefined ? !!options.battery
      : !!(cartridge.battery ?? cartridge.header?.battery);
    const MapperClass = this.mapperKind === 'codemasters' ? CodemastersMapper : SegaMapper;
    this.mapper = new MapperClass(cartridge.prgRom, { ...options, battery: this.battery });
    this.vdp = new Vdp({
      model: this.model, region: this.region,
      sms1Quirks: options.sms1Quirks ?? options.quirkSms1,
      vramStall: options.vramStall,
      stallCycles: options.stallCycles,
      lcdGhosting: options.lcdGhosting,
      ghostStrength: options.ghostStrength
    });
    this.psg = new Psg({
      lowPassHz: options.psgLowPassHz,
      nonlinearDac: options.psgNonlinearDac,
      ggVolume: options.ggVolume
    });
    this.fmEnabled = options.fmEnabled === true || options.fm === true;
    this.fm = this.fmEnabled ? new Ym2413() : null;
    this.fmAudioControl = 0;
    this.cpu = new Z80({
      read8: (addr) => this.read8(addr),
      write8: (addr, val) => this.write8(addr, val),
      in8: (port) => this.ioRead(port),
      out8: (port, val) => this.ioWrite(port, val)
    });

    this.sampleBuffer = [];
    this.sampleAcc = 0;
    this.memoryControl = 0xab;
    this.ioControl = 0x0f;
    this.buttons1 = 0;
    this.buttons2 = 0;
    this.pausePressed = false;
    this.startPressed = false;
    this.ggRegs = new Uint8Array([0xc0, 0x7f, 0xff, 0x00, 0xff, 0x00, 0xff]);
    this.linkPeer = null;
    this.linkCable = freshLinkCable();
    this.tvTuner = !!options.tvTuner;
    this.threeDGlasses = options.threeDGlasses === true || options.glasses3d === true;
    this.glasses3dState = 0;
    this.frames = 0;
    this.biosBanks = [0, 0, 1];
    this.biosWriteDetected = false;
    this.biosWrites = 0;
    this.biosSlotWrites = 0;
    this.biosMapperWrites = 0;
    this.reset();
  }

  reset() {
    if (this.linkPeer && this.linkPeer.linkPeer === this) this.linkPeer.linkPeer = null;
    this.linkPeer = null;
    this.mapper.reset();
    this.vdp.reset();
    this.psg.reset();
    if (this.fm) this.fm.reset();
    this.fmAudioControl = 0;
    this.cpu.reset();
    this.sampleBuffer = [];
    this.sampleAcc = 0;
    this.ioControl = 0x0f;
    this.buttons1 = 0;
    this.buttons2 = 0;
    this.pausePressed = false;
    this.startPressed = false;
    this.ggRegs = new Uint8Array([0xc0, 0x7f, 0xff, 0x00, 0xff, 0x00, 0xff]);
    this.linkCable = freshLinkCable();
    this.glasses3dState = 0;
    this.frames = 0;
    this.biosBanks = [0, 0, 1];
    this.biosWriteDetected = false;
    this.biosWrites = 0;
    this.biosSlotWrites = 0;
    this.biosMapperWrites = 0;

    if (this.bios) {
      // BIOS boot: BIOS mapped and enabled, cart/card/expansion disabled, RAM/IO on.
      this.memoryControl = 0xe3;
    } else if (this.model === 'gg') {
      // Game Gear start mode without BIOS: cart always mapped, GG power-on VDP.
      this.memoryControl = 0xa8;
      this.vdp.applyGgPowerOnState();
      this.mapper.ram[0] = 0xa8;
    } else {
      // Master System post-BIOS state without a BIOS ROM.
      this.memoryControl = 0xab;
      this.vdp.applySmsPostBiosState();
      this.mapper.ram[0] = 0xab;
    }
  }

  get framebuffer() { return this.vdp.framebuffer; }
  get width() { return this.vdp.width; }
  get height() { return this.vdp.height; }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.sampleAcc = 0;
  }

  // ---- input / peripherals ----
  setButtons(port, mask) {
    mask &= 0xff;
    if (port === 0) {
      this.buttons1 = mask;
      if (this.model === 'gg') {
        const pressed = (mask & SMS_BUTTONS.START) !== 0;
        this.setStart(pressed);
      }
    } else {
      this.buttons2 = mask;
    }
  }

  setPause(pressed) {
    pressed = !!pressed;
    if (pressed && !this.pausePressed) this.cpu.nmi();
    else if (!pressed && this.pausePressed) this.cpu.releaseNmi();
    this.pausePressed = pressed;
  }

  setStart(pressed) {
    pressed = !!pressed;
    if (pressed && !this.startPressed) this.cpu.nmi();
    else if (!pressed && this.startPressed) this.cpu.releaseNmi();
    this.startPressed = pressed;
  }

  pulseNmi() {
    this.cpu.setNmi(true);
    this.cpu.setNmi(false); // release the line so the next event is a new falling edge
  }

  // Gear-to-Gear link cable detection (Game Gear serial status port $05 bit 2).
  setLinkCable(connected, peerPowered = true) {
    this.linkCable.connected = !!connected;
    this.linkCable.peerPowered = peerPowered !== false;
    if (!this.linkCable.connected || !this.linkCable.peerPowered) {
      this.linkCable.rxFull = false;
      this.linkCable.rxQueue = [];
    } else {
      this.linkCable.frer = false;
    }
  }

  // Couple two Game Gear cores with a full serial Gear-to-Gear link.
  connectLink(peer) {
    if (!peer || peer === this) return this;
    if (this.linkPeer && this.linkPeer !== peer && this.linkPeer.linkPeer === this) {
      this.linkPeer.linkPeer = null;
    }
    this.linkPeer = peer;
    peer.linkPeer = this;
    this.setLinkCable(true, true);
    peer.setLinkCable(true, true);
    return this;
  }

  static link(a, b) { return a.connectLink(b); }

  disconnectLink() {
    const peer = this.linkPeer;
    this.linkPeer = null;
    if (peer && peer.linkPeer === this) {
      peer.linkPeer = null;
      peer.setLinkCable(false);
    }
    this.setLinkCable(false);
    return this;
  }

  // TV tuner cartridge sense: /TV halts the CPU/VDP and pulls the cartridge
  // CONT line (port $DD bit 5) low for detection.
  setTvTuner(connected) {
    this.tvTuner = !!connected;
  }

  // ---- memory / I/O ----
  ramDisabled() { return (this.memoryControl & 0x10) !== 0; }
  cartridgeDisabled() { return this.model !== 'gg' && (this.memoryControl & 0x40) !== 0; }
  ioDisabled() { return this.model !== 'gg' && (this.memoryControl & 0x04) !== 0; }
  // Port $3E bits are active low. Expansion/card bits only exist on SMS1;
  // without a BIOS ROM they stay state-only and never mask the cartridge
  // fallback in this core.
  expansionEnabled() { return this.model !== 'gg' && (this.memoryControl & 0x80) === 0; }
  cardEnabled() { return this.model !== 'gg' && (this.memoryControl & 0x20) === 0; }
  biosEnabled() { return (this.memoryControl & 0x08) === 0; }
  cartridgeEnabled() { return !this.cartridgeDisabled(); }
  ramEnabled() { return !this.ramDisabled(); }
  ioEnabled() { return !this.ioDisabled(); }
  port3EState() {
    return {
      expansionEnabled: this.expansionEnabled(),
      cartridgeEnabled: this.cartridgeEnabled(),
      cardEnabled: this.cardEnabled(),
      ramEnabled: this.ramEnabled(),
      biosEnabled: this.biosEnabled(),
      ioEnabled: this.ioEnabled()
    };
  }

  biosReadBank(addr) {
    const len = this.bios.length;
    if (addr < 0x0400) return this.bios[addr % len];
    const slot = addr < 0x4000 ? 0 : addr < 0x8000 ? 1 : 2;
    const bank = this.biosBanks[slot] ?? 0;
    const off = (bank * 0x4000 + (addr & 0x3fff)) % len;
    return this.bios[off];
  }

  // SegaScope 3-D glasses adapter (card-slot bus listener, option).
  set3DGlasses(connected = true) { this.threeDGlasses = !!connected; }
  glasses3dInfo() {
    const state = this.glasses3dState & 1;
    return { connected: this.threeDGlasses, state,
      leftOpen: this.threeDGlasses && state === 1, rightOpen: this.threeDGlasses && state === 0 };
  }

  setLightgun(x, y, player = 1) { this.vdp.setLightgun(x, y, player); }
  clearLightgun() { this.vdp.clearLightgun(); }
  cartRamOverlay() {
    return this.mapperKind === 'sega' && (this.mapper.fffc & 0x10) !== 0 && this.mapper.hasCartRam;
  }

  read8(addr) {
    addr &= 0xffff;
    if (addr < 0xc000) {
      if (this.bios) {
        if (this.biosEnabled()) {
          if (addr < 0x0400) return this.bios[addr % this.bios.length];
          if (!this.cartridgeDisabled()) return this.mapper.read(addr);
          return this.biosReadBank(addr);
        }
        if (this.cartridgeDisabled()) return 0xff; // empty card/expansion slot
        return this.mapper.read(addr);
      }
      if (this.cartridgeDisabled()) return 0xff;
      return this.mapper.read(addr);
    }
    if (addr >= 0xfffc && this.mapperKind === 'sega') {
      if (this.ramDisabled() || this.cartRamOverlay()) return 0xff;
      return this.mapper.read(addr);
    }
    if (this.cartRamOverlay()) return this.mapper.read(addr);
    if (this.ramDisabled()) return 0xff;
    return this.mapper.read(addr);
  }

  write8(addr, val) {
    addr &= 0xffff; val &= 0xff;
    // The 3-D adapter listens to the bus directly, so RAM/BIOS gating does not
    // matter; RAM still mirrors the value at $DFF8-$DFFB/$FFF8-$FFFB.
    if (this.threeDGlasses && addr >= 0xfff8 && addr <= 0xfffb) {
      this.glasses3dState = val & 1;
    }
    if (addr < 0xc000) {
      if (this.bios && this.biosEnabled()) {
        this.biosWrites++;
        this.biosWriteDetected = true;
        if (addr >= 0x0400 && !this.cartridgeDisabled()) this.mapper.write(addr, val);
        return;
      }
      if (this.cartridgeDisabled()) return;
      this.mapper.write(addr, val);
      return;
    }
    if (addr >= 0xfffc && this.mapperKind === 'sega') {
      if (this.bios && this.biosEnabled()) {
        this.biosMapperWrites++;
        this.biosWriteDetected = true;
        const reg = addr & 3;
        if (reg >= 1 && reg <= 3) this.biosBanks[reg - 1] = val & 0x3f;
      }
      if (this.ramDisabled() || this.cartRamOverlay()) this.mapper.writeRegister(addr & 3, val);
      else this.mapper.write(addr, val);
      return;
    }
    if (this.cartRamOverlay()) { this.mapper.write(addr, val); return; }
    if (this.ramDisabled()) return;
    this.mapper.write(addr, val);
  }

  ioRead(port) {
    const p = port & 0xff;
    if (this.model === 'gg' && p <= 0x06) {
      if (p === 0) {
        let v = (this.consoleRegion === 'jp' ? 0x00 : 0x40) | (this.region === 'pal' ? 0x20 : 0x00);
        v |= this.startPressed ? 0x00 : 0x80;
        return v;
      }
      if (p === 3) return this.ggRegs[3];
      if (p === 4) {
        if (this.linkCable.rxFull) {
          const val = this.linkCable.rxByte;
          this.linkCable.rxFull = false;
          return val;
        }
        return this.ggRegs[4];
      }
      if (p === 5) {
        let v = this.ggRegs[5] & 0xf8; // keep baud/enable/NMI bits, compute status
        if (this.serialTxBusy()) v |= 0x01; // TXFL: send buffer occupied
        if (this.linkCable.rxFull) v |= 0x02; // RXRD: receive data ready
        if (!this.linkCable.connected || !this.linkCable.peerPowered || this.linkCable.frer) v |= 0x04;
        this.linkCable.frer = false; // sticky framing error clears after status read
        return v;
      }
      if (p === 6) return this.psg.stereo;
      return this.ggRegs[p];
    }
    if (this.fm && p === 0xf2) return this.fmAudioControl & 0x03;
    if (p >= 0x80 && p <= 0xbf) {
      return (p & 1) ? this.vdp.readStatus() : this.vdp.readData(true);
    }
    if (p >= 0x40 && p <= 0x7f) {
      return (p & 1) ? this.vdp.hCounter() : this.vdp.readVCounter();
    }
    if (p >= 0xc0) {
      if (this.ioDisabled()) return 0xff;
      return (p & 1) ? this.readPortDD() : this.readPortDC();
    }
    if (p === 0x3f) return this.ioControl;
    return 0xff;
  }

  write8io(port, val) {
    const p = port & 0xff;
    val &= 0xff;
    if (this.model === 'gg' && p <= 0x06) {
      this.ggRegs[p] = val;
      if (p === 6) {
        this.psg.setStereo(val);
      } else if (p === 3) {
        this.startSerialTx(val);
      }
      return;
    }
    if (this.fm) {
      if (p === 0xf0) { this.fm.writeAddress(val); return; }
      if (p === 0xf1) { this.fm.writeData(val); return; }
      if (p === 0xf2) { this.fmAudioControl = val & 0x03; return; }
    }
    if (p === 0x3e) {
      this.memoryControl = val;
      if (this.bios) {
        this.biosSlotWrites++;
        this.biosWriteDetected = true;
      }
      return;
    }
    if (p === 0x3f) {
      if (this.ioDisabled()) return;
      const prevA = this.thLevel(this.ioControl, 1);
      const prevB = this.thLevel(this.ioControl, 3);
      this.ioControl = val;
      const newA = this.thLevel(val, 1);
      const newB = this.thLevel(val, 3);
      if ((prevA === 0 && newA === 1) || (prevB === 0 && newB === 1)) {
        this.vdp.latchCounters();
      }
      return;
    }
    if (p >= 0x40 && p <= 0x7f) { this.psg.write(val); return; }
    if (p >= 0x80 && p <= 0xbf) {
      if (p & 1) this.vdp.writeControl(val); else this.vdp.writeData(val, true);
      return;
    }
  }

  // Port $3F bit input direction: bit1 = Port A TH, bit3 = Port B TH,
  // output levels in bits 5 (A TH) and 7 (B TH).
  thLevel(ctrl, dirBit) {
    if (ctrl & (1 << dirBit)) return 1; // configured as input, pulled high
    return dirBit === 1 ? ((ctrl >> 5) & 1) : ((ctrl >> 7) & 1);
  }
  trLevelA(ctrl) {
    if (ctrl & 0x01) return 1;
    return (ctrl >> 4) & 1;
  }
  trLevelB(ctrl) {
    if (ctrl & 0x04) return 1;
    return (ctrl >> 6) & 1;
  }

  ioWrite(port, val) { this.write8io(port, val); }

  // ---- Gear-to-Gear serial link ----
  // 8N1 UART: start bit 0, 8 data bits LSB first, stop bit 1. Bits are sampled
  // at their centre (0.5, 1.5 ... 9.5 bit times); the byte becomes available
  // when the stop bit is sampled. Baud rates come from port $05 bits 7-6.
  serialBaud() { return [4800, 2400, 1200, 300][(this.ggRegs[5] >> 6) & 3]; }
  serialEnabled() { return this.model === 'gg' && (this.ggRegs[5] & 0x30) === 0x30; }
  serialTxBusy() { return this.cpu.cycles < this.linkCable.txEnd; }

  startSerialTx(val) {
    val &= 0xff;
    if (!this.serialEnabled() || this.serialTxBusy()) return false;
    const bitTime = this.cpuClock / this.serialBaud();
    const start = this.cpu.cycles;
    this.linkCable.txEnd = start + Math.ceil(bitTime * 10);
    const peer = this.linkPeer;
    if (peer && peer !== this && peer.model === 'gg' &&
        this.linkCable.connected && this.linkCable.peerPowered) {
      const bits = [0];
      for (let i = 0; i < 8; i++) bits.push((val >> i) & 1);
      bits.push(1);
      const sampleTimes = bits.map((_, i) => start + (0.5 + i) * bitTime);
      peer.linkCable.rxQueue.push({
        bits, sampleTimes, byte: val, shift: 0, next: 0,
        bitsSeen: [], startOk: undefined, stopOk: undefined
      });
    }
    this.linkCable.txCount++;
    return true;
  }

  advanceSerial(now = this.cpu.cycles) {
    if (this.model !== 'gg') return;
    const lc = this.linkCable;
    while (lc.rxQueue.length) {
      const f = lc.rxQueue[0];
      if (!f.bitsSeen) f.bitsSeen = [];
      while (f.next < f.bits.length && f.sampleTimes[f.next] <= now) {
        const idx = f.next;
        const bit = f.bits[idx] ? 1 : 0;
        f.bitsSeen.push(bit);
        if (idx === 0) f.startOk = bit === 0;
        else if (idx <= 8) { if (bit) f.shift = ((f.shift || 0) | (1 << (idx - 1))) & 0xff; }
        else f.stopOk = bit === 1;
        f.next++;
      }
      if (f.next >= f.bits.length) {
        lc.rxQueue.shift();
        this.finishSerialFrame(f);
      } else break;
    }
  }

  finishSerialFrame(f) {
    const lc = this.linkCable;
    const startOk = f.startOk === true;
    const stopOk = f.stopOk === true;
    const byte = (f.shift ?? 0) & 0xff;
    const bits = f.bitsSeen.slice();
    lc.lastRxFrame = {
      byte, bits, startBit: bits[0], stopBit: bits[bits.length - 1],
      startOk, stopOk, error: !(startOk && stopOk)
    };
    if (!lc.connected || !lc.peerPowered) return;
    if (!this.serialEnabled()) return;
    if (!startOk || !stopOk) {
      lc.frer = true;
      lc.framingErrors++;
      return;
    }
    if (lc.rxFull) {
      lc.frer = true;
      lc.overrunErrors++;
      return;
    }
    lc.rxByte = byte;
    lc.rxFull = true;
    lc.rxCount++;
    if (this.ggRegs[5] & 0x08) this.pulseNmi();
  }

  readPortDC() {
    let v = 0xff;
    const p1 = this.buttons1, p2 = this.buttons2;
    if (p1 & SMS_BUTTONS.UP) v &= ~0x01;
    if (p1 & SMS_BUTTONS.DOWN) v &= ~0x02;
    if (p1 & SMS_BUTTONS.LEFT) v &= ~0x04;
    if (p1 & SMS_BUTTONS.RIGHT) v &= ~0x08;
    if (p1 & SMS_BUTTONS.BUTTON1) v &= ~0x10;
    // Port A TR (bit 5): output level if configured as output, else Button 2 input.
    if (!(this.ioControl & 0x01)) {
      if (this.trLevelA(this.ioControl) === 0) v &= ~0x20;
    } else if (p1 & SMS_BUTTONS.BUTTON2) v &= ~0x20;
    if (p2 & SMS_BUTTONS.UP) v &= ~0x40;
    if (p2 & SMS_BUTTONS.DOWN) v &= ~0x80;
    return v;
  }

  readPortDD() {
    let v = 0xff; // TH lines high, bit5 CONT, bit4 RESET, buttons active low
    const p2 = this.buttons2;
    if (p2 & SMS_BUTTONS.LEFT) v &= ~0x01;
    if (p2 & SMS_BUTTONS.RIGHT) v &= ~0x02;
    if (p2 & SMS_BUTTONS.BUTTON1) v &= ~0x04;
    if (p2 & SMS_BUTTONS.BUTTON2) v &= ~0x08;
    if (!(this.ioControl & 0x04)) {
      if (this.trLevelB(this.ioControl) === 0) v &= ~0x08;
    }
    if (this.tvTuner) v &= ~0x20; // cartridge CONT pin pulled low for detection
    let thA = this.thLevel(this.ioControl, 1);
    let thB = this.thLevel(this.ioControl, 3);
    // Japanese SMS: TH outputs read back as 0 regardless of the output level.
    if (this.consoleRegion === 'jp') {
      if (!(this.ioControl & 0x02)) thA = 0;
      if (!(this.ioControl & 0x08)) thB = 0;
    }
    if (thA === 0 || this.vdp.lightgunActive(1)) v &= ~0x40;
    if (thB === 0 || this.vdp.lightgunActive(2)) v &= ~0x80;
    return v;
  }

  // ---- execution ----
  step() {
    if (this.tvTuner) {
      // TV tuner mode: Z80/VDP/peripherals are halted by /TV; advance time only.
      const cyc = 228;
      this.vdp.stepCpuCycles(cyc);
      this.psg.step(cyc);
      if (this.fm) this.fm.step(cyc);
      this.cpu.setIrq(this.vdp.irqPending());
      this.accumulateSamples(cyc);
      return cyc;
    }
    const cycles = this.cpu.step();
    const stall = this.vdp.takeStall();
    const total = cycles + stall;
    if (stall) this.cpu.cycles += stall;
    this.vdp.stepCpuCycles(total);
    this.psg.step(total);
    if (this.fm) this.fm.step(total);
    this.cpu.setIrq(this.vdp.irqPending());
    this.accumulateSamples(total);
    this.advanceSerial(this.cpu.cycles);
    return total;
  }

  accumulateSamples(cycles) {
    if (this.sampleRate <= 0) return;
    this.sampleAcc += cycles * this.sampleRate;
    const fmOut = this.fm && (this.fmAudioControl & 1) ? this.fm.sampleOutput() : 0;
    const psgMuted = !!this.fm && this.model === 'sms' && this.consoleRegion === 'jp' &&
      (this.fmAudioControl & 2) !== 0;
    while (this.sampleAcc >= this.cpuClock) {
      this.sampleAcc -= this.cpuClock;
      if (this.model === 'gg') {
        const s = psgMuted ? { left: 0, right: 0 } : this.psg.sampleStereo(this.sampleRate);
        this.sampleBuffer.push(s.left + fmOut, s.right + fmOut);
      } else {
        const mono = psgMuted ? 0 : this.psg.sampleMono(this.sampleRate);
        this.sampleBuffer.push(mono + fmOut);
      }
      if (this.sampleBuffer.length > 131072) this.sampleBuffer.splice(0, 4096);
    }
  }

  drainSamples() {
    const out = new Float32Array(this.sampleBuffer);
    this.sampleBuffer = [];
    return out;
  }

  runFrame(maxCycles = 2000000) {
    const target = this.vdp.frame + 1;
    let used = 0;
    while (this.vdp.frame < target && used < maxCycles) {
      used += this.step();
    }
    this.frames++;
    return this.framebuffer;
  }

  // ---- save state ----
  saveState() {
    const c = this.cpu;
    const state = {
      version: 3,
      model: this.model,
      region: this.region,
      mapperKind: this.mapperKind,
      battery: this.battery,
      width: this.vdp.width,
      height: this.vdp.height,
      stateBlocks: {
        format: 'SMS35',
        version: 1,
        vdp: {
          lineIrqCountdown: this.vdp.lineIrqCountdown,
          ggCramLatch: this.vdp.ggCramLatch
        },
        psg: {
          noisePhase: this.psg.noisePhase,
          ggVolume: this.psg.ggVolume
        },
        io: {
          consoleRegion: this.consoleRegion,
          biosPresent: !!this.bios,
          biosBanks: this.biosBanks.slice(),
          biosWriteDetected: this.biosWriteDetected,
          biosWrites: this.biosWrites,
          biosSlotWrites: this.biosSlotWrites,
          biosMapperWrites: this.biosMapperWrites
        }
      },
      cpu: {
        a: c.a, f: c.f, b: c.b, c: c.c, d: c.d, e: c.e, h: c.h, l: c.l,
        a2: c.a2, f2: c.f2, b2: c.b2, c2: c.c2, d2: c.d2, e2: c.e2, h2: c.h2, l2: c.l2,
        ix: c.ix, iy: c.iy, sp: c.sp, pc: c.pc, i: c.i, r: c.r,
        iff1: c.iff1, iff2: c.iff2, im: c.im, halted: c.halted,
        eiDelay: c.eiDelay, irqLine: c.irqLine, nmiPending: c.nmiPending,
        nmiLine: c.nmiLine, cycles: c.cycles
      },
      vdp: this.vdp.saveState(),
      psg: this.psg.saveState(),
      mapper: this.mapper.saveState(),
      sampleRate: this.sampleRate,
      sampleBuffer: this.sampleBuffer.slice(),
      sampleAcc: this.sampleAcc,
      memoryControl: this.memoryControl,
      ioControl: this.ioControl,
      buttons1: this.buttons1,
      buttons2: this.buttons2,
      pausePressed: this.pausePressed,
      startPressed: this.startPressed,
      ggRegs: Array.from(this.ggRegs),
      linkCable: cloneLinkCable(this.linkCable),
      tvTuner: this.tvTuner,
      threeDGlasses: this.threeDGlasses,
      glasses3dState: this.glasses3dState,
      frames: this.frames
    };
    if (this.fm) state.fm = { audioControl: this.fmAudioControl, chip: this.fm.saveState() };
    return state;
  }

  loadState(state) {
    const c = this.cpu;
    Object.assign(c, state.cpu);
    if (state.cpu.nmiLine === undefined) c.nmiLine = false;
    const block = state.stateBlocks && state.stateBlocks.format === 'SMS35'
      && state.stateBlocks.version === 1 ? state.stateBlocks : null;
    this.vdp.loadState(state.vdp);
    this.psg.loadState(state.psg);
    if (this.fm) {
      if (state.fm) {
        this.fmAudioControl = (state.fm.audioControl ?? 0) & 0x03;
        this.fm.loadState(state.fm.chip);
      } else {
        this.fm.reset();
        this.fmAudioControl = 0;
      }
    } else {
      this.fmAudioControl = 0;
    }
    if (block?.vdp) {
      if (block.vdp.lineIrqCountdown !== undefined) this.vdp.lineIrqCountdown = block.vdp.lineIrqCountdown;
      if (block.vdp.ggCramLatch !== undefined) this.vdp.ggCramLatch = block.vdp.ggCramLatch;
    }
    if (block?.psg) {
      if (block.psg.noisePhase !== undefined) this.psg.noisePhase = block.psg.noisePhase;
      if (block.psg.ggVolume !== undefined) this.psg.ggVolume = block.psg.ggVolume;
    }
    this.mapper.loadState(state.mapper);
    this.battery = state.battery !== undefined ? !!state.battery : this.battery;
    this.sampleRate = state.sampleRate;
    this.sampleBuffer = state.sampleBuffer.slice();
    this.sampleAcc = state.sampleAcc;
    this.memoryControl = state.memoryControl;
    this.ioControl = state.ioControl;
    this.consoleRegion = (block?.io?.consoleRegion ?? state.consoleRegion ?? this.consoleRegion) === 'jp' ? 'jp' : 'export';
    this.biosBanks = Array.isArray(block?.io?.biosBanks) ? block.io.biosBanks.slice(0, 3) : [0, 0, 1];
    while (this.biosBanks.length < 3) this.biosBanks.push(0);
    this.biosWriteDetected = !!block?.io?.biosWriteDetected;
    this.biosWrites = block?.io?.biosWrites ?? 0;
    this.biosSlotWrites = block?.io?.biosSlotWrites ?? 0;
    this.biosMapperWrites = block?.io?.biosMapperWrites ?? 0;
    this.buttons1 = state.buttons1;
    this.buttons2 = state.buttons2;
    this.pausePressed = state.pausePressed;
    this.startPressed = state.startPressed;
    this.ggRegs = new Uint8Array(state.ggRegs);
    if (this.linkPeer && this.linkPeer.linkPeer === this) this.linkPeer.linkPeer = null;
    this.linkPeer = null;
    this.linkCable = cloneLinkCable(state.linkCable || {});
    this.tvTuner = !!state.tvTuner;
    if (state.threeDGlasses !== undefined) this.threeDGlasses = !!state.threeDGlasses;
    this.glasses3dState = state.glasses3dState ?? 0;
    this.frames = state.frames;
  }
}

export function hashSmsState(state) {
  const text = JSON.stringify(state);
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = BigInt.asUintN(64, h * 0x100000001b3n);
  }
  return h.toString(16).padStart(16, '0');
}

export function createSmsSystem(data, options = {}) {
  const cart = parseSmsRom(data, options);
  return new Sms(cart, options);
}

export default Sms;
