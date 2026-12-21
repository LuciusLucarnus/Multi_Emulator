/**
 * PolyCore – shared CPU helper base.
 *
 * System CPUs (6502, LR35902, Z80, 65816, ...) extend this class and
 * implement `step()`, `reset()` and optionally `saveState()`/`loadState()`.
 * It holds a memory bus, a cycle counter and the most common bus helpers.
 */
export class CpuBase {
  /**
   * @param {import('./MemoryBus.js').MemoryBus|null} bus
   * @param {{name?:string}} [options]
   */
  constructor(bus = null, options = {}) {
    this.name = options.name ?? this.constructor.name;
    this.bus = bus;
    /** Total clock cycles executed since power-on. */
    this.cycles = 0;
    /** Number of instructions executed since power-on. */
    this.instructions = 0;
    this.halted = false;
  }

  /** Attach or replace the memory bus. */
  connectBus(bus) {
    this.bus = bus;
  }

  read8(address) {
    return this.bus ? this.bus.read8(address) : 0;
  }

  write8(address, value) {
    if (this.bus) this.bus.write8(address, value & 0xff);
  }

  /** Little-endian 16-bit read (wraps at 64 KiB). */
  read16(address) {
    return this.read8(address) | (this.read8((address + 1) & 0xffff) << 8);
  }

  write16(address, value) {
    this.write8(address, value & 0xff);
    this.write8((address + 1) & 0xffff, (value >> 8) & 0xff);
  }

  /** Add elapsed clock cycles. */
  tick(cycles = 1) {
    this.cycles += cycles;
  }

  /** Execute one instruction and return the number of cycles it took. */
  step() {
    throw new Error(`${this.name}.step() is not implemented`);
  }

  reset() {
    throw new Error(`${this.name}.reset() is not implemented`);
  }

  /** Helper: was a 0xHH00 page boundary crossed between two addresses? */
  static pageCrossed(a, b) {
    return (a & 0xff00) !== (b & 0xff00);
  }

  /** Helper: sign-extend an 8-bit value to a signed integer. */
  static signExtend8(value) {
    return (value & 0x80) ? (value | ~0xff) : value;
  }

  /** Snapshot of the base state (subclasses extend this). */
  saveState() {
    return { cycles: this.cycles, instructions: this.instructions, halted: this.halted };
  }

  loadState(state) {
    this.cycles = state.cycles ?? 0;
    this.instructions = state.instructions ?? 0;
    this.halted = state.halted ?? false;
  }
}
