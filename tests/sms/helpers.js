// Shared helpers for SMS/GG tests.
import { Z80 } from '../../systems/sms/Z80.js';

export function makeZ80(options = {}) {
  const mem = new Uint8Array(0x10000);
  const ioReads = [];
  const ioWrites = [];
  const inputs = options.inputs || {};
  const cpu = new Z80({
    read8: (addr) => mem[addr & 0xffff],
    write8: (addr, val) => { mem[addr & 0xffff] = val & 0xff; },
    in8: (port) => {
      ioReads.push(port);
      if (options.in8) return options.in8(port);
      return inputs[port & 0xff] !== undefined ? inputs[port & 0xff] : 0xff;
    },
    out8: (port, val) => {
      ioWrites.push([port, val]);
      if (options.out8) options.out8(port, val);
    }
  });
  return { cpu, mem, ioReads, ioWrites };
}

export function loadProgram(cpu, mem, bytes, origin = 0) {
  for (let i = 0; i < bytes.length; i++) mem[(origin + i) & 0xffff] = bytes[i] & 0xff;
  cpu.pc = origin & 0xffff;
}

export function runSteps(cpu, maxSteps = 1000) {
  let cycles = 0, steps = 0;
  while (!cpu.halted && steps < maxSteps) {
    cycles += cpu.step();
    steps++;
  }
  return { cycles, steps };
}

export function runUntilPc(cpu, targetPc) {
  let cycles = 0, steps = 0;
  while (cpu.pc !== targetPc && steps < 10000) {
    cycles += cpu.step();
    steps++;
  }
  return { cycles, steps };
}
