import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { NesAdapter, toNesButtons, disassemble6502 } from '../src/nes-adapter.js';
import { createCore } from '../src/core-registry.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';
import { makeInesRom, assembleNesRom } from '../../tests/helpers/fixtures.js';

const NES = findSystem('nes');
const DEMO_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-demo.nes', import.meta.url)));

async function bootDemo(opts = {}) {
  return createCore({ system: NES, rom: DEMO_ROM, options: { audio: true }, ...opts });
}

/** Small NROM test program: LDA #$42 / STA $10 / loop: INC $11 / JMP loop. */
function makeProgram() {
  const { rom, symbols } = assembleNesRom(
    'reset:\n' +
      '  LDA #$42\n' +
      '  STA $10\n' +
      'loop:\n' +
      '  INC $11\n' +
      '  JMP loop\n',
  );
  return { rom, symbols, reset: symbols.get('RESET'), loop: symbols.get('LOOP') };
}

// ------------------------------------------------------------------ helpers

test('toNesButtons maps the frontend mask to the NES controller byte', () => {
  assert.equal(toNesButtons(0), 0);
  assert.equal(toNesButtons(INPUT_BITS.A), 0x01);
  assert.equal(toNesButtons(INPUT_BITS.B), 0x02);
  assert.equal(toNesButtons(INPUT_BITS.SELECT), 0x04);
  assert.equal(toNesButtons(INPUT_BITS.START), 0x08);
  assert.equal(toNesButtons(INPUT_BITS.UP), 0x10);
  assert.equal(toNesButtons(INPUT_BITS.DOWN), 0x20);
  assert.equal(toNesButtons(INPUT_BITS.LEFT), 0x40);
  assert.equal(toNesButtons(INPUT_BITS.RIGHT), 0x80);
  assert.equal(toNesButtons(INPUT_BITS.RIGHT | INPUT_BITS.UP | INPUT_BITS.A), 0x91);
  assert.equal(toNesButtons(INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R), 0);
});

test('disassemble6502 formats all addressing modes and illegal opcodes', () => {
  const bytes = [
    0xa9, 0x12, // LDA #$12
    0x85, 0x10, // STA $10
    0xbd, 0x34, 0x12, // LDA $1234,X
    0xb1, 0x20, // LDA ($20),Y
    0xa1, 0x30, // LDA ($30,X)
    0xd0, 0xfe, // BNE $800B (from $800B: +2-2)
    0x6c, 0x34, 0x12, // JMP ($1234)
    0x0a, // ASL A
    0x60, // RTS
    0x96, 0x05, // STX $05,Y
    0x1a, // illegal -> NOP
  ];
  const read = (address) => bytes[address - 0x8000] ?? 0;
  const lines = [];
  let pc = 0x8000;
  while (pc < 0x8000 + bytes.length) {
    const line = disassemble6502(read, pc);
    lines.push(line.text);
    assert.equal(line.address, pc);
    assert.equal(line.length, line.bytes.length);
    assert.equal(line.bytes[0], read(pc));
    pc += line.length;
  }
  assert.deepEqual(lines, [
    'LDA #$12',
    'STA $10',
    'LDA $1234,X',
    'LDA ($20),Y',
    'LDA ($30,X)',
    'BNE $800B',
    'JMP ($1234)',
    'ASL A',
    'RTS',
    'STX $05,Y',
    'NOP',
  ]);
});

// ------------------------------------------------------------------ construction / video

test('createCore returns a real NES core for an iNES ROM and rejects bad ROMs', async () => {
  const core = await bootDemo();
  assert.equal(core instanceof NesAdapter, true);
  assert.equal(core.coreInfo.mock, false);
  assert.equal(core.coreInfo.name, 'NES');
  assert.equal(core.coreInfo.capabilities.debugger, true);
  assert.deepEqual(core.getScreenSize(), { width: 256, height: 240 });
  assert.equal(core.getMemorySize(), 0x10000);
  assert.ok(Math.abs(core.fps - 60.0988) < 0.01, `fps ${core.fps}`);
  assert.equal(core.getAudioSampleRate(), 44100);
  assert.equal(core.isHalted(), false);

  assert.throws(() => new NesAdapter({ system: NES, rom: new Uint8Array([1, 2, 3]) }), /Unknown ROM format/);
  assert.throws(() => new NesAdapter({ system: NES }), /needs an iNES ROM/);
  await assert.rejects(() => createCore({ system: NES, rom: makeInesRom({ mapper: 1 }) }), /mapper 1 is not supported/);
  // Custom sample rate is honoured.
  const custom = new NesAdapter({ system: NES, rom: DEMO_ROM, sampleRate: 48000 });
  assert.equal(custom.getAudioSampleRate(), 48000);
});

test('runFrame advances frames, cycles, instructions and drains audible samples', async () => {
  const core = await bootDemo();
  core.drainAudio();
  const before = core.getDebugSnapshot();
  assert.equal(before.frames, 0);

  const result = core.runFrame(0);
  assert.equal(result.stopped, 'frame');
  assert.equal(result.breakpoint, null);
  assert.equal(result.frames, 1);
  assert.ok(result.cycles > 29000 && result.cycles < 31000, `cycles ${result.cycles}`);
  assert.ok(result.instructions > 1000, `instructions ${result.instructions}`);
  assert.equal(result.ticks, core.getDebugSnapshot().ticks);
  assert.equal(core.isHalted(), false);

  const samples = core.drainAudio();
  assert.ok(samples instanceof Float32Array);
  assert.ok(samples.length > 700 && samples.length < 800, `samples ${samples.length}`);
  assert.ok(samples.every((value) => value === 0), 'demo ROM never writes APU registers');
  assert.equal(core.drainAudio().length, 0);

  const second = core.runFrame(0);
  assert.equal(second.frames, 2);
  assert.equal(second.ticks, result.ticks + second.cycles);

  const custom = new NesAdapter({ system: NES, rom: DEMO_ROM, sampleRate: 48000 });
  custom.drainAudio();
  custom.runFrame(0);
  const customSamples = custom.drainAudio();
  assert.ok(customSamples.length > 780 && customSamples.length < 830, `48 kHz samples ${customSamples.length}`);
});

test('framebuffer is a Uint8ClampedArray copy that tracks the PPU output', async () => {
  const core = await bootDemo();
  const fb = core.getFramebuffer();
  assert.equal(fb instanceof Uint8ClampedArray, true);
  assert.equal(fb.length, 256 * 240 * 4);
  assert.equal(core.getFramebuffer(), fb, 'same buffer object across calls (ImageData-friendly)');

  for (let i = 0; i < 4; i++) core.runFrame(0);
  for (let i = 3; i < fb.length; i += 4) {
    assert.equal(fb[i], 255, `pixel ${(i - 3) / 4} is opaque`);
  }
  const colors = new Set();
  for (let i = 0; i < fb.length; i += 4) colors.add((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]);
  assert.ok(colors.size >= 6, `expected at least 6 palette colours, got ${colors.size}`);
  assert.deepEqual([...fb], [...core.nes.ppu.framebuffer], 'adapter buffer mirrors the PPU framebuffer');
  assert.deepEqual(fb, core.getFramebuffer());
});

test('input mask reaches the NES controller and moves the demo sprite', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 4; i++) core.runFrame(0);
  assert.deepEqual([...core.readMemory(0x00, 2)], [50, 99]);

  for (let i = 0; i < 5; i++) core.runFrame(INPUT_BITS.RIGHT);
  assert.deepEqual([...core.readMemory(0x00, 2)], [55, 99]);

  for (let i = 0; i < 3; i++) core.runFrame(INPUT_BITS.LEFT | INPUT_BITS.DOWN);
  assert.deepEqual([...core.readMemory(0x00, 2)], [52, 102]);

  for (let i = 0; i < 2; i++) core.runFrame(INPUT_BITS.UP);
  assert.deepEqual([...core.readMemory(0x00, 2)], [52, 100]);

  // X/Y/L/R have no NES equivalent and must not move the ship.
  for (let i = 0; i < 3; i++) core.runFrame(INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R);
  assert.deepEqual([...core.readMemory(0x00, 2)], [52, 100]);

  core.runFrame(0);
  assert.deepEqual([...core.readMemory(0x00, 2)], [52, 100]);
  assert.equal(core.getDebugSnapshot().inputMask, 0);

  // A/B/Select/Start are latched in the snapshot mask for the debugger.
  core.runFrame(INPUT_BITS.A | INPUT_BITS.START | INPUT_BITS.RIGHT);
  assert.equal(core.getDebugSnapshot().inputMask, INPUT_BITS.A | INPUT_BITS.START | INPUT_BITS.RIGHT);
  assert.equal(toNesButtons(core.getDebugSnapshot().inputMask), 0x01 | 0x08 | 0x80);
});

// ------------------------------------------------------------------ debugger

test('debug snapshot exposes 6502 registers, flags, counters and memory access', async () => {
  const { rom, reset, loop } = makeProgram();
  const core = await createCore({ system: NES, rom });
  const snap = core.getDebugSnapshot();
  assert.equal(snap.core, 'nes');
  assert.equal(snap.coreName, 'NES 6502');
  assert.equal(snap.arch, '6502');
  assert.equal(snap.system, 'nes');
  assert.equal(snap.registers.PC, reset);
  assert.equal(snap.registers.A, 0);
  assert.equal(snap.registers.X, 0);
  assert.equal(snap.registers.Y, 0);
  assert.equal(snap.registers.P, 0x24);
  assert.equal(snap.registers.SP, 0xfd);
  assert.deepEqual(snap.flags, { n: false, v: false, d: false, i: true, z: false, c: false });
  assert.equal(snap.halted, false);
  assert.equal(snap.haltReason, null);
  assert.equal(snap.frames, 0);
  assert.ok(snap.ticks >= 7);
  assert.equal(snap.romSize, rom.length);
  assert.match(snap.romHash, /^[0-9A-F]{8}$/);
  assert.deepEqual(snap.mapper, { id: 0, name: 'NROM' });
  assert.equal(snap.region, 'ntsc');
  assert.equal(snap.memorySize, 0x10000);
  assert.equal(snap.ppu.frame, 0);
  assert.equal(snap.ppu.scanline, 0);

  // stepInstruction executes exactly one instruction and ignores breakpoints.
  core.setBreakpoints([reset]);
  const step = core.stepInstruction();
  assert.equal(step.executed, true);
  assert.equal(step.halted, false);
  assert.equal(step.cycles, 2);
  assert.equal(step.pc, reset + 2);
  assert.equal(step.text, 'STA $10');
  const after = core.getDebugSnapshot();
  assert.equal(after.registers.A, 0x42);
  assert.equal(after.flags.n, false);
  assert.equal(after.flags.z, false);

  core.stepInstruction(); // STA $10
  core.stepInstruction(); // INC $11 (loop)
  assert.equal(core.getDebugSnapshot().registers.PC, loop + 2);
  assert.equal([...core.readMemory(0x11, 1)][0], 1);
  core.stepInstruction(); // JMP loop
  assert.equal(core.getDebugSnapshot().registers.PC, loop);
  assert.equal(core.drainAudio().length, 0, 'stepping discards generated samples');

  // RAM mirrors, PRG ROM and copy semantics.
  assert.equal(core.readMemory(0x0010, 1)[0], 0x42);
  assert.equal(core.readMemory(0x0810, 1)[0], 0x42);
  const vector = core.readMemory(0xfffc, 2);
  assert.deepEqual([...vector], [reset & 0xff, (reset >> 8) & 0xff]);
  vector[0] = 0;
  assert.deepEqual([...core.readMemory(0xfffc, 1)], [reset & 0xff]);
  assert.equal(core.readMemory(0xffff, 4).length, 1);
  assert.equal(core.readMemory(0, 0).length, 0);
  assert.equal(core.readMemory(0x8000, 1)[0], 0xa9);
});

test('disassemble and disassembleAround work on the real CPU memory', async () => {
  const bytes = [
    0xa9, 0x12, // $8000 LDA #$12
    0x85, 0x10, // $8002 STA $10
    0xbd, 0x34, 0x12, // $8004 LDA $1234,X
    0xb1, 0x20, // $8007 LDA ($20),Y
    0xd0, 0xfe, // $8009 BNE $8009
    0x60, // $800B RTS
  ];
  const prg = new Uint8Array(16384);
  prg.fill(0xea);
  prg.set(bytes, 0);
  prg[0x3ffa] = 0x00;
  prg[0x3ffb] = 0x80;
  prg[0x3ffc] = 0x00;
  prg[0x3ffd] = 0x80;
  prg[0x3ffe] = 0x00;
  prg[0x3fff] = 0x80;
  const rom = makeInesRom({ prg, chr: new Uint8Array(8192) });
  const core = await createCore({ system: NES, rom });
  assert.equal(core.getDebugSnapshot().registers.PC, 0x8000);

  const lines = core.disassemble(0x8000, 6);
  assert.deepEqual(lines.map((l) => l.text), [
    'LDA #$12',
    'STA $10',
    'LDA $1234,X',
    'LDA ($20),Y',
    'BNE $8009',
    'RTS',
  ]);
  assert.deepEqual(lines[2].bytes, [0xbd, 0x34, 0x12]);
  assert.equal(lines[2].length, 3);
  for (let i = 1; i < lines.length; i++) assert.equal(lines[i].address, lines[i - 1].address + lines[i - 1].length);

  // Window around $8004: two instructions before, PC highlighted, two after.
  const around = core.disassembleAround(0x8004, 2, 2);
  assert.equal(around[0].address, 0x8000);
  assert.equal(around.findIndex((l) => l.address === 0x8004), 2);
  assert.equal(around.length, 2 + 1 + 2);
  assert.deepEqual(around.map((l) => l.text), ['LDA #$12', 'STA $10', 'LDA $1234,X', 'LDA ($20),Y', 'BNE $8009']);
  for (let i = 1; i < around.length; i++) assert.equal(around[i].address, around[i - 1].address + around[i - 1].length);

  // With before = 0 the window starts exactly at PC.
  const atStart = core.disassembleAround(0x8000, 0, 1);
  assert.equal(atStart[0].address, 0x8000);
  assert.equal(atStart.length, 2);
  assert.deepEqual(atStart.map((l) => l.text), ['LDA #$12', 'STA $10']);

  // At address 0 there is nothing before PC without wrapping.
  const atZero = core.disassembleAround(0, 3, 2);
  assert.equal(atZero[0].address, 0);
  assert.equal(atZero.length, 3);
  assert.ok(atZero[1].address < 0x10 && atZero[2].address < 0x10);

  // Mid-PC with a broken boundary still returns a valid window starting at PC.
  const atMid = core.disassembleAround(0x8001, 3, 1);
  assert.ok(atMid.some((l) => l.address === 0x8001));
  assert.equal(atMid.length, atMid.findIndex((l) => l.address === 0x8001) + 1 + 1);
});

test('breakpoints stop runFrame before the instruction and resume past them once', async () => {
  const { rom, reset, loop } = makeProgram();
  const core = await createCore({ system: NES, rom });
  assert.equal(core.getDebugSnapshot().registers.PC, reset);
  core.setBreakpoints([loop, -1, 1.5, '0x20', 0x0100, 0xffff]);
  assert.deepEqual(core.getBreakpoints(), [0x20, 0x100, loop, 0xffff]);
  core.setBreakpoints([loop]);

  const first = core.runFrame(0);
  assert.equal(first.stopped, 'breakpoint');
  assert.equal(first.breakpoint, loop);
  assert.equal(first.instructions, 2, 'LDA #$42 and STA $10 ran before the breakpoint');
  assert.equal(first.frames, 0);
  assert.equal(core.getDebugSnapshot().registers.PC, loop);
  assert.equal([...core.readMemory(0x10, 1)][0], 0x42);
  assert.equal([...core.readMemory(0x11, 1)][0], 0);

  // Resume: the breakpoint at the same PC is skipped once; INC $11 and JMP loop
  // run, then the loop head stops the frame again.
  const second = core.runFrame(0);
  assert.equal(second.stopped, 'breakpoint');
  assert.equal(second.breakpoint, loop);
  assert.equal(second.instructions, 2, 'INC $11 + JMP loop');
  assert.equal(second.frames, 0);
  assert.equal([...core.readMemory(0x11, 1)][0], 1);

  // stepInstruction executes the instruction at the breakpoint (PC -> JMP loop).
  const step = core.stepInstruction(); // INC $11 at loop
  assert.equal(step.pc, loop + 2);
  assert.equal([...core.readMemory(0x11, 1)][0], 2);
  // Resuming runs JMP loop and lands on the breakpoint again after one instruction.
  const back = core.runFrame(0);
  assert.equal(back.stopped, 'breakpoint');
  assert.equal(back.breakpoint, loop);
  assert.equal(back.instructions, 1);

  // Clearing the breakpoint lets a whole frame run.
  core.setBreakpoints([]);
  const full = core.runFrame(0);
  assert.equal(full.stopped, 'frame');
  assert.equal(full.frames, 1);
  assert.ok(full.cycles > 25000);

  assert.deepEqual(core.getBreakpoints(), []);
  assert.equal(core.runFrame(0).stopped, 'frame');
});

// ------------------------------------------------------------------ save states / reset

test('saveState/loadState round-trip through JSON and resume deterministically', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 6; i++) core.runFrame(0);
  const saved = JSON.parse(JSON.stringify(core.saveState()));
  assert.equal(saved.system, 'nes');
  assert.equal(saved.version, 1);
  assert.equal(saved.ram.length, 2048);
  assert.equal(saved.ppu.vram.length, 4096);
  const savedSnap = core.getDebugSnapshot();
  const savedRam = [...core.readMemory(0x00, 4)];
  const savedTicks = savedSnap.ticks;

  for (let i = 0; i < 5; i++) core.runFrame(INPUT_BITS.RIGHT);
  const expectedFb = Uint8Array.from(core.getFramebuffer());
  const expectedRam = [...core.readMemory(0x00, 4)];
  assert.deepEqual(expectedRam.slice(0, 2), [55, 99]);

  core.loadState(saved);
  assert.deepEqual([...core.readMemory(0x00, 4)], savedRam);
  const restored = core.getDebugSnapshot();
  assert.equal(restored.frames, savedSnap.frames);
  assert.equal(restored.ticks, savedTicks);
  assert.equal(restored.registers.PC, savedSnap.registers.PC);
  assert.equal(restored.registers.A, savedSnap.registers.A);

  for (let i = 0; i < 5; i++) core.runFrame(INPUT_BITS.RIGHT);
  assert.deepEqual([...core.readMemory(0x00, 4)], expectedRam);
  assert.deepEqual([...core.getFramebuffer()], [...expectedFb]);
  assert.ok(core.getDebugSnapshot().ticks > savedTicks);

  // Breakpoints survive loadState; invalid states throw readable errors.
  core.setBreakpoints([0x8000, 0xC123]);
  core.loadState(saved);
  assert.deepEqual(core.getBreakpoints(), [0x8000, 0xC123]);
  assert.throws(() => core.loadState(null), /Not an NES save state/);
  assert.throws(() => core.loadState({ system: 'gb' }), /Not an NES save state/);
  assert.throws(() => core.loadState({ system: 'nes' }), /incomplete/);
  assert.equal(core.drainAudio().length, 0);
});

test('reset clears CPU, RAM, counters and keeps the ROM; loadROM swaps the cartridge', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 4; i++) core.runFrame(INPUT_BITS.RIGHT);
  assert.ok(core.readMemory(0x00, 1)[0] > 50);
  const hash = core.getDebugSnapshot().romHash;

  core.reset();
  const snap = core.getDebugSnapshot();
  assert.equal(snap.frames, 0);
  assert.equal(snap.registers.A, 0);
  assert.equal(snap.registers.SP, 0xfd);
  assert.equal(snap.registers.P, 0x24);
  assert.equal(snap.halted, false);
  const vector = core.readMemory(0xfffc, 2);
  assert.equal(snap.registers.PC, vector[0] | (vector[1] << 8));
  assert.equal(core.readMemory(0x00, 1)[0], 0);
  assert.equal(snap.romHash, hash);
  assert.equal(core.drainAudio().length, 0);
  assert.equal(core.runFrame(0).frames, 1);

  const { rom, reset } = makeProgram();
  core.loadROM(rom);
  const swapped = core.getDebugSnapshot();
  assert.equal(swapped.registers.PC, reset);
  assert.equal(swapped.frames, 0);
  assert.notEqual(swapped.romHash, hash);
  assert.equal(swapped.romSize, rom.length);
});
