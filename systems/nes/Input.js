/**
 * PolyCore – NES input devices.
 *
 * Supported devices, selectable per controller port in the NES core:
 * - `standard`: NES standard controller (8-bit serial report, A..Right).
 * - `none`: no device (serial line reads 0, open-bus bit 6 stays set).
 * - `fourScore`: NES Four Score adapter on both ports. `$4016` returns
 *   controllers 1 then 3, `$4017` controllers 2 then 4, followed by the
 *   hardware signature byte and then all 1s (`$4016` bit 19 = 1,
 *   `$4017` bit 18 = 1 in the 24-bit report).
 * - `zapper`: NES Zapper/Lightgun. On its port, `$4016`/`$4017` bit 4 is
 *   the half-pulled trigger (1 = half-pulled, 0 = released or fully pulled,
 *   per NESdev) and bit 3 is light sense (0 = light detected, 1 = dark).
 *   Bits 7-5 are open bus and follow the existing controller convention
 *   (`0x40` base); bits 2-0 are 0.
 *
 * Zapper light timing (Round 10 beam window + Round 11 analog afterglow):
 * - The beam exposes the target pixel at `(x, y)` on the target scanline
 *   (within `radius` lines) while the PPU beam dot is inside a horizontal
 *   window of ±`windowDots` (default 8) around the target pixel (`x`).
 *   The beam position is PPU dot - 1 on visible dots 1..256.
 * - The pixel at `(x, y)` in the PPU framebuffer must be bright
 *   (max RGB channel >= `ZAPPER_LIGHT_THRESHOLD`, default 85, roughly the
 *   1/3 brightness point used by common emulators).
 * - The photodiode charges a capacitor when the beam sweeps the target
 *   pixel. Its sensor voltage is `sqrt(brightness/255)` for a full white
 *   line (1.0 for white, ~0.82 for light gray 173, ~0.63 for dark gray 102)
 *   and drains exponentially over time. The light-sense bit stays active
 *   while the voltage is above 0.1; with the default `persistence` of 26
 *   scanlines that gives about 26 lines of afterglow for white, ~24 for
 *   light gray and ~20 for dark gray (NESdev Zap Ruder measurements).
 * - `persistence` (aliases: `whiteLines`, `decayLines`, `afterglow`) sets
 *   the white afterglow length in scanlines; 0 disables the analog
 *   afterglow and keeps only the direct beam window. The default model is
 *   deterministic and integrated against PPU dots; the Zapper keeps its
 *   sensor voltage and last PPU timestamp in the save state.
 * - No light is sensed outside visible scanlines or when PPU rendering is
 *   disabled for direct exposure. Trigger state is independent of light
 *   detection. Four Score turbo switches and the analog trigger capacitor
 *   are not modelled.
 */
export const ZAPPER_LIGHT_THRESHOLD = 85;
export const ZAPPER_WINDOW_DOTS = 8;
export const ZAPPER_PERSISTENCE_LINES = 26;
export const ZAPPER_AFTERGLOW_LINES = ZAPPER_PERSISTENCE_LINES;
export const ZAPPER_VOLTAGE_THRESHOLD = 0.1;
export const ZAPPER_LIGHT_BIT = 0x08;
export const ZAPPER_TRIGGER_BIT = 0x10;
export const CONTROLLER_OPEN_BUS_BIT = 0x40;
export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 240;
export const ZAPPER_DEFAULT_DOTS_PER_LINE = 341;
export const ZAPPER_DEFAULT_LINES_PER_FRAME = 262;

export const INPUT_DEVICE_TYPES = Object.freeze(['standard', 'none', 'fourScore', 'zapper']);

function normalizeDeviceType(type) {
  if (type === null || type === undefined) return 'none';
  const key = String(type).toLowerCase().replace(/[\s_-]+/g, '');
  if (key === 'standard' || key === 'controller' || key === 'joypad' || key === 'pad' || key === 'nes') {
    return 'standard';
  }
  if (key === 'none' || key === 'disconnected' || key === 'unplugged' || key === 'empty') return 'none';
  if (key === 'fourscore' || key === 'fourscores' || key === '4score' || key === '4player' || key === 'fpa') {
    return 'fourScore';
  }
  if (key === 'zapper' || key === 'lightgun' || key === 'lightgunzapper' || key === 'gun' || key === 'zapper2') {
    return 'zapper';
  }
  throw new RangeError(`Unknown NES input device: ${type}`);
}

export { normalizeDeviceType };

/** Brightness of one framebuffer pixel (0..255). Returns 0 out of bounds. */
export function pixelBrightness(framebuffer, x, y) {
  if (!framebuffer) return 0;
  if (x < 0 || x >= SCREEN_WIDTH || y < 0 || y >= SCREEN_HEIGHT) return 0;
  const offset = ((y * SCREEN_WIDTH) + x) * 4;
  if (offset + 2 >= framebuffer.length) return 0;
  return Math.max(framebuffer[offset], framebuffer[offset + 1], framebuffer[offset + 2]);
}

function zapperRenderingEnabled(ppu) {
  if (typeof ppu.renderingEnabled === 'function') return ppu.renderingEnabled();
  return ((ppu.mask ?? 0) & 0x18) !== 0;
}

/** True when the beam is on a bright target pixel in the line/dot window. */
function isDirectBeamHit(zapper, ppu) {
  if (!zapper || zapper.enabled === false || !ppu) return false;
  if (!zapperRenderingEnabled(ppu)) return false;
  const x = Math.trunc(zapper.x ?? 0);
  const y = Math.trunc(zapper.y ?? 0);
  if (x < 0 || x >= SCREEN_WIDTH || y < 0 || y >= SCREEN_HEIGHT) return false;
  const scanline = Math.trunc(ppu.scanline ?? 0);
  if (scanline < 0 || scanline >= SCREEN_HEIGHT) return false;
  const radius = Math.max(0, Math.trunc(zapper.radius ?? 0));
  if (Math.abs(scanline - y) > radius) return false;
  const dot = Number(ppu.dot ?? 0);
  if (!(dot >= 1 && dot <= 256)) return false;
  const beamX = dot - 1;
  const windowDots = Math.max(0, Math.trunc(zapper.windowDots ?? ZAPPER_WINDOW_DOTS));
  if (Math.abs(beamX - x) > windowDots) return false;
  const threshold = Number.isFinite(zapper.lightThreshold)
    ? zapper.lightThreshold
    : ZAPPER_LIGHT_THRESHOLD;
  return pixelBrightness(ppu.framebuffer, x, y) >= threshold;
}

/** Sensor voltage that a bright line puts onto the photodiode capacitor. */
export function zapperChargeForBrightness(brightness, lightThreshold = ZAPPER_LIGHT_THRESHOLD) {
  if (!(brightness >= lightThreshold) || brightness <= 0) return 0;
  return Math.min(1, Math.sqrt(brightness / 255));
}

/** True when the Zapper sees light: direct beam hit or capacitor afterglow. */
export function isZapperLightDetected(zapper, ppu) {
  if (!zapper || zapper.enabled === false || !ppu) return false;
  if (isDirectBeamHit(zapper, ppu)) return true;
  const persistence = zapper.persistence ?? ZAPPER_PERSISTENCE_LINES;
  if (persistence > 0 && zapper.voltage !== undefined && zapper.voltage >= ZAPPER_VOLTAGE_THRESHOLD) {
    // Afterglow needs active rendering (the Zapper's amplifier is powered
    // while the video signal is drawn) and valid screen coordinates.
    if (!zapperRenderingEnabled(ppu)) return false;
    const x = Math.trunc(zapper.x ?? 0);
    const y = Math.trunc(zapper.y ?? 0);
    if (x < 0 || x >= SCREEN_WIDTH || y < 0 || y >= SCREEN_HEIGHT) return false;
    return true;
  }
  return false;
}

/** Serial NES standard controller (8 bits + all 1s afterwards). */
export class StandardController {
  constructor() {
    this.buttons = 0;
    this.shift = 0;
  }

  setButtons(buttons) {
    this.buttons = buttons & 0xff;
  }

  strobe() {
    this.shift = this.buttons;
  }

  read(strobe = false) {
    if (strobe) return this.buttons & 1;
    const bit = this.shift & 1;
    this.shift = (this.shift >> 1) | 0x80;
    return bit;
  }

  peek(strobe = false) {
    return strobe ? this.buttons & 1 : this.shift & 1;
  }
}

/**
 * NES Four Score / Hori-style serial adapter using D0.
 * `controllers` is the shared 4-entry array [P1, P2, P3, P4].
 */
export class FourScoreAdapter {
  constructor(controllers = [0, 0, 0, 0]) {
    this.controllers = controllers;
    this.positions = [0, 0];
    // Stream indices 16..23 of each port's 24-bit report.
    this.signatures = [
      [0, 0, 0, 1, 0, 0, 0, 0], // $4016: bit 19 = 1 (MSB-first byte $10)
      [0, 0, 1, 0, 0, 0, 0, 0], // $4017: bit 18 = 1 (MSB-first byte $20)
    ];
  }

  strobe() {
    this.positions[0] = 0;
    this.positions[1] = 0;
  }

  bitAt(port, index) {
    if (index < 0) return 0;
    if (index < 8) return (this.controllers[port] ?? 0) >> index & 1;
    if (index < 16) return (this.controllers[2 + port] ?? 0) >> (index - 8) & 1;
    if (index < 24) return this.signatures[port][index - 16];
    return 1;
  }

  read(port) {
    const index = this.positions[port];
    this.positions[port] = index + 1;
    return this.bitAt(port, index);
  }

  peek(port) {
    return this.bitAt(port, this.positions[port]);
  }

  saveState() {
    return [this.positions[0], this.positions[1]];
  }

  loadState(state) {
    if (!state) return;
    this.positions[0] = Math.max(0, state[0] ?? 0);
    this.positions[1] = Math.max(0, state[1] ?? 0);
  }
}

function persistenceOption(options) {
  if (Number.isFinite(options.persistence)) return Math.max(0, options.persistence);
  if (Number.isFinite(options.whiteLines)) return Math.max(0, options.whiteLines);
  if (Number.isFinite(options.decayLines)) return Math.max(0, options.decayLines);
  if (Number.isFinite(options.afterglow)) return Math.max(0, options.afterglow);
  if (options.afterglow === false) return 0;
  return ZAPPER_PERSISTENCE_LINES;
}

/** NES Zapper / Lightgun. `trigger` means half-pulled (bit 4 = 1). */
export class Zapper {
  constructor(options = {}) {
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.trigger = !!options.trigger;
    this.enabled = options.enabled !== false;
    this.windowDots = options.windowDots ?? ZAPPER_WINDOW_DOTS;
    this.radius = options.radius ?? 0;
    this.lightThreshold = options.lightThreshold ?? ZAPPER_LIGHT_THRESHOLD;
    this.persistence = persistenceOption(options);
    this.voltage = Math.max(0, Math.min(1, Number(options.voltage) || 0));
    this.lastPpuTime = Number.isFinite(options.lastPpuTime) ? options.lastPpuTime : null;
  }

  set(x, y, options = {}) {
    if (Number.isFinite(x)) this.x = Math.trunc(x);
    if (Number.isFinite(y)) this.y = Math.trunc(y);
    if ('trigger' in options) this.trigger = !!options.trigger;
    if ('enabled' in options) this.enabled = !!options.enabled;
    if (options.windowDots !== undefined) this.windowDots = options.windowDots;
    if (options.radius !== undefined) this.radius = options.radius;
    if (options.lightThreshold !== undefined) this.lightThreshold = options.lightThreshold;
    if (
      options.persistence !== undefined ||
      options.whiteLines !== undefined ||
      options.decayLines !== undefined ||
      options.afterglow !== undefined
    ) {
      this.persistence = persistenceOption(options);
      if (this.persistence <= 0) this.voltage = 0;
    }
    return this;
  }

  /** Alias for the configured white afterglow persistence in scanlines. */
  get afterglow() {
    return this.persistence;
  }

  set afterglow(value) {
    if (Number.isFinite(value)) {
      this.persistence = Math.max(0, value);
      if (this.persistence <= 0) this.voltage = 0;
    } else if (value === false) {
      this.persistence = 0;
      this.voltage = 0;
    }
  }

  /** Drop the capacitor charge and forget the last observed PPU timestamp. */
  resetAfterglow() {
    this.voltage = 0;
    this.lastPpuTime = null;
    return this;
  }

  /** Decay constant in scanlines implied by the configured white persistence. */
  get decayTauLines() {
    return this.persistence > 0
      ? this.persistence / Math.log(1 / ZAPPER_VOLTAGE_THRESHOLD)
      : 0;
  }

  /**
   * Advance the analog light sensor to the current PPU position. The beam
   * exposure is integrated over elapsed PPU dots and the capacitor voltage
   * drains exponentially. Side-effect free callers use peek() instead.
   */
  observe(ppu) {
    if (!ppu) return this;
    const timing = ppu.timing || {};
    const dotsPerLine = timing.dotsPerScanline ?? ZAPPER_DEFAULT_DOTS_PER_LINE;
    const linesPerFrame = timing.scanlinesPerFrame ?? ZAPPER_DEFAULT_LINES_PER_FRAME;
    const frameDots = dotsPerLine * linesPerFrame;
    const scanline = Math.trunc(ppu.scanline ?? 0);
    const dot = Number.isFinite(ppu.dot) ? ppu.dot : 0;
    const frame = Number.isFinite(ppu.frame) ? Math.trunc(ppu.frame) : null;
    const now = (frame ?? 0) * frameDots + scanline * dotsPerLine + dot;
    const tauDots = this.decayTauLines * dotsPerLine;
    if (this.persistence <= 0) this.voltage = 0;

    const applyCharge = (charge) => {
      if (charge > this.voltage) this.voltage = charge;
    };
    const chargeAtPixel = () => {
      const x = Math.trunc(this.x ?? 0);
      const y = Math.trunc(this.y ?? 0);
      if (x < 0 || x >= SCREEN_WIDTH || y < 0 || y >= SCREEN_HEIGHT) return 0;
      if (!zapperRenderingEnabled(ppu)) return 0;
      return zapperChargeForBrightness(pixelBrightness(ppu.framebuffer, x, y), this.lightThreshold);
    };
    const sampleCurrent = () => {
      if (!this.enabled || this.persistence <= 0) return;
      const charge = chargeAtPixel();
      if (charge <= 0) return;
      if (isDirectBeamHit(this, ppu)) applyCharge(charge);
    };
    const sampleInitial = () => {
      if (!this.enabled || this.persistence <= 0) return;
      const charge = chargeAtPixel();
      if (charge <= 0) return;
      const x = Math.trunc(this.x ?? 0);
      const y = Math.trunc(this.y ?? 0);
      const radius = Math.max(0, Math.trunc(this.radius ?? 0));
      const visible = scanline >= 0 && scanline < SCREEN_HEIGHT;
      if (visible && Math.abs(scanline - y) <= radius && dot >= x + 1) {
        // The beam already crossed the target pixel on this scanline before
        // the first port observation; charge at the crossing dot and decay
        // for the dots since then.
        const deltaDots = dot - (x + 1);
        const decayed = tauDots > 0 ? charge * Math.exp(-deltaDots / tauDots) : charge;
        applyCharge(decayed);
      } else if (isDirectBeamHit(this, ppu)) {
        applyCharge(charge);
      }
    };

    if (this.lastPpuTime === null || !Number.isFinite(this.lastPpuTime)) {
      this.lastPpuTime = now;
      sampleInitial();
      return this;
    }
    if (!this.enabled) {
      // Disabled Zapper does not expose new light; its capacitor still drains.
      if (now > this.lastPpuTime && tauDots > 0) {
        this.voltage *= Math.exp(-(now - this.lastPpuTime) / tauDots);
      }
      this.lastPpuTime = now;
      return this;
    }
    if (now === this.lastPpuTime) {
      sampleCurrent();
      return this;
    }
    if (now < this.lastPpuTime) {
      // Discontinuous PPU state (fake test PPU or region change): restart the
      // timestamp without inventing elapsed time, keep the capacitor charge.
      this.lastPpuTime = now;
      sampleInitial();
      return this;
    }

    const elapsed = now - this.lastPpuTime;
    if (this.persistence > 0 && tauDots > 0) {
      this.voltage *= Math.exp(-elapsed / tauDots);
      if (this.voltage < 1e-6) this.voltage = 0;
    }
    if (this.persistence > 0) {
      const charge = chargeAtPixel();
      if (charge > 0) {
        const x = Math.trunc(this.x ?? 0);
        const y = Math.trunc(this.y ?? 0);
        const centerDot = x + 1; // beam pixel x at PPU dot x + 1
        const radius = Math.max(0, Math.trunc(this.radius ?? 0));
        const fromLine = Math.max(0, y - radius);
        const toLine = Math.min(SCREEN_HEIGHT - 1, y + radius);
        const startFrame = frame !== null ? Math.floor(this.lastPpuTime / frameDots) : null;
        const endFrame = frame !== null ? Math.floor(now / frameDots) : null;
        // Only the last two frames can still contribute above the voltage
        // threshold (persistence is far shorter than a frame).
        const firstFrame = startFrame !== null ? Math.max(startFrame, endFrame - 2) : null;
        for (let line = fromLine; line <= toLine; line++) {
          if (frame !== null) {
            for (let f = firstFrame; f <= endFrame; f++) {
              const eventTime = f * frameDots + line * dotsPerLine + centerDot;
              if (eventTime > this.lastPpuTime && eventTime <= now) {
                const decayed = charge * Math.exp(-(now - eventTime) / tauDots);
                applyCharge(decayed);
              }
            }
          } else {
            const eventTime = line * dotsPerLine + centerDot;
            if (eventTime > this.lastPpuTime && eventTime <= now) {
              const decayed = charge * Math.exp(-(now - eventTime) / tauDots);
              applyCharge(decayed);
            }
          }
        }
      }
      sampleCurrent();
    }
    this.lastPpuTime = now;
    return this;
  }

  /** Side-effect-free read of bit 3 / bit 4 contribution. */
  peek(ppu) {
    const light = isZapperLightDetected(this, ppu);
    return (this.trigger ? ZAPPER_TRIGGER_BIT : 0) | (light ? 0 : ZAPPER_LIGHT_BIT);
  }

  /** Raw bit 3 / bit 4 contribution (without the 0x40 open-bus base). */
  read(ppu) {
    this.observe(ppu);
    return this.peek(ppu);
  }

  saveState() {
    return {
      x: this.x,
      y: this.y,
      trigger: this.trigger,
      enabled: this.enabled,
      windowDots: this.windowDots,
      radius: this.radius,
      lightThreshold: this.lightThreshold,
      persistence: this.persistence,
      voltage: this.voltage,
      lastPpuTime: this.lastPpuTime,
    };
  }

  loadState(state) {
    if (!state) return;
    this.x = state.x ?? 0;
    this.y = state.y ?? 0;
    this.trigger = !!state.trigger;
    this.enabled = state.enabled !== false;
    this.windowDots = state.windowDots ?? ZAPPER_WINDOW_DOTS;
    this.radius = state.radius ?? 0;
    this.lightThreshold = state.lightThreshold ?? ZAPPER_LIGHT_THRESHOLD;
    this.persistence = Number.isFinite(state.persistence)
      ? Math.max(0, state.persistence)
      : ZAPPER_PERSISTENCE_LINES;
    this.voltage = Math.max(0, Math.min(1, Number(state.voltage) || 0));
    this.lastPpuTime = Number.isFinite(state.lastPpuTime) ? state.lastPpuTime : null;
  }
}

/**
 * Complete NES controller-port state: device selection, standard/Four Score
 * serial state and Zapper state. Owned by Nes; `Nes.controllers`,
 * `Nes.shiftRegs` and `Nes.strobe` are kept as aliases/synchronised fields
 * for existing callers and the frontend adapter.
 */
export class InputManager {
  constructor(options = {}) {
    this.devices = ['standard', 'standard'];
    this.controllers = [0, 0, 0, 0];
    this.strobe = 0;
    this.shiftRegs = [0, 0];
    this.fourScore = new FourScoreAdapter(this.controllers);
    this.zappers = [new Zapper(), new Zapper()];
    if (options.inputDevices !== undefined) this.setDevices(options.inputDevices);
    if (options.zapper) this.setZapper(options.zapper.x ?? 0, options.zapper.y ?? 0, options.zapper);
  }

  reset() {
    this.strobe = 0;
    this.shiftRegs[0] = 0;
    this.shiftRegs[1] = 0;
    this.fourScore.strobe();
    for (const zapper of this.zappers) zapper.resetAfterglow();
  }

  isFourScore() {
    return this.devices[0] === 'fourScore' || this.devices[1] === 'fourScore';
  }

  setDevice(port, type) {
    // Allow setInputDevice('fourScore') / setInputDevice('zapper').
    if (typeof port === 'string' && type === undefined) {
      type = port;
      port = 0;
    } else if (typeof port === 'string' && typeof type === 'number') {
      const swap = port;
      port = type;
      type = swap;
    }
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    const normalized = normalizeDeviceType(type);
    if (normalized === 'fourScore') {
      this.devices[0] = 'fourScore';
      this.devices[1] = 'fourScore';
      this.fourScore.strobe();
      return this;
    }
    // Switching away from Four Score disables the adapter on both ports.
    if (this.isFourScore()) {
      this.devices[0] = 'standard';
      this.devices[1] = 'standard';
    }
    this.devices[port] = normalized;
    return this;
  }

  setDevices(config) {
    if (config === null || config === undefined) return this;
    if (Array.isArray(config)) {
      const types = [normalizeDeviceType(config[0]), normalizeDeviceType(config[1] ?? config[0])];
      if (types.includes('fourScore')) {
        this.devices[0] = 'fourScore';
        this.devices[1] = 'fourScore';
      } else {
        this.devices[0] = types[0];
        this.devices[1] = types[1];
      }
      return this;
    }
    if (typeof config === 'object') {
      const p0 = config.port0 ?? config.player1 ?? config.p1 ?? config[0];
      const p1 = config.port1 ?? config.player2 ?? config.p2 ?? config[1];
      if (p0 !== undefined && p1 !== undefined) {
        return this.setDevices([p0, p1]);
      }
      if (p0 !== undefined) return this.setDevice(0, p0);
      if (p1 !== undefined) return this.setDevice(1, p1);
      return this;
    }
    if (typeof config === 'string') return this.setDevice(0, config);
    throw new TypeError('Unsupported NES input-device configuration');
  }

  setFourScore(enabled = true) {
    if (enabled) {
      this.devices[0] = 'fourScore';
      this.devices[1] = 'fourScore';
      this.fourScore.strobe();
    } else if (this.isFourScore()) {
      this.devices[0] = 'standard';
      this.devices[1] = 'standard';
    }
    return this;
  }

  setZapper(x, y, options = {}) {
    if (x !== null && typeof x === 'object') {
      options = x;
      x = options.x ?? 0;
      y = options.y ?? 0;
    } else if (typeof options === 'boolean') {
      options = { trigger: options };
    } else if (options === null || typeof options !== 'object') {
      options = {};
    }
    const port = options.port ?? 1;
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    if (this.isFourScore()) {
      this.devices[0] = 'standard';
      this.devices[1] = 'standard';
    }
    this.devices[port] = 'zapper';
    this.zappers[port].set(x ?? 0, y ?? 0, options);
    return this;
  }

  setZapperTrigger(pressed, port = null) {
    let targetPort = port;
    if (targetPort === null) {
      targetPort = this.devices[1] === 'zapper' ? 1 : this.devices[0] === 'zapper' ? 0 : 1;
    }
    if (targetPort !== 0 && targetPort !== 1) throw new RangeError('NES controller port must be 0 or 1');
    this.zappers[targetPort].trigger = !!pressed;
    return this;
  }

  writeStrobe(value) {
    this.strobe = value & 1;
    if (this.strobe) {
      this.shiftRegs[0] = this.controllers[0];
      this.shiftRegs[1] = this.controllers[1];
      this.fourScore.strobe();
    }
  }

  readPort(port, ppu = null) {
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    const device = this.devices[port];
    if (device === 'fourScore') {
      if (this.strobe) return CONTROLLER_OPEN_BUS_BIT | ((this.controllers[port] ?? 0) & 1);
      return CONTROLLER_OPEN_BUS_BIT | this.fourScore.read(port);
    }
    if (device === 'zapper') {
      return CONTROLLER_OPEN_BUS_BIT | this.zappers[port].read(ppu);
    }
    if (device === 'none') return CONTROLLER_OPEN_BUS_BIT;
    // Standard controller: keep the public shiftRegs state in sync.
    if (this.strobe) return CONTROLLER_OPEN_BUS_BIT | ((this.controllers[port] ?? 0) & 1);
    const reg = this.shiftRegs[port];
    const bit = reg & 1;
    this.shiftRegs[port] = (reg >> 1) | 0x80;
    return CONTROLLER_OPEN_BUS_BIT | bit;
  }

  /** Side-effect-free read of the value readPort() would return now. */
  peekPort(port, ppu = null) {
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    const device = this.devices[port];
    if (device === 'fourScore') {
      if (this.strobe) return CONTROLLER_OPEN_BUS_BIT | ((this.controllers[port] ?? 0) & 1);
      return CONTROLLER_OPEN_BUS_BIT | this.fourScore.peek(port);
    }
    if (device === 'zapper') {
      return CONTROLLER_OPEN_BUS_BIT | this.zappers[port].peek(ppu);
    }
    if (device === 'none') return CONTROLLER_OPEN_BUS_BIT;
    const bit = this.strobe ? (this.controllers[port] ?? 0) & 1 : this.shiftRegs[port] & 1;
    return CONTROLLER_OPEN_BUS_BIT | bit;
  }

  getState() {
    return {
      devices: [...this.devices],
      controllers: [...this.controllers],
      strobe: this.strobe,
      shiftRegs: [...this.shiftRegs],
      fourScorePositions: this.fourScore.saveState(),
      zappers: this.zappers.map((zapper) => zapper.saveState()),
    };
  }

  saveState() {
    return this.getState();
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.devices)) {
      const d0 = state.devices[0] === 'fourScore' ? 'fourScore' : normalizeDeviceType(state.devices[0] ?? 'standard');
      const d1 = state.devices[1] === 'fourScore' ? 'fourScore' : normalizeDeviceType(state.devices[1] ?? 'standard');
      if (d0 === 'fourScore' || d1 === 'fourScore') {
        this.devices[0] = 'fourScore';
        this.devices[1] = 'fourScore';
      } else {
        this.devices[0] = d0;
        this.devices[1] = d1;
      }
    } else {
      this.devices[0] = 'standard';
      this.devices[1] = 'standard';
    }
    const controllers = state.controllers;
    if (Array.isArray(controllers)) {
      for (let i = 0; i < this.controllers.length; i++) this.controllers[i] = (controllers[i] ?? 0) & 0xff;
    }
    this.strobe = state.strobe ? 1 : 0;
    if (Array.isArray(state.shiftRegs)) {
      this.shiftRegs[0] = (state.shiftRegs[0] ?? 0) & 0xff;
      this.shiftRegs[1] = (state.shiftRegs[1] ?? 0) & 0xff;
    }
    if (state.fourScorePositions) this.fourScore.loadState(state.fourScorePositions);
    if (Array.isArray(state.zappers)) {
      for (let port = 0; port < 2; port++) {
        if (state.zappers[port]) this.zappers[port].loadState(state.zappers[port]);
      }
    } else {
      for (let port = 0; port < 2; port++) this.zappers[port] = new Zapper();
    }
  }
}
