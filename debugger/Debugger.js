/**
 * PolyCore – minimal debugger for system cores.
 *
 * Works with any system that exposes `cpu`, `ppu` (optional), `bus`,
 * `step()` and `serializeState()` (currently the NES core).
 */
import { disassemble6502 } from './disassemble6502.js';

export class Debugger {
  /** @param {object} system running system instance (e.g. Nes) */
  constructor(system) {
    if (!system || !system.cpu) throw new TypeError('Debugger needs a system with a cpu');
    this.system = system;
    /** @type {Set<number>} */
    this.breakpoints = new Set();
  }

  get cpu() {
    return this.system.cpu;
  }

  /** Snapshot of CPU and PPU state for the debugger UI. */
  state() {
    const cpu = this.system.cpu;
    const ppu = this.system.ppu;
    return {
      a: cpu.a,
      x: cpu.x,
      y: cpu.y,
      sp: cpu.sp,
      p: cpu.p,
      pc: cpu.pc,
      cycles: cpu.cycles,
      instructions: cpu.instructions,
      scanline: ppu ? ppu.scanline : null,
      dot: ppu ? ppu.dot : null,
      frame: ppu ? ppu.frame : null,
    };
  }

  read8(address) {
    return this.system.bus.read8(address & 0xffff);
  }

  write8(address, value) {
    this.system.bus.write8(address & 0xffff, value & 0xff);
  }

  /** Disassemble `count` instructions starting at address (default: PC). */
  disassemble(address = this.system.cpu.pc, count = 1) {
    const result = [];
    let pc = address & 0xffff;
    for (let i = 0; i < count; i++) {
      const instruction = disassemble6502((addr) => this.read8(addr), pc);
      result.push(instruction);
      pc = instruction.next;
    }
    return result;
  }

  setBreakpoint(address) {
    const value = address & 0xffff;
    this.breakpoints.add(value);
    return value;
  }

  clearBreakpoint(address) {
    return this.breakpoints.delete(address & 0xffff);
  }

  hasBreakpoint(address) {
    return this.breakpoints.has(address & 0xffff);
  }

  /** Execute one CPU instruction through the system (advances PPU/APU too). */
  step() {
    return this.system.step();
  }

  /** Run until PC reaches a breakpoint. */
  runUntilBreakpoint(maxInstructions = 1_000_000) {
    let executed = 0;
    while (executed < maxInstructions) {
      if (this.breakpoints.has(this.cpu.pc & 0xffff)) {
        return { hit: true, address: this.cpu.pc, executed };
      }
      this.system.step();
      executed++;
    }
    return { hit: false, address: this.cpu.pc, executed };
  }
}
