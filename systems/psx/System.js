/**
 * PolyCore – PlayStation 1 system wiring for rounds 40-43.
 *
 * Connects the R3000A CPU, RAM/bus, GPU and DMA to timers (Timers.js),
 * interrupt controller (Interrupt.js), controller ports (Pads.js), SIO0/SIO1
 * (Sio.js), the CD-ROM controller (Cdrom.js) and the SPU (Spu.js):
 * - Bus map: GPU 1F801810h-1F801817h, DMA 1F801080h-1F8010FFh,
 *   INTC 1F801070h-1F801077h, Timers 1F801100h-1F80112Fh,
 *   SIO 1F801040h-1F80105Fh, CD-ROM 1F801800h-1F801803h,
 *   SPU 1F801C00h-1F801FFFh.
 * - Timer events call INTC.pulse(4/5/6); DMA's DICR bit 31 level drives
 *   INTC line 3 (DMA); SIO0 JOY_STAT.9/IRQ line drives INTC line 7 (/ACK);
 *   CD-ROM IRQ2 level (HINTMSK & HINTSTS != 0) drives INTC source 2; the
 *   SPU IRQ9 flag (SPUCNT.6/STATX.6, IRQA) drives INTC source 9.
 * - INTC drives R3000A Cause.IP2 via setInterruptLines(0x04) only while
 *   (I_STAT & I_MASK) != 0. The CPU takes the interrupt exception when
 *   Status.IEc and Status.IM2 are also set, vectors to 80000080h (BEV=0),
 *   and RFE returns to the interrupted code.
 * - Each CPU step advances timers, SIO, CD-ROM and the SPU by the returned
 *   CPU cycles (every instruction currently costs 1 cycle), syncs the Timer0
 *   dotclock divider to the GPU horizontal width, then synchronises the DMA
 *   IRQ line and INTC output. The SPU renders 44.1 kHz stereo frames every
 *   768 CPU cycles (StereoOutput callback/queue, see Spu.js).
 * - The GTE (Gte.js) is CPU-internal COP2, not a bus device. System creates
 *   it, attaches it to the CPU and saves it as blocks.gte.
 * - saveState()/loadState() wrap the CPU snapshot and the versioned GTE/SPU
 *   blocks under blocks.cpu/blocks.gte/blocks.spu (state version 2); old PSX
 *   states without a GTE or SPU block load and reset the missing engine.
 *
 * Model boundaries: no scratchpad, no GPU IRQ1, no VBlank source, no
 * cycle-accurate CPU, and DMA transfers complete synchronously inside a
 * register write (see the individual modules and README).
 */
import { PsxBus } from './Memory.js';
import { R3000A } from './R3000A.js';
import { PsxGte } from './Gte.js';
import { Gpu } from './Gpu.js';
import { PsxDma } from './Dma.js';
import { PsxTimers } from './Timers.js';
import { PsxIntc, PSX_INTC_BASE, PSX_INTC_END } from './Interrupt.js';
import { Pads } from './Pads.js';
import { PsxSio, PSX_SIO_BASE, PSX_SIO_END } from './Sio.js';
import { PsxCdrom, PSX_CDROM_BASE, PSX_CDROM_END } from './Cdrom.js';
import { PsxSpu, PSX_SPU_BASE, PSX_SPU_END } from './Spu.js';

export const PSX_GPU_BASE = 0x1f801810;
export const PSX_GPU_END = 0x1f801817;
export const PSX_DMA_BASE = 0x1f801080;
export const PSX_DMA_END = 0x1f8010ff;
export const PSX_TIMERS_BASE = 0x1f801100;
export const PSX_TIMERS_END = 0x1f80112f;
export { PSX_CDROM_BASE, PSX_CDROM_END, PSX_SPU_BASE, PSX_SPU_END };

export class PsxSystem {
  constructor(options = {}) {
    this.bus = options.bus ?? new PsxBus();
    this.gte = options.gte ?? new PsxGte();
    this.cpu = options.cpu ?? new R3000A(this.bus);
    if (typeof this.cpu.attachGte === 'function') this.cpu.attachGte(this.gte);
    else this.cpu.gte = this.gte;
    this.intc = options.intc ?? new PsxIntc();
    this.timers = options.timers ?? new PsxTimers();
    this.pads = options.pads ?? new Pads();
    this.sio = options.sio ?? new PsxSio({
      pads: this.pads,
      onIrqLine: (active) => this.intc.setLine(7, active),
    });
    this.gpu = options.gpu ?? new Gpu();
    this.dma = options.dma ?? new PsxDma({ bus: this.bus, gpu: this.gpu });
    this.cdrom = options.cdrom ?? new PsxCdrom({
      onIrqLine: (active) => this.intc.setLine(2, active),
    });
    this.spu = options.spu ?? new PsxSpu({
      onIrqLine: (active) => this.intc.setLine(9, active),
    });

    this.timers.onIrq = (timerIndex, source) => this.intc.pulse(source ?? (4 + timerIndex));
    this.sio.onIrqLine = (active) => this.intc.setLine(7, active);
    this.cdrom.onIrqLine = (active) => this.intc.setLine(2, active);
    this.spu.setIrqLineCallback((active) => this.intc.setLine(9, active));
    if (!this.sio.pads) this.sio.pads = this.pads;
    this._lastDmaIrq = false;

    this._mapDevices();
    if (typeof this.cpu.attachInterruptController === 'function') {
      this.cpu.attachInterruptController(this.intc);
    } else {
      this.intc.attachCpu(this.cpu);
    }
    this._syncDmaIrq();
    this.intc.updateCpu();
  }

  _mapDevices() {
    const map = (start, end, device, name) => {
      const existing = this.bus.regions.find((region) => region.start === start && region.end === end);
      if (existing) return;
      this.bus.mapRegion(start, end, device, name);
    };
    map(PSX_GPU_BASE, PSX_GPU_END, this.gpu, 'gpu');
    map(PSX_DMA_BASE, PSX_DMA_END, this.dma, 'dma');
    map(PSX_INTC_BASE, PSX_INTC_END, this.intc, 'intc');
    map(PSX_SIO_BASE, PSX_SIO_END, this.sio, 'sio');
    map(PSX_TIMERS_BASE, PSX_TIMERS_END, this.timers, 'timers');
    map(PSX_CDROM_BASE, PSX_CDROM_END, this.cdrom, 'cdrom');
    map(PSX_SPU_BASE, PSX_SPU_END, this.spu, 'spu');
  }

  /** GPU horizontal resolution from GP1(08h) display mode; used for Timer0 dotclock N. */
  _gpuHorizontalWidth() {
    const mode = this.gpu?.displayMode ?? 0;
    if ((mode & 0x40) !== 0) return 368;
    switch (mode & 0x03) {
      case 0: return 256;
      case 1: return 320;
      case 2: return 512;
      default: return 640;
    }
  }

  _syncDmaIrq() {
    const active = !!this.dma.irqLine;
    if (active !== this._lastDmaIrq) {
      this._lastDmaIrq = active;
      this.intc.setLine(3, active);
    }
  }

  /** Execute one CPU instruction/exception and advance devices. */
  step() {
    const cycles = this.cpu.step();
    if (cycles > 0) {
      const width = this._gpuHorizontalWidth();
      if (width !== this.timers.dotClockWidth) this.timers.setDotClockWidth(width);
      this.timers.tick(cycles);
      this.sio.tick(cycles);
      this.cdrom.tick(cycles);
      this.spu.tick(cycles);
    }
    this._syncDmaIrq();
    this.intc.updateCpu();
    return cycles;
  }

  /** Run until the CPU reaches a self-jump (`j .`) or maxSteps is reached. */
  runUntilHalt(maxSteps = 200000) {
    let steps = 0;
    while (steps < maxSteps && !this.isSelfJump()) {
      this.step();
      steps++;
    }
    return steps;
  }

  isSelfJump(pc = this.cpu.pc) {
    const address = pc >>> 0;
    const word = this.bus.read32(address);
    if ((word >>> 26) !== 2) return false;
    const target = ((((address + 4) & 0xf0000000) | ((word & 0x03ffffff) << 2)) >>> 0);
    return target === address;
  }

  /** Save the CPU snapshot and the versioned GTE/SPU blocks as one PSX state. */
  saveState() {
    return {
      system: 'PSX',
      version: 2,
      blocks: {
        cpu: this.cpu.saveState(),
        gte: this.gte.saveState(),
        spu: this.spu.saveState(),
      },
    };
  }

  /**
   * Load a PSX state. Old version-1 states without blocks.gte or blocks.spu
   * (and raw legacy CPU snapshots) still load and reset the missing engines
   * to their power-on state.
   */
  loadState(state) {
    if (!state || typeof state !== 'object') return false;
    const blocks = state.blocks && typeof state.blocks === 'object' ? state.blocks : null;
    if (blocks) {
      if (blocks.cpu) this.cpu.loadState(blocks.cpu);
      if (blocks.gte) this.gte.loadState(blocks.gte);
      else this.gte.reset();
      if (blocks.spu) this.spu.loadState(blocks.spu);
      else this.spu.reset();
    } else {
      if (state.gte) this.gte.loadState(state.gte);
      else this.gte.reset();
      if (state.spu) this.spu.loadState(state.spu);
      else this.spu.reset();
      const cpuState = state.cpu ?? state;
      if (cpuState && typeof cpuState === 'object' && !Array.isArray(cpuState)) this.cpu.loadState(cpuState);
    }
    this.intc.updateCpu();
    return true;
  }
}

export { PsxSystem as System };
