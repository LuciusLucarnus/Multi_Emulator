// Unified Sega Master System / Game Gear core (pure JS, no boot ROM).
// Model option: 'sms' (256x192, mono PSG, Pause button NMI) or
// 'gg' (160x144 crop, stereo PSG port $06, Start button register port $00 / NMI).
// Options: region 'ntsc'|'pal', mapper 'sega'|'codemasters', flash, cartRam,
// sms1Quirks, lcdGhosting, ghostStrength, vramStall, stallCycles, tvTuner.

import { Z80 } from './Z80.js';
import { Vdp } from './Vdp.js';
import { Psg } from './Psg.js';
import { SegaMapper, CodemastersMapper } from './Mapper.js';

export const SMS_BUTTONS = {
  UP: 0x01, DOWN: 0x02, LEFT: 0x04, RIGHT: 0x08,
  BUTTON1: 0x10, BUTTON2: 0x20, START: 0x40
};

export const CPU_CLOCK_NTSC = 3579545;
export const CPU_CLOCK_PAL = 3546893;

const HEADER_SIG = 'TMR SEGA';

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
      const productCode = (bytes[0x7ffe] << 8) | bytes[0x7ffd];
      header = {
        signature: sig,
        checksum,
        productCode: ((bytes[0x7ffc] >> 4) & 0x0f) * 1000 + (bytes[0x7ffc] & 0x0f) * 100 +
          ((bytes[0x7ffd] >> 4) & 0x0f) * 10 + (bytes[0x7ffd] & 0x0f),
        version: bytes[0x7ffe] & 0x0f,
        regionCode,
        sizeCode,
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
  if (header) header.mapper = mapper;
  return {
    system: 'sms',
    prgRom: bytes,
    header,
    model,
    mapper,
    codemasters: detectedMapper === 'codemasters',
    region: options.region === 'pal' ? 'pal' : 'ntsc'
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
    this.cpuClock = this.region === 'pal' ? CPU_CLOCK_PAL : CPU_CLOCK_NTSC;
    this.sampleRate = options.sampleRate || 44100;
    this.mapperKind = options.mapper === 'codemasters' || options.mapper === 'sega'
      ? options.mapper : (cartridge.mapper || 'sega');

    const MapperClass = this.mapperKind === 'codemasters' ? CodemastersMapper : SegaMapper;
    this.mapper = new MapperClass(cartridge.prgRom, options);
    this.vdp = new Vdp({
      model: this.model, region: this.region,
      sms1Quirks: options.sms1Quirks ?? options.quirkSms1,
      vramStall: options.vramStall,
      stallCycles: options.stallCycles,
      lcdGhosting: options.lcdGhosting,
      ghostStrength: options.ghostStrength
    });
    this.psg = new Psg();
    this.cpu = new Z80({
      read8: (addr) => this.read8(addr),
      write8: (addr, val) => this.write8(addr, val),
      in8: (port) => this.ioRead(port),
      out8: (port, val) => this.ioWrite(port, val)
    });

    this.sampleBuffer = [];
    this.sampleAcc = 0;
    this.memoryControl = 0xab;
    this.ioControl = 0xff;
    this.buttons1 = 0;
    this.buttons2 = 0;
    this.pausePressed = false;
    this.startPressed = false;
    this.ggRegs = new Uint8Array([0xc0, 0x7f, 0xff, 0x00, 0xff, 0x00, 0xff]);
    this.linkCable = { connected: false, peerPowered: true, rxFull: false, rxByte: 0 };
    this.tvTuner = !!options.tvTuner;
    this.frames = 0;
    this.reset();
  }

  reset() {
    this.mapper.reset();
    this.vdp.reset();
    this.psg.reset();
    this.cpu.reset();
    this.sampleBuffer = [];
    this.sampleAcc = 0;
    this.memoryControl = 0xab;
    this.ioControl = 0xff;
    this.buttons1 = 0;
    this.buttons2 = 0;
    this.pausePressed = false;
    this.startPressed = false;
    this.ggRegs = new Uint8Array([0xc0, 0x7f, 0xff, 0x00, 0xff, 0x00, 0xff]);
    this.linkCable = { connected: false, peerPowered: true, rxFull: false, rxByte: 0 };
    this.frames = 0;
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
    this.pausePressed = pressed;
  }

  setStart(pressed) {
    pressed = !!pressed;
    if (pressed && !this.startPressed) this.cpu.nmi();
    this.startPressed = pressed;
  }

  // Gear-to-Gear link cable detection (Game Gear serial status port $05 bit 2).
  setLinkCable(connected, peerPowered = true) {
    this.linkCable.connected = !!connected;
    this.linkCable.peerPowered = peerPowered !== false;
    if (!this.linkCable.connected || !this.linkCable.peerPowered) {
      this.linkCable.rxFull = false;
    }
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
  cartRamOverlay() {
    return this.mapperKind === 'sega' && (this.mapper.fffc & 0x10) !== 0 && this.mapper.hasCartRam;
  }

  read8(addr) {
    addr &= 0xffff;
    if (addr < 0xc000) {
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
    if (addr < 0xc000) {
      if (this.cartridgeDisabled()) return;
      this.mapper.write(addr, val);
      return;
    }
    if (addr >= 0xfffc && this.mapperKind === 'sega') {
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
        let v = 0x40 | (this.region === 'pal' ? 0x20 : 0x00);
        v |= this.startPressed ? 0x00 : 0x80;
        return v;
      }
      if (p === 3) return this.ggRegs[3];
      if (p === 4) {
        const val = this.linkCable.rxFull ? this.linkCable.rxByte : this.ggRegs[4];
        this.linkCable.rxFull = false;
        return val;
      }
      if (p === 5) {
        let v = this.ggRegs[5] & 0xfb; // clear status bits computed below
        if (!this.linkCable.connected || !this.linkCable.peerPowered) v |= 0x04;
        if (this.linkCable.rxFull) v |= 0x02; else v &= ~0x02;
        v &= ~0x01; // TX buffer always free in this model
        return v;
      }
      if (p === 6) return this.psg.stereo;
      return this.ggRegs[p];
    }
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
        // Serial transmit: a connected, powered peer with Gear-to-Gear enabled
        // (status bits 4 and 5 set) acknowledges by filling the receive buffer.
        const cfg = this.ggRegs[5];
        if (this.linkCable.connected && this.linkCable.peerPowered &&
            (cfg & 0x30) === 0x30) {
          this.linkCable.rxByte = val;
          this.linkCable.rxFull = true;
        }
      }
      return;
    }
    if (p === 0x3e) { this.memoryControl = val; return; }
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
    if (this.thLevel(this.ioControl, 1) === 0) v &= ~0x40;
    if (this.thLevel(this.ioControl, 3) === 0) v &= ~0x80;
    return v;
  }

  // ---- execution ----
  step() {
    if (this.tvTuner) {
      // TV tuner mode: Z80/VDP/peripherals are halted by /TV; advance time only.
      const cyc = 228;
      this.vdp.stepCpuCycles(cyc);
      this.psg.step(cyc);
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
    this.cpu.setIrq(this.vdp.irqPending());
    this.accumulateSamples(total);
    return total;
  }

  accumulateSamples(cycles) {
    if (this.sampleRate <= 0) return;
    this.sampleAcc += cycles * this.sampleRate;
    while (this.sampleAcc >= this.cpuClock) {
      this.sampleAcc -= this.cpuClock;
      if (this.model === 'gg') {
        const s = this.psg.mixStereo();
        this.sampleBuffer.push(s.left, s.right);
      } else {
        this.sampleBuffer.push(this.psg.mix());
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
    return {
      version: 2,
      model: this.model,
      region: this.region,
      mapperKind: this.mapperKind,
      width: this.vdp.width,
      height: this.vdp.height,
      cpu: {
        a: c.a, f: c.f, b: c.b, c: c.c, d: c.d, e: c.e, h: c.h, l: c.l,
        a2: c.a2, f2: c.f2, b2: c.b2, c2: c.c2, d2: c.d2, e2: c.e2, h2: c.h2, l2: c.l2,
        ix: c.ix, iy: c.iy, sp: c.sp, pc: c.pc, i: c.i, r: c.r,
        iff1: c.iff1, iff2: c.iff2, im: c.im, halted: c.halted,
        eiDelay: c.eiDelay, irqLine: c.irqLine, nmiPending: c.nmiPending, cycles: c.cycles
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
      linkCable: { ...this.linkCable },
      tvTuner: this.tvTuner,
      frames: this.frames
    };
  }

  loadState(state) {
    const c = this.cpu;
    Object.assign(c, state.cpu);
    this.vdp.loadState(state.vdp);
    this.psg.loadState(state.psg);
    this.mapper.loadState(state.mapper);
    this.sampleRate = state.sampleRate;
    this.sampleBuffer = state.sampleBuffer.slice();
    this.sampleAcc = state.sampleAcc;
    this.memoryControl = state.memoryControl;
    this.ioControl = state.ioControl;
    this.buttons1 = state.buttons1;
    this.buttons2 = state.buttons2;
    this.pausePressed = state.pausePressed;
    this.startPressed = state.startPressed;
    this.ggRegs = new Uint8Array(state.ggRegs);
    this.linkCable = state.linkCable ? { ...state.linkCable }
      : { connected: false, peerPowered: true, rxFull: false, rxByte: 0 };
    this.tvTuner = !!state.tvTuner;
    this.frames = state.frames;
  }
}

export function createSmsSystem(data, options = {}) {
  const cart = parseSmsRom(data, options);
  return new Sms(cart, options);
}

export default Sms;
