import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { NesAdapter, toNesButtons, disassemble6502, APU_HISTORY_FRAMES } from '../src/nes-adapter.js';
import { renderNesScreen, nesMapperLookup, nesMapperLookupRows } from '../../debugger/src/nes-graphics.js';
import { createCore } from '../src/core-registry.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';
import { NES_PALETTE_RGB, mapperSupportTable } from '../../systems/nes/index.js';
import { makeInesRom, assembleNesRom, bytesEqual } from '../../tests/helpers/fixtures.js';
import { ROM_CATALOG } from '../src/rom-catalog.js';

const fbBytes = (core) => Uint8Array.from(core.getFramebuffer());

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
  await assert.rejects(
    () => createCore({ system: NES, rom: makeInesRom({ mapper: 8 }) }),
    (error) => {
      assert.match(error.message, /mapper 8 is not supported/);
      const list = error.message.split('supported mappers:')[1] ?? '';
      assert.match(error.message, /supported mappers:/);
      for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 48, 64, 66, 67, 68, 69, 71, 85, 111, 158, 159, 210, 215, 232]) {
        assert.match(list, new RegExp(`(^|[^0-9])${id}([^0-9]|$)`), `supported list includes ${id}`);
      }
      assert.doesNotMatch(list, /(^|[^0-9])8([^0-9]|$)/, 'unsupported mapper 8 is not listed');
      return true;
    },
  );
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
  assert.equal(snap.ticks, 0);
  assert.equal(snap.instructions, 0);
  assert.equal(snap.romSize, rom.length);
  assert.match(snap.romHash, /^[0-9A-F]{8}$/);
  assert.deepEqual(snap.mapper, { id: 0, name: 'NROM', irqRevision: null });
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
  assert.equal(saved.version, 2);
  assert.equal(saved.block.tag, 'NES2');
  assert.equal(saved.block.version, 1);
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
  assert.equal(snap.ticks, 0, 'ticks restart at 0 after reset');
  assert.equal(snap.instructions, 0);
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
  assert.equal(swapped.ticks, 0);
  assert.notEqual(swapped.romHash, hash);
  assert.equal(swapped.romSize, rom.length);
});

// ------------------------------------------------------------------ BRK / JAM halt

test('BRK stops the frame with stopped:brk, then the CPU continues at the IRQ vector', async () => {
  const { rom, symbols } = assembleNesRom(
    'reset:\n' +
      '  LDA #$01\n' +
      '  STA $10\n' +
      'brkpoint:\n' +
      '  BRK\n' +
      '  NOP\n' +
      '  LDA #$02\n' +
      '  STA $11\n' +
      'loop:\n' +
      '  JMP loop\n' +
      'handler:\n' +
      '  INC $12\n' +
      '  RTI\n',
    { irq: 'handler' },
  );
  const brkAt = symbols.get('BRKPOINT');
  const handler = symbols.get('HANDLER');
  const loop = symbols.get('LOOP');

  const core = await createCore({ system: NES, rom });
  const first = core.runFrame(0);
  assert.equal(first.stopped, 'brk');
  assert.equal(first.brk, brkAt);
  assert.equal(first.breakpoint, null);
  assert.equal(first.frames, 0, 'BRK stops the frame early');
  assert.equal(first.instructions, 3, 'LDA, STA and BRK');
  assert.equal(first.cycles, 12, '2 + 3 + 7 cycles');
  assert.equal(core.isHalted(), false);
  assert.equal(core.getDebugSnapshot().halted, false);
  assert.equal(core.getDebugSnapshot().haltReason, null);
  assert.equal(core.getDebugSnapshot().registers.PC, handler);
  assert.equal(core.readMemory(0x10, 1)[0], 1);
  assert.equal(core.readMemory(0x11, 1)[0], 0);

  // Emulation is not frozen: the next frame runs the handler, RTI and the rest.
  const second = core.runFrame(0);
  assert.equal(second.stopped, 'frame');
  assert.equal(second.frames, 1);
  assert.equal(core.readMemory(0x11, 1)[0], 2, 'code after BRK runs');
  assert.equal(core.readMemory(0x12, 1)[0], 1, 'IRQ handler ran');
  assert.equal(core.isHalted(), false);
  assert.equal(core.getDebugSnapshot().registers.PC, loop);
  assert.ok(second.ticks > first.ticks);

  // A breakpoint on the BRK address wins first, then resumes into BRK.
  const withBp = await createCore({ system: NES, rom });
  withBp.setBreakpoints([brkAt]);
  const stoppedBefore = withBp.runFrame(0);
  assert.equal(stoppedBefore.stopped, 'breakpoint');
  assert.equal(stoppedBefore.breakpoint, brkAt);
  assert.equal(stoppedBefore.brk, null);
  const resumed = withBp.runFrame(0);
  assert.equal(resumed.stopped, 'brk');
  assert.equal(resumed.brk, brkAt);

  // stepInstruction reports BRK too and leaves the CPU running.
  const stepper = await createCore({ system: NES, rom });
  stepper.stepInstruction(); // LDA #$01
  stepper.stepInstruction(); // STA $10
  const step = stepper.stepInstruction(); // BRK
  assert.equal(step.executed, true);
  assert.equal(step.halted, false);
  assert.equal(step.brk, true);
  assert.equal(step.brkAddress, brkAt);
  assert.equal(step.pc, handler);
  assert.equal(stepper.isHalted(), false);
  const next = stepper.stepInstruction(); // INC $12
  assert.equal(next.brk, false);
  assert.equal(next.brkAddress, null);
  assert.equal(stepper.readMemory(0x12, 1)[0], 1);
});

test('JAM freezes the 6502: isHalted, stopped:halt with 0 cycles until reset', async () => {
  const prg = new Uint8Array(16384).fill(0xea);
  prg.set([0xa9, 0x05, 0x8d, 0x10, 0x00, 0x02], 0); // LDA #$05 / STA $0010 / JAM
  prg[0x3ffa] = 0x00;
  prg[0x3ffb] = 0x80;
  prg[0x3ffc] = 0x00;
  prg[0x3ffd] = 0x80;
  prg[0x3ffe] = 0x00;
  prg[0x3fff] = 0x80;
  const rom = makeInesRom({ prg, chr: new Uint8Array(8192) });
  const core = await createCore({ system: NES, rom });
  const first = core.runFrame(0);
  assert.equal(first.stopped, 'halt');
  assert.equal(first.breakpoint, null);
  assert.equal(first.brk, null);
  assert.equal(first.cycles, 8, 'LDA #$05 (2) + STA abs (4) + JAM (2, then frozen)');
  assert.equal(first.instructions, 3);
  assert.equal(first.frames, 1);
  assert.equal(first.ticks, 8);
  assert.equal(core.isHalted(), true);
  assert.equal(core.nes.cpu.halted, true);
  const snap = core.getDebugSnapshot();
  assert.equal(snap.halted, true);
  assert.equal(snap.haltReason, 'halt');
  assert.equal(snap.registers.PC, 0x8005, 'PC stays on the JAM opcode');
  assert.equal(core.disassemble(0x8005, 1)[0].text, 'JAM');
  assert.equal(core.readMemory(0x10, 1)[0], 5);

  // Halted cores keep producing frames without CPU cycles or audio.
  core.drainAudio();
  const second = core.runFrame(0);
  assert.equal(second.stopped, 'halt');
  assert.equal(second.cycles, 0);
  assert.equal(second.instructions, 0);
  assert.equal(second.frames, 2);
  assert.equal(second.ticks, 8, 'halted frames add no cycles');
  assert.equal(core.drainAudio().length, 0);

  // Stepping does nothing while halted; state save/load keeps the halt.
  const blocked = core.stepInstruction();
  assert.equal(blocked.executed, false);
  assert.equal(blocked.halted, true);
  assert.equal(blocked.brk, false);
  assert.equal(blocked.cycles, 0);
  assert.equal(blocked.pc, 0x8005);
  assert.equal(blocked.text, 'JAM');
  const saved = JSON.parse(JSON.stringify(core.saveState()));
  core.reset();
  assert.equal(core.isHalted(), false);
  assert.equal(core.getDebugSnapshot().halted, false);
  assert.equal(core.getDebugSnapshot().haltReason, null);
  assert.equal(core.getDebugSnapshot().ticks, 0);
  core.loadState(saved);
  assert.equal(core.isHalted(), true);
  assert.equal(core.getDebugSnapshot().haltReason, 'halt');
  core.reset();
  assert.equal(core.isHalted(), false);
  const restarted = core.stepInstruction(); // LDA #$05
  assert.equal(restarted.executed, true);
  assert.equal(restarted.halted, false);
});

// ------------------------------------------------------------------ graphics views

test('getGraphicsSnapshot returns side-effect-free PPU memory copies', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 4; i++) core.runFrame(0);
  const ppu = core.nes.ppu;
  const before = core.getDebugSnapshot().ppu;
  const gfx = core.getGraphicsSnapshot();
  assert.equal(gfx.nametables instanceof Uint8Array, true);
  assert.equal(gfx.nametables.length, 2048);
  assert.equal(gfx.nametables2 instanceof Uint8Array, true);
  assert.equal(gfx.nametables2.length, 2048);
  assert.equal(gfx.pattern instanceof Uint8Array, true);
  assert.equal(gfx.pattern.length, 0x2000);
  assert.equal(gfx.oam instanceof Uint8Array, true);
  assert.equal(gfx.oam.length, 256);
  assert.equal(gfx.palette instanceof Uint8Array, true);
  assert.equal(gfx.palette.length, 32);
  assert.equal(gfx.paletteRgb instanceof Uint8Array, true);
  assert.equal(gfx.paletteRgb.length, 192);
  assert.equal(bytesEqual(gfx.paletteRgb, NES_PALETTE_RGB), true);
  assert.equal(gfx.mirroring, 'vertical');
  assert.equal(gfx.chrRam, false);
  // Live scroll state from t/x (demo is not scrolled).
  assert.equal(gfx.scrollX, ((ppu.t & 0x1f) << 3) | (ppu.x & 7));
  assert.equal(gfx.scrollY, (((ppu.t >> 5) & 0x1f) << 3) | ((ppu.t >> 12) & 7));
  assert.equal(gfx.scrollNtX, (ppu.t >> 10) & 1);
  assert.equal(gfx.scrollNtY, (ppu.t >> 11) & 1);
  assert.equal(gfx.scrollX, 0);
  assert.equal(gfx.scrollY, 0);

  // Every byte matches the live PPU memory.
  for (let i = 0; i < 2048; i++) {
    assert.equal(gfx.nametables[i], ppu.vram[i], `nametable ${i}`);
    assert.equal(gfx.nametables2[i], ppu.vram[0x800 + i], `four-screen nametable bank ${i}`);
  }
  for (let i = 0; i < 0x2000; i++) assert.equal(gfx.pattern[i], ppu.ppuBusRead(i), `pattern ${i}`);
  for (let i = 0; i < 256; i++) assert.equal(gfx.oam[i], ppu.oam[i], `oam ${i}`);
  for (let i = 0; i < 32; i++) {
    assert.equal(gfx.palette[i], ppu.palette[ppu.paletteIndex(0x3f00 + i)] & 0x3f, `palette ${i}`);
  }
  // Real demo data is in there: CHR tiles and a nametable written by the ROM.
  assert.ok(gfx.pattern.some((value) => value !== 0), 'CHR ROM is not empty');
  assert.ok(gfx.nametables.some((value) => value !== 0), 'nametable has tile data');
  // Side-effect free: PPU registers, position and status are unchanged.
  assert.deepEqual(core.getDebugSnapshot().ppu, before);
  assert.equal(ppu.v, before.v);
  assert.equal(ppu.w, before.w);

  // Returned arrays are copies: mutating them must not touch the core.
  const vramCopy = ppu.vram.slice();
  const oamCopy = ppu.oam.slice();
  const paletteCopy = ppu.palette.slice();
  const chrCopy = gfx.pattern.slice();
  gfx.nametables.fill(0xaa);
  gfx.nametables2.fill(0xbb);
  gfx.pattern.fill(0x55);
  gfx.oam.fill(0x99);
  gfx.palette.fill(0x11);
  gfx.paletteRgb.fill(0x22);
  assert.equal(bytesEqual(ppu.vram, vramCopy), true);
  assert.equal(bytesEqual(ppu.oam, oamCopy), true);
  assert.equal(bytesEqual(ppu.palette, paletteCopy), true);
  const fresh = core.getGraphicsSnapshot();
  assert.equal(bytesEqual(fresh.pattern, chrCopy), true);
  assert.equal(bytesEqual(fresh.paletteRgb, NES_PALETTE_RGB), true);

  // Palette folding: $3F10/$3F14/$3F18/$3F1C mirror $3F00/$04/$08/$0C.
  ppu.paletteWrite(0x3f00, 0x0f);
  ppu.paletteWrite(0x3f04, 0x21);
  ppu.paletteWrite(0x3f0c, 0x30);
  ppu.paletteWrite(0x3f10, 0x2a);
  ppu.paletteWrite(0x3f11, 0x16);
  ppu.paletteWrite(0x3f1c, 0x12);
  const pal = core.getGraphicsSnapshot().palette;
  assert.equal(pal[0x00], 0x2a, '$3F10 overwrote the universal backdrop');
  assert.equal(pal[0x10], 0x2a, 'sprite backdrop mirrors $3F00');
  assert.equal(pal[0x04], 0x21);
  assert.equal(pal[0x11], 0x16);
  assert.equal(pal[0x0c], 0x12, '$3F1C mirrors $3F0C');
  assert.equal(pal[0x1c], 0x12);

  // OAM is read from the live sprite page; control bits drive the labels.
  ppu.oam.set([99, 0x2a, 0x61, 50], 128);
  const oamGfx = core.getGraphicsSnapshot();
  assert.deepEqual([...oamGfx.oam.slice(128, 132)], [99, 0x2a, 0x61, 50]);
  assert.equal(oamGfx.backgroundTable, (ppu.ctrl & 0x10) ? 0x1000 : 0);
  assert.equal(oamGfx.spriteTable, (ppu.ctrl & 0x08) ? 0x1000 : 0);
  assert.equal(oamGfx.spriteHeight, (ppu.ctrl & 0x20) ? 16 : 8);

  // Scroll fields follow the loopy registers t/x (coarse + fine + base nametable bits).
  ppu.t = 3 | (17 << 5) | (1 << 10) | (5 << 12);
  ppu.x = 6;
  const scrolled = core.getGraphicsSnapshot();
  assert.equal(scrolled.scrollX, (3 << 3) | 6);
  assert.equal(scrolled.scrollY, (17 << 3) | 5);
  assert.equal(scrolled.scrollNtX, 1);
  assert.equal(scrolled.scrollNtY, 0);
  ppu.t = 8 | (29 << 5) | (1 << 11) | (2 << 12);
  ppu.x = 4;
  const scrolled2 = core.getGraphicsSnapshot();
  assert.equal(scrolled2.scrollX, (8 << 3) | 4);
  assert.equal(scrolled2.scrollY, (29 << 3) | 2);
  assert.equal(scrolled2.scrollNtX, 0);
  assert.equal(scrolled2.scrollNtY, 1);

  // CHR RAM cartridges: pattern reads come from the writable CHR RAM.
  const chrPrg = new Uint8Array(16384);
  chrPrg[0x3ffc] = 0x00;
  chrPrg[0x3ffd] = 0x80;
  chrPrg[0x3ffe] = 0x00;
  chrPrg[0x3fff] = 0x80;
  const chrRamCore = await createCore({ system: NES, rom: makeInesRom({ prg: chrPrg, chr: new Uint8Array(0) }) });
  assert.equal(chrRamCore.getGraphicsSnapshot().chrRam, true);
  chrRamCore.nes.ppu.ppuBusWrite(0x0123, 0x5a);
  assert.equal(chrRamCore.getGraphicsSnapshot().pattern[0x0123], 0x5a);
});

test('the rendered tilemap from getGraphicsSnapshot matches the live PPU framebuffer', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 5; i++) core.runFrame(0);
  const gfx = core.getGraphicsSnapshot();
  const rendered = renderNesScreen(gfx);
  const fb = core.getFramebuffer();
  assert.equal(rendered.length, fb.length);
  for (let i = 0; i < fb.length; i++) {
    if (rendered[i] !== fb[i]) {
      const p = Math.floor(i / 4);
      assert.fail(`pixel (${p % 256}, ${Math.floor(p / 256)}) channel ${i % 4}: rendered ${rendered[i]} vs framebuffer ${fb[i]}`);
    }
  }
  // The demo has one visible sprite: hiding the overlay must change the image.
  const noSprites = renderNesScreen(gfx, { sprites: false });
  let changed = 0;
  for (let i = 0; i < rendered.length; i += 4) {
    if (rendered[i] !== noSprites[i] || rendered[i + 1] !== noSprites[i + 1] || rendered[i + 2] !== noSprites[i + 2]) changed++;
  }
  assert.ok(changed > 0, 'sprite overlay changes pixels');
});

test('readMemory is side-effect free for PPU, APU and controller registers ($2000-$401F)', async () => {
  const { rom } = makeProgram();
  const core = await createCore({ system: NES, rom, options: { audio: false } });
  const nes = core.nes;
  const ppu = nes.ppu;
  const apu = nes.apu;

  // State in which a normal PPU register read would clear flags and advance v.
  ppu.writeReg(0, 0x80);
  ppu.status |= 0x80; // vblank set
  ppu.w = 1;
  ppu.v = 0x2000;
  ppu.readBuffer = 0x5a;
  ppu.openBus = 0xa5;
  const ppuBefore = {
    status: ppu.status, w: ppu.w, v: ppu.v, t: ppu.t, x: ppu.x,
    readBuffer: ppu.readBuffer, openBus: ppu.openBus,
  };
  const io = core.readMemory(0x2000, 0x20);
  assert.equal(io[2] & 0x80, 0x80, '$2002 shows vblank');
  assert.equal(io[2] & 0x1f, 0x05, '$2002 carries the open-bus low bits');
  assert.equal(io[4], ppu.oam[ppu.oamAddr], '$2004 returns OAM[oamAddr]');
  assert.equal(io[7], 0x5a, '$2007 returns the read buffer');
  assert.equal(io[0x0a] & 0x80, 0x80, 'PPU registers mirror every 8 bytes');
  assert.deepEqual({
    status: ppu.status, w: ppu.w, v: ppu.v, t: ppu.t, x: ppu.x,
    readBuffer: ppu.readBuffer, openBus: ppu.openBus,
  }, ppuBefore, 'PPU status/w/v/readBuffer/openBus unchanged');

  // APU $4015: the status is visible but the frame IRQ flag stays set.
  apu.frameIrq = true;
  assert.equal(core.readMemory(0x4015, 1)[0] & 0x40, 0x40, 'frame IRQ bit visible');
  assert.equal(apu.frameIrq, true, 'frame IRQ flag still set after readMemory');
  assert.equal(nes.bus.read8(0x4015) & 0x40, 0x40);
  assert.equal(apu.frameIrq, false, 'a real bus read still clears the flag');

  // Controller $4016/$4017: readMemory peeks without clocking the shift register.
  nes.setController(0, 0x01); // A pressed
  nes.writeStrobe(1);
  nes.writeStrobe(0);
  const shiftBefore = [...nes.shiftRegs];
  const pads = core.readMemory(0x4016, 2);
  assert.equal(pads[0], 0x41, 'controller 1 A bit');
  assert.equal(pads[1], 0x40, 'controller 2 idle');
  assert.deepEqual([...nes.shiftRegs], shiftBefore, 'shift registers untouched');
  assert.equal(nes.bus.read8(0x4016), 0x41);
  assert.equal(nes.shiftRegs[0], (shiftBefore[0] >> 1) | 0x80, 'a real read still clocks the controller');

  // $4014 (OAM DMA) and $4018-$401F return the open-bus latch without
  // triggering DMA or changing the latch.
  const latch = nes.bus.openBusValue;
  const rest = core.readMemory(0x4000, 0x20);
  assert.equal(rest[0x14], latch);
  assert.equal(rest[0x18], latch);
  assert.equal(rest[0x1f], latch);
  assert.equal(nes.bus.openBusValue, latch, 'open-bus latch unchanged by readMemory');
  assert.equal(nes.dmaCycles, 0, '$4014 read does not start OAM DMA');
});

// ------------------------------------------------------------------ framebuffer save states

test('saveState carries the framebuffer and PPU position; loadState shows the picture immediately', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 4; i++) core.runFrame(0);
  for (let i = 0; i < 5; i++) core.runFrame(INPUT_BITS.RIGHT);
  const state = JSON.parse(JSON.stringify(core.saveState()));
  assert.equal(typeof state.ppu.framebuffer, 'object');
  assert.equal(state.ppu.framebuffer.format, 'nes-palette-rle-v1');
  assert.equal(typeof state.ppu.framebuffer.data, 'string');
  assert.ok(state.ppu.framebuffer.data.length < 20000, 'RLE palette indices replace 327,680 base64 chars');
  assert.ok(JSON.stringify(state).length < 100000, 'whole save state stays compact');
  assert.equal(typeof state.ppu.scanline, 'number');
  assert.equal(typeof state.ppu.dot, 'number');
  assert.equal(typeof state.ppu.frame, 'number');
  assert.equal(typeof state.ppu.v, 'number');
  const savedFb = fbBytes(core);
  const savedSnap = core.getDebugSnapshot();
  assert.deepEqual([...core.readMemory(0, 2)], [55, 99]);

  // Move the ship and render different frames.
  for (let i = 0; i < 5; i++) core.runFrame(INPUT_BITS.LEFT);
  assert.equal(bytesEqual(fbBytes(core), savedFb), false, 'framebuffer changed in the meantime');
  assert.notDeepEqual([...core.readMemory(0, 2)], [55, 99]);

  // Loading while paused restores picture, RAM and PPU position with no extra step.
  core.loadState(state);
  assert.equal(bytesEqual(fbBytes(core), savedFb), true, 'framebuffer is right immediately after loadState');
  assert.deepEqual([...core.readMemory(0, 2)], [55, 99]);
  const restored = core.getDebugSnapshot();
  assert.deepEqual(restored.ppu, savedSnap.ppu);
  assert.equal(restored.ticks, savedSnap.ticks);
  assert.equal(restored.registers.PC, savedSnap.registers.PC);
  assert.equal(restored.frames, savedSnap.frames);

  // Resuming from the state continues identically (deterministic replay).
  for (let i = 0; i < 3; i++) core.runFrame(INPUT_BITS.RIGHT);
  const replayFb = fbBytes(core);
  const replayRam = [...core.readMemory(0, 2)];
  core.loadState(state);
  for (let i = 0; i < 3; i++) core.runFrame(INPUT_BITS.RIGHT);
  assert.equal(bytesEqual(fbBytes(core), replayFb), true);
  assert.deepEqual([...core.readMemory(0, 2)], replayRam);

  // States saved before round 3 (no framebuffer) still load; PPU/RAM state is
  // restored, the picture keeps the current pixels until the next frame.
  const legacy = JSON.parse(JSON.stringify(state));
  delete legacy.ppu.framebuffer;
  core.loadState(state);
  for (let i = 0; i < 3; i++) core.runFrame(INPUT_BITS.LEFT);
  const pixelsBeforeLegacyLoad = fbBytes(core);
  core.loadState(legacy);
  assert.deepEqual([...core.readMemory(0, 2)], [55, 99], 'RAM restored');
  assert.equal(bytesEqual(fbBytes(core), pixelsBeforeLegacyLoad), true, 'old states keep current pixels');
  // Round-3 states stored raw RGBA bytes as a 327,680-char base64 string.
  const rawLegacy = JSON.parse(JSON.stringify(state));
  rawLegacy.ppu.framebuffer = Buffer.from(savedFb).toString('base64');
  assert.equal(rawLegacy.ppu.framebuffer.length, 327680);
  core.loadState(state);
  for (let i = 0; i < 2; i++) core.runFrame(INPUT_BITS.LEFT);
  core.loadState(rawLegacy);
  assert.equal(bytesEqual(fbBytes(core), savedFb), true, 'legacy base64 framebuffer restores the picture');

  // Damaged variants are rejected with a readable error.
  assert.throws(
    () => core.loadState({ ...state, ppu: { ...state.ppu, framebuffer: 'broken!' } }),
    /Invalid PPU framebuffer/,
  );
  assert.throws(
    () => core.loadState({ ...state, ppu: { ...state.ppu, framebuffer: Buffer.from([0, 1, 2]).toString('base64') } }),
    /Invalid PPU framebuffer/,
  );
  assert.throws(
    () => core.loadState({ ...state, ppu: { ...state.ppu, framebuffer: { format: 'other', data: state.ppu.framebuffer.data } } }),
    /Invalid PPU framebuffer/,
  );
  assert.throws(
    () => core.loadState({ ...state, ppu: { ...state.ppu, framebuffer: { format: 'nes-palette-rle-v1', data: Buffer.from([64, 255]).toString('base64') } } }),
    /Invalid PPU framebuffer/,
  );
});

// ------------------------------------------------------------------ core mappers

test('the adapter passes mapper 4 (MMC3) ROMs through to the shared core', async () => {
  const rom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc3.nes', import.meta.url)));
  const core = await bootDemo({ rom, options: { audio: false } });
  const snap = core.getDebugSnapshot();
  assert.equal(snap.mapper.id, 4);
  assert.equal(snap.mapper.name, 'MMC3');
  for (let i = 0; i < 6; i++) {
    const result = core.runFrame(0);
    assert.equal(result.stopped, 'frame');
  }
  const gfx = core.getGraphicsSnapshot();
  assert.equal(gfx.nametables.length, 2048);
  assert.equal(gfx.nametables2.length, 2048);
  assert.ok(gfx.pattern.some((value) => value !== 0), 'CHR bank data is readable');
  const state = JSON.parse(JSON.stringify(core.saveState()));
  assert.equal(state.ppu.framebuffer.format, 'nes-palette-rle-v1');
  assert.ok(state.mapper && typeof state.mapper === 'object');
  core.loadState(state);
  assert.deepEqual(core.getGraphicsSnapshot().pattern, gfx.pattern);
});

// ------------------------------------------------------------------ round 13

test('round 13: APU mixer history keeps 60 frames of channel peaks and resets with the core', async () => {
  const core = await bootDemo();
  for (let i = 0; i < 5; i++) core.runFrame(0);
  let mixer = core.getGraphicsSnapshot().apuMixer;
  assert.equal(mixer.window, APU_HISTORY_FRAMES);
  assert.equal(APU_HISTORY_FRAMES, 60);
  assert.equal(mixer.frames, 5);
  assert.equal(mixer.history.length, 5);
  assert.deepEqual(mixer.channels, ['pulse1', 'pulse2', 'triangle', 'noise', 'dmc', 'pcm', 'mix']);
  assert.equal(typeof mixer.sampleRate, 'number');
  for (const key of mixer.channels) {
    assert.equal(typeof mixer.current[key], 'number', `current ${key}`);
    assert.equal(typeof mixer.peaks[key], 'number', `peak ${key}`);
    assert.ok(mixer.current[key] >= 0 && mixer.current[key] <= 1.25);
  }
  const firstFrame = mixer.history[0].frame;
  for (let i = 0; i < 5; i++) {
    assert.equal(mixer.history[i].frame, firstFrame + i);
    for (const key of mixer.channels) assert.equal(typeof mixer.history[i][key], 'number');
  }
  assert.deepEqual(mixer.last, mixer.history[4]);

  // The ring buffer drops old frames once it reaches 60 entries.
  for (let i = 0; i < 70; i++) core.runFrame(0);
  mixer = core.getGraphicsSnapshot().apuMixer;
  assert.equal(mixer.frames, APU_HISTORY_FRAMES);
  assert.equal(mixer.history.length, APU_HISTORY_FRAMES);
  assert.equal(mixer.history[0].frame, firstFrame + 15);
  assert.equal(mixer.history[59].frame, firstFrame + 74);
  assert.equal(mixer.history[0].frame, mixer.history[59].frame - 59);

  // reset() and loadState() start a fresh history; new frames append again.
  core.reset();
  mixer = core.getGraphicsSnapshot().apuMixer;
  assert.equal(mixer.frames, 0);
  assert.deepEqual(mixer.history, []);
  assert.equal(mixer.last, null);
  core.runFrame(0);
  assert.equal(core.getGraphicsSnapshot().apuMixer.frames, 1);
  const state = core.saveState();
  for (let i = 0; i < 3; i++) core.runFrame(0);
  assert.equal(core.getGraphicsSnapshot().apuMixer.frames, 4);
  core.loadState(state);
  mixer = core.getGraphicsSnapshot().apuMixer;
  assert.equal(mixer.frames, 0, 'loadState clears old mixer frames');
  core.runFrame(0);
  assert.equal(core.getGraphicsSnapshot().apuMixer.frames, 1);

  // The APU timing ROM drives every internal channel; the mixer shows
  // non-zero peaks and a non-zero mix while MMC5 PCM stays at zero.
  const timingRom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-apu-timing.nes', import.meta.url)));
  const timing = await bootDemo({ rom: timingRom, options: { audio: true } });
  for (let i = 0; i < 12; i++) timing.runFrame(0);
  mixer = timing.getGraphicsSnapshot().apuMixer;
  for (const key of ['pulse1', 'pulse2', 'triangle', 'noise', 'dmc']) {
    assert.ok(mixer.peaks[key] > 0, `${key} peak is non-zero`);
  }
  assert.ok(mixer.peaks.mix > 0.2, `mix peak ${mixer.peaks.mix}`);
  assert.equal(mixer.peaks.pcm, 0);
});

test('round 13: test ROM quick picker lists the VRC4, VRC6 and Namco 163 mapper ROMs', () => {
  for (const [file, label] of [
    ['polycore-namco163.nes', 'Mapper 19 · Namco 163'],
    ['polycore-namco163-8ch.nes', 'Mapper 19.5 · Namco 163 8ch (+18 dB)'],
    ['polycore-mapper22.nes', 'Mapper 22 · VRC2a'],
    ['polycore-vrc4.nes', 'Mapper 23 · VRC4'],
    ['polycore-vrc2b.nes', 'Mapper 23.3 · VRC2b'],
    ['polycore-vrc6.nes', 'Mapper 24 · VRC6a'],
    ['polycore-vrc2c.nes', 'Mapper 25.3 · VRC2c'],
  ]) {
    const entry = ROM_CATALOG.find((item) => item.file === file);
    assert.ok(entry, `${file} in the catalog`);
    assert.ok(entry.de.includes(label), `${file} label "${label}"`);
  }
});

test('round 14: graphics snapshot exposes mapper name/number and cartridge info for the System tab', async () => {
  const cases = [
    ['polycore-mmc4.nes', 10, 'MMC4', 65536, 32768, false, 0],
    ['polycore-colordreams.nes', 11, 'Color Dreams', 131072, 32768, false, 0],
    ['polycore-namco163.nes', 19, 'Namco 163', 131072, 65536, false, 0],
    ['polycore-namco163-8ch.nes', 19, 'Namco 163', 131072, 65536, false, 0],
    ['polycore-vrc4.nes', 23, 'VRC4e/f', 131072, 65536, false, 0],
    ['polycore-vrc6.nes', 24, 'VRC6a', 131072, 65536, false, 0],
    ['polycore-gxrom.nes', 66, 'GxROM', 131072, 32768, false, 0],
    ['polycore-camerica.nes', 71, 'Camerica', 131072, 0, true, 8192],
    ['polycore-mapper18.nes', 18, 'Jaleco SS88006', 262144, 131072, false, 0],
    ['polycore-fme7.nes', 69, 'Sunsoft FME-7', 131072, 65536, false, 0],
    ['polycore-vrc7.nes', 85, 'VRC7', 131072, 65536, false, 0],
    ['polycore-bandai-fcg.nes', 16, 'Bandai FCG', 131072, 65536, false, 0],
    ['polycore-rambo1.nes', 64, 'Tengen RAMBO-1', 131072, 65536, false, 0],
    ['polycore-sunsoft3.nes', 67, 'Sunsoft-3', 131072, 65536, false, 0],
    ['polycore-sunsoft4.nes', 68, 'Sunsoft-4', 131072, 262144, false, 0],
    ['polycore-tc0190.nes', 33, 'Taito TC0190', 131072, 65536, false, 0],
    ['polycore-tc0690.nes', 48, 'Taito TC0690', 131072, 65536, false, 0],
    ['polycore-action53.nes', 28, 'Action 53', 131072, 0, true, 8192],
    ['polycore-unrom512.nes', 30, 'UNROM 512', 524288, 0, true, 8192],
    ['polycore-cheapocabra.nes', 111, 'Cheapocabra', 131072, 0, true, 8192],
    ['polycore-namco175.nes', 210, 'Namco 175', 131072, 65536, false, 0],
    ['polycore-namco340.nes', 210, 'Namco 340', 131072, 65536, false, 0],
    ['polycore-sugar8237.nes', 215, 'Sugar Softec UNL-8237', 131072, 65536, false, 0],
    ['polycore-quattro.nes', 232, 'Codemasters Quattro', 262144, 0, true, 8192],
    ['polycore-mmc3-4screen.nes', 4, 'MMC3', 32768, 16384, false, 0],
  ];
  for (const [file, id, name, prgSize, chrSize, hasChrRam, chrRamSize] of cases) {
    const rom = new Uint8Array(readFileSync(new URL(`../../tests/roms/${file}`, import.meta.url)));
    const core = await bootDemo({ rom });
    for (let i = 0; i < 2; i++) core.runFrame(0);
    const gfx = core.getGraphicsSnapshot();
    assert.equal(gfx.mapper.id, id, `${file} mapper id`);
    assert.equal(gfx.mapper.name, name, `${file} mapper name`);
    assert.equal(gfx.cartridge.mapperId, id);
    assert.equal(gfx.cartridge.mapperName, name);
    const expectedFormat = ['polycore-namco163-8ch.nes', 'polycore-namco175.nes', 'polycore-namco340.nes', 'polycore-mmc3-4screen.nes'].includes(file)
      ? 'NES 2.0'
      : 'iNES';
    assert.equal(gfx.cartridge.format, expectedFormat);
    assert.equal(gfx.cartridge.prgRomSize, prgSize);
    assert.equal(gfx.cartridge.chrRomSize, chrSize);
    assert.equal(gfx.cartridge.hasChrRam, hasChrRam);
    assert.equal(gfx.cartridge.chrRamSize, chrRamSize);
    assert.equal(core.getDebugSnapshot().mapper.name, name);
  }
  const demo = await bootDemo();
  assert.equal(demo.getGraphicsSnapshot().mapper.id, 0);
  assert.equal(demo.getGraphicsSnapshot().mapper.name, 'NROM');
  assert.equal(demo.getGraphicsSnapshot().cartridge.prgRomSize, 16384);
});

test('round 13: MMC5 snapshot exposes ExRAM, PRG/CHR bank registers, split, IRQ and PCM', async () => {
  const demo = await bootDemo();
  assert.equal(demo.getGraphicsSnapshot().mmc5, null, 'non-MMC5 mapper has no MMC5 block');

  const rom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5.nes', import.meta.url)));
  const core = await bootDemo({ rom, options: { audio: true } });
  for (let i = 0; i < 8; i++) core.runFrame(0);
  const gfx = core.getGraphicsSnapshot();
  const mc = gfx.mmc5;
  assert.ok(mc, 'MMC5 block present');
  assert.ok(mc.variant.startsWith('MMC5'), `MMC5 variant ${mc.variant}`);
  assert.equal(mc.exram.length, 1024);
  assert.equal(typeof mc.exram[0], 'number');
  assert.equal(mc.prgRegs.length, 4);
  assert.equal(mc.prgSlots.length, 4);
  assert.deepEqual(mc.prgSlots.map((slot) => slot.address), [0x8000, 0xa000, 0xc000, 0xe000]);
  for (const slot of mc.prgSlots) {
    assert.equal(typeof slot.romBank, 'number');
    assert.equal(typeof slot.ram, 'boolean');
    assert.equal(typeof slot.ramBank, 'number');
  }
  assert.equal(mc.chrRegisters.length, 12);
  assert.ok(mc.chrRegisters.every((bank) => Number.isInteger(bank) && bank >= 0 && bank < 1024));
  assert.equal(typeof mc.chrHigh, 'number');
  assert.equal(typeof mc.lastChrSet, 'boolean');
  assert.deepEqual(Object.keys(mc.split).sort(), ['active', 'bank', 'enabled', 'right', 'scanline', 'scroll', 'threshold', 'y']);
  assert.equal(typeof mc.split.enabled, 'boolean');
  assert.equal(mc.split.scanline, core.getDebugSnapshot().ppu.scanline & 0xff);
  assert.equal(typeof mc.split.y, 'number');
  assert.equal(typeof mc.split.active, 'boolean');
  assert.equal(typeof mc.irq.target, 'number');
  assert.equal(typeof mc.irq.enabled, 'boolean');
  assert.equal(typeof mc.irq.status5204, 'number');
  assert.equal(mc.irq.status5204, (mc.irq.pending ? 0x80 : 0) | (mc.irq.inFrame ? 0x40 : 0));
  assert.equal(typeof mc.pcm.value, 'number');
  assert.equal(typeof mc.pcm.level, 'number');
  assert.equal(mc.multiplier.product, (mc.multiplier.a * mc.multiplier.b) & 0xffff);
  assert.equal(mc.ntMap.length, 4);
  assert.equal(typeof mc.fillTile, 'number');
  assert.ok(gfx.apuMixer.channels.includes('pcm'));
  // The test ROM uses the MMC5 pulse/PCM channels, so the mixer sees PCM.
  assert.ok(gfx.apuMixer.peaks.pcm > 0 || mc.pcm.level > 0, 'MMC5 PCM activity is visible');
});

test('round 27: MMC5 snapshot exposes every Round-33 register without inventing missing fields', async () => {
  const files = [
    'polycore-mmc5-memory.nes',
    'polycore-mmc5-nametables.nes',
    'polycore-mmc5-graphics.nes',
    'polycore-mmc5-audio.nes',
    'polycore-mmc5-irq.nes',
    'polycore-mmc5-multiplier.nes',
    'polycore-mmc5-savestate.nes',
  ];
  for (const file of files) {
    const rom = new Uint8Array(readFileSync(new URL(`../../tests/roms/${file}`, import.meta.url)));
    const core = await bootDemo({ rom, options: { audio: true } });
    for (let i = 0; i < 2; i++) core.runFrame(0);
    const gfx = core.getGraphicsSnapshot();
    const mc = gfx.mmc5;
    assert.ok(mc, `${file} MMC5 block`);
    assert.equal(mc.variant, 'MMC5');
    assert.equal(mc.isMmc5a, false);
    for (const key of ['prgMode', 'chrMode', 'exramMode', 'prgBanks', 'chrBanks', 'chrHigh', 'fillTile', 'fillAttr', 'ramProtect1', 'ramProtect2', 'wramBase']) {
      assert.equal(typeof mc[key], 'number', `${file} ${key}`);
    }
    assert.equal(typeof mc.prgRamWritable, 'boolean');
    assert.equal(typeof mc.lastChrSet, 'boolean');
    assert.equal(mc.exram.length, 1024);
    assert.equal(mc.prgRegs.length, 4);
    assert.equal(mc.prgSlots.length, 4);
    assert.equal(mc.ntMap.length, 4);
    assert.equal(mc.chrRegisters.length, 12);
    for (const slot of mc.prgSlots) {
      assert.equal(typeof slot.romBank, 'number', `${file} slot romBank`);
      assert.equal(typeof slot.ram, 'boolean', `${file} slot ram`);
      assert.equal(typeof slot.ramBank, 'number', `${file} slot ramBank`);
    }
    assert.equal(typeof mc.split.enabled, 'boolean');
    assert.equal(typeof mc.split.active, 'boolean');
    assert.equal(typeof mc.split.y, 'number');
    assert.equal(typeof mc.irq.target, 'number', `${file} $5203 target`);
    for (const key of ['enabled', 'pending', 'inFrame', 'line', 'pcmIrqEnabled', 'pcmIrqTripped']) {
      assert.equal(typeof mc.irq[key], 'boolean', `${file} irq.${key}`);
    }
    assert.equal(typeof mc.irq.status5204, 'number');
    assert.equal(mc.irq.status5204, (mc.irq.pending ? 0x80 : 0) | (mc.irq.inFrame ? 0x40 : 0));
    assert.equal(typeof mc.multiplier.a, 'number', `${file} multiplier a`);
    assert.equal(typeof mc.multiplier.b, 'number', `${file} multiplier b`);
    assert.equal(mc.multiplier.product, (mc.multiplier.a * mc.multiplier.b) & 0xffff);
    for (const key of ['value', 'mode', 'soundEnable', 'level']) {
      assert.equal(typeof mc.pcm[key], 'number', `${file} pcm.${key}`);
    }
    for (const key of ['portControl', 'portData', 'pinInputCl3', 'pinInputSl3', 'cl3Strobes', 'sl3Strobes', 'timerValue']) {
      assert.equal(typeof mc.mmc5a[key], 'number', `${file} mmc5a.${key}`);
    }
    assert.equal(typeof mc.mmc5a.timerRunning, 'boolean');
    assert.equal(typeof mc.mmc5a.timerIrqFlag, 'boolean');
    assert.ok(Object.prototype.hasOwnProperty.call(mc.mmc5a, 'lastStrobe'), `${file} mmc5a.lastStrobe present`);
    assert.ok(mc.mmc5a.lastStrobe === null || typeof mc.mmc5a.lastStrobe === 'object');
  }

  // MMC5A (submapper 1) reports its variant and live MMC5A fields.
  const mmc5aRom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5a.nes', import.meta.url)));
  const mmc5aCore = await bootDemo({ rom: mmc5aRom });
  mmc5aCore.runFrame(0);
  const mmc5a = mmc5aCore.getGraphicsSnapshot().mmc5;
  assert.equal(mmc5a.variant, 'MMC5A');
  assert.equal(mmc5a.isMmc5a, true);
  assert.ok(mmc5a.mmc5a && typeof mmc5a.mmc5a.portControl === 'number');

  // A mapper without the extra fields yields only what it provides (no invented zeros).
  const core = await bootDemo({ rom: new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5-memory.nes', import.meta.url))) });
  const original = core.nes.mapper;
  core.nes.mapper = { exram: new Uint8Array(1024), prgRegs: [0, 0, 0, 0] };
  const sparse = core.getGraphicsSnapshot().mmc5;
  core.nes.mapper = original;
  assert.deepEqual(Object.keys(sparse).sort(), ['exram', 'prgRegs']);
});

test('round 28: MMC5 snapshot exposes ExRAM arbitration, pending writes and the last conflict', async () => {
  const arbRom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5-exram-arbitration.nes', import.meta.url)));
  const core = await bootDemo({ rom: arbRom, options: { audio: true } });
  for (let i = 0; i < 45; i++) core.runFrame(0);
  const mc = core.getGraphicsSnapshot().mmc5;
  assert.ok(mc.exramArbitration, 'arbitration counters exist');
  assert.equal(typeof mc.exramArbitration.cpuWins, 'number');
  assert.equal(typeof mc.exramArbitration.ppuWins, 'number');
  assert.ok(mc.exramArbitration.cpuWins > 0, 'mode 0 phase produced CPU wins');
  assert.ok(mc.exramArbitration.ppuWins > 0, 'mode 2 phase produced PPU wins');
  assert.ok(Array.isArray(mc.exramPendingWrites), 'pending writes are an array');
  for (const write of mc.exramPendingWrites) {
    for (const key of ['dot', 'address', 'value', 'previous', 'mode']) {
      assert.equal(typeof write[key], 'number', `pending write ${key}`);
    }
  }
  assert.ok(mc.exramLastConflict && typeof mc.exramLastConflict === 'object', 'last conflict recorded');
  for (const key of ['dot', 'address', 'mode']) {
    assert.equal(typeof mc.exramLastConflict[key], 'number', `last conflict ${key}`);
  }
  assert.ok(['cpu', 'ppu'].includes(mc.exramLastConflict.winner));

  // Copies are isolated from the live core: mutating the snapshot changes nothing.
  const live = core.nes.mapper.exramArbitration;
  const liveCpu = live.cpuWins;
  mc.exramArbitration.cpuWins = 99999;
  mc.exramPendingWrites.push({ dot: 1, address: 0, value: 0, previous: 0, mode: 0 });
  mc.exramLastConflict.winner = 'mutated';
  const again = core.getGraphicsSnapshot().mmc5;
  assert.equal(again.exramArbitration.cpuWins, liveCpu);
  assert.notEqual(again.exramLastConflict.winner, 'mutated');
  assert.ok(again.exramPendingWrites.length <= 32);

  // The split ROM also carries the Round-34 fields; at boot they are empty/zero.
  const splitCore = await bootDemo({ rom: new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5-split.nes', import.meta.url))) });
  for (let i = 0; i < 3; i++) splitCore.runFrame(0);
  const splitMc = splitCore.getGraphicsSnapshot().mmc5;
  assert.equal(typeof splitMc.exramArbitration.cpuWins, 'number');
  assert.equal(typeof splitMc.exramArbitration.ppuWins, 'number');
  assert.ok(Array.isArray(splitMc.exramPendingWrites));
  assert.ok(Object.prototype.hasOwnProperty.call(splitMc, 'exramLastConflict'));

  // Partial mapper data copies only provided fields (no invented zero counters).
  const original = core.nes.mapper;
  core.nes.mapper = {
    exram: new Uint8Array(1024),
    prgRegs: [0, 0, 0, 0],
    exramArbitration: { cpuWins: 4 },
    exramPendingWrites: [{ dot: 12, value: 3 }],
    exramLastConflict: { dot: 12, winner: 'ppu' },
  };
  const partial = core.getGraphicsSnapshot().mmc5;
  core.nes.mapper = original;
  assert.deepEqual(partial.exramArbitration, { cpuWins: 4 });
  assert.deepEqual(partial.exramPendingWrites, [{ dot: 12, value: 3 }]);
  assert.deepEqual(partial.exramLastConflict, { dot: 12, winner: 'ppu' });
});

test('round 30: live MMC5A pins/strobes/timer and APU frameStatusReads/irqPollDelayed snapshots', async () => {
  const subdotRom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5-exram-subdot.nes', import.meta.url)));
  const mcCore = await bootDemo({ rom: subdotRom });
  mcCore.runFrame(0);
  const mapper = mcCore.nes.mapper;
  const gfx = mcCore.getGraphicsSnapshot();
  const mc = gfx.mmc5;
  assert.ok(mc.mmc5a, 'MMC5A snapshot present');
  for (const [snapKey, coreKey] of [
    ['portControl', 'mmc5aPortControl'],
    ['portData', 'mmc5aPortData'],
    ['pinInputCl3', 'mmc5aPinInputCl3'],
    ['pinInputSl3', 'mmc5aPinInputSl3'],
    ['cl3Strobes', 'mmc5aCl3Strobes'],
    ['sl3Strobes', 'mmc5aSl3Strobes'],
    ['timerValue', 'mmc5aTimerValue'],
  ]) {
    assert.equal(mc.mmc5a[snapKey], mapper[coreKey], `mmc5a.${snapKey} matches the live core`);
  }
  assert.equal(mc.mmc5a.timerRunning, mapper.mmc5aTimerRunning);
  assert.equal(mc.mmc5a.timerIrqFlag, mapper.mmc5aTimerIrqFlag);
  if (mapper.mmc5aLastStrobe === null) assert.equal(mc.mmc5a.lastStrobe, null);
  else {
    assert.deepEqual(mc.mmc5a.lastStrobe, {
      pin: mapper.mmc5aLastStrobe.pin,
      kind: mapper.mmc5aLastStrobe.kind,
      address: mapper.mmc5aLastStrobe.address,
      cycle: mapper.mmc5aLastStrobe.cycle,
      dot: mapper.mmc5aLastStrobe.dot,
    });
  }
  // The snapshot copy never exposes the live core object.
  if (mc.mmc5a.lastStrobe) {
    mc.mmc5a.lastStrobe.pin = 'mutated';
    assert.notEqual(mapper.mmc5aLastStrobe.pin, 'mutated');
  }
  // Explicit MMC5A pin inputs are copied as numbers.
  mapper.mmc5aPinInputCl3 = 1;
  mapper.mmc5aPinInputSl3 = 0;
  assert.equal(mcCore.getGraphicsSnapshot().mmc5.mmc5a.pinInputCl3, 1);
  assert.equal(mcCore.getGraphicsSnapshot().mmc5.mmc5a.pinInputSl3, 0);

  const apuRom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-apu-4015.nes', import.meta.url)));
  const apuCore = await bootDemo({ rom: apuRom });
  apuCore.runFrame(0);
  apuCore.runFrame(0);
  const mixer = apuCore.getGraphicsSnapshot().apuMixer;
  assert.ok(Array.isArray(mixer.frameStatusReads), 'frameStatusReads array copied');
  assert.ok(mixer.frameStatusReads.every((read) => typeof read.cycle === 'number' && typeof read.setAtRead === 'boolean'));
  assert.equal(typeof mixer.irqPollDelayed, 'boolean');
  assert.equal(typeof mixer.irqLine, 'boolean');
  assert.equal(typeof mixer.frameIrq, 'boolean');
  assert.equal(typeof mixer.frameIrqInhibit, 'boolean');
  assert.equal(typeof mixer.frameMode5, 'boolean');
  assert.equal(typeof mixer.frameStep, 'number');
  assert.equal(typeof mixer.dmcIrq, 'boolean');
  assert.equal(apuCore.getDebugSnapshot().irqPollDelayed, apuCore.nes.cpu.irqPollDelayed);
  // Known pending reads are cloned, not shared with the core.
  apuCore.nes.apu.frameStatusReads = [{ cycle: 1234, setAtRead: true }];
  const withRead = apuCore.getGraphicsSnapshot().apuMixer;
  assert.deepEqual(withRead.frameStatusReads, [{ cycle: 1234, setAtRead: true }]);
  withRead.frameStatusReads[0].cycle = 99;
  assert.equal(apuCore.nes.apu.frameStatusReads[0].cycle, 1234);
});

test('round 47: NES adapter exposes PPU sprite-0/left-8 and APU frame counter, sweep and DMC fields', async () => {
  const core = await bootDemo({ options: { audio: false } });
  const ppu = core.nes.ppu;
  ppu.status = 0x40;
  ppu.mask = 0x18; // BG + sprites on, left-8 background and sprites hidden
  const debugPpu = core.getDebugSnapshot().ppu;
  const gfx = core.getGraphicsSnapshot();
  assert.equal(debugPpu.sprite0Hit, true);
  assert.equal(debugPpu.sprite0HitLine, null, 'core does not record the hit line');
  assert.equal(debugPpu.sprite0HitDot, null, 'core does not record the hit dot');
  assert.equal(debugPpu.left8Background, false);
  assert.equal(debugPpu.left8Sprites, false);
  assert.equal(gfx.sprite0Hit, true);
  assert.equal(gfx.sprite0HitLine, null);
  assert.equal(gfx.sprite0HitDot, null);
  assert.equal(gfx.left8Background, false);
  assert.equal(gfx.left8Sprites, false);
  ppu.mask = 0x1e;
  assert.equal(core.getGraphicsSnapshot().left8Background, true);
  assert.equal(core.getGraphicsSnapshot().left8Sprites, true);
  ppu.mask = 0x1a;
  assert.equal(core.getGraphicsSnapshot().left8Background, true);
  assert.equal(core.getGraphicsSnapshot().left8Sprites, false);
  ppu.status = 0;
  assert.equal(core.getGraphicsSnapshot().sprite0Hit, false);
  // If a core ever provides the hit position, copy it unchanged.
  ppu.sprite0HitLine = 123;
  ppu.sprite0HitDot = 45;
  assert.equal(core.getGraphicsSnapshot().sprite0HitLine, 123);
  assert.equal(core.getGraphicsSnapshot().sprite0HitDot, 45);
  delete ppu.sprite0HitLine;
  delete ppu.sprite0HitDot;

  const apu = core.nes.apu;
  apu.writeReg(0x4017, 0x80); // 5-step mode (applied after the 3/4-cycle reset delay)
  for (let i = 0; i < 6; i++) apu.step(1);
  apu.writeReg(0x4000, 0xbf);
  apu.writeReg(0x4001, 0x81); // enable sweep, shift 1
  apu.writeReg(0x4002, 0x78);
  apu.writeReg(0x4003, 0x0c); // period $478
  apu.writeReg(0x4005, 0x81);
  apu.writeReg(0x4006, 0x00);
  apu.writeReg(0x4007, 0x08); // period $000 -> sweep unit mutes the channel
  apu.dmc.bytesRemaining = 17;
  apu.dmc.currentAddress = 0xc040;
  apu.dmc.dmaActive = true;
  apu.dmc.dmaPending = false;
  apu.dmc.lastDmaCycles = 3;
  const mixer = core.getGraphicsSnapshot().apuMixer;
  assert.equal(mixer.frameMode5, true);
  assert.equal(mixer.frameIrq, apu.frameIrq);
  assert.equal(mixer.pulse1.sweepTarget, apu.pulse1.sweepTarget());
  assert.equal(mixer.pulse1.sweepTarget, 0x478 + (0x478 >> 1), 'period $478 plus shift-1 change');
  assert.equal(mixer.pulse1.muted, false);
  assert.equal(mixer.pulse1.period, 0x478);
  assert.equal(mixer.pulse2.sweepTarget, apu.pulse2.sweepTarget());
  assert.equal(mixer.pulse2.sweepTarget, 0);
  assert.equal(mixer.pulse2.muted, true, 'period < 8 mutes pulse 2');
  assert.equal(mixer.dmc.length, 17);
  assert.equal(mixer.dmc.address, 0xc040);
  assert.equal(mixer.dmc.dmaActive, true);
  assert.equal(mixer.dmc.dmaHaltCyclesRunning, true);
  assert.equal(mixer.dmc.dmaPending, false);
  assert.equal(mixer.dmc.lastDmaCycles, 3);
  // Overflow sweep target > $7FF mutes the channel in the live core.
  apu.writeReg(0x4002, 0xff);
  apu.writeReg(0x4003, 0x0f); // period $7FF
  apu.writeReg(0x4001, 0x87); // add shift 7 on $7FF -> $80E
  const overflow = core.getGraphicsSnapshot().apuMixer.pulse1;
  assert.equal(overflow.sweepTarget, apu.pulse1.sweepTarget());
  assert.equal(overflow.sweepTarget, 0x80e);
  assert.equal(overflow.muted, true);
  apu.dmc.dmaActive = false;
  apu.dmc.dmaPending = true;
  const idle = core.getGraphicsSnapshot().apuMixer.dmc;
  assert.equal(idle.dmaHaltCyclesRunning, false);
  assert.equal(idle.dmaPending, true);
  // A partial APU object without the new fields keeps them missing (no invented zeros).
  const original = core.nes.apu;
  core.nes.apu = { ...original, pulse1: null, pulse2: null, dmc: null };
  try {
    const partial = core.getGraphicsSnapshot().apuMixer;
    assert.equal('pulse1' in partial, false);
    assert.equal('pulse2' in partial, false);
    assert.equal('dmc' in partial, false);
  } finally {
    core.nes.apu = original;
  }
});

test('round 31: NES debug snapshot separates the tick counter and the absolute cycle timeline', async () => {
  const { rom } = makeProgram();
  const core = await createCore({ system: NES, rom, options: { audio: false } });
  const fresh = core.getDebugSnapshot();
  assert.equal(fresh.ticks, 0, 'tick counter restarts at 0');
  assert.equal(fresh.cycleBase, 7, '7-cycle reset is carried as the base');
  assert.equal(fresh.absoluteCycles, 7, 'first opcode starts at absolute cycle 7');
  core.stepInstruction();
  const after = core.getDebugSnapshot();
  assert.equal(after.ticks, 2);
  assert.equal(after.cycleBase, 7);
  assert.equal(after.absoluteCycles, 9);
  assert.equal(after.absoluteCycles, core.nes.cpu.absoluteCycles);
  core.runFrame(0);
  const frame = core.getDebugSnapshot();
  assert.equal(frame.absoluteCycles, frame.cycleBase + frame.ticks);

  // A CPU object without the new fields must not produce invented values.
  const original = core.nes.cpu;
  core.nes.cpu = {
    a: 0, x: 0, y: 0, p: 0x24, sp: 0xfd, pc: 0x8000,
    cycles: 5, instructions: 2, halted: false, irqLine: false,
  };
  try {
    const partial = core.getDebugSnapshot();
    assert.equal(partial.ticks, 5);
    assert.equal('cycleBase' in partial, false);
    assert.equal('absoluteCycles' in partial, false);
  } finally {
    core.nes.cpu = original;
  }
});

// ------------------------------------------------------------------ round 12 zapper afterglow in NesAdapter

/** White-screen NROM that continuously polls $4017 and records the longest lit run in $22/$23. */
function makeZapperWhiteRom() {
  return assembleNesRom(
    'reset:\n' +
      '  SEI\n' +
      '  CLD\n' +
      '  LDX #$FF\n' +
      '  TXS\n' +
      '  LDA #$00\n' +
      '  STA $2000\n' +
      '  STA $2001\n' +
      'wait1:\n' +
      '  LDA $2002\n' +
      '  BPL wait1\n' +
      'wait2:\n' +
      '  LDA $2002\n' +
      '  BPL wait2\n' +
      '  LDA #$3F\n' +
      '  STA $2006\n' +
      '  LDA #$00\n' +
      '  STA $2006\n' +
      '  LDA #$30\n' +
      '  STA $2007\n' +
      '  LDA #$00\n' +
      '  STA $2005\n' +
      '  STA $2005\n' +
      '  LDA #$1E\n' +
      '  STA $2001\n' +
      'loop:\n' +
      '  LDA $4017\n' +
      '  STA $10\n' +
      '  AND #$08\n' +
      '  BNE dark\n' +
      '  INC $20\n' +
      '  BNE nohi\n' +
      '  INC $21\n' +
      'nohi:\n' +
      '  JMP loop\n' +
      'dark:\n' +
      '  LDA $21\n' +
      '  CMP $23\n' +
      '  BCC skip\n' +
      '  BNE greater\n' +
      '  LDA $20\n' +
      '  CMP $22\n' +
      '  BCC skip\n' +
      'greater:\n' +
      '  LDA $20\n' +
      '  STA $22\n' +
      '  LDA $21\n' +
      '  STA $23\n' +
      'skip:\n' +
      '  LDA #$00\n' +
      '  STA $20\n' +
      '  STA $21\n' +
      '  JMP loop\n',
  );
}

function whiteScreenBrightness(core, x = 100, y = 40) {
  const fb = core.getFramebuffer();
  const offset = ((y * 256) + x) * 4;
  return Math.max(fb[offset], fb[offset + 1], fb[offset + 2]);
}

test('round 12: NES adapter exposes zapper afterglow across frames and follows persistence options', async () => {
  const { rom } = makeZapperWhiteRom();
  const core = await createCore({ system: NES, rom, options: { audio: false } });
  assert.deepEqual(core.getInputDevices(), ['standard', 'standard']);
  assert.equal(core.getZapperState(1).active, false);

  core.setZapper({ x: 100, y: 40, persistence: 26, trigger: true });
  assert.deepEqual(core.getInputDevices(), ['standard', 'zapper']);
  assert.equal(core.getZapper(1), core.nes.input.zappers[1], 'live Zapper object is forwarded');
  const initial = core.getZapperState(1);
  assert.equal(initial.x, 100);
  assert.equal(initial.y, 40);
  assert.equal(initial.trigger, true);
  assert.equal(initial.persistence, 26);
  assert.equal(initial.afterglow, 26);
  assert.ok(initial.decayTauLines > 0);
  assert.equal(initial.lastPpuTime, null);

  // The demo-style input mask must not disturb the port-1 zapper device.
  for (let i = 0; i < 4; i++) core.runFrame(INPUT_BITS.RIGHT | INPUT_BITS.A);
  assert.deepEqual(core.getInputDevices(), ['standard', 'zapper']);
  assert.ok(whiteScreenBrightness(core) >= 200, 'target pixel is white in the framebuffer');
  const [lo, hi] = core.readMemory(0x22, 2);
  const lit26 = lo | (hi << 8);
  assert.ok(lit26 > 50, `26-line afterglow keeps the light bit active for many reads (${lit26})`);
  const latest = core.readMemory(0x10, 1)[0];
  assert.equal(latest & 0x10, 0x10, 'trigger bit reaches $4017 bit 4');
  const state = core.getZapperState();
  assert.equal(state.port, 1);
  assert.equal(state.active, true);
  assert.equal(state.x, 100);
  assert.equal(state.trigger, true);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.inputDevices, ['standard', 'zapper']);
  assert.equal(snap.zappers[1].persistence, 26);

  // Persistence 0 leaves only the direct beam window, so the long lit run vanishes.
  core.setZapper({ x: 100, y: 40, persistence: 0, trigger: true });
  core.reset();
  assert.equal(core.getZapperState(1).afterglow, 0);
  for (let i = 0; i < 4; i++) core.runFrame(0);
  const [lo0, hi0] = core.readMemory(0x22, 2);
  const lit0 = lo0 | (hi0 << 8);
  assert.ok(lit0 < 20, `direct-window-only mode has only short lit runs (${lit0})`);
  assert.ok(lit0 < lit26, 'analog afterglow extends the lit run');

  // Intermediate persistence gives an intermediate afterglow length.
  core.setZapper({ x: 100, y: 40, persistence: 8, trigger: true });
  core.reset();
  for (let i = 0; i < 4; i++) core.runFrame(0);
  const [lo8, hi8] = core.readMemory(0x22, 2);
  const lit8 = lo8 | (hi8 << 8);
  assert.ok(lit8 > lit0, `8-line afterglow exceeds direct-only (${lit8} > ${lit0})`);
  assert.ok(lit8 < lit26, `8-line afterglow is shorter than 26 lines (${lit8} < ${lit26})`);
});

test('round 12: NES adapter applyOptions lightgun, reset/loadROM and save-state keep zapper afterglow', async () => {
  const { rom } = makeZapperWhiteRom();
  const core = await createCore({ system: NES, rom, options: { audio: false } });

  // Controls-dialog lightgun option wires straight into NES port 1 (player 1).
  core.applyOptions({ lightgun: { x: 120, y: 80, player: 1, persistence: 20 } });
  assert.deepEqual(core.getInputDevices(), ['standard', 'zapper']);
  let zs = core.getZapperState(1);
  assert.equal(zs.x, 120);
  assert.equal(zs.y, 80);
  assert.equal(zs.persistence, 20);
  assert.equal(zs.active, true);
  core.applyOptions({ lightgun: { x: 130, y: 90, player: 1 } });
  zs = core.getZapperState(1);
  assert.equal(zs.x, 130);
  assert.equal(zs.y, 90);
  assert.equal(zs.persistence, 20, 'reposition keeps analog afterglow setting');
  core.applyOptions({ lightgun: null });
  assert.deepEqual(core.getInputDevices(), ['standard', 'standard']);
  assert.equal(core.getZapperState(1).active, false);

  // A manually configured zapper is not cleared by unrelated option updates
  // that carry lightgun: null.
  core.setZapper({ x: 100, y: 40, persistence: 1000, trigger: true });
  core.applyOptions({ region: 'ntsc', lightgun: null });
  assert.deepEqual(core.getInputDevices(), ['standard', 'zapper']);

  // With 1000-line persistence the capacitor still holds a visible charge at
  // frame end, so the adapter state and save-state show the analog afterglow.
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const charged = core.getZapperState(1);
  assert.ok(charged.voltage > 0.1, `capacitor holds charge at frame end (${charged.voltage})`);
  assert.equal(charged.light, true, 'afterglow keeps the light bit active');
  const saved = JSON.parse(JSON.stringify(core.saveState()));
  assert.equal(saved.inputState.devices[1], 'zapper');
  assert.equal(saved.inputState.zappers[1].persistence, 1000);
  assert.equal(saved.inputState.zappers[1].voltage, charged.voltage);

  // reset() keeps the device/pose/afterglow configuration but drops charge.
  core.reset();
  assert.deepEqual(core.getInputDevices(), ['standard', 'zapper']);
  const resetState = core.getZapperState(1);
  assert.equal(resetState.x, 100);
  assert.equal(resetState.y, 40);
  assert.equal(resetState.persistence, 1000);
  assert.equal(resetState.trigger, true);
  assert.equal(resetState.voltage, 0);
  assert.equal(resetState.lastPpuTime, null);
  assert.equal(resetState.light, false);

  // Restore an earlier charge from the save state and rebuild the config.
  core.setZapper({ x: 5, y: 5, persistence: 0 });
  core.loadState(saved);
  const restored = core.getZapperState(1);
  assert.equal(restored.active, true);
  assert.equal(restored.x, 100);
  assert.equal(restored.y, 40);
  assert.equal(restored.persistence, 1000);
  assert.equal(restored.trigger, true);
  assert.ok(Math.abs(restored.voltage - charged.voltage) < 1e-12, 'voltage is restored');
  assert.equal(restored.lastPpuTime, charged.lastPpuTime);
  assert.equal(restored.light, true);

  // loadROM re-applies port/pose/persistence to a fresh core without old charge.
  core.loadROM(rom);
  assert.deepEqual(core.getInputDevices(), ['standard', 'zapper']);
  const fresh = core.getZapperState(1);
  assert.equal(fresh.x, 100);
  assert.equal(fresh.y, 40);
  assert.equal(fresh.persistence, 1000);
  assert.equal(fresh.trigger, true);
  assert.equal(fresh.voltage, 0);
  assert.equal(fresh.lastPpuTime, null);
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const recharged = core.getZapperState(1);
  assert.ok(recharged.voltage > 0.1);
  assert.equal(recharged.light, true);

  // Constructor options configure the same analog zapper path directly.
  const configured = new NesAdapter({
    system: NES,
    rom,
    inputDevices: ['standard', 'zapper'],
    zapper: { x: 70, y: 50, persistence: 12, trigger: true },
  });
  const cz = configured.getZapperState(1);
  assert.deepEqual(configured.getInputDevices(), ['standard', 'zapper']);
  assert.equal(cz.x, 70);
  assert.equal(cz.y, 50);
  assert.equal(cz.persistence, 12);
  assert.equal(cz.trigger, true);
  assert.equal(configured.getInputState().zappers[1].persistence, 12);
});

// ------------------------------------------------------------------ round 16: rewind / PPU colour control

test('round 16: NES adapter captures rewind frames, restores state and reports getRewindInfo()', () => {
  const core = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: { frames: 10 } });
  let info = core.getRewindInfo();
  assert.equal(info.enabled, true);
  assert.equal(info.capacity, 10);
  assert.equal(info.fixedFrames, 10);
  assert.equal(info.frames, 1, 'constructor captures the initial state');
  assert.equal(info.canRewind, false);
  assert.ok(Math.abs(info.fps - core.fps) < 1e-9, 'info includes the core fps');
  assert.equal(core.getDebugSnapshot().frames, 0);

  core.runFrame(0);
  core.runFrame(0);
  const frame2 = fbBytes(core);
  assert.equal(core.getDebugSnapshot().frames, 2);
  info = core.getRewindInfo();
  assert.equal(info.frames, 3, 'one snapshot per completed frame');
  assert.equal(info.canRewind, true);
  assert.ok(Math.abs(info.seconds - 2 / core.fps) < 1e-9);

  core.runFrame(0);
  core.runFrame(0);
  assert.equal(core.getDebugSnapshot().frames, 4);
  core.drainAudio();
  assert.equal(core.rewindFrames(2), 2);
  assert.equal(core.getDebugSnapshot().frames, 2, 'frame counter rewinds with the snapshot');
  assert.deepEqual(fbBytes(core), frame2, 'framebuffer matches the frame 2 snapshot');
  assert.equal(core.getRewindInfo().frames, 3);
  assert.equal(core.drainAudio().length, 0, 'audio from the abandoned future is dropped');

  // Stepping forward after a rewind captures new history and discards the old future.
  core.runFrame(0);
  assert.equal(core.getRewindInfo().frames, 4);
  assert.equal(core.rewindFrames(100), 3, 'cannot rewind past the oldest snapshot');
  assert.equal(core.getRewindInfo().frames, 1);
  assert.equal(core.getRewindInfo().canRewind, false);
  assert.equal(core.rewindFrames(1), 0);
});

test('round 16: NES adapter rewind supports live length changes, seconds and disabling', () => {
  // Fixed frame count stays fixed across fps/region; seconds-based lengths use floor(fps * seconds).
  const fixed = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: { frames: 5 } });
  assert.equal(fixed.getRewindInfo().fixedFrames, 5);
  for (let i = 0; i < 8; i++) fixed.runFrame(0);
  assert.equal(fixed.getRewindInfo().frames, 5, 'ring buffer holds at most fixedFrames entries');
  assert.equal(fixed.rewindFrames(100), 4);

  assert.equal(fixed.setRewindOptions({ seconds: 1 }), true, 'length change is applied');
  let info = fixed.getRewindInfo();
  assert.equal(info.fixedFrames, null);
  assert.equal(info.capacity, Math.floor(fixed.fps * 1));
  assert.equal(info.frames, 1, 'reconfiguring starts a fresh history with the current frame');
  assert.equal(fixed.setRewindOptions({ seconds: 1 }), false, 'same config is a no-op');

  assert.equal(fixed.setRewindOptions(false), true);
  assert.equal(fixed.getRewindInfo().enabled, false);
  fixed.runFrame(0);
  fixed.runFrame(0);
  assert.equal(fixed.getRewindInfo().frames, 0);
  assert.equal(fixed.rewindFrames(1), 0);
  assert.equal(fixed.setRewindOptions({ seconds: 2 }), true, 'can be re-enabled live');
  assert.equal(fixed.getRewindInfo().capacity, Math.floor(fixed.fps * 2));

  // rewindSeconds and rewindFrames constructor shorthands.
  const shorthand = new NesAdapter({ system: NES, rom: DEMO_ROM, rewindSeconds: 2 });
  assert.equal(shorthand.getRewindInfo().capacity, Math.floor(shorthand.fps * 2));
  const frames = new NesAdapter({ system: NES, rom: DEMO_ROM, rewindFrames: 3 });
  assert.equal(frames.getRewindInfo().fixedFrames, 3);

  // rewind: false turns the buffer off completely.
  const off = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: false });
  const offInfo = off.getRewindInfo();
  assert.equal(offInfo.enabled, false);
  assert.equal(offInfo.capacity, 0);
  assert.equal(offInfo.frames, 0);
  assert.equal(offInfo.canRewind, false);
  off.runFrame(0);
  off.runFrame(0);
  assert.equal(off.getRewindInfo().frames, 0);
  assert.equal(off.rewindFrames(1), 0);

  // reset()/loadROM() clear the old history and capture the fresh state.
  const resettable = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: { frames: 6 } });
  for (let i = 0; i < 4; i++) resettable.runFrame(0);
  assert.equal(resettable.getRewindInfo().frames, 5);
  resettable.reset();
  assert.equal(resettable.getRewindInfo().frames, 1);
  assert.equal(resettable.getRewindInfo().canRewind, false);
});

test('round 16: NES adapter setPpuMask writes PPUMASK through the core and snapshots report the region', async () => {
  const core = await bootDemo();
  core.runFrame(0);
  const before = core.getGraphicsSnapshot();
  assert.equal(before.region, 'ntsc');
  assert.equal(typeof before.mask, 'number');

  assert.equal(core.setPpuMask(0x21), true, 'grayscale + red emphasis');
  assert.equal(core.nes.ppu.mask, 0x21);
  assert.equal(core.getGraphicsSnapshot().mask, 0x21);
  assert.equal(core.getDebugSnapshot().ppu.mask, 0x21);
  assert.equal(core.setPpuMask(0x00), true);
  assert.equal(core.getGraphicsSnapshot().mask, 0x00);

  // PAL cartridge headers are reported so the debugger swaps red/green emphasis.
  const palRom = makeInesRom({ mapper: 0, region: 'pal' });
  const pal = new NesAdapter({ system: NES, rom: palRom, rewind: false });
  assert.equal(pal.getGraphicsSnapshot().region, 'pal');
});

test('round 26: NES adapter snapshots expose the MMC3 IRQ revision and Dendy region', () => {
  const romBytes = (file) => new Uint8Array(readFileSync(new URL(`../../tests/roms/${file}`, import.meta.url)));
  for (const [file, rev] of [
    ['polycore-mmc3-rev-a.nes', 'A'],
    ['polycore-mmc3-rev-b.nes', 'B'],
    ['polycore-mmc3-rev-c.nes', 'C'],
    ['polycore-mmc3-mcacc.nes', 'MC-ACC'],
  ]) {
    const core = new NesAdapter({ system: NES, rom: romBytes(file), rewind: false });
    assert.equal(core.getDebugSnapshot().mapper.irqRevision, rev, `${file} debug snapshot`);
    assert.equal(core.getGraphicsSnapshot().mapper.irqRevision, rev, `${file} graphics snapshot`);
  }
  // Plain iNES mapper 4 keeps the core fallback (Sharp new-style B).
  const plain = new NesAdapter({
    system: NES,
    rom: makeInesRom({ mapper: 4, prg: new Uint8Array(32768), chr: new Uint8Array(8192) }),
    rewind: false,
  });
  assert.equal(plain.getDebugSnapshot().mapper.irqRevision, 'B');
  assert.equal(plain.getGraphicsSnapshot().mapper.irqRevision, 'B');
  // NROM has no MMC3 revision, and byte-12 Dendy is reported as Dendy.
  const nrom = new NesAdapter({ system: NES, rom: romBytes('polycore-timing-dendy.nes'), rewind: false });
  assert.equal(nrom.getDebugSnapshot().mapper.irqRevision, null);
  assert.equal(nrom.getGraphicsSnapshot().mapper.irqRevision, null);
  assert.equal(nrom.getDebugSnapshot().region, 'dendy');
  assert.equal(nrom.getGraphicsSnapshot().region, 'dendy');
});

// ------------------------------------------------------------------ round 17: input recording / replay

test('round 17: NES adapter records inputs with checksums, serializes JSON and replays identically after reset', () => {
  const core = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: { frames: 30 } });
  assert.equal(core.isInputRecording(), false);
  assert.equal(core.getInputReplayInfo().active, false);

  const rec = core.startInputRecording();
  assert.equal(core.isInputRecording(), true);
  assert.equal(core.getInputRecording(), rec);
  const masks = [
    INPUT_BITS.A,
    INPUT_BITS.RIGHT,
    INPUT_BITS.RIGHT | INPUT_BITS.B,
    0,
    INPUT_BITS.LEFT | INPUT_BITS.START,
    INPUT_BITS.DOWN,
  ];
  for (const mask of masks) core.runFrame(mask);
  assert.equal(core.isInputRecording(), true, 'recording stays active until stopped');
  const finished = core.stopInputRecording();
  assert.equal(finished, rec);
  assert.equal(core.isInputRecording(), false);
  assert.equal(core.stopInputRecording(), null);

  assert.equal(finished.frames.length, masks.length);
  assert.equal(finished.startFrame, 0);
  for (let i = 0; i < masks.length; i++) {
    assert.equal(finished.frames[i].frame, i);
    assert.deepEqual(finished.frames[i].buttons, [toNesButtons(masks[i]), 0, 0, 0]);
    assert.match(finished.frames[i].checksum, /^[0-9a-f]{16}$/);
  }
  const savedFb = fbBytes(core);
  const savedRam = [...core.readMemory(0, 4)];

  const json = JSON.parse(JSON.stringify(core.serializeRecording(finished)));
  assert.equal(json.version, 1);
  assert.equal(json.system, 'nes');
  assert.equal(json.fps, core.fps);
  assert.equal(json.frames.length, masks.length);
  const loaded = core.parseInputRecording(json);
  assert.equal(loaded.frameCount, masks.length);
  assert.deepEqual(loaded.frames[4].buttons, [toNesButtons(masks[4]), 0, 0, 0]);
  assert.throws(() => core.parseInputRecording({ system: 'gb', frames: [] }), /Not an NES input recording/);
  assert.throws(
    () => core.parseInputRecording({ version: 2, system: 'nes', frames: [] }),
    /Unsupported NES input recording version 2/,
  );
  assert.throws(
    () => core.parseInputRecording({ version: 1, system: 'nes', frames: [{ frame: 0, buttons: [0], checksum: 'xyz' }] }),
    /invalid checksum/,
  );

  // A replay cannot start while recording; the core's message reaches the caller.
  core.startInputRecording();
  assert.throws(() => core.replayInputRecording(loaded), /Stop the input recording before starting a replay/);
  core.stopInputRecording();

  // Reset and replay from frame 0: live input is ignored and every checksum matches.
  core.resetCold();
  assert.equal(core.getDebugSnapshot().frames, 0);
  const replayStart = core.replayInputRecording(loaded, { startFrame: 0, verify: true });
  assert.equal(replayStart.active, true);
  assert.equal(replayStart.totalFrames, masks.length);
  for (const mask of [INPUT_BITS.LEFT, INPUT_BITS.A, 0, INPUT_BITS.B, INPUT_BITS.RIGHT, INPUT_BITS.START]) {
    core.runFrame(mask);
  }
  const info = core.getInputReplayInfo();
  assert.equal(info.active, false);
  assert.equal(info.completed, true);
  assert.equal(info.ok, true);
  assert.equal(info.mismatchCount, 0);
  assert.equal(info.replayedFrames, masks.length);
  assert.deepEqual(fbBytes(core), savedFb);
  assert.deepEqual([...core.readMemory(0, 4)], savedRam);

  // Recording started mid-run keeps its frame numbers and replays from there.
  const mid = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: false });
  for (let i = 0; i < 3; i++) mid.runFrame(0);
  mid.startInputRecording();
  mid.runFrame(INPUT_BITS.RIGHT);
  mid.runFrame(INPUT_BITS.A);
  const late = mid.stopInputRecording();
  assert.equal(late.startFrame, 3);
  assert.deepEqual(late.frames.map((entry) => entry.frame), [3, 4]);
  const midFb = fbBytes(mid);
  mid.resetCold();
  const warm = mid.replayInputRecording(loaded, { startFrame: 0 });
  assert.equal(warm.totalFrames, masks.length);
  mid.stopInputReplay();
  mid.resetCold();
  // Replay the late recording from its own start frame after warming up deterministically.
  mid.replayInputRecording(late, { startFrame: 3 });
  for (let i = 0; i < 5; i++) mid.runFrame(INPUT_BITS.LEFT);
  const lateInfo = mid.getInputReplayInfo();
  assert.equal(lateInfo.completed, true);
  assert.equal(lateInfo.replayedFrames, 2);
  assert.equal(lateInfo.ok, true);
  assert.deepEqual(fbBytes(mid), midFb);
});

test('round 17: NES adapter reports the first mismatching replay frame and stops replays', async () => {
  const core = await bootDemo();
  core.resetCold();
  core.startInputRecording();
  for (const mask of [0, INPUT_BITS.RIGHT, INPUT_BITS.RIGHT, INPUT_BITS.A, 0]) core.runFrame(mask);
  const rec = core.stopInputRecording();
  const data = core.serializeRecording(rec);
  data.frames[2] = { ...data.frames[2], checksum: '0000000000000000' };
  const tampered = core.parseInputRecording(data);

  core.resetCold();
  core.replayInputRecording(tampered, { startFrame: 0 });
  for (let i = 0; i < 5; i++) core.runFrame(0);
  const info = core.getInputReplayInfo();
  assert.equal(info.completed, true);
  assert.equal(info.ok, false);
  assert.equal(info.mismatchCount, 1);
  assert.equal(info.firstMismatch.frame, 2);
  assert.equal(info.firstMismatch.expected, '0000000000000000');
  assert.match(info.firstMismatch.actual, /^[0-9a-f]{16}$/);

  // strict: true throws the core's exact message.
  const strictCore = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: false });
  strictCore.replayInputRecording(tampered, { startFrame: 0, strict: true });
  assert.throws(
    () => {
      for (let i = 0; i < 5; i++) strictCore.runFrame(0);
    },
    /Input replay checksum mismatch at frame 2: expected 0000000000000000, got [0-9a-f]{16}/,
  );

  // stopInputReplay ends an active replay and reports the progress so far.
  core.resetCold();
  core.replayInputRecording(rec, { startFrame: 0 });
  core.runFrame(0);
  core.runFrame(0);
  const stopped = core.stopInputReplay();
  assert.equal(stopped.active, false);
  assert.equal(stopped.replayedFrames, 2);
  assert.equal(stopped.completed, false);
  assert.equal(core.getInputReplayInfo().totalFrames, 0);
});

test('round 17: NES adapter surfaces the core save-state version and ROM checksum rejections', async () => {
  const core = await bootDemo();
  core.runFrame(INPUT_BITS.RIGHT);
  const state = JSON.parse(JSON.stringify(core.saveState()));
  const fbBefore = fbBytes(core);
  const before = core.getDebugSnapshot();

  assert.throws(() => core.loadState({ ...state, version: 3 }), /Unsupported NES save state version 3 \(expected 2\)/);
  const noVersion = { ...state };
  delete noVersion.version;
  assert.throws(
    () => core.loadState(noVersion),
    /Unsupported NES save state version \(missing\) \(expected 2\)/,
  );
  assert.throws(
    () => core.loadState({ ...state, romChecksum: '0000000000000000' }),
    /NES save state belongs to a different ROM \(state checksum 0000000000000000, current ROM checksum [0-9a-f]{16}\)/,
  );
  const noChecksum = { ...state };
  delete noChecksum.romChecksum;
  assert.throws(() => core.loadState(noChecksum), /NES save state is missing the ROM checksum/);

  // Rejected loads leave the running state untouched.
  assert.deepEqual(fbBytes(core), fbBefore);
  const after = core.getDebugSnapshot();
  assert.equal(after.ticks, before.ticks);
  assert.equal(after.frames, before.frames);
  assert.deepEqual(after.registers, before.registers);

  // A state from another ROM is rejected with the core's clear message.
  const other = new NesAdapter({ system: NES, rom: makeInesRom({ mapper: 0 }), rewind: false });
  other.runFrame(0);
  assert.throws(() => core.loadState(other.saveState()), /NES save state belongs to a different ROM/);
});

test('getRewindMemoryBytes estimates the rewind buffer memory and follows buffer usage', () => {
  const off = new NesAdapter({ system: NES, rom: DEMO_ROM, rewind: false });
  assert.equal(off.getRewindMemoryBytes(), 0);

  const core = new NesAdapter({ system: NES, rom: DEMO_ROM, rewindFrames: 30 });
  const initial = core.getRewindMemoryBytes();
  assert.ok(initial > 0, 'first snapshot is counted');
  let grown = initial;
  for (let i = 0; i < 20; i++) {
    core.runFrame(0);
    grown = core.getRewindMemoryBytes();
  }
  assert.ok(grown > initial * 2, `grown ${grown} > initial ${initial} * 2`);
  assert.equal(core.getRewindMemoryBytes(), grown, 'warm cache returns the same value');

  core.setRewindOptions({ frames: 5 });
  const small = core.getRewindMemoryBytes();
  assert.ok(small > 0 && small < grown, 'shrinking the ring buffer lowers the estimate');
  assert.equal(core.getRewindInfo().capacity, 5);
});

test('round 45: NES snapshots expose mapperSupportInfo and mapperSupportTable for the loaded ROM and chosen IDs', async () => {
  const table = mapperSupportTable();
  const expectedCounts = { total: table.length, implemented: 0, fallback: 0, unsupported: 0 };
  for (const entry of table) expectedCounts[entry.kind] += 1;
  assert.equal(table.length, 256);
  assert.equal(expectedCounts.implemented + expectedCounts.fallback + expectedCounts.unsupported, 256);
  assert.equal(table[247].kind, 'fallback');

  const core = await bootDemo();
  const gfx = core.getGraphicsSnapshot();
  assert.equal(gfx.mapper.id, 0);
  assert.equal(gfx.mapper.support.id, 0);
  assert.equal(gfx.mapper.support.kind, 'implemented');
  assert.equal(gfx.mapper.support.supported, true);
  assert.equal(gfx.mapper.support.reason, 'implemented and registered mapper');
  assert.equal(typeof gfx.mapper.support.name, 'string');
  assert.equal(gfx.mapper.supportTable.length, 256);
  assert.equal(gfx.mapper.supportLookup.length, 0x1000);
  assert.deepEqual(gfx.mapper.supportCounts, expectedCounts);

  assert.equal(nesMapperLookup(gfx, '10').kind, 'implemented');
  assert.equal(nesMapperLookup(gfx, '247').kind, 'fallback');
  assert.match(nesMapperLookup(gfx, '247').reason, /documented fallback/);
  const unsupported = nesMapperLookup(gfx, '999');
  assert.equal(unsupported.kind, 'unsupported');
  assert.match(unsupported.reason, /no implementation is registered for mapper 999; createMapper rejects this id/);
  assert.equal(nesMapperLookup(gfx, '4095').kind, 'unsupported');
  assert.equal(nesMapperLookup(gfx, '4096').kind, 'invalid');
  assert.equal(nesMapperLookupRows(gfx, '0')[1][1], 'implemented');
  assert.equal(nesMapperLookupRows(gfx, '247')[1][1], 'documented fallback');
  assert.equal(nesMapperLookupRows(gfx, '999')[1][1], 'not supported');

  const m247Rom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mapper247-banking.nes', import.meta.url)));
  const m247 = new NesAdapter({ system: NES, rom: m247Rom, audio: false, options: { audio: false } });
  const g247 = m247.getGraphicsSnapshot();
  assert.equal(g247.mapper.id, 247);
  assert.equal(g247.mapper.support.id, 247);
  assert.equal(g247.mapper.support.kind, 'fallback');
  assert.equal(g247.mapper.support.supported, true);
  assert.match(g247.mapper.support.reason, /documented fallback: no public mapper 247 definition/);
});


test('round 48: NES adapter timing snapshot exposes VBlank start, sprite-0 hit history, DMC loops and MMC3 state', async () => {
  const sprite0Rom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-sprite0.nes', import.meta.url)));
  const core = await bootDemo({ rom: sprite0Rom, options: { audio: false } });
  for (let i = 0; i < 6; i++) core.runFrame(0);
  const gfx = core.getGraphicsSnapshot();
  const timing = gfx.timing;
  assert.ok(timing, 'timing snapshot exists');
  assert.equal(timing.region, 'ntsc');
  assert.deepEqual(timing.vblank, { scanline: 241, dot: 1, nmiDot: 2 });
  assert.equal(typeof timing.overflow.flag, 'boolean');
  assert.ok(timing.sprite0.history.length >= 2, 'sprite-0 hits are collected across frames');
  const latest = timing.sprite0.history[timing.sprite0.history.length - 1];
  assert.ok(Number.isInteger(latest.frame) && latest.frame > 0);
  assert.ok(Number.isInteger(latest.line) && latest.line >= 0 && latest.line < 240);
  assert.ok(Number.isInteger(latest.dot) && latest.dot >= 0 && latest.dot <= 255);
  for (let i = 1; i < timing.sprite0.history.length; i++) {
    assert.ok(timing.sprite0.history[i].frame > timing.sprite0.history[i - 1].frame, 'history is chronological');
  }
  assert.ok(timing.sprite0.history.length <= 8);
  assert.equal(typeof timing.dmc.loop, 'boolean');
  assert.equal(typeof timing.dmc.irqEnabled, 'boolean');
  assert.equal(timing.mmc3, null, 'no MMC3 fields for an NROM ROM');
  core.nes.apu.dmc.loop = true;
  core.nes.apu.dmc.irqEnabled = true;
  core.nes.apu.dmc.bytesRemaining = 33;
  const dmc = core.getGraphicsSnapshot().timing.dmc;
  assert.equal(dmc.loop, true);
  assert.equal(dmc.irqEnabled, true);
  assert.equal(dmc.bytesRemaining, 33);
  core.reset();
  assert.deepEqual(core.getGraphicsSnapshot().timing.sprite0.history, []);

  const mmc3Rom = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc3.nes', import.meta.url)));
  const mmc3 = await bootDemo({ rom: mmc3Rom, options: { audio: false } });
  for (let i = 0; i < 2; i++) mmc3.runFrame(0);
  const mc = mmc3.getGraphicsSnapshot().timing.mmc3;
  assert.ok(mc, 'MMC3 timing fields exist for an MMC3 ROM');
  assert.ok(Number.isInteger(mc.irqCounter) && Number.isInteger(mc.irqLatch));
  assert.equal(typeof mc.irqEnabled, 'boolean');
  assert.equal(typeof mc.irqPending, 'boolean');
  assert.equal(typeof mc.a12LowCycles, 'number');
  assert.ok(typeof mc.irqRevision === 'string' && mc.irqRevision.length > 0);
});

test('round 49: NES timing snapshot exposes live R56 sprite evaluation and counts DMC IRQ edges', () => {
  const core = new NesAdapter({
    system: NES,
    rom: new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-dmc.nes', import.meta.url))),
    audio: true,
  });
  for (let i = 0; i < 12; i++) core.runFrame(0);
  const gfx = core.getGraphicsSnapshot();
  const se = gfx.timing.spriteEval;
  assert.ok(se && typeof se === 'object');
  for (const key of ['index', 'slots', 'byte', 'overflowRemaining', 'oamAddr']) {
    assert.equal(typeof se[key], 'number', `spriteEval.${key}`);
  }
  assert.equal(typeof se.done, 'boolean');
  assert.equal(typeof se.started, 'boolean');
  assert.equal(typeof se.overflowPending, 'boolean');
  assert.equal(typeof se.firstIsSprite0, 'boolean');
  const edges = gfx.timing.dmcEdges;
  assert.ok(edges && typeof edges === 'object');
  assert.ok(edges.rises >= 2, `rise edges counted (${edges.rises})`);
  assert.ok(edges.falls >= 2, `fall edges counted (${edges.falls})`);
  assert.ok(edges.last && (edges.last.kind === 'rise' || edges.last.kind === 'fall'));
  assert.equal(typeof edges.last.frame, 'number');
  assert.equal(typeof edges.last.line, 'number');
  assert.equal(typeof edges.last.dot, 'number');

  core.reset();
  assert.deepEqual(core.getGraphicsSnapshot().timing.dmcEdges, { rises: 0, falls: 0, last: null });
  const state = core.saveState();
  core.loadState(state);
  assert.deepEqual(core.getGraphicsSnapshot().timing.dmcEdges, { rises: 0, falls: 0, last: null });
});
