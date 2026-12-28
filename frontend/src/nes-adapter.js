// @ts-check
// Real NES core adapter: lets the frontend and debugger talk to the shared
// PolyCore NES core (core/ + systems/nes/) through the frontend's v1 core
// interface (see core-interface.md). The small core additions from round 3
// (BRK flags, halt reason, reset counters, framebuffer save state) are listed
// in core-interface.md §7.
//
// Bridge:
//   - ROM loading goes through core/Cartridge.js (RomLoader + RomFormat for
//     iNES/NES 2.0 from systems/nes/InesParser.js via registerNesRomFormat).
//   - Runtime state lives in systems/nes/Nes (CPU, PPU, APU, mapper 0-7, 9-11, 16, 18, 19, 21, 22, 23-26, 28, 30, 33, 48, 64, 66-69, 71, 85, 111, 158, 159, 210, 215, 232; mapper 4 covers NES 2.0 submitters 0-5 including MMC6, T9552 and $A000 bit-3 four-screen).
//   - Input masks, framebuffers, save states and debugger data are translated
//     below.
//
// Adapter notes (the small core additions from round 3 are listed in
// core-interface.md §7):
//   - runFrame(inputMask): Nes.runFrame() takes no input mask and has no
//     breakpoint hook. The adapter maps the frontend bitmask to the NES
//     controller byte (setController) and drives Nes.step() itself so CPU
//     breakpoints, BRK and JAM stops can interrupt a frame.
//   - Halt/BRK: BRK (0x00) is a real 6502 interrupt and the CPU keeps running.
//     The step that executes BRK is reported once (runFrame -> stopped:'brk'
//     with the BRK address in `brk`, stepInstruction -> brk:true) and the next
//     call continues at the IRQ/BRK vector. Illegal JAM/KIL opcodes (0x02,
//     0x12, ...) really freeze the CPU: isHalted() is true, runFrame returns
//     stopped:'halt' with 0 cycles until reset().
//   - Controller: NES has A/B/Select/Start/Up/Down/Left/Right only; the
//     frontend's X/Y/L/R bits are ignored on this core. Ports can be switched
//     to standard/none/fourScore/zapper via setInputDevice(s); setZapper /
//     setLightgun / applyOptions({lightgun}) configure the NES Zapper with its
//     analog afterglow (persistence in scanlines, default 26) and keep that
//     configuration across reset/loadROM. getZapper()/getZapperState() expose
//     the live sensor state and save-states carry it.
//   - Memory viewer: $0000-$1FFF (RAM mirrors) and $4020-$FFFF (cartridge:
//     PRG-ROM, PRG-RAM) are read without side effects. $2000-$401F (PPU,
//     APU and IO registers) are read through the CPU bus, so reading them can
//     have the same side effects as the CPU ($2002 clears VBlank, $2007
//     advances the VRAM address, $4016 clocks the controller). Only relevant
//     when the memory viewer is pointed into that range.
//   - Graphics views (getGraphicsSnapshot): side-effect-free copies straight
//     from the PPU: 2 KB nametable RAM (vram[0..2047]), both 4 KB pattern
//     banks via ppu.ppuBusRead ($0000-$1FFF, CHR ROM or CHR RAM), OAM (256
//     bytes), the 32 palette bytes with mirrored entries folded, the RGB
//     master palette and PPU control bits. No core read helper was needed;
//     ppuBusRead and the PPU arrays are already public and read-only here.
//     Still missing: four-screen nametables 2/3 ($2800-$2FFF), a tilemap
//     rendering of the nametables, and hex views for pattern/palette space.
//   - Save states: Nes.serializeState()/deserializeState() store CPU, PPU
//     (including position: scanline, dot, frame, oddFrame, v/t/x/w), APU,
//     mapper, cartridge RAM, work RAM and the rendered PPU framebuffer
//     (base64 inside the ppu state). loadState() syncs the adapter buffer
//     immediately, so the picture is right before the next frame/step. Older
//     states without a framebuffer still load and keep the current pixels.
//   - Reset: Cpu6502.reset() zeroes cycles, instructions and halt state, so
//     ticks restart at 0 instead of growing across resets.
//   - Disassembler: uses the OPCODES table (151 official + 105 unofficial
//     opcodes) from systems/nes/Cpu6502.js; JAM/KIL decode as 'JAM' and the
//     other unofficial opcodes use their real names and lengths.
//   - Mappers: the core implements 0-7, 9, 10, 11, 16, 18, 19, 21, 22, 23, 24,
//     25, 26, 28, 30, 33, 48, 64, 66, 67, 68, 69, 71, 85, 111, 158, 159, 210,
//     215 and 232 (NROM, MMC1, UxROM, CNROM, MMC3/MMC6 with NES 2.0 submitters
//     0-5 and $A000 bit-3 four-screen, MMC5, MMC3 clone, AxROM, MMC2, MMC4,
//     Color Dreams, Bandai FCG, Jaleco SS88006, Namco 163, Konami VRC2/VRC4,
//     VRC6, Action 53, UNROM 512, Taito TC0190/TC0690, Tengen RAMBO-1, GxROM,
//     Sunsoft-3/4, Sunsoft FME-7 + 5B audio, Camerica, VRC7 FM, Cheapocabra,
//     Namco 175/340 (mapper 210 sub 1/2, no bus conflicts per NESdev), Sugar
//     Softec UNL-8237 (mapper 215) and Codemasters Quattro) and the adapter
//     passes them through;
//     VRC6, Namco 163, Sunsoft 5B and VRC7 expansion audio is mixed by the
//     APU. Other mappers fail with the core's "NES mapper N is not supported
//     yet (supported mappers: ...)" error.
//   - ROM info: frontend/src/rom-info.js exports inspectNesRom(bytes),
//     formatNesRomInfo(info) and nesMapperName(id, submapper) for the status
//     bar line (#rom-info): mapper ID/name, supported flag, PRG/CHR sizes and
//     a warning for unknown NES 2.0 submappers, also on unsupported ROMs.
//   - Rewind: the core's RewindBuffer is enabled (default 5 s, configurable via
//     `rewind` / `rewindSeconds` / `rewindFrames`). runFrame() captures one
//     snapshot at each completed frame, getRewindInfo() exposes capacity,
//     usage, seconds and fixedFrames (plus fps), rewindFrames(n) steps back
//     and syncs the framebuffer, and setRewindOptions() reconfigures the
//     buffer live.
//   - PPU colour control: setPpuMask(value) writes PPUMASK ($2001) through the
//     core's register path, so the debugger's emphasis/grayscale switches show
//     exactly what the core renders. getGraphicsSnapshot() also reports the
//     cartridge region (ntsc/pal/dendy) for the PAL red/green swap.

import { RomLoader, toUint8Array } from '../../core/Cartridge.js';
import { Nes, registerNesRomFormat, OPCODES, FLAG, NES_PALETTE_RGB, InputRecording, hashNesState, mapperSupportInfo, mapperSupportTable } from '../../systems/nes/index.js';
import { INPUT_BITS } from './input.js';
import { fnv1a32, hashHex } from './bytes.js';
import { estimateRewindBytes } from './perf.js';

export const NES_ADAPTER_MEMORY_SIZE = 0x10000;
export const APU_HISTORY_FRAMES = 60;
const APU_CHANNELS = ['pulse1', 'pulse2', 'triangle', 'noise', 'dmc', 'pcm', 'mix'];
const SCREEN_WIDTH = 256;
const SCREEN_HEIGHT = 240;

// Round 45: mapper support answers straight from systems/nes/Mapper.js
// (mapperSupportInfo / mapperSupportTable): implemented, documented fallback
// or unsupported with the core's reason. The 0-255 table is cached once.
const NES_MAPPER_SUPPORT_TABLE = Object.freeze(mapperSupportTable().map((entry) => Object.freeze({ ...entry })));
const NES_MAPPER_SUPPORT_COUNTS = Object.freeze(NES_MAPPER_SUPPORT_TABLE.reduce((counts, entry) => {
  if (entry && entry.kind === 'implemented') counts.implemented += 1;
  else if (entry && entry.kind === 'fallback') counts.fallback += 1;
  else counts.unsupported += 1;
  return counts;
}, { total: NES_MAPPER_SUPPORT_TABLE.length, implemented: 0, fallback: 0, unsupported: 0 }));

function nesMapperSupport(id) {
  if (!Number.isInteger(id) || id < 0 || id > 0xfff) return null;
  if (id < NES_MAPPER_SUPPORT_TABLE.length) return NES_MAPPER_SUPPORT_TABLE[id];
  return mapperSupportInfo(id);
}

// Cached mapperSupportInfo answers for the chosen-ID lookup in the debugger
// (0-255 from mapperSupportTable, 256-4095 via mapperSupportInfo).
let mapperSupportLookup = null;
function nesMapperSupportLookupTable() {
  if (!mapperSupportLookup) {
    mapperSupportLookup = Object.freeze(Array.from({ length: 0x1000 }, (_, id) => (
      id < NES_MAPPER_SUPPORT_TABLE.length
        ? NES_MAPPER_SUPPORT_TABLE[id]
        : Object.freeze({ ...mapperSupportInfo(id) })
    )));
  }
  return mapperSupportLookup;
}

function emptyApuLevels() {
  return { pulse1: 0, pulse2: 0, triangle: 0, noise: 0, dmc: 0, pcm: 0, mix: 0 };
}

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

// Round 47: PPU debug fields that come straight from the core (no guesses).
// The sprite-0 hit flag is $2002 bit 6; the core does not record the hit
// scanline/dot, so those fields stay null unless a core provides them.
function nesPpuDebugFields(ppu) {
  const hitLine = Number.isFinite(ppu.sprite0HitLine)
    ? ppu.sprite0HitLine
    : (Number.isFinite(ppu.sprite0Line) ? ppu.sprite0Line : null);
  const hitDot = Number.isFinite(ppu.sprite0HitDot)
    ? ppu.sprite0HitDot
    : (Number.isFinite(ppu.sprite0Dot) ? ppu.sprite0Dot : null);
  return {
    sprite0Hit: (ppu.status & 0x40) !== 0,
    sprite0HitLine: hitLine,
    sprite0HitDot: hitDot,
    left8Background: (ppu.mask & 0x02) !== 0,
    left8Sprites: (ppu.mask & 0x04) !== 0,
  };
}

const romLoader = new RomLoader();
registerNesRomFormat(romLoader);

/** Normalise a rewind option object ({ seconds, capacity, frames }); null/undefined/false pass through. */
function normalizeRewindConfig(value) {
  if (value === false || value === null || value === undefined) return value;
  if (value === true) return {};
  if (typeof value !== 'object') return undefined;
  const out = {};
  if (Number.isFinite(Number(value.seconds))) out.seconds = Math.max(0, Number(value.seconds));
  if (Number.isFinite(Number(value.capacity))) out.capacity = Math.floor(Number(value.capacity));
  if (Number.isFinite(Number(value.frames))) out.frames = Math.floor(Number(value.frames));
  return out;
}

/**
 * @param {{ rewind?: any, rewindSeconds?: number, rewindFrames?: number }} [options]
 */
function rewindConfigFromOptions({ rewind, rewindSeconds, rewindFrames } = {}) {
  if (rewind === false) return false;
  if (rewind && typeof rewind === 'object') return normalizeRewindConfig(rewind);
  if (rewind === true) return {};
  if (Number.isFinite(Number(rewindFrames))) return { frames: Math.floor(Number(rewindFrames)) };
  if (Number.isFinite(Number(rewindSeconds))) {
    const seconds = Number(rewindSeconds);
    return seconds === 0 ? false : { seconds };
  }
  return undefined;
}

// Frontend input bit -> NES controller byte (A, B, Select, Start, Up, Down, Left, Right).
const NES_BUTTON_BITS = [
  [INPUT_BITS.A, 0x01],
  [INPUT_BITS.B, 0x02],
  [INPUT_BITS.SELECT, 0x04],
  [INPUT_BITS.START, 0x08],
  [INPUT_BITS.UP, 0x10],
  [INPUT_BITS.DOWN, 0x20],
  [INPUT_BITS.LEFT, 0x40],
  [INPUT_BITS.RIGHT, 0x80],
];

/** Convert the frontend's 12-bit button mask to an NES controller byte. */
export function toNesButtons(mask) {
  let byte = 0;
  for (const [bit, nesBit] of NES_BUTTON_BITS) {
    if (mask & bit) byte |= nesBit;
  }
  return byte & 0xff;
}

const MODE_LENGTHS = {
  imp: 1,
  acc: 1,
  imm: 2,
  zp: 2,
  zpx: 2,
  zpy: 2,
  rel: 2,
  indx: 2,
  indy: 2,
  abs: 3,
  absx: 3,
  absy: 3,
  ind: 3,
};

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

/**
 * Disassemble one 6502 instruction at `address`. Reads opcode bytes through
 * `readByte(address)`. Returns a DisasmLine ({ address, bytes, length, text }).
 */
export function disassemble6502(readByte, address) {
  const addr = address & 0xffff;
  const opcode = readByte(addr) & 0xff;
  const op = OPCODES[opcode];
  const length = MODE_LENGTHS[op.mode] ?? 1;
  const b1 = length > 1 ? readByte((addr + 1) & 0xffff) & 0xff : 0;
  const b2 = length > 2 ? readByte((addr + 2) & 0xffff) & 0xff : 0;
  const word = b1 | (b2 << 8);

  let operand = '';
  switch (op.mode) {
    case 'imp':
      operand = '';
      break;
    case 'acc':
      operand = 'A';
      break;
    case 'imm':
      operand = `#$${hex2(b1)}`;
      break;
    case 'zp':
      operand = `$${hex2(b1)}`;
      break;
    case 'zpx':
      operand = `$${hex2(b1)},X`;
      break;
    case 'zpy':
      operand = `$${hex2(b1)},Y`;
      break;
    case 'abs':
      operand = `$${hex4(word)}`;
      break;
    case 'absx':
      operand = `$${hex4(word)},X`;
      break;
    case 'absy':
      operand = `$${hex4(word)},Y`;
      break;
    case 'indx':
      operand = `($${hex2(b1)},X)`;
      break;
    case 'indy':
      operand = `($${hex2(b1)}),Y`;
      break;
    case 'ind':
      operand = `($${hex4(word)})`;
      break;
    case 'rel': {
      const offset = b1 & 0x80 ? b1 - 0x100 : b1;
      operand = `$${hex4((addr + 2 + offset) & 0xffff)}`;
      break;
    }
    default:
      operand = '';
  }

  const bytes = [opcode];
  if (length > 1) bytes.push(b1);
  if (length > 2) bytes.push(b2);
  return {
    address: addr,
    bytes,
    length,
    text: operand ? `${op.name} ${operand}` : op.name,
  };
}

export class NesAdapter {
  static coreInfo = Object.freeze({
    id: 'nes',
    name: 'NES',
    description: 'Real NES core (6502 CPU, 2C02 PPU, APU, mappers 0-7, 9-11, 16, 18, 19, 21, 22, 23-26, 28, 30, 33, 48, 64, 66-69, 71, 85, 111, 158, 159, 210, 215, 232; MMC6, T9552 and 4-screen subtype) from core/ + systems/nes/.',
    mock: false,
    capabilities: Object.freeze({
      debugger: true,
      saveStates: true,
      audio: true,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
      graphics: true,
      rewind: true,
    }),
  });

  /**
   * @param {{ system: object, rom?: Uint8Array|null, sampleRate?: number, audio?: boolean,
   *   inputDevices?: object|string[], zapper?: object, lightgun?: object|null,
   *   rewind?: any, rewindSeconds?: number, rewindFrames?: number }} options
   */
  constructor({ system, rom = null, sampleRate = 44100, rewind, rewindSeconds, rewindFrames, ...options } = /** @type {any} */ ({})) {
    if (!system || typeof system !== 'object') throw new TypeError('NesAdapter needs a system descriptor');
    this.coreInfo = NesAdapter.coreInfo;
    this.system = system;
    this.sampleRate = sampleRate;
    this.rewindConfig = rewindConfigFromOptions({ rewind, rewindSeconds, rewindFrames });
    this._rewindMemoryCache = new WeakMap();
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.inputDevicesConfig = ['standard', 'standard'];
    this.zapperConfigs = [null, null];
    this._lightgunApplied = false;
    this._lightgunPort = null;
    this.fb = new Uint8ClampedArray(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
    this.nes = null;
    this.apuHistory = [];
    this.apuCurrent = emptyApuLevels();
    this.sprite0History = [];
    this.dmcIrqEdges = { rises: 0, falls: 0, last: null };
    this._dmcIrqPrev = false;
    if (!rom) throw new Error('NES core needs an iNES ROM image (load a .nes file or the demo)');
    this.loadROM(rom);
    if (options.inputDevices !== undefined) this.setInputDevices(options.inputDevices);
    if (options.zapper !== undefined) this.applyOptions({ zapper: options.zapper });
    if (options.lightgun !== undefined) this.applyOptions({ lightgun: options.lightgun });
  }

  // --- ROM / reset -----------------------------------------------------------

  loadROM(rom) {
    const bytes = toUint8Array(rom);
    if (bytes.length === 0) throw new Error('ROM file is empty');
    const cartridge = romLoader.load(bytes);
    const nesOptions = { sampleRate: this.sampleRate };
    if (this.rewindConfig === false) nesOptions.rewind = false;
    else if (this.rewindConfig !== undefined) nesOptions.rewind = { ...this.rewindConfig };
    const nes = new Nes(/** @type {any} */ (cartridge), nesOptions);
    this.cartridge = cartridge;
    this.nes = nes;
    this._applyInputConfig();
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.apuHistory = [];
    this.apuCurrent = emptyApuLevels();
    this.sprite0History = [];
    this._resetDmcIrqEdges();
    this._syncFramebuffer();
  }

  reset() {
    this.nes.reset();
    this._syncConfigFromInput();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.apuHistory = [];
    this.apuCurrent = emptyApuLevels();
    this.sprite0History = [];
    this._resetDmcIrqEdges();
    this._syncFramebuffer();
  }

  /**
   * Cold power-on reset: rebuild cartridge and core from the loaded ROM bytes
   * (VRAM, palette, OAM and mapper RAM return to power-on state, unlike the
   * console reset button). Used before deterministic input replay.
   */
  resetCold() {
    if (!this.romBytes) {
      this.reset();
      return this;
    }
    this.loadROM(this.romBytes);
    return this;
  }

  // --- input devices / Zapper ------------------------------------------------

  /** Store the portable zapper placement/sensor configuration (no charge state). */
  _syncConfigFromInput() {
    this.inputDevicesConfig = this.nes.getInputDevices();
    this.zapperConfigs = [null, null];
    for (let port = 0; port < 2; port++) {
      if (this.inputDevicesConfig[port] !== 'zapper') continue;
      const z = this.nes.input.zappers[port];
      this.zapperConfigs[port] = {
        port,
        x: z.x,
        y: z.y,
        trigger: z.trigger,
        enabled: z.enabled,
        windowDots: z.windowDots,
        radius: z.radius,
        lightThreshold: z.lightThreshold,
        persistence: z.persistence,
      };
    }
  }

  /** Re-apply the adapter's input devices and zapper settings to a fresh core. */
  _applyInputConfig() {
    this.nes.setInputDevices(this.inputDevicesConfig);
    for (let port = 0; port < 2; port++) {
      const cfg = this.zapperConfigs[port];
      if (!cfg) continue;
      this.nes.setZapper(cfg.x, cfg.y, { ...cfg, port });
    }
  }

  /** Select an input device for port 0/1 ('standard', 'none', 'fourScore', 'zapper'). */
  setInputDevice(port, type) {
    this.nes.setInputDevice(port, type);
    this._syncConfigFromInput();
    return this;
  }

  /** Configure both input ports, e.g. { port0: 'standard', port1: 'zapper' } or ['standard', 'zapper']. */
  setInputDevices(devices) {
    this.nes.setInputDevices(devices);
    this._syncConfigFromInput();
    return this;
  }

  setFourScore(enabled = true) {
    this.nes.setFourScore(enabled);
    this._syncConfigFromInput();
    return this;
  }

  getInputDevices() {
    return this.nes.getInputDevices();
  }

  getInputState() {
    return this.nes.getInputState();
  }

  /**
   * Configure the NES Zapper/Lightgun (default port 1, the NES Zapper port).
   * Accepts `(x, y, options)` or a single options object; analog afterglow is
   * controlled by `persistence` (aliases whiteLines/decayLines/afterglow,
   * default 26 scanlines, 0 = direct beam window only).
   */
  setZapper(x = 0, y = 0, options = {}) {
    let opts = options;
    let px = x;
    let py = y;
    if (px !== null && typeof px === 'object') {
      opts = px;
      px = opts.x ?? 0;
      py = opts.y ?? 0;
    } else if (typeof opts === 'boolean') {
      opts = { trigger: opts };
    } else if (opts === null || typeof opts !== 'object') {
      opts = {};
    }
    let port = opts.port;
    if (port === undefined) port = opts.player === 2 ? 0 : 1;
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    this.nes.setZapper(Number.isFinite(Number(px)) ? Math.trunc(Number(px)) : 0,
      Number.isFinite(Number(py)) ? Math.trunc(Number(py)) : 0, { ...opts, port });
    this._syncConfigFromInput();
    return this;
  }

  /** Alias matching the SMS/GG lightgun naming; player 1 maps to Zapper port 1. */
  setLightgun(x = 0, y = 0, options = {}) {
    if (typeof options === 'number') return this.setZapper(x, y, { player: options });
    return this.setZapper(x, y, options);
  }

  setZapperTrigger(pressed, port = null) {
    this.nes.setZapperTrigger(pressed, port);
    this._syncConfigFromInput();
    return this;
  }

  /** Restore standard controllers on one port (or all Zapper ports when port = null). */
  clearZapper(port = null) {
    if (port === null) {
      const devices = this.nes.getInputDevices();
      for (let p = 0; p < 2; p++) {
        if (devices[p] === 'zapper') this.nes.setInputDevice(p, 'standard');
      }
    } else {
      if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
      if (this.nes.getInputDevice(port) === 'zapper') this.nes.setInputDevice(port, 'standard');
    }
    this._syncConfigFromInput();
    return this;
  }

  _resolveZapperPort(port) {
    if (port === null || port === undefined) {
      const devices = this.nes.getInputDevices();
      if (devices[1] === 'zapper') return 1;
      if (devices[0] === 'zapper') return 0;
      return 1;
    }
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    return port;
  }

  /** Live Zapper object for direct afterglow inspection (voltage, lastPpuTime, ...). */
  getZapper(port = null) {
    return this.nes.input.zappers[this._resolveZapperPort(port)];
  }

  /** Side-effect-free Zapper state including analog afterglow and current light bit. */
  getZapperState(port = null) {
    const p = this._resolveZapperPort(port);
    const z = this.nes.input.zappers[p];
    const device = this.nes.getInputDevice(p);
    const bits = z.peek(this.nes.ppu);
    return {
      port: p,
      active: device === 'zapper',
      device,
      ...z.saveState(),
      afterglow: z.persistence,
      decayTauLines: z.decayTauLines,
      light: (bits & 0x08) === 0,
      bits,
    };
  }

  /** Apply live console options; forwards lightgun/zapper settings to the NES input layer. */
  /** @param {any} options */
  applyOptions(options = {}) {
    if ('inputDevices' in options) this.setInputDevices(options.inputDevices);
    if ('zapper' in options) {
      const z = options.zapper;
      if (z && typeof z === 'object' && z.enabled !== false) this.setZapper(z);
      else this.clearZapper(z && typeof z === 'object' && z.port !== undefined ? z.port : null);
    }
    if ('lightgun' in options) {
      const lg = options.lightgun;
      if (lg && lg.enabled !== false) {
        this.setLightgun(lg);
        this._lightgunApplied = true;
        this._lightgunPort = lg.port === 0 || lg.port === 1 ? lg.port : (lg.player === 2 ? 0 : 1);
      } else if (this._lightgunApplied) {
        this.clearZapper(this._lightgunPort);
        this._lightgunApplied = false;
        this._lightgunPort = null;
      }
    }
    return this;
  }

  /** Normalised channel levels (0..1, mix up to ~1.05) from the live APU/MMC5. */
  _readApuLevels() {
    const sys = this.nes;
    if (!sys || !sys.apu) return emptyApuLevels();
    const apu = sys.apu;
    const mapper = sys.mapper;
    const pcmRaw = mapper && mapper.audioLevel !== undefined ? Number(mapper.audioLevel) || 0 : 0;
    let mix = 0;
    try {
      mix = Number(apu.mix()) || 0;
    } catch {
      mix = 0;
    }
    return {
      pulse1: clamp01((apu.pulse1 ? apu.pulse1.output : 0) / 15),
      pulse2: clamp01((apu.pulse2 ? apu.pulse2.output : 0) / 15),
      triangle: clamp01((apu.triangle ? apu.triangle.output : 0) / 15),
      noise: clamp01((apu.noise ? apu.noise.output : 0) / 15),
      dmc: clamp01((apu.dmc ? apu.dmc.output : 0) / 127),
      pcm: clamp01(pcmRaw / 255),
      mix: Math.max(0, Math.min(1.25, mix)),
    };
  }

  _trackApuPeak(peaks) {
    const cur = this._readApuLevels();
    for (const channel of APU_CHANNELS) {
      if (cur[channel] > peaks[channel]) peaks[channel] = cur[channel];
    }
  }

  _pushApuFrame(peaks, frame) {
    /** @type {Record<string, number>} */
    const entry = { frame: frame >>> 0 };
    for (const channel of APU_CHANNELS) entry[channel] = Math.round(peaks[channel] * 10000) / 10000;
    this.apuHistory.push(entry);
    while (this.apuHistory.length > APU_HISTORY_FRAMES) this.apuHistory.shift();
    /** @type {any} */ (this).apuCurrent = {
      pulse1: entry.pulse1, pulse2: entry.pulse2, triangle: entry.triangle,
      noise: entry.noise, dmc: entry.dmc, pcm: entry.pcm, mix: entry.mix,
    };
  }

  // Round 48: the core latches only the first sprite-0 hit position of the
  // current frame (ppu.sprite0HitLine/Dot, cleared at pre-render dot 1). Sample
  // it often enough during runFrame/stepInstruction and keep the last hits.
  _recordSprite0Hit() {
    const sys = this.nes;
    const ppu = sys && sys.ppu;
    if (!ppu) return;
    const line = Number.isFinite(ppu.sprite0HitLine) ? ppu.sprite0HitLine : null;
    if (line === null) return;
    const dot = Number.isFinite(ppu.sprite0HitDot) ? ppu.sprite0HitDot : null;
    const frame = Number.isFinite(ppu.frame) ? ppu.frame : null;
    const last = this.sprite0History[this.sprite0History.length - 1];
    if (last && last.frame === frame && last.line === line && last.dot === dot) return;
    this.sprite0History.push({ frame, line, dot });
    while (this.sprite0History.length > 8) this.sprite0History.shift();
  }

  /**
   * Round 49: R56 DMC IRQ edges. The flag rises on the last fetch of a
   * non-looping sample and falls on $4010 bit 7 = 0 or any $4015 write. Sample
   * the flag after every CPU step so short pulses are counted too.
   */
  _resetDmcIrqEdges() {
    const apu = this.nes && this.nes.apu;
    this._dmcIrqPrev = !!(apu && apu.dmc && apu.dmc.irqFlag);
    this.dmcIrqEdges = { rises: 0, falls: 0, last: null };
  }

  _sampleDmcIrq() {
    const apu = this.nes && this.nes.apu;
    if (!apu || !apu.dmc) return;
    const flag = !!apu.dmc.irqFlag;
    if (flag === this._dmcIrqPrev) return;
    this._dmcIrqPrev = flag;
    const ppu = this.nes.ppu;
    if (flag) this.dmcIrqEdges.rises += 1;
    else this.dmcIrqEdges.falls += 1;
    this.dmcIrqEdges.last = {
      kind: flag ? 'rise' : 'fall',
      frame: ppu && Number.isFinite(ppu.frame) ? ppu.frame : null,
      line: ppu && Number.isFinite(ppu.scanline) ? ppu.scanline : null,
      dot: ppu && Number.isFinite(ppu.dot) ? ppu.dot : null,
    };
  }

  isHalted() {
    return !!this.nes.cpu.halted;
  }

  // --- running ---------------------------------------------------------------

  /** See core-interface.md. Runs Nes.step() in a loop so breakpoints can stop mid-frame. */
  runFrame(inputMask = 0) {
    const sys = this.nes;
    const cpu = sys.cpu;
    const mask = inputMask & 0xfff;
    this.inputMask = mask;
    sys.setController(0, toNesButtons(mask));
    const frameInput = this._beginInputFrame();

    if (this.isHalted()) {
      // Halted cores keep producing frames without CPU cycles or audio.
      sys.frameCount += 1;
      if (typeof sys.captureRewindState === 'function') sys.captureRewindState();
      this._finishInputFrame(frameInput);
      this._syncFramebuffer();
      return {
        stopped: cpu.haltReason === 'brk' ? 'brk' : 'halt',
        breakpoint: null,
        brk: null,
        cycles: 0,
        instructions: 0,
        frames: sys.frameCount,
        ticks: cpu.cycles,
      };
    }

    const startFrame = sys.ppu.frame;
    let cycles = 0;
    let instructions = 0;
    let stopped = 'frame';
    let breakpoint = null;
    let brk = null;
    let guard = 0;
    const apuPeaks = emptyApuLevels();
    this._trackApuPeak(apuPeaks);

    while (sys.ppu.frame === startFrame) {
      const pc = cpu.pc & 0xffff;
      if (this.breakpoints.has(pc) && pc !== this.ignoreBreakpoint) {
        stopped = 'breakpoint';
        breakpoint = pc;
        this.ignoreBreakpoint = pc;
        break;
      }
      this.ignoreBreakpoint = -1;
      cycles += sys.step();
      instructions += 1;
      this._sampleDmcIrq();
      if ((instructions & 7) === 0) {
        this._trackApuPeak(apuPeaks);
        this._recordSprite0Hit();
      }
      if (cpu.halted) {
        stopped = 'halt';
        break;
      }
      if (cpu.brkHit) {
        // BRK is an ordinary interrupt on the NES: report it once and keep running.
        stopped = 'brk';
        brk = cpu.brkAddress & 0xffff;
        break;
      }
      if (++guard > 5_000_000) throw new Error('NES frame did not complete');
    }
    if (stopped === 'frame' || stopped === 'halt') {
      sys.frameCount += 1;
      if (typeof sys.captureRewindState === 'function') sys.captureRewindState();
      this._finishInputFrame(frameInput);
    }
    if (stopped !== 'breakpoint') {
      this._trackApuPeak(apuPeaks);
      this._pushApuFrame(apuPeaks, sys.frameCount);
    }

    this._syncFramebuffer();
    return { stopped, breakpoint, brk, cycles, instructions, frames: sys.frameCount, ticks: cpu.cycles };
  }

  stepInstruction() {
    const sys = this.nes;
    const cpu = sys.cpu;
    const read = (address) => this._readByte(address);
    if (cpu.halted) {
      const line = disassemble6502(read, cpu.pc & 0xffff);
      return {
        executed: false,
        halted: true,
        brk: cpu.haltReason === 'brk',
        brkAddress: null,
        pc: cpu.pc & 0xffff,
        cycles: 0,
        ticks: cpu.cycles,
        text: line.text,
      };
    }
    const cycles = sys.step();
    sys.apu.drainSamples(); // discard samples produced while paused/stepping
    this._sampleDmcIrq();
    this._recordSprite0Hit();
    this.ignoreBreakpoint = -1;
    this._syncFramebuffer();
    const line = disassemble6502(read, cpu.pc & 0xffff);
    return {
      executed: true,
      halted: !!cpu.halted,
      brk: !!cpu.brkHit,
      brkAddress: cpu.brkHit ? cpu.brkAddress & 0xffff : null,
      pc: cpu.pc & 0xffff,
      cycles,
      ticks: cpu.cycles,
      text: line.text,
    };
  }

  get fps() {
    return this.nes.fps;
  }

  // --- rewind ----------------------------------------------------------------

  /** Core rewind info (capacity, frames, seconds, fixedFrames) plus fps. */
  getRewindInfo() {
    const sys = this.nes;
    const fps = sys ? sys.fps : 60;
    if (!sys || typeof sys.getRewindInfo !== 'function') {
      return { enabled: false, capacity: 0, frames: 0, canRewind: false, seconds: 0, fixedFrames: null, fps };
    }
    return { ...sys.getRewindInfo(), fps };
  }

  /**
   * Estimated JS-heap bytes of the snapshots currently held by the rewind
   * ring buffer (numbers, strings, arrays and typed-array buffers). Per-entry
   * sizes are cached, so only new frames are measured; new work is capped at
   * about 8 ms per call and fills up over the next calls.
   */
  getRewindMemoryBytes() {
    const entries = this.nes && this.nes.rewind && Array.isArray(this.nes.rewind.entries)
      ? this.nes.rewind.entries
      : null;
    if (!entries || entries.length === 0) return 0;
    return estimateRewindBytes(entries, this._rewindMemoryCache, { budgetMs: 8 });
  }

  /** Step back up to `frames` captured frames; returns the frames rewound. */
  rewindFrames(frames = 1) {
    const sys = this.nes;
    if (!sys || typeof sys.rewindFrames !== 'function') return 0;
    const moved = sys.rewindFrames(frames);
    if (moved > 0) {
      this.inputMask = 0;
      this.apuHistory = [];
      this.apuCurrent = emptyApuLevels();
      try {
        sys.apu.drainSamples(); // drop audio from the abandoned future
      } catch {
        // ignore audio flush errors
      }
      this._syncFramebuffer();
    }
    return moved;
  }

  /**
   * Reconfigure the rewind ring buffer live. Accepts { seconds, capacity,
   * frames } or false to turn rewind off. Returns true when the config changed.
   */
  setRewindOptions(value) {
    if (!this.nes) return false;
    const next = value === false ? false : normalizeRewindConfig(value);
    if (next === undefined) return false;
    if (JSON.stringify(next) === JSON.stringify(this.rewindConfig)) return false;
    this.rewindConfig = next;
    if (next === false) this.nes.disableRewind();
    else this.nes.enableRewind({ ...next });
    this.inputMask = 0;
    this._syncFramebuffer();
    return true;
  }

  // --- input recording / replay ----------------------------------------------

  /** True while the core is collecting input frames. */
  isInputRecording() {
    return !!(this.nes && typeof this.nes.isInputRecording === 'function' && this.nes.isInputRecording());
  }

  getInputRecording() {
    return this.nes ? this.nes.getInputRecording() : null;
  }

  startInputRecording(options = {}) {
    return this.nes.startInputRecording(options);
  }

  stopInputRecording() {
    return this.nes.stopInputRecording();
  }

  /** Accept an InputRecording instance or JSON-decoded object; throws the core's clear errors. */
  parseInputRecording(data) {
    return InputRecording.from(data);
  }

  /** Plain JSON-safe object (records version, system, region, fps, devices, frames). */
  serializeRecording(recording) {
    const source = recording instanceof InputRecording ? recording : InputRecording.from(recording);
    return source.toJSON();
  }

  replayInputRecording(recording, options = {}) {
    return this.nes.replayInputRecording(recording, options);
  }

  getInputReplayInfo() {
    if (!this.nes || typeof this.nes.getInputReplayInfo !== 'function') {
      return {
        active: false,
        completed: false,
        ok: true,
        replayStartFrame: null,
        replayEndFrame: null,
        totalFrames: 0,
        replayedFrames: 0,
        mismatches: [],
        mismatchCount: 0,
        firstMismatch: null,
        verify: true,
        strict: false,
        currentFrame: null,
      };
    }
    return this.nes.getInputReplayInfo();
  }

  stopInputReplay() {
    return this.nes.stopInputReplay();
  }

  /**
   * The adapter drives Nes.step() itself (breakpoints, BRK), so it mirrors the
   * recording/replay hooks around its frame loop: capture the controller masks
   * and end-of-frame state hash, apply recorded masks, and compare checksums.
   * The core's InputRecording/hashNesState and inputReplay state are reused.
   */
  _beginInputFrame() {
    const sys = this.nes;
    const inputFrame = sys.frameCount;
    let recordedButtons = null;
    if (sys.inputRecording) {
      recordedButtons = [
        sys.controllers[0] & 0xff,
        sys.controllers[1] & 0xff,
        sys.controllers[2] & 0xff,
        sys.controllers[3] & 0xff,
      ];
    }
    let replayEntry = null;
    const replay = sys.inputReplay;
    if (replay && replay.active) {
      replayEntry = replay.byFrame.get(inputFrame) ?? null;
      if (replayEntry) {
        for (let port = 0; port < 4; port++) {
          sys.controllers[port] = replayEntry.buttons[port] ?? 0;
        }
        replay.currentFrame = inputFrame;
      } else {
        // During a replay the recording is authoritative: no live input
        // leaks in before the first recorded frame or between entries.
        for (let port = 0; port < 4; port++) sys.controllers[port] = 0;
        if (inputFrame > replay.endFrame) {
          replay.active = false;
          replay.completed = true;
        }
      }
    }
    return { inputFrame, recordedButtons, replayEntry, replay };
  }

  _finishInputFrame(frame) {
    const sys = this.nes;
    if (!frame) return;
    const { inputFrame, recordedButtons, replayEntry, replay } = frame;
    if (recordedButtons) {
      const recording = sys.inputRecording;
      if (recording) {
        const checksum = hashNesState(sys.serializeState({ forRewind: true }));
        recording.addFrame(inputFrame, recordedButtons, checksum);
      }
    } else if (replayEntry && replay) {
      const actual = hashNesState(sys.serializeState({ forRewind: true }));
      replay.replayedFrames += 1;
      if (replay.verify && replayEntry.checksum !== null && replayEntry.checksum !== actual) {
        const mismatch = { frame: inputFrame, expected: replayEntry.checksum, actual };
        replay.mismatches.push(mismatch);
        if (replay.strict) {
          replay.active = false;
          replay.completed = true;
          throw new Error(
            `Input replay checksum mismatch at frame ${inputFrame}: expected ${mismatch.expected}, got ${mismatch.actual}`,
          );
        }
      }
      if (inputFrame >= replay.endFrame) {
        replay.active = false;
        replay.completed = true;
      }
    }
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

  /** Write PPUMASK ($2001) through the core's register path (debugger switches). */
  setPpuMask(value) {
    if (!this.nes || !this.nes.ppu || typeof this.nes.ppu.writeReg !== 'function') return false;
    this.nes.ppu.writeReg(1, Number(value) & 0xff);
    return true;
  }

  _syncFramebuffer() {
    if (this.nes) this.fb.set(this.nes.ppu.framebuffer);
  }

  getFramebuffer() {
    // The PPU framebuffer is a Uint8Array; ImageData needs Uint8ClampedArray.
    this._syncFramebuffer();
    return this.fb;
  }

  getScreenSize() {
    return { width: this.nes.width, height: this.nes.height };
  }

  drainAudio() {
    return this.nes.apu.drainSamples();
  }

  getAudioSampleRate() {
    return this.nes.apu.sampleRate;
  }

  // --- save states -----------------------------------------------------------

  saveState() {
    return this.nes.serializeState();
  }

  loadState(state) {
    if (!state || typeof state !== 'object' || state.system !== 'nes') {
      throw new Error('Not an NES save state');
    }
    if (!state.cpu || !state.ppu || !state.apu || !state.mapper || !state.cartridge) {
      throw new Error('NES save state is incomplete');
    }
    this.nes.deserializeState(state);
    this._syncConfigFromInput();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.apuHistory = [];
    this.apuCurrent = emptyApuLevels();
    this.sprite0History = [];
    this._resetDmcIrqEdges();
    // The PPU state includes the rendered framebuffer and the PPU position,
    // so the canvas has the restored picture before the next frame/step.
    this._syncFramebuffer();
  }

  // --- debugger --------------------------------------------------------------

  getMemorySize() {
    return NES_ADAPTER_MEMORY_SIZE;
  }

  /** Side-effect-free CPU read for the whole 64 KiB map (RAM, PPU/APU/IO, cartridge). */
  _readByte(address) {
    return this.nes.peekRead(address & 0xffff) & 0xff;
  }

  /** Copy of a CPU memory range (clamped to the 64 KiB address space). */
  readMemory(address, length) {
    const start = Math.max(0, Math.min(0xffff, address | 0));
    const len = Math.max(0, Math.min(NES_ADAPTER_MEMORY_SIZE - start, length | 0));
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
      const line = disassemble6502(read, pc);
      out.push(line);
      pc = (pc + line.length) & 0xffff;
    }
    return out;
  }

  /** Disassembly window around PC; scans back up to 24 bytes, never below address 0. */
  disassembleAround(pc, before = 3, after = 9) {
    const target = pc & 0xffff;
    const wantBefore = Math.max(0, Math.min(8, before | 0));
    const wantAfter = Math.max(0, Math.min(32, after | 0));
    let start = target;
    let beforeCount = 0;
    let best = 0;
    for (let delta = Math.min(24, target); delta >= 1; delta--) {
      const candidateStart = target - delta;
      let addr = candidateStart;
      let count = 0;
      let landed = false;
      for (let guard = 0; guard <= wantBefore; guard++) {
        const line = disassemble6502((value) => this._readByte(value), addr);
        addr += line.length;
        count += 1;
        if (addr === target) {
          landed = true;
          break;
        }
        if (addr > target) break;
      }
      if (landed && count <= wantBefore && count > best) {
        best = count;
        start = candidateStart;
        beforeCount = count;
      }
    }
    return this.disassemble(start, beforeCount + 1 + wantAfter);
  }

  getDebugSnapshot() {
    const sys = this.nes;
    const cpu = sys.cpu;
    const ppu = sys.ppu;
    const p = cpu.p;
    return {
      core: 'nes',
      coreName: 'NES 6502',
      arch: '6502',
      system: this.system ? this.system.id : 'nes',
      registers: { A: cpu.a, X: cpu.x, Y: cpu.y, P: cpu.p, SP: cpu.sp, PC: cpu.pc & 0xffff },
      flags: {
        n: (p & FLAG.N) !== 0,
        v: (p & FLAG.V) !== 0,
        d: (p & FLAG.D) !== 0,
        i: (p & FLAG.I) !== 0,
        z: (p & FLAG.Z) !== 0,
        c: (p & FLAG.C) !== 0,
      },
      frames: sys.frameCount,
      // Round 31: cpu.cycles stays the zero-based tick counter; cycleBase and
      // absoluteCycles are copied only when the core provides them so an old
      // or partial CPU shows "not available" instead of an invented value.
      ticks: cpu.cycles,
      ...(Number.isFinite(cpu.cycleBase) ? { cycleBase: cpu.cycleBase } : {}),
      ...(Number.isFinite(cpu.absoluteCycles) ? { absoluteCycles: cpu.absoluteCycles } : {}),
      instructions: cpu.instructions,
      halted: this.isHalted(),
      haltReason: this.isHalted() ? (cpu.haltReason === 'brk' ? 'brk' : 'halt') : null,
      inputMask: this.inputMask,
      inputDevices: this.nes.getInputDevices(),
      zappers: [this.getZapperState(0), this.getZapperState(1)],
      romSize: this.romBytes.length,
      romHash: this.romHash,
      memorySize: NES_ADAPTER_MEMORY_SIZE,
      mapper: {
        id: sys.cartridge.mapperId,
        name: sys.mapper.name,
        irqRevision: typeof sys.mapper.irqRevision === 'string' ? sys.mapper.irqRevision : null,
      },
      ...(typeof cpu.irqPollDelayed === 'boolean' ? { irqPollDelayed: cpu.irqPollDelayed } : {}),
      region: sys.region,
      ppu: {
        scanline: ppu.scanline,
        dot: ppu.dot,
          frame: ppu.frame,
        ctrl: ppu.ctrl,
        mask: ppu.mask,
        status: ppu.status,
        v: ppu.v,
        t: ppu.t,
        x: ppu.x,
        w: ppu.w,
        mirroring: ppu.mirroring,
        ...nesPpuDebugFields(ppu),
      },
    };
  }

  /**
   * Side-effect-free copies of PPU memory for the debugger graphics views.
   * Reads ppuBusRead()/$0000-$1FFF (CHR), both 2 KB nametable banks (base
   * $2000-$27FF and the four-screen bank $2800-$2FFF), OAM and palette RAM
   * without touching PPU registers or v/t/x/w.
   */
  getGraphicsSnapshot() {
    const sys = this.nes;
    const ppu = sys.ppu;
    const mapper = sys.mapper;
    const cart = this.cartridge;
    const mapperId = cart && Number.isFinite(cart.mapperId) ? cart.mapperId : (mapper && Number.isFinite(mapper.id) ? mapper.id : null);
    const mapperName = mapper && mapper.name ? mapper.name : (mapperId === null ? 'Unknown' : `Mapper ${mapperId}`);
    const nametables = new Uint8Array(2048);
    for (let i = 0; i < nametables.length; i++) nametables[i] = ppu.vram[i];
    const nametables2 = new Uint8Array(2048);
    for (let i = 0; i < nametables2.length; i++) nametables2[i] = ppu.vram[0x800 + i];
    const pattern = new Uint8Array(0x2000);
    for (let i = 0; i < pattern.length; i++) pattern[i] = ppu.ppuBusRead(i) & 0xff;
    const palette = new Uint8Array(32);
    for (let i = 0; i < palette.length; i++) palette[i] = ppu.palette[ppu.paletteIndex(0x3f00 + i)] & 0x3f;
    return {
      mirroring: ppu.mirroring,
      region: sys.region,
      chrRam: !!/** @type {any} */ (this.cartridge).hasChrRam,
      nametables,
      nametables2,
      pattern,
      oam: ppu.oam.slice(),
      palette,
      paletteRgb: NES_PALETTE_RGB.slice(),
      ctrl: ppu.ctrl,
      mask: ppu.mask,
      status: ppu.status,
      ...nesPpuDebugFields(ppu),
      timing: this._nesTimingSnapshot(),
      backgroundTable: (ppu.ctrl & 0x10) ? 0x1000 : 0x0000,
      spriteTable: (ppu.ctrl & 0x08) ? 0x1000 : 0x0000,
      spriteHeight: (ppu.ctrl & 0x20) ? 16 : 8,
      // Rendered viewport scroll from the loopy registers t/x (the PPU
      // copies t into v during rendering; x holds the fine X scroll).
      scrollX: ((ppu.t & 0x1f) << 3) | (ppu.x & 7),
      scrollY: (((ppu.t >> 5) & 0x1f) << 3) | ((ppu.t >> 12) & 7),
      scrollNtX: (ppu.t >> 10) & 1,
      scrollNtY: (ppu.t >> 11) & 1,
      mapper: {
        id: mapperId,
        name: mapperName,
        irqRevision: typeof mapper.irqRevision === 'string' ? mapper.irqRevision : null,
        support: nesMapperSupport(mapperId),
        supportTable: NES_MAPPER_SUPPORT_TABLE,
        supportLookup: nesMapperSupportLookupTable(),
        supportCounts: NES_MAPPER_SUPPORT_COUNTS,
      },
      cartridge: cart ? {
        format: /** @type {any} */ (cart).format || 'iNES',
        submapper: /** @type {any} */ (cart).submapper ?? 0,
        mapperId,
        mapperName,
        prgRomSize: cart.prgRom ? cart.prgRom.length : 0,
        chrRomSize: cart.chrRom ? cart.chrRom.length : 0,
        prgRamSize: /** @type {any} */ (cart).prgRamSize ?? (/** @type {any} */ (cart).prgRam ? /** @type {any} */ (cart).prgRam.length : 0),
        chrRamSize: /** @type {any} */ (cart).chrRamSize ?? 0,
        hasChrRam: !!/** @type {any} */ (cart).hasChrRam,
        battery: !!cart.battery,
        fourScreen: !!(cart.header && cart.header.fourScreen),
      } : null,
      mmc5: this._mmc5Snapshot(),
      apuMixer: this._apuMixerSnapshot(),
    };
  }

  /**
   * Side-effect-free MMC5 view: ExRAM, PRG/CHR bank registers, ExRAM
   * arbitration, split, IRQ, multiplier, PCM and MMC5A pins/timer. Only
   * values the core actually provides are copied; missing fields stay
   * undefined so the debugger can show "not available" instead of invented
   * zeros.
   */
  _mmc5Snapshot() {
    const sys = this.nes;
    const mapper = sys && sys.mapper;
    if (!mapper || !mapper.exram || !mapper.prgRegs) return null;
    const ppu = sys.ppu;
    const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
    const isBoolean = (value) => typeof value === 'boolean';
    const num = (value) => (isNumber(value) ? value : undefined);
    const bool = (value) => (isBoolean(value) ? value : undefined);
    const put = (target, key, value) => {
      if (value !== undefined) target[key] = value;
    };
    const arrayLike = (value) => Array.isArray(value) || ArrayBuffer.isView(value);
    const out = {};
    put(out, 'variant', typeof mapper.variant === 'string' && mapper.variant ? mapper.variant : undefined);
    put(out, 'isMmc5a', bool(mapper.isMmc5a));
    put(out, 'prgMode', num(mapper.prgMode));
    put(out, 'chrMode', num(mapper.chrMode));
    put(out, 'exramMode', num(mapper.exramMode));
    out.exram = mapper.exram.slice();
    out.prgRegs = Array.from(mapper.prgRegs);
    // Round 28/34: ExRAM same-dot arbitration model; only copy provided fields.
    if (mapper.exramArbitration && typeof mapper.exramArbitration === 'object' && !Array.isArray(mapper.exramArbitration)) {
      const arbitration = {};
      put(arbitration, 'cpuWins', num(mapper.exramArbitration.cpuWins));
      put(arbitration, 'ppuWins', num(mapper.exramArbitration.ppuWins));
      if (Object.keys(arbitration).length) out.exramArbitration = arbitration;
    }
    if (Array.isArray(mapper.exramPendingWrites)) {
      out.exramPendingWrites = mapper.exramPendingWrites.map((write) => {
        const item = {};
        if (write && typeof write === 'object') {
          put(item, 'dot', num(write.dot));
          put(item, 'address', num(write.address));
          put(item, 'value', num(write.value));
          put(item, 'previous', num(write.previous));
          put(item, 'mode', num(write.mode));
        }
        return item;
      });
    }
    if (Object.prototype.hasOwnProperty.call(mapper, 'exramLastConflict')) {
      const raw = mapper.exramLastConflict;
      if (raw === null) out.exramLastConflict = null;
      else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const conflict = {};
        put(conflict, 'dot', num(raw.dot));
        put(conflict, 'address', num(raw.address));
        put(conflict, 'mode', num(raw.mode));
        if (typeof raw.winner === 'string' && raw.winner) conflict.winner = raw.winner;
        out.exramLastConflict = conflict;
      }
    }
    put(out, 'ramProtect1', num(mapper.ramProtect1));
    put(out, 'ramProtect2', num(mapper.ramProtect2));
    put(out, 'wramBase', num(mapper.wramBase));
    put(out, 'prgBanks', num(mapper.prgBanks));
    put(out, 'chrBanks', num(mapper.chrBanks));
    if (typeof mapper.prgRamWritable === 'function') out.prgRamWritable = !!mapper.prgRamWritable();
    if (arrayLike(mapper.vromBank)) out.chrRegisters = Array.from(mapper.vromBank, (value) => value & 0x3ff);
    put(out, 'chrHigh', num(mapper.highChr));
    // The core stores lastChrSet as 0/1, older snapshots/tests may use booleans.
    if (isBoolean(mapper.lastChrSet)) out.lastChrSet = mapper.lastChrSet;
    else if (isNumber(mapper.lastChrSet)) out.lastChrSet = mapper.lastChrSet !== 0;
    if (arrayLike(mapper.ntMap)) out.ntMap = Array.from(mapper.ntMap);
    put(out, 'fillTile', num(mapper.fillTile));
    put(out, 'fillAttr', num(mapper.fillAttr));
    if (arrayLike(mapper.slotRam) && arrayLike(mapper.slotRomBank)) {
      const slots = [];
      for (let slot = 0; slot < 4; slot++) {
        const entry = { slot, address: 0x8000 + slot * 0x2000, ram: !!mapper.slotRam[slot] };
        if (isNumber(mapper.slotRomBank[slot])) entry.romBank = mapper.slotRomBank[slot];
        if (arrayLike(mapper.slotRamBank) && isNumber(mapper.slotRamBank[slot])) entry.ramBank = mapper.slotRamBank[slot];
        slots.push(entry);
      }
      out.prgSlots = slots;
    }
    const split = {};
    put(split, 'enabled', bool(mapper.splitEnabled));
    put(split, 'right', bool(mapper.splitRight));
    put(split, 'threshold', num(mapper.splitThreshold));
    put(split, 'scroll', num(mapper.splitScroll));
    put(split, 'bank', num(mapper.splitBank));
    // PPU scanline/split lookup only when the mapper actually exposes split state.
    if (Object.keys(split).length && ppu && isNumber(ppu.scanline)) {
      const scanline = ppu.scanline & 0xff;
      split.scanline = scanline;
      if (typeof mapper.splitYFor === 'function' && isNumber(mapper.splitScroll)) {
        split.y = mapper.splitYFor(scanline);
      }
      if (typeof mapper.splitActiveFor === 'function' && isNumber(mapper.splitThreshold)
        && isBoolean(mapper.splitEnabled) && isBoolean(mapper.splitRight)) {
        split.active = !!mapper.splitActiveFor({
          scanline,
          rendering: !!(ppu.mask & 0x18),
          sprite: false,
          tileColumn: mapper.splitRight ? mapper.splitThreshold : Math.max(0, mapper.splitThreshold - 1),
        });
      }
    }
    if (Object.keys(split).length) out.split = split;
    const irq = {};
    put(irq, 'target', num(mapper.irqTarget));
    put(irq, 'enabled', bool(mapper.irqEnabled));
    put(irq, 'pending', bool(mapper.irqPending));
    put(irq, 'inFrame', bool(mapper.inFrame));
    put(irq, 'scanlineCounter', num(mapper.scanlineCounter));
    put(irq, 'line', bool(mapper.irqLine));
    put(irq, 'pcmIrqEnabled', bool(mapper.pcmIrqEnabled));
    put(irq, 'pcmIrqTripped', bool(mapper.pcmIrqTripped));
    if (isBoolean(mapper.irqPending) && isBoolean(mapper.inFrame)) {
      irq.status5204 = (mapper.irqPending ? 0x80 : 0) | (mapper.inFrame ? 0x40 : 0);
    }
    if (Object.keys(irq).length) out.irq = irq;
    const pcm = {};
    put(pcm, 'value', num(mapper.pcmValue));
    put(pcm, 'mode', num(mapper.pcmMode));
    put(pcm, 'soundEnable', num(mapper.soundEnable));
    if (isNumber(mapper.audioLevel)) pcm.level = mapper.audioLevel;
    if (Object.keys(pcm).length) out.pcm = pcm;
    const mult = {};
    put(mult, 'a', num(mapper.mult1));
    put(mult, 'b', num(mapper.mult2));
    if (isNumber(mapper.mult1) && isNumber(mapper.mult2)) mult.product = (mapper.mult1 * mapper.mult2) & 0xffff;
    if (Object.keys(mult).length) out.multiplier = mult;
    const mmc5a = {};
    put(mmc5a, 'portControl', num(mapper.mmc5aPortControl));
    put(mmc5a, 'portData', num(mapper.mmc5aPortData));
    // Round 36: MMC5A pin inputs, strobe counters, last strobe and timer.
    put(mmc5a, 'pinInputCl3', num(mapper.mmc5aPinInputCl3));
    put(mmc5a, 'pinInputSl3', num(mapper.mmc5aPinInputSl3));
    put(mmc5a, 'cl3Strobes', num(mapper.mmc5aCl3Strobes));
    put(mmc5a, 'sl3Strobes', num(mapper.mmc5aSl3Strobes));
    if (Object.prototype.hasOwnProperty.call(mapper, 'mmc5aLastStrobe')) {
      const raw = mapper.mmc5aLastStrobe;
      if (raw === null) mmc5a.lastStrobe = null;
      else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const strobe = {};
        if (typeof raw.pin === 'string' && raw.pin) strobe.pin = raw.pin;
        if (typeof raw.kind === 'string' && raw.kind) strobe.kind = raw.kind;
        put(strobe, 'address', num(raw.address));
        put(strobe, 'cycle', num(raw.cycle));
        put(strobe, 'dot', num(raw.dot));
        mmc5a.lastStrobe = strobe;
      }
    }
    put(mmc5a, 'timerValue', num(mapper.mmc5aTimerValue));
    put(mmc5a, 'timerRunning', bool(mapper.mmc5aTimerRunning));
    put(mmc5a, 'timerIrqFlag', bool(mapper.mmc5aTimerIrqFlag));
    if (Object.keys(mmc5a).length) out.mmc5a = mmc5a;
    return out;
  }

  /**
   * Round 48: live NES timing fields for the debugger Timing panel — PPU
   * frame/scanline/dot, VBlank start, sprite-0 hit (current frame + last
   * hits), sprite overflow flag, DMC loop/IRQ state and MMC3 A12/IRQ state.
   * Only values the running core provides are copied; the rest stays null.
   */
  _nesTimingSnapshot() {
    const sys = this.nes;
    if (!sys) return null;
    const ppu = sys.ppu;
    const apu = sys.apu;
    const mapper = sys.mapper;
    const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    const bool = (value) => (typeof value === 'boolean' ? value : null);
    const status = ppu.status & 0xff;
    let vblankScanline = null;
    try {
      vblankScanline = typeof ppu.vblankScanline === 'function' ? num(ppu.vblankScanline()) : null;
    } catch {
      vblankScanline = null;
    }
    const hitLine = num(ppu.sprite0HitLine);
    const hitDot = num(ppu.sprite0HitDot);
    const history = this.sprite0History.map((hit) => ({ ...hit }));
    const dmcEdges = {
      rises: this.dmcIrqEdges.rises,
      falls: this.dmcIrqEdges.falls,
      last: this.dmcIrqEdges.last ? { ...this.dmcIrqEdges.last } : null,
    };
    let hitFrame = null;
    if (hitLine !== null) {
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].line === hitLine && history[i].dot === hitDot) {
          hitFrame = history[i].frame;
          break;
        }
      }
      if (hitFrame === null) hitFrame = num(ppu.frame);
    }
    const dmc = apu && apu.dmc && typeof apu.dmc === 'object' ? apu.dmc : null;
    const dmcSnapshot = dmc ? {
      loop: bool(dmc.loop),
      irqEnabled: bool(dmc.irqEnabled),
      irqFlag: bool(dmc.irqFlag),
      sampleAddress: num(dmc.sampleAddress),
      currentAddress: num(dmc.currentAddress),
      bytesRemaining: num(dmc.bytesRemaining),
      sampleLength: num(dmc.sampleLength),
      rateIndex: num(dmc.rateIndex),
      dmaActive: bool(dmc.dmaActive),
      dmaPending: bool(dmc.dmaPending),
    } : null;
    const secondary = Array.isArray(ppu.secondary) ? ppu.secondary : [];
    const spriteEval = {
      index: num(ppu.evalIndex),
      slots: num(ppu.evalSlots),
      byte: num(ppu.evalByte),
      done: bool(ppu.evalDone),
      started: bool(ppu.evalStarted),
      overflowPending: bool(ppu.evalOverflow),
      overflowRemaining: num(ppu.evalOverflowRemaining),
      oamAddr: num(ppu.evalOamAddr),
      secondaryCount: num(ppu._secCount),
      firstIndex: secondary.length && Number.isFinite(secondary[0].index) ? secondary[0].index : null,
      firstIsSprite0: bool(ppu._lineHasSprite0),
    };
    const mmc3 = mapper && num(mapper.irqCounter) !== null && num(mapper.a12LowCycles) !== null ? {
      irqCounter: mapper.irqCounter & 0xff,
      irqLatch: mapper.irqLatch & 0xff,
      irqReload: !!mapper.irqReload,
      irqEnabled: !!mapper.irqEnabled,
      irqPending: !!mapper.irqPending,
      irqRevision: typeof mapper.irqRevision === 'string' ? mapper.irqRevision : null,
      a12LowCycles: num(mapper.a12LowCycles),
      lastA12: mapper.lastA12 ? 1 : 0,
      m2Observed: !!mapper.m2Observed,
    } : null;
    return {
      region: sys.region,
      frame: num(ppu.frame),
      scanline: num(ppu.scanline),
      dot: num(ppu.dot),
      status,
      vblank: { scanline: vblankScanline, dot: 1, nmiDot: 2 },
      sprite0: {
        hit: hitLine !== null || (status & 0x40) !== 0,
        flag: (status & 0x40) !== 0,
        frame: hitFrame,
        line: hitLine,
        dot: hitDot,
        history,
      },
      overflow: { flag: (status & 0x20) !== 0 },
      spriteEval,
      dmc: dmcSnapshot,
      dmcEdges,
      mmc3,
    };
  }

  /** Channel peaks of the last frames plus live levels for the APU mixer panel. */
  _apuMixerSnapshot() {
    const history = this.apuHistory.map((entry) => ({ ...entry }));
    const peaks = emptyApuLevels();
    for (const entry of history) {
      for (const channel of APU_CHANNELS) {
        if ((entry[channel] || 0) > peaks[channel]) peaks[channel] = entry[channel];
      }
    }
    const out = {
      window: APU_HISTORY_FRAMES,
      frames: history.length,
      channels: [...APU_CHANNELS],
      history,
      peaks,
      current: this._readApuLevels(),
      last: history.length ? { ...history[history.length - 1] } : null,
      sampleRate: this.nes && this.nes.apu ? this.nes.apu.sampleRate : this.sampleRate,
    };
    // Round 36: live $4015 frame-IRQ read scheduling and CPU IRQ-poll delay.
    // Copy only fields the running core actually provides so old/mock cores
    // stay "not available" in the debugger instead of showing invented zeros.
    const apu = this.nes && this.nes.apu;
    if (apu && typeof apu === 'object') {
      if (Array.isArray(apu.frameStatusReads)) {
        out.frameStatusReads = apu.frameStatusReads
          .filter((read) => read && Number.isFinite(read.cycle))
          .map((read) => ({ cycle: Math.floor(read.cycle), setAtRead: !!read.setAtRead }));
      }
      if (typeof apu.frameIrq === 'boolean') out.frameIrq = apu.frameIrq;
      if (typeof apu.frameIrqInhibit === 'boolean') out.frameIrqInhibit = apu.frameIrqInhibit;
      if (typeof apu.frameMode5 === 'boolean') out.frameMode5 = apu.frameMode5;
      if (Number.isFinite(apu.frameStep)) out.frameStep = apu.frameStep;
      if (apu.dmc && typeof apu.dmc.irqFlag === 'boolean') out.dmcIrq = apu.dmc.irqFlag;
      // Round 47: pulse sweep target/mute and DMC length/address/DMA halt
      // state, copied only when the live core provides them.
      const pulseSnapshot = (channel) => {
        if (!channel || typeof channel !== 'object') return null;
        const pulse = {};
        if (typeof channel.muted === 'boolean') pulse.muted = channel.muted;
        if (typeof channel.sweepTarget === 'function') {
          try {
            const target = channel.sweepTarget();
            if (Number.isFinite(target)) pulse.sweepTarget = Math.max(0, Math.trunc(target));
          } catch {
            // leave sweepTarget missing
          }
        } else if (Number.isFinite(channel.sweepTarget)) {
          pulse.sweepTarget = Math.max(0, Math.trunc(channel.sweepTarget));
        }
        if (Number.isFinite(channel.period)) pulse.period = Math.trunc(channel.period);
        return Object.keys(pulse).length ? pulse : null;
      };
      const p1 = pulseSnapshot(apu.pulse1);
      if (p1) out.pulse1 = p1;
      const p2 = pulseSnapshot(apu.pulse2);
      if (p2) out.pulse2 = p2;
      if (apu.dmc && typeof apu.dmc === 'object') {
        const dmc = apu.dmc;
        const snap = {};
        if (Number.isFinite(dmc.bytesRemaining)) snap.length = Math.max(0, Math.trunc(dmc.bytesRemaining));
        if (Number.isFinite(dmc.sampleLength)) snap.sampleLength = Math.max(0, Math.trunc(dmc.sampleLength));
        if (Number.isFinite(dmc.currentAddress)) snap.address = Math.trunc(dmc.currentAddress) & 0xffff;
        if (Number.isFinite(dmc.sampleAddress)) snap.sampleAddress = Math.trunc(dmc.sampleAddress) & 0xff;
        if (typeof dmc.dmaActive === 'boolean') {
          snap.dmaActive = dmc.dmaActive;
          snap.dmaHaltCyclesRunning = dmc.dmaActive === true;
        }
        if (typeof dmc.dmaPending === 'boolean') snap.dmaPending = dmc.dmaPending;
        if (Number.isFinite(dmc.lastDmaCycles)) snap.lastDmaCycles = Math.trunc(dmc.lastDmaCycles);
        if (Object.keys(snap).length) out.dmc = snap;
      }
    }
    const cpu = this.nes && this.nes.cpu;
    if (cpu && typeof cpu === 'object') {
      if (typeof cpu.irqPollDelayed === 'boolean') out.irqPollDelayed = cpu.irqPollDelayed;
      if (typeof cpu.irqLine === 'boolean') out.irqLine = cpu.irqLine;
    }
    return out;
  }
}
