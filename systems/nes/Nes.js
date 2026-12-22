/**
 * PolyCore – NES system (2A03 CPU + 2C02 PPU + APU + cartridge).
 *
 * Memory map (CPU):
 *   $0000-$1FFF  2 KiB RAM (mirrored every $0800)
 *   $2000-$3FFF  PPU registers (mirrored every 8 bytes)
 *   $4000-$4017  APU, OAM DMA ($4014), controller strobe/ports ($4016/$4017)
 *   $4018-$401F  test mode / open bus
 *   $4020-$FFFF  cartridge: mapper + PRG RAM ($6000-$7FFF) + PRG ROM ($8000+)
 *
 * Controller button bits (shift order A, B, Select, Start, Up, Down, Left, Right):
 *   0x01 A, 0x02 B, 0x04 Select, 0x08 Start, 0x10 Up, 0x20 Down, 0x40 Left, 0x80 Right
 */
import { MemoryBus, OPEN_BUS_DECAY_CYCLES } from '../../core/MemoryBus.js';
import { Cpu6502 } from './Cpu6502.js';
import { Ppu, SCREEN_WIDTH, SCREEN_HEIGHT } from './Ppu.js';
import { Apu } from './Apu.js';
import { InputManager } from './Input.js';
import { timingForRegion } from './Timing.js';
import { createMapper } from './Mapper.js';
import { RewindBuffer, DEFAULT_REWIND_SECONDS } from './Rewind.js';
import './Mapper0.js';
import './Mapper1.js';
import './Mapper2.js';
import './Mapper3.js';
import './Mapper4.js';
import './Mapper5.js';
import './Mapper6.js';
import './Mapper7.js';
import './Mapper9.js';
import './Mapper10.js';
import './Mapper11.js';
import './Mapper16.js';
import './Mapper18.js';
import './Mapper19.js';
import './Mapper21.js';
import './Mapper22.js';
import './Mapper23.js';
import './Mapper24.js';
import './Mapper25.js';
import './Mapper26.js';
import './Mapper28.js';
import './Mapper30.js';
import './Mapper33.js';
import './Mapper48.js';
import './Mapper64.js';
import './Mapper66.js';
import './Mapper67.js';
import './Mapper68.js';
import './Mapper69.js';
import './Mapper71.js';
import './Mapper85.js';
import './Mapper111.js';
import './Mapper210.js';
import './Mapper215.js';
import './Mapper232.js';

export const CONTROLLER_BUTTONS = Object.freeze({
  A: 0x01,
  B: 0x02,
  SELECT: 0x04,
  START: 0x08,
  UP: 0x10,
  DOWN: 0x20,
  LEFT: 0x40,
  RIGHT: 0x80,
});

export class Nes {
  /**
   * @param {import('./NesCartridge.js').NesCartridge} cartridge
   * @param {{sampleRate?: number, mapper?: object, inputDevices?: object|string[], zapper?: object, headless?: boolean, renderPixels?: boolean, rewind?: boolean|{seconds?: number, capacity?: number, frames?: number}, rewindSeconds?: number, rewindFrames?: number}} [options]
   */
  constructor(cartridge, options = {}) {
    if (!cartridge || cartridge.system !== 'nes') {
      throw new TypeError('Nes requires an NES cartridge');
    }
    this.system = 'nes';
    this.cartridge = cartridge;
    this.region = cartridge.region === 'pal' || cartridge.region === 'dendy' ? cartridge.region : 'ntsc';
    this.timing = timingForRegion(this.region);
    this.mapper = options.mapper ?? createMapper(cartridge);
    this._hasMapperAdvance = !!(this.mapper && typeof this.mapper.advanceCpuCycles === 'function');
    this.headless = options.headless === true;
    this.renderPixels = options.renderPixels === true;
    this.ram = new Uint8Array(0x800); // 2 KiB work RAM
    // headless: run the full PPU pipeline (timing, VBlank/NMI, mapper hooks,
    // sprite evaluation/overflow, sprite-0 hit, open-bus/OAM decay) but skip
    // framebuffer pixel writes. renderPixels=true keeps pixel output for
    // screenshots while still using headless audio draining.
    this.ppu = new Ppu({
      mapper: this.mapper,
      mirroring: cartridge.mirroring,
      timing: this.timing,
      headless: this.headless,
      renderPixels: this.renderPixels,
    });
    this.apu = new Apu({ sampleRate: options.sampleRate ?? 44100, timing: this.timing });
    this.bus = new MemoryBus(0x10000);
    this.apu.readMemory = (address) => this.bus.read8(address & 0xffff);
    if (this.mapper) this.mapper.ppu = this.ppu;
    if (this.mapper) this.mapper.openBus = () => this.bus.openBusValue;
    this.apu.externalAudio = () => {
      if (!this.mapper) return 0;
      if (this.mapper.audioMix !== undefined) return this.mapper.audioMix;
      return this.mapper.audioLevel !== undefined ? this.mapper.audioLevel : 0;
    };
    this.mapper.onMirroring = (mirroring) => this.ppu.setMirroring(mirroring);
    this.cpu = new Cpu6502(this.bus, { decimalMode: false });
    // Mappers with cycle-sensitive write timing (VRC7 audio ports) can use
    // the exact CPU write cycle while the bus write is in flight.
    this.mapper.cpuCycleProvider = () => this.cpu.currentWriteCycle;
    this.apu.setBusPhaseSource((cycle) => this.cpu.busCycleAt(cycle));
    this.apu.setCpuCycleProvider(() => this.cpu.currentWriteCycle);

    // Input devices (standard, Four Score, Zapper) with public controller
    // fields kept as aliases for existing callers and the frontend adapter.
    this.input = new InputManager({
      inputDevices: options.inputDevices,
      zapper: options.zapper,
    });
    this.controllers = this.input.controllers;
    this.strobe = this.input.strobe;
    this.shiftRegs = this.input.shiftRegs;
    this.dmaCycles = 0;
    this.oamDmaTx = null;
    this.oamDmaSubmitStats = null;
    this.lastOamDmaCycles = 0;
    this.dmcOamOverlapCycles = 0;
    this.ppuDotRemainder = 0;
    this.frameCount = 0;
    this.rewind = null;
    const rewindOptions = typeof options.rewind === 'object' && options.rewind !== null ? options.rewind : {};
    const rewindFramesOption = Number.isFinite(options.rewindFrames)
      ? options.rewindFrames
      : Number.isFinite(rewindOptions.frames)
        ? rewindOptions.frames
        : undefined;
    this._rewindOptions = {
      enabled: options.rewind !== false && options.rewindSeconds !== 0,
      seconds: Number.isFinite(options.rewindSeconds)
        ? options.rewindSeconds
        : Number.isFinite(rewindOptions.seconds)
          ? rewindOptions.seconds
          : DEFAULT_REWIND_SECONDS,
      capacity: Number.isFinite(rewindOptions.capacity)
        ? rewindOptions.capacity
        : undefined,
      frames: rewindFramesOption,
    };

    this.ppu.onNmi = () => this.cpu.nmi();
    this.ppu.onMapperRead = null; // reserved for debugging hooks

    this.bus.map(
      0x0000,
      0x1fff,
      {
        read: (offset) => this.ram[offset & 0x07ff],
        write: (offset, _address, value) => {
          this.ram[offset & 0x07ff] = value;
        },
      },
      'ram',
    );

    this.bus.map(
      0x2000,
      0x3fff,
      {
        read: (offset) => this.readPpuReg(offset & 7),
        write: (offset, _address, value) => this.ppu.writeReg(offset & 7, value),
      },
      'ppu',
    );

    this.bus.map(
      0x4000,
      0x4017,
      {
        read: (_offset, address) => this.readIo(address),
        write: (_offset, address, value) => this.writeIo(address, value),
      },
      'io',
    );

    this.bus.map(
      0x4018,
      0x401f,
      {
        read: () => this.bus.openBusValue,
        write: () => {},
      },
      'open-bus',
    );

    this.bus.map(
      0x4020,
      0xffff,
      {
        read: (_offset, address) => this.mapper.cpuRead(address),
        write: (_offset, address, value) => this.mapper.cpuWrite(address, value),
      },
      'cartridge',
    );

    this.reset();
    if (this._rewindOptions.enabled) this.enableRewind(this._rewindOptions);
  }

  /**
   * Turn on the rewind ring buffer (default: 5 seconds of state).
   * Pass `frames` for a fixed snapshot length independent of fps/region,
   * `capacity` as a raw snapshot count, or `seconds` for an fps-based length.
   * Precedence: frames > capacity > seconds. See Rewind.js for memory notes.
   */
  enableRewind(options = {}) {
    const config = {
      seconds: Number.isFinite(options.seconds) ? options.seconds : DEFAULT_REWIND_SECONDS,
      capacity: Number.isFinite(options.capacity) ? options.capacity : undefined,
      frames: Number.isFinite(options.frames) ? options.frames : undefined,
    };
    this.rewind = new RewindBuffer(this, config);
    return this.rewind;
  }

  disableRewind() {
    this.rewind = null;
  }

  captureRewindState() {
    if (!this.rewind) return false;
    this.rewind.capture();
    return true;
  }

  /** Rewind by up to `frames` frames; returns the number of frames rewound. */
  rewindFrames(frames = 1) {
    return this.rewind ? this.rewind.rewindFrames(frames) : 0;
  }

  get canRewind() {
    return !!this.rewind && this.rewind.canRewind;
  }

  getRewindInfo() {
    return this.rewind
      ? this.rewind.info()
      : { enabled: false, capacity: 0, frames: 0, canRewind: false, seconds: 0, fixedFrames: null };
  }

  reset() {
    this.ram.fill(0);
    this.input.reset();
    this.strobe = this.input.strobe;
    this.dmaCycles = 0;
    this.oamDmaTx = null;
    this.oamDmaSubmitStats = null;
    this.lastOamDmaCycles = 0;
    this.dmcOamOverlapCycles = 0;
    this.ppuDotRemainder = 0;
    this.frameCount = 0;
    this.bus.openBusValue = 0;
    this.mapper.reset();
    this.ppu.reset();
    this.apu.reset();
    this.cpu.reset();
    if (this.rewind) {
      this.rewind.clear();
      this.rewind.capture();
    }
  }

  /**
   * PPU register read with the 2A03 DMC register-conflict model. When a DMC
   * DMA halts the CPU on the same cycle as a PPUDATA ($2007) read, the halted
   * CPU repeats its read on every no-op DMA cycle (halt, dummy, optional
   * alignment), then performs the actual read after the DMA get. PPU sees
   * 3 or 4 $2007 reads in total: the first 2 or 3 are extra read-buffer and
   * VRAM-address increments, and the last one returns the CPU value.
   */
  readPpuReg(reg) {
    if (reg === 7 && this.cpu && Number.isFinite(this.cpu.currentReadCycle)) {
      const cycle = Math.floor(this.cpu.currentReadCycle);
      const predicted = this.apu.predictDmcDmaAt(cycle);
      if (predicted && predicted.cycles >= 1) {
        const totalReads = predicted.cycles;
        let value = 0;
        for (let i = 0; i < totalReads; i++) value = this.ppu.readReg(7);
        this.apu.dmc.noteRegisterReadConflict(cycle, totalReads);
        return value;
      }
    }
    return this.ppu.readReg(reg);
  }

  readIo(address) {
    switch (address) {
      case 0x4015:
        return this.apu.readStatus();
      case 0x4016:
        return this.readController(0);
      case 0x4017:
        return this.readController(1);
      default:
        // Write-only APU/OAM registers ($4000-$4014) and mirrors return the
        // last byte driven onto the CPU data bus.
        return this.bus.openBusValue;
    }
  }

  writeIo(address, value) {
    if (address === 0x4014) {
      this.oamDma(value);
    } else if (address === 0x4016) {
      this.writeStrobe(value);
    } else if (address <= 0x4013 || address === 0x4015 || address === 0x4017) {
      this.apu.writeReg(address, value);
    }
  }

  /** OAM DMA: copy 256 bytes from CPU page $xx00 to OAM. */
  oamDma(page) {
    if (this.mapper && typeof this.mapper.onOamDma === 'function') this.mapper.onOamDma();
    const writeCycle = this.cpu && Number.isFinite(this.cpu.currentWriteCycle)
      ? Math.floor(this.cpu.currentWriteCycle)
      : null;
    if (writeCycle === null) {
      // Direct bus writes (debugger/tests outside an instruction) keep the
      // immediate copy and parity-based count.
      const base = (page & 0xff) << 8;
      for (let i = 0; i < 256; i++) {
        this.ppu.oam[(this.ppu.oamAddr + i) & 0xff] = this.bus.read8((base + i) & 0xffff);
      }
      // 513 cycles, plus 1 on odd CPU cycles (alignment).
      this.dmaCycles = 513 + (this.cpu.cycles & 1);
      return;
    }
    // CPU-executed $4014 write: run the real halt/alignment/256 get-put
    // transaction after the instruction. Bus reads happen on get cycles and
    // OAM writes on put cycles; a DMC get takes priority over an OAM get.
    this.oamDmaTx = {
      page: page & 0xff,
      oamAddr: this.ppu.oamAddr & 0xff,
      phase: 'halt',
      byteIndex: 0,
      currentByte: 0,
      totalCycles: 0,
      dmcOverlapCycles: 0,
      startedAt: writeCycle + 1,
      lastSeenFetchCount: this.apu.dmc.lastFetchCount,
    };
    this.dmaCycles = this.apu.isGetCycle(writeCycle + 1) ? 514 : 513;
  }

  /**
   * Execute a CPU-triggered OAM DMA cycle by cycle so DMC fetches can overlap
   * the transfer. DMC halt/dummy/alignment cycles cost nothing extra while
   * OAM has the CPU halted; a DMC get wins a colliding OAM get and forces one
   * OAM alignment cycle (+2 cycles total). DMC fetches due just after the last
   * OAM put extend the timeline by 1 cycle (get at the boundary) or 3 cycles.
   */
  runOamDmaTransaction() {
    const tx = this.oamDmaTx;
    if (!tx) return 0;
    const dmc = this.apu.dmc;
    this.apu.oamDmaActive = true;
    let t = this.cpu.cycles;
    let added = 0;
    let guard = 0;
    while (tx.phase !== 'done') {
      // Process DMC events due at this boundary (a prior advanceTiming(1)
      // already processes the boundary it reached, so this is idempotent).
      this.apu.serviceDmcAt(t);
      let dmcGet = false;
      if (dmc.lastFetchCount > tx.lastSeenFetchCount) {
        tx.lastSeenFetchCount = dmc.lastFetchCount;
        if (dmc.lastFetchCycle === t) dmcGet = true;
      }
      const isGet = this.apu.isGetCycle(t);
      const wantedGet = tx.phase === 'read' && isGet;
      if (tx.phase === 'halt') {
        tx.phase = 'read';
      } else if (tx.phase === 'read') {
        if (isGet && !dmcGet) {
          const addr = ((tx.page << 8) | tx.byteIndex) & 0xffff;
          tx.currentByte = this.bus.read8(addr) & 0xff;
          tx.phase = 'write';
        }
      } else if (tx.phase === 'write') {
        if (!isGet) {
          this.ppu.oam[(tx.oamAddr + tx.byteIndex) & 0xff] = tx.currentByte;
          tx.byteIndex++;
          tx.phase = tx.byteIndex >= 256 ? 'done' : 'read';
        } else {
          tx.phase = 'read';
        }
      }
      if (dmcGet && wantedGet) {
        tx.dmcOverlapCycles += 2;
        dmc.oamOverlapExtensions += 2;
        dmc.dmaStallCyclesTotal += 2;
        this.dmcOamOverlapCycles += 2;
      }
      this.cpu.cycles += 1;
      this.advanceTiming(1);
      t++;
      tx.totalCycles++;
      added++;
      if (++guard > 2048) throw new Error('OAM DMA did not complete');
    }
    const endBoundary = t;
    let post = 0;
    if (
      Number.isFinite(dmc.lastFetchCycle) &&
      dmc.lastFetchCycle >= endBoundary &&
      dmc.lastFetchCount > tx.lastSeenFetchCount
    ) {
      post = dmc.lastFetchCycle - endBoundary + 1;
    } else if (dmc.dmaActive && Number.isFinite(dmc.dmaFetchAt) && dmc.dmaFetchAt >= endBoundary) {
      post = dmc.dmaFetchAt - endBoundary + 1;
    }
    if (post > 0) {
      tx.dmcOverlapCycles += post;
      dmc.oamPostCycles += post;
      dmc.dmaStallCyclesTotal += post;
      this.dmcOamOverlapCycles += post;
      this.cpu.cycles += post;
      this.advanceTiming(post);
      tx.totalCycles += post;
      added += post;
    }
    this.apu.oamDmaActive = false;
    const dmcOverlap = tx.dmcOverlapCycles;
    this.oamDmaSubmitStats = {
      baseCycles: tx.totalCycles - dmcOverlap,
      totalCycles: tx.totalCycles,
      dmcOverlapCycles: dmcOverlap,
      bytes: 256,
    };
    this.lastOamDmaCycles = tx.totalCycles;
    this.dmaCycles = 0;
    this.oamDmaTx = null;
    return added;
  }

  writeStrobe(value) {
    this.input.writeStrobe(value);
    this.strobe = this.input.strobe;
  }

  readController(port) {
    return this.input.readPort(port, this.ppu);
  }

  /** Side-effect-free controller read: same value, shift register untouched. */
  peekController(port) {
    return this.input.peekPort(port, this.ppu);
  }

  /** Side-effect-free $4000-$4017 read for the debugger memory view. */
  peekIo(address) {
    switch (address) {
      case 0x4015:
        return this.apu.peekStatus();
      case 0x4016:
        return this.peekController(0);
      case 0x4017:
        return this.peekController(1);
      default:
        return this.bus.openBusValue;
    }
  }

  /**
   * Side-effect-free CPU read for the debugger memory view. Unlike
   * bus.read8() it never clears PPU flags, advances VRAM/read buffers, clears
   * the APU frame IRQ or clocks the controller shift registers.
   */
  peekRead(address) {
    const addr = address & 0xffff;
    if (addr <= 0x1fff) return this.ram[addr & 0x07ff];
    if (addr <= 0x3fff) return this.ppu.peekReg(addr & 7);
    if (addr <= 0x4017) return this.peekIo(addr);
    if (addr <= 0x401f) return this.bus.openBusValue;
    return this.mapper.cpuRead(addr) & 0xff;
  }

  /**
   * Set the button bitmask for a controller. Standard controllers accept
   * ports 0/1; with Four Score active controllers 0..3 (players 1..4) are
   * valid.
   */
  setController(port, buttons) {
    const maxPort = this.input.isFourScore() ? 3 : 1;
    if (!Number.isInteger(port) || port < 0 || port > maxPort) {
      throw new RangeError('NES controller port must be 0 or 1');
    }
    this.controllers[port] = buttons & 0xff;
  }

  /** Set a Four Score player button mask (index 0..3 = players 1..4). */
  setFourScoreController(index, buttons) {
    if (!Number.isInteger(index) || index < 0 || index > 3) {
      throw new RangeError('Four Score controller index must be 0..3');
    }
    this.controllers[index] = buttons & 0xff;
  }

  /** Select an input device for port 0/1 ('standard', 'none', 'fourScore', 'zapper'). */
  setInputDevice(port, type) {
    this.input.setDevice(port, type);
    return this;
  }

  /** Configure both ports, e.g. { port0: 'standard', port1: 'zapper' } or ['standard', 'fourScore']. */
  setInputDevices(devices) {
    this.input.setDevices(devices);
    return this;
  }

  /** Enable/disable the Four Score adapter on both ports. */
  setFourScore(enabled = true) {
    this.input.setFourScore(enabled);
    return this;
  }

  /** Set Zapper/Lightgun coordinates (default port 1, the NES Zapper port). */
  setZapper(x, y, options = {}) {
    this.input.setZapper(x, y, options);
    return this;
  }

  /** Alias for setZapper(), mirroring the SMS/GG lightgun API naming. */
  setLightgun(x, y, options = {}) {
    return this.setZapper(x, y, options);
  }

  /** Set the Zapper half-pull trigger state independently of the light sensor. */
  setZapperTrigger(pressed, port = null) {
    this.input.setZapperTrigger(pressed, port);
    return this;
  }

  getInputDevice(port) {
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    return this.input.devices[port];
  }

  getInputDevices() {
    return [...this.input.devices];
  }

  getInputState() {
    return this.input.getState();
  }

  /** Advance PPU, APU and mapper timers by CPU cycles without executing a CPU instruction. */
  advanceTiming(cycles) {
    let wholeDots;
    if (this.timing.ppuDotsPerCpuCycle === 3 && this.ppuDotRemainder === 0) {
      wholeDots = cycles * 3;
    } else {
      const ppuDots = cycles * this.timing.ppuDotsPerCpuCycle + this.ppuDotRemainder;
      wholeDots = Math.floor(ppuDots + 1e-9);
      this.ppuDotRemainder = ppuDots - wholeDots;
    }
    this.ppu.stepDots(wholeDots);
    if (this._hasMapperAdvance) {
      this.mapper.advanceCpuCycles(cycles);
    }
    const bus = this.bus;
    if (bus) {
      if (bus._openBusValue !== 0) {
        bus.openBusDecayCycles += cycles;
        if (bus.openBusDecayCycles >= OPEN_BUS_DECAY_CYCLES) {
          bus._openBusValue = 0;
          bus.openBusDecayCycles = 0;
        }
      } else if (bus.openBusDecayCycles !== 0) {
        bus.openBusDecayCycles = 0;
      }
    }
    this.apu.step(cycles);
  }

  /** Execute one CPU instruction (plus PPU dots and any DMA stalls). */
  step() {
    const apu = this.apu;
    this.cpu.irqLine = !!((apu.frameIrq && !apu.frameIrqInhibit) || apu.dmc.irqFlag || this.mapper.irqLine);
    let cycles = this.cpu.step();
    if (this.oamDmaTx) {
      // CPU-triggered OAM DMA: first finish the instruction's own cycles,
      // then run the cycle-exact transfer (DMC overlap included).
      this.dmaCycles = 0;
      this.advanceTiming(cycles);
      let guard = 0;
      let stalls = this.apu.takeCpuStallCycles();
      while (stalls > 0 && guard++ < 16) {
        cycles += stalls;
        this.cpu.cycles += stalls;
        this.advanceTiming(stalls);
        stalls = this.apu.takeCpuStallCycles();
      }
      cycles += this.runOamDmaTransaction();
      stalls = this.apu.takeCpuStallCycles();
      while (stalls > 0 && guard++ < 32) {
        cycles += stalls;
        this.cpu.cycles += stalls;
        this.advanceTiming(stalls);
        stalls = this.apu.takeCpuStallCycles();
      }
      return cycles;
    }
    if (this.dmaCycles > 0) {
      cycles += this.dmaCycles;
      this.dmaCycles = 0;
    }
    this.advanceTiming(cycles);

    // DMC DMA halts the CPU for 3 or 4 cycles (halt/dummy/alignment/get).
    // The APU reports those stolen cycles; charge them to the CPU/PPU/APU
    // timeline without executing another instruction.
    let dmcStalls = apu.cpuStallCycles;
    if (dmcStalls > 0) apu.cpuStallCycles = 0;
    let guard = 0;
    while (dmcStalls > 0 && guard++ < 16) {
      cycles += dmcStalls;
      this.cpu.cycles += dmcStalls;
      // Advance stolen DMC cycles one at a time so every APU channel timer
      // and the sample clock see the exact DMA cycle boundaries.
      for (let i = 0; i < dmcStalls; i++) this.advanceTiming(1);
      dmcStalls = this.apu.takeCpuStallCycles();
    }
    return cycles;
  }

  /** Run until the PPU finishes the current frame. Returns the framebuffer. */
  runFrame() {
    const startFrame = this.ppu.frame;
    let guard = 0;
    while (this.ppu.frame === startFrame && !this.cpu.halted) {
      this.step();
      if (++guard > 5_000_000) throw new Error('NES frame did not complete');
    }
    this.frameCount++;
    // Headless callers do not consume audio; drop the buffered samples each
    // frame so the APU buffer never fills (its overflow path is O(n) per sample).
    if (this.headless) this.apu.drainSamples();
    if (this.rewind) this.rewind.capture();
    return this.ppu.framebuffer;
  }

  get framebuffer() {
    return this.ppu.framebuffer;
  }

  get width() {
    return SCREEN_WIDTH;
  }

  get height() {
    return SCREEN_HEIGHT;
  }

  get fps() {
    return this.timing.fps;
  }

  /**
   * Snapshot of the complete system state (JSON-serializable).
   * `options.forRewind` lets mappers/cartridges share or use compact typed
   * arrays for the internal rewind history; normal calls stay JSON-safe.
   */
  serializeState(options = {}) {
    const forRewind = options && options.forRewind === true;
    const mapperState = forRewind && typeof this.mapper.saveStateForRewind === 'function'
      ? this.mapper.saveStateForRewind()
      : this.mapper.saveState();
    const cartridgeState = forRewind && typeof this.cartridge.saveStateForRewind === 'function'
      ? this.cartridge.saveStateForRewind()
      : this.cartridge.saveState();
    return {
      version: 1,
      system: 'nes',
      region: this.region,
      cpu: this.cpu.saveState(),
      ppu: this.ppu.saveState(),
      apu: this.apu.saveState(),
      mapper: mapperState,
      cartridge: cartridgeState,
      ram: Array.from(this.ram),
      controllers: [...this.controllers],
      strobe: this.strobe,
      shiftRegs: [...this.shiftRegs],
      inputState: this.input.saveState(),
      dmaCycles: this.dmaCycles,
      oamDmaTx: this.oamDmaTx ? { ...this.oamDmaTx } : null,
      oamDmaSubmitStats: this.oamDmaSubmitStats ? { ...this.oamDmaSubmitStats } : null,
      lastOamDmaCycles: this.lastOamDmaCycles,
      dmcOamOverlapCycles: this.dmcOamOverlapCycles,
      ppuDotRemainder: this.ppuDotRemainder,
      frameCount: this.frameCount,
      busOpenBus: this.bus.openBusValue,
      busOpenBusDecay: this.bus.openBusDecayCycles,
    };
  }

  /** Restore a snapshot produced by serializeState(). */
  deserializeState(state) {
    if (!state || state.system !== 'nes') throw new Error('Not an NES save state');
    this.cartridge.loadState(state.cartridge);
    this.mapper.loadState(state.mapper);
    this.cpu.loadState(state.cpu);
    this.ppu.loadState(state.ppu);
    this.apu.loadState(state.apu);
    if (state.ram && state.ram.length) {
      const count = Math.min(state.ram.length, this.ram.length);
      for (let i = 0; i < count; i++) this.ram[i] = state.ram[i];
    }
    if (state.inputState) {
      this.input.loadState(state.inputState);
    } else {
      this.input.loadState({
        controllers: state.controllers,
        strobe: state.strobe,
        shiftRegs: state.shiftRegs,
      });
    }
    this.controllers = this.input.controllers;
    this.strobe = this.input.strobe;
    this.shiftRegs = this.input.shiftRegs;
    this.dmaCycles = state.dmaCycles ?? 0;
    this.oamDmaTx = state.oamDmaTx ? { ...state.oamDmaTx } : null;
    this.oamDmaSubmitStats = state.oamDmaSubmitStats ? { ...state.oamDmaSubmitStats } : null;
    this.lastOamDmaCycles = state.lastOamDmaCycles ?? 0;
    this.dmcOamOverlapCycles = state.dmcOamOverlapCycles ?? 0;
    this.ppuDotRemainder = state.ppuDotRemainder ?? 0;
    this.frameCount = state.frameCount ?? 0;
    this.bus.openBusValue = state.busOpenBus ?? 0;
    if (Number.isFinite(state.busOpenBusDecay)) {
      this.bus.openBusDecayCycles = state.busOpenBusDecay;
    }
    if (this.rewind && !this.rewind.restoring) {
      this.rewind.clear();
      this.rewind.capture();
    }
  }
}
