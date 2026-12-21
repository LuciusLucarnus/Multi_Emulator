// Unified Sega Master System / Game Gear core (pure JS, no boot ROM).
// Model option: 'sms' (256x192, mono PSG, Pause button NMI) or
// 'gg' (160x144 crop, stereo PSG port $06, Start button register port $00 / NMI).

import { Z80 } from './Z80.js';
import { Vdp } from './Vdp.js';
import { Psg } from './Psg.js';
import { SegaMapper } from './Mapper.js';

export const SMS_BUTTONS = {
  UP: 0x01, DOWN: 0x02, LEFT: 0x04, RIGHT: 0x08,
  BUTTON1: 0x10, BUTTON2: 0x20, START: 0x40
};

export const CPU_CLOCK_NTSC = 3579545;
export const CPU_CLOCK_PAL = 3546893;

const HEADER_SIG = 'TMR SEGA';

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
  return {
    system: 'sms',
    prgRom: bytes,
    header,
    model,
    region: options.region === 'pal' ? 'pal' : 'ntsc'
  };
}

export class Sms {
  constructor(cartridge, options = {}) {
    if (!cartridge || !cartridge.prgRom) {
      cartridge = parseSmsRom(cartridge, options);
    }
    this.cartridge = cartridge;
    this.model = (options.model === 'gg' || options.model === 'sms') ? options.model : (cartridge.model || 'sms');
    this.region = options.region === 'pal' || (options.region == null && cartridge.region === 'pal') ? 'pal' : 'ntsc';
    this.cpuClock = this.region === 'pal' ? CPU_CLOCK_PAL : CPU_CLOCK_NTSC;
    this.sampleRate = options.sampleRate || 44100;

    this.mapper = new SegaMapper(cartridge.prgRom, options);
    this.vdp = new Vdp({ model: this.model, region: this.region });
    this.psg = new Psg();
    this.cpu = new Z80({
      read8: (addr) => this.mapper.read(addr),
      write8: (addr, val) => this.mapper.write(addr, val),
      in8: (port) => this.ioRead(port),
      out8: (port, val) => this.ioWrite(port, val)
    });

    this.width = this.vdp.width;
    this.height = this.vdp.height;
    this.sampleBuffer = [];
    this.sampleAcc = 0;
    this.memoryControl = 0xab;
    this.ioControl = 0xff;
    this.buttons1 = 0;
    this.buttons2 = 0;
    this.pausePressed = false;
    this.startPressed = false;
    this.ggRegs = new Uint8Array([0xc0, 0x7f, 0xff, 0x00, 0xff, 0x00, 0xff]);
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
    this.frames = 0;
  }

  get framebuffer() { return this.vdp.framebuffer; }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.sampleAcc = 0;
  }

  // ---- input ----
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

  // ---- memory / I/O ----
  read8(addr) { return this.mapper.read(addr & 0xffff); }
  write8(addr, val) { this.mapper.write(addr & 0xffff, val & 0xff); }

  ioRead(port) {
    const p = port & 0xff;
    if (this.model === 'gg' && p <= 0x06) {
      if (p === 0) {
        let v = 0x40 | (this.region === 'pal' ? 0x20 : 0x00);
        v |= this.startPressed ? 0x00 : 0x80;
        return v;
      }
      if (p === 6) return this.psg.stereo;
      return this.ggRegs[p];
    }
    if (p >= 0x80 && p <= 0xbf) {
      return (p & 1) ? this.vdp.readStatus() : this.vdp.readData();
    }
    if (p >= 0x40 && p <= 0x7f) {
      return (p & 1) ? this.vdp.hCounter() : this.vdp.vCounter();
    }
    if (p >= 0xc0) {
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
        this.ggRegs[6] = val;
        this.psg.setStereo(val);
      }
      return;
    }
    if (p === 0x3e) { this.memoryControl = val; return; }
    if (p === 0x3f) { this.ioControl = val; return; }
    if (p >= 0x40 && p <= 0x7f) { this.psg.write(val); return; }
    if (p >= 0x80 && p <= 0xbf) {
      if (p & 1) this.vdp.writeControl(val); else this.vdp.writeData(val);
      return;
    }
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
    if (p1 & SMS_BUTTONS.BUTTON2) v &= ~0x20;
    if (p2 & SMS_BUTTONS.UP) v &= ~0x40;
    if (p2 & SMS_BUTTONS.DOWN) v &= ~0x80;
    return v;
  }

  readPortDD() {
    let v = 0xff; // TH lines high, bit5 = 1, RESET = 1, buttons not pressed (active low)
    const p2 = this.buttons2;
    if (p2 & SMS_BUTTONS.LEFT) v &= ~0x01;
    if (p2 & SMS_BUTTONS.RIGHT) v &= ~0x02;
    if (p2 & SMS_BUTTONS.BUTTON1) v &= ~0x04;
    if (p2 & SMS_BUTTONS.BUTTON2) v &= ~0x08;
    return v;
  }

  // ---- execution ----
  step() {
    const cycles = this.cpu.step();
    this.vdp.stepCpuCycles(cycles);
    this.psg.step(cycles);
    this.cpu.setIrq(this.vdp.irqPending());
    this.accumulateSamples(cycles);
    return cycles;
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
      version: 1,
      model: this.model,
      region: this.region,
      width: this.width,
      height: this.height,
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
    this.frames = state.frames;
  }
}

export function createSmsSystem(data, options = {}) {
  const cart = parseSmsRom(data, options);
  return new Sms(cart, options);
}

export default Sms;
