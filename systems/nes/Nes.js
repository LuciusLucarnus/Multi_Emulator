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
import { MemoryBus } from '../../core/MemoryBus.js';
import { Cpu6502 } from './Cpu6502.js';
import { Ppu, SCREEN_WIDTH, SCREEN_HEIGHT } from './Ppu.js';
import { Apu } from './Apu.js';
import { timingForRegion } from './Timing.js';
import { createMapper } from './Mapper.js';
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
import './Mapper66.js';
import './Mapper71.js';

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
   * @param {{sampleRate?: number, mapper?: object}} [options]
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
    this.ram = new Uint8Array(0x800); // 2 KiB work RAM
    this.ppu = new Ppu({ mapper: this.mapper, mirroring: cartridge.mirroring, timing: this.timing });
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

    this.controllers = [0, 0];
    this.strobe = 0;
    this.shiftRegs = [0, 0];
    this.dmaCycles = 0;
    this.ppuDotRemainder = 0;
    this.frameCount = 0;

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
        read: (offset) => this.ppu.readReg(offset & 7),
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
        read: () => 0,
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
  }

  reset() {
    this.ram.fill(0);
    this.strobe = 0;
    this.shiftRegs[0] = 0;
    this.shiftRegs[1] = 0;
    this.dmaCycles = 0;
    this.ppuDotRemainder = 0;
    this.frameCount = 0;
    this.bus.openBusValue = 0;
    this.mapper.reset();
    this.ppu.reset();
    this.apu.reset();
    this.cpu.reset();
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
        return 0;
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
    const base = (page & 0xff) << 8;
    for (let i = 0; i < 256; i++) {
      this.ppu.oam[(this.ppu.oamAddr + i) & 0xff] = this.bus.read8((base + i) & 0xffff);
    }
    // 513 cycles, plus 1 on odd CPU cycles (alignment).
    this.dmaCycles = 513 + (this.cpu.cycles & 1);
  }

  writeStrobe(value) {
    this.strobe = value & 1;
    if (this.strobe) {
      this.shiftRegs[0] = this.controllers[0];
      this.shiftRegs[1] = this.controllers[1];
    }
  }

  readController(port) {
    let bit;
    if (this.strobe) {
      bit = this.controllers[port] & 1;
    } else {
      const reg = this.shiftRegs[port];
      bit = reg & 1;
      this.shiftRegs[port] = (reg >> 1) | 0x80;
    }
    return 0x40 | bit;
  }

  /** Side-effect-free controller read: same value, shift register untouched. */
  peekController(port) {
    const bit = this.strobe ? this.controllers[port] & 1 : this.shiftRegs[port] & 1;
    return 0x40 | bit;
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
        return 0;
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
    if (addr <= 0x401f) return 0;
    return this.mapper.cpuRead(addr) & 0xff;
  }

  /** Set the button bitmask for controller port 0 or 1. */
  setController(port, buttons) {
    if (port !== 0 && port !== 1) throw new RangeError('NES controller port must be 0 or 1');
    this.controllers[port] = buttons & 0xff;
  }

  /** Advance PPU, APU and mapper timers by CPU cycles without executing a CPU instruction. */
  advanceTiming(cycles) {
    const ppuDots = cycles * this.timing.ppuDotsPerCpuCycle + this.ppuDotRemainder;
    const wholeDots = Math.floor(ppuDots + 1e-9);
    this.ppuDotRemainder = ppuDots - wholeDots;
    this.ppu.stepDots(wholeDots);
    if (this.mapper && typeof this.mapper.advanceCpuCycles === 'function') {
      this.mapper.advanceCpuCycles(cycles);
    }
    this.apu.step(cycles);
  }

  /** Execute one CPU instruction (plus PPU dots and any DMA stalls). */
  step() {
    this.cpu.setIrq(this.apu.irqLine || this.mapper.irqLine);
    let cycles = this.cpu.step();
    if (this.dmaCycles > 0) {
      cycles += this.dmaCycles;
      this.dmaCycles = 0;
    }
    this.advanceTiming(cycles);

    // DMC DMA halts the CPU for 3 or 4 cycles (halt/dummy/alignment/get).
    // The APU reports those stolen cycles; charge them to the CPU/PPU/APU
    // timeline without executing another instruction.
    let dmcStalls = this.apu.takeCpuStallCycles();
    let guard = 0;
    while (dmcStalls > 0 && guard++ < 16) {
      cycles += dmcStalls;
      this.cpu.cycles += dmcStalls;
      this.advanceTiming(dmcStalls);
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

  /** Snapshot of the complete system state (JSON-serializable). */
  serializeState() {
    return {
      version: 1,
      system: 'nes',
      region: this.region,
      cpu: this.cpu.saveState(),
      ppu: this.ppu.saveState(),
      apu: this.apu.saveState(),
      mapper: this.mapper.saveState(),
      cartridge: this.cartridge.saveState(),
      ram: Array.from(this.ram),
      controllers: [...this.controllers],
      strobe: this.strobe,
      shiftRegs: [...this.shiftRegs],
      dmaCycles: this.dmaCycles,
      ppuDotRemainder: this.ppuDotRemainder,
      frameCount: this.frameCount,
      busOpenBus: this.bus.openBusValue,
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
    this.controllers = [...state.controllers];
    this.strobe = state.strobe;
    this.shiftRegs = [...state.shiftRegs];
    this.dmaCycles = state.dmaCycles ?? 0;
    this.ppuDotRemainder = state.ppuDotRemainder ?? 0;
    this.frameCount = state.frameCount ?? 0;
    this.bus.openBusValue = state.busOpenBus ?? 0;
  }
}
