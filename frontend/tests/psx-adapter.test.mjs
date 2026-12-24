import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PsxAdapter,
  parsePsxTestProgram,
  PSX_ADAPTER_MEMORY_SIZE,
  PSX_CYCLES_PER_FRAME,
  PSX_CPU_CLOCK,
  PSX_HEX_FORMAT,
} from '../src/psx-adapter.js';
import { disassembleMips, disassembleAroundMips, MIPS_GPR_NAMES, MIPS_REGISTER_LABELS } from '../src/psx-disasm.js';
import { inspectPsxRom, inspectRom, formatPsxRomInfo, formatRomInfo } from '../src/rom-info.js';
import { findSystem, detectSystemByFilename } from '../src/systems.js';
import { coreIdForSystem, hasRealCore } from '../src/core-registry.js';

const PSX = findSystem('ps1');
const BIN_DIR = new URL('../../tests/psx/bins/', import.meta.url);
const readBin = (name) => new Uint8Array(readFileSync(new URL(name, BIN_DIR)));
const encoder = new TextEncoder();
const encode = (text) => encoder.encode(text);

function makeAdapter(name = 'alu.hex', options = {}) {
  return new PsxAdapter({ system: PSX, rom: readBin(name), audio: false, ...options });
}

function readLe32(adapter, address) {
  const bytes = adapter.readMemory(address, 4);
  return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
}

test('round 32 PSX: system entry, extensions and core registry use the real JS adapter', () => {
  assert.equal(coreIdForSystem('ps1'), 'ps1');
  assert.equal(hasRealCore('ps1'), true);
  assert.deepEqual(PSX.extensions, ['.psx', '.bin']);
  assert.equal(detectSystemByFilename('game.psx'), 'ps1');
  assert.equal(detectSystemByFilename('game.bin'), null);
  assert.equal(PSX.screen.width, 320);
  assert.equal(PSX.screen.height, 240);
});

test('round 32 PSX: core info, screen, audio and unsupported features', () => {
  const info = PsxAdapter.coreInfo;
  assert.equal(info.id, 'psx');
  assert.equal(info.name, 'PlayStation R3000A');
  assert.equal(info.mock, false);
  assert.equal(info.capabilities.debugger, true);
  assert.equal(info.capabilities.graphics, true);
  assert.equal(info.capabilities.audio, false);
  assert.equal(info.capabilities.saveStates, false);
  assert.equal(info.capabilities.breakpoints, true);
  assert.equal(info.capabilities.disassembleAround, true);
  assert.equal(info.capabilities.stepInstruction, true);

  const adapter = makeAdapter();
  assert.equal(adapter.coreInfo, PsxAdapter.coreInfo);
  assert.equal(adapter.system.id, 'ps1');
  assert.deepEqual(adapter.getScreenSize(), { width: 320, height: 240 });
  assert.equal(adapter.fps, 59.94);
  assert.equal(adapter.getAudioSampleRate(), 44100);
  assert.equal(adapter.drainAudio().length, 0);
  assert.equal(adapter.getMemorySize(), PSX_ADAPTER_MEMORY_SIZE);
  assert.equal(PSX_ADAPTER_MEMORY_SIZE, 0xc0000000);
  assert.equal(PSX_CPU_CLOCK, 33868800);
  assert.equal(PSX_CYCLES_PER_FRAME, Math.floor(33868800 / 59.94));
  assert.equal(adapter.getFramebuffer().length, 320 * 240 * 4);
  assert.deepEqual([...adapter.getFramebuffer().slice(0, 4)], [10, 12, 16, 255]);
  // No save states, rewind or inputs exist for the PSX foundation.
  assert.equal(typeof adapter.saveState, 'undefined');
  assert.equal(typeof adapter.loadState, 'undefined');
  assert.equal(typeof adapter.captureRewind, 'undefined');
  assert.equal(typeof adapter.setPpuMask, 'undefined');
  assert.throws(() => new PsxAdapter({ rom: readBin('alu.hex') }), /needs a system descriptor/);
  assert.throws(() => new PsxAdapter({ system: PSX }), /needs a plain-text PSX test program/);
});

test('round 32 PSX: all five test programs load as plain-text programs and halt in _halt', () => {
  const expected = {
    'alu.hex': 0x80010000,
    'branches.hex': 0x80010000,
    'loaddelay.hex': 0x80010000,
    'muldiv.hex': 0x80010000,
    'exceptions.hex': 0x80000000,
  };
  for (const [name, origin] of Object.entries(expected)) {
    const bytes = readBin(name);
    const adapter = makeAdapter(name);
    assert.deepEqual(adapter.program.origin, origin, `${name} origin`);
    assert.equal(adapter.program.entry, origin);
    assert.equal(adapter.program.format, PSX_HEX_FORMAT);
    assert.equal(adapter.program.size, adapter.program.wordCount * 4);
    assert.equal(adapter.program.romSize, bytes.length);
    assert.match(adapter.romHash, /^[0-9A-F]{8}$/);
    assert.equal(adapter.getDebugSnapshot().registers.PC, origin, `${name} starts at its origin`);

    const result = adapter.runFrame(0);
    assert.equal(result.stopped, 'halt', `${name} halts`);
    assert.ok(result.instructions > 0);
    assert.equal(result.frames, 1);
    assert.equal(result.cycles, result.ticks);
    const snap = adapter.getDebugSnapshot();
    assert.equal(snap.arch, 'mips');
    assert.equal(snap.system, 'ps1');
    assert.equal(snap.halted, true);
    assert.equal(snap.haltReason, 'halt');
    assert.equal(snap.execution.halted, true);
    assert.equal(snap.execution.endLoop, true);
    assert.equal(snap.execution.inDelaySlot, false);
    assert.equal(adapter.isHalted(), true);
    // PC sits on the self-branch (`j _halt`) and the word is really a jump to itself.
    const instr = readLe32(adapter, snap.registers.PC);
    assert.equal((instr >>> 26) & 0x3f, 0x02);
    assert.equal((((snap.registers.PC + 4) & 0xf0000000) | ((instr & 0x03ffffff) << 2)) >>> 0, snap.registers.PC);
    // Running again keeps the core halted without executing more instructions.
    const again = adapter.runFrame(0);
    assert.equal(again.stopped, 'halt');
    assert.equal(again.cycles, 0);
    assert.equal(again.instructions, 0);
    const step = adapter.stepInstruction();
    assert.equal(step.executed, false);
    assert.equal(step.halted, true);
    assert.equal(step.pc, snap.registers.PC);
    assert.equal(step.text, 'j 0x' + snap.registers.PC.toString(16).toUpperCase().padStart(8, '0'));
  }
});

test('round 32 PSX: alu.hex results are readable in RAM through KUSEG, KSEG0 and KSEG1', () => {
  const adapter = makeAdapter('alu.hex');
  const run = adapter.runFrame(0);
  assert.equal(run.stopped, 'halt');
  assert.equal(readLe32(adapter, 0x80010800), 0xffffffff);
  assert.equal(readLe32(adapter, 0x80010804), 0x00001234);
  assert.equal(readLe32(adapter, 0x80010900), 0x600d);
  assert.equal(readLe32(adapter, 0x00010800), 0xffffffff);
  assert.equal(readLe32(adapter, 0x20010800), 0xffffffff);
  assert.equal(readLe32(adapter, 0xa0010800), 0xffffffff);
  assert.deepEqual([...adapter.readMemory(0x80010800, 4)], [0xff, 0xff, 0xff, 0xff]);
  assert.deepEqual([...adapter.readMemory(0x00010800, 4)], [0xff, 0xff, 0xff, 0xff]);
  assert.deepEqual([...adapter.readMemory(0xa0010800, 4)], [0xff, 0xff, 0xff, 0xff]);
  // KSEG2 is unmapped (no TLB): reads return 0.
  assert.deepEqual([...adapter.readMemory(0xc0010800, 4)], [0, 0, 0, 0]);
  // Reads crossing into KSEG2 clamp instead of throwing.
  const edge = adapter.readMemory(0xbffffffc, 8);
  assert.equal(edge.length, 8);
  assert.deepEqual([...edge.slice(4)], [0, 0, 0, 0]);
  // Length 0 / invalid arguments are harmless.
  assert.equal(adapter.readMemory(0x80000000, 0).length, 0);
  assert.equal(adapter.readMemory(0x80000000, -5).length, 0);
});

test('round 32 PSX: debug and graphics snapshots expose R3000A/COP0 state and no invented fields', () => {
  const adapter = makeAdapter('alu.hex');
  const before = adapter.getDebugSnapshot();
  assert.equal(before.arch, 'mips');
  assert.equal(before.core, 'psx');
  assert.equal(before.coreName, 'PSX R3000A');
  assert.equal(before.halted, false);
  assert.equal(before.execution.halted, false);
  assert.equal(before.execution.inDelaySlot, false);
  assert.equal(before.execution.loadDelay, null);
  assert.equal(before.execution.lastException, null);
  assert.equal(before.registers.PC, 0x80010000);
  assert.equal(before.registers.HI, 0);
  assert.equal(before.registers.LO, 0);
  assert.equal(before.registers.zero, 0);
  assert.equal(MIPS_GPR_NAMES.length, 32);
  for (const name of MIPS_GPR_NAMES) assert.equal(typeof before.registers[name], 'number', `register ${name}`);
  assert.equal(typeof before.registers.at, 'number');
  assert.deepEqual(Object.keys(before.cop0).sort(), ['badvaddr', 'cause', 'epc', 'sr']);
  assert.equal(before.cop0.sr, 0x00400000, 'COP0 Status at reset (BEV set)');
  assert.equal(before.cop0.cause, 0);
  assert.equal(before.cop0.epc, 0);
  assert.equal(before.cop0.badvaddr, 0);
  assert.equal(before.ticks, 0);
  assert.equal(before.instructions, 0);
  assert.equal(before.cycleBase, null);
  assert.equal(before.absoluteCycles, null);
  assert.equal(before.memorySize, PSX_ADAPTER_MEMORY_SIZE);
  assert.equal(before.memory.ramSize, 2 * 1024 * 1024);
  assert.equal(before.memory.tlb, false);
  assert.deepEqual(before.memory.regions.map((r) => r.name), ['KUSEG', 'KSEG0', 'KSEG1', 'KSEG2']);
  for (const region of before.memory.regions.slice(0, 3)) assert.equal(region.mapped, true);
  assert.equal(before.memory.regions[3].mapped, false);
  assert.equal(before.memory.regions[0].start, 0x00000000);
  assert.equal(before.memory.regions[1].start, 0x80000000);
  assert.equal(before.memory.regions[2].start, 0xa0000000);
  assert.equal(before.program.format, PSX_HEX_FORMAT);
  assert.equal(before.program.entry, 0x80010000);
  assert.equal(before.region, 'KSEG0');
  assert.deepEqual(before.flags, {});
  assert.equal(before.romHash, adapter.romHash);

  adapter.runFrame(0);
  const gfx = adapter.getGraphicsSnapshot();
  assert.equal(gfx.kind, 'psx');
  assert.equal(gfx.model, 'psx');
  assert.equal(gfx.arch, 'mips');
  assert.equal(gfx.registers.t0, 0xffffffff);
  assert.equal(gfx.execution.halted, true);
  assert.equal(gfx.execution.lastException, null);
  assert.equal(gfx.execution.cycles, gfx.ticks);
  assert.ok(gfx.instructions > 0);
  assert.equal(gfx.rom.format, PSX_HEX_FORMAT);
  assert.equal(gfx.rom.size, readBin('alu.hex').length);
  assert.equal(gfx.rom.hash, adapter.romHash);
  assert.equal(gfx.audio.supported, false);
  assert.equal(gfx.saveState.supported, false);
  assert.equal(gfx.controller.supported, false);
  assert.deepEqual([...gfx.modelLimits], ['GPU', 'CD-ROM', 'SPU', 'timer', 'DMA', 'INTC']);
  assert.equal(gfx.program.origin, 0x80010000);
  assert.equal(gfx.memory.ramSize, 2 * 1024 * 1024);
});

test('round 32 PSX: exceptions.hex shows the last exception, COP0 EPC/Cause and the handler log', () => {
  const adapter = makeAdapter('exceptions.hex');
  const run = adapter.runFrame(0);
  assert.equal(run.stopped, 'halt');
  const snap = adapter.getDebugSnapshot();
  assert.equal(snap.program.origin, 0x80000000);
  assert.equal(snap.execution.lastException.code, 8, 'last exception was a syscall');
  assert.equal(snap.execution.lastException.bd, true, 'last syscall ran in a not-taken branch delay slot');
  assert.equal(snap.execution.lastException.bt, false);
  assert.equal(snap.execution.lastException.vector, 0x80000080);
  assert.equal(snap.cop0.epc, snap.execution.lastException.epc);
  assert.notEqual(snap.cop0.epc, 0);
  assert.notEqual(snap.cop0.cause, 0);
  assert.equal((snap.cop0.cause >>> 2) & 0x1f, 8);
  assert.equal((snap.cop0.cause & 0x80000000) !== 0, true, 'Cause.BD set');
  assert.equal((snap.cop0.cause & 0x40000000) !== 0, false, 'Cause.BT clear');
  assert.equal((snap.cop0.sr & 0x00400000), 0, 'main cleared BEV before raising exceptions');
  assert.equal(readLe32(adapter, 0x80000208), 6, 'six exceptions logged');
  assert.equal(readLe32(adapter, 0x8000020c), 0x600d, 'main continued after every handler return');
  assert.equal(snap.execution.loadDelay, null);
  assert.equal(snap.halted, true);
});

test('round 32 PSX: breakpoints stop a frame, step executes one instruction and reset restarts', () => {
  const adapter = makeAdapter('alu.hex');
  adapter.setBreakpoints([-1, 1.5, 'nope', 0x100000000, 0x80010004]);
  assert.deepEqual([...adapter.breakpoints], [0x80010004]);

  const hit = adapter.runFrame(0);
  assert.equal(hit.stopped, 'breakpoint');
  assert.equal(hit.breakpoint, 0x80010004);
  assert.equal(hit.frames, 0);
  assert.equal(hit.cycles, 1);
  assert.equal(hit.instructions, 1);
  assert.equal(adapter.getDebugSnapshot().registers.PC, 0x80010004);
  assert.equal(adapter.getDebugSnapshot().registers.t0, 0xffffffff);

  const step = adapter.stepInstruction();
  assert.equal(step.executed, true);
  assert.equal(step.halted, false);
  assert.equal(step.brk, false);
  assert.equal(step.pc, 0x80010008);
  assert.equal(step.cycles, 1);
  assert.equal(step.text, 'sll $t2, $t1, 4', 'text is the instruction at the new PC, like NES/SMS stepInstruction');

  const done = adapter.runFrame(0);
  assert.equal(done.stopped, 'halt');
  assert.equal(adapter.getDebugSnapshot().registers.PC, adapter.program.origin + 0xb4);

  adapter.reset();
  const afterReset = adapter.getDebugSnapshot();
  assert.equal(afterReset.registers.PC, 0x80010000);
  assert.equal(afterReset.ticks, 0);
  assert.equal(afterReset.instructions, 0);
  assert.equal(afterReset.frames, 0);
  assert.equal(afterReset.halted, false);
  assert.equal(afterReset.execution.halted, false);
  assert.equal(afterReset.registers.t0, 0);
  assert.equal(adapter.breakpoints.has(0x80010004), true, 'reset keeps breakpoints');
  assert.equal(adapter.runFrame(0).stopped, 'breakpoint');

  adapter.loadROM(readBin('alu.hex'));
  assert.equal(adapter.breakpoints.size, 0, 'loadROM clears breakpoints');
  adapter.setBreakpoints([0x80010004]);
  adapter.setBreakpoints([]);
  assert.equal(adapter.breakpoints.size, 0);
});

test('round 32 PSX: stepping instruction by instruction reaches the halt loop', () => {
  const adapter = makeAdapter('alu.hex');
  let steps = 0;
  let last = null;
  while (steps < 1000) {
    last = adapter.stepInstruction();
    steps += 1;
    assert.equal(last.executed, true);
    assert.equal(last.brk, false);
    if (last.halted) break;
  }
  assert.ok(last && last.halted, 'reaches halt by stepping');
  assert.equal(adapter.isHalted(), true);
  assert.equal(adapter.getDebugSnapshot().instructions, steps);
  assert.match(last.text, /^j 0x8001/);
  const atHalt = adapter.stepInstruction();
  assert.equal(atHalt.executed, false);
  assert.equal(atHalt.halted, true);
  assert.equal(atHalt.cycles, 0);
  // Stepping does not create frames.
  assert.equal(adapter.getDebugSnapshot().frames, 0);
});

test('round 32 PSX: debug reads, snapshots and disassembly have no side effects on the bus or CPU', () => {
  const adapter = makeAdapter('branches.hex');
  adapter.runFrame(0);
  const bus = adapter.bus;
  const cpu = adapter.cpu;
  const before = {
    unmappedReads: bus.unmappedReads,
    unmappedWrites: bus.unmappedWrites,
    cycles: cpu.cycles,
    instructions: cpu.instructions,
    pc: cpu.pc,
  };
  adapter.readMemory(0x80010000, 64);
  adapter.readMemory(0xc0000000, 16);
  adapter.readMemory(0xfffffff0, 32);
  adapter.readMemory(0xa0010000, 32);
  adapter.getDebugSnapshot();
  adapter.getGraphicsSnapshot();
  adapter.disassemble(0x80010000, 8);
  adapter.disassembleAround(cpu.pc, 3, 9);
  assert.equal(bus.unmappedReads, before.unmappedReads);
  assert.equal(bus.unmappedWrites, before.unmappedWrites);
  assert.equal(cpu.cycles, before.cycles);
  assert.equal(cpu.instructions, before.instructions);
  assert.equal(cpu.pc, before.pc);
});

test('round 32 PSX: KUSEG origin loads into physical RAM and aliases through KSEG0/KSEG1', () => {
  // addiu $t0, $zero, -1; _halt: beq $zero, $zero, -1 (self-branch); nop
  const program = encode('@00001000\n2408ffff\n1000ffff\n00000000\n');
  const adapter = new PsxAdapter({ system: PSX, rom: program, audio: false });
  assert.equal(adapter.program.origin, 0x00001000);
  assert.equal(adapter.program.physical, 0x00001000);
  assert.equal(adapter.getDebugSnapshot().region, 'KUSEG');
  assert.deepEqual([...adapter.readMemory(0x00001000, 4)], [0xff, 0xff, 0x08, 0x24]);
  assert.deepEqual([...adapter.readMemory(0x80001000, 4)], [0xff, 0xff, 0x08, 0x24]);
  assert.deepEqual([...adapter.readMemory(0xa0001000, 4)], [0xff, 0xff, 0x08, 0x24]);
  const result = adapter.runFrame(0);
  assert.equal(result.stopped, 'halt');
  const snap = adapter.getDebugSnapshot();
  assert.equal(snap.registers.t0, 0xffffffff);
  assert.equal(snap.registers.PC, 0x00001004);
  assert.equal(snap.region, 'KUSEG');
});

test('round 32 PSX: parsePsxTestProgram accepts PolyCore hex text and comments', () => {
  const parsed = parsePsxTestProgram(encode('# header\n@80010000 ; origin\n2408ffff # li t0,-1\n00000000\n'));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.origin, 0x80010000);
  assert.deepEqual(parsed.words, [0x2408ffff, 0x00000000]);
  assert.equal(parsed.wordCount, 2);
  assert.equal(parsed.size, 8);
  assert.equal(parsed.physical, 0x00010000);

  for (const file of ['alu.hex', 'branches.hex', 'loaddelay.hex', 'muldiv.hex', 'exceptions.hex']) {
    const bytes = readBin(file);
    const info = inspectPsxRom(bytes);
    assert.equal(info.supported, true, `${file} supported`);
    assert.equal(info.format, PSX_HEX_FORMAT);
    assert.equal(info.system, 'psx');
    assert.equal(info.warning, null);
    assert.equal(info.size, info.wordCount * 4);
    const parsedFile = parsePsxTestProgram(bytes);
    assert.equal(parsedFile.ok, true);
    assert.equal(parsedFile.words.length, info.wordCount);
    assert.equal(inspectRom('ps1', bytes).origin, info.origin);
  }
});

test('round 32 PSX: BIOS, CD images, PS-X EXE, ELF and binary files are rejected with clear errors', () => {
  const reject = (bytes, pattern, code) => {
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, pattern);
    if (code) assert.equal(parsed.code, code);
    assert.throws(() => new PsxAdapter({ system: PSX, rom: bytes, audio: false }), pattern);
    return parsed;
  };
  reject(new Uint8Array(0), /empty/i, 'empty');
  reject(encode('Sony Computer Entertainment Inc. BIOS dump\n'), /BIOS dumps are not supported/, 'bios');
  const cd = new Uint8Array(0x8010);
  cd.set(encode('CD001'), 0x8001);
  reject(cd, /CD-ROM images are not supported/, 'cd');
  reject(encode('PS-X EXE\x00\x00\x00\x00rest'), /PS-X EXE/, 'exe');
  reject(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x01, 0x01, 0x01, 0x00]), /ELF/, 'elf');
  reject(new Uint8Array([0x00, 0x01, 0x02, 0x03]), /binary data is not supported/, 'binary');
  reject(new Uint8Array([0xff, 0xfe, 0xfd, 0x80]), /binary data is not supported|not UTF-8 text/, 'binary');

  const badInfo = inspectPsxRom(encode('PS-X EXE\x00'));
  assert.equal(badInfo.supported, false);
  assert.equal(badInfo.system, 'psx');
  assert.match(badInfo.warning, /PS-X EXE/);
  const badText = formatRomInfo(badInfo, 'de');
  assert.match(badText, /PSX/);
  assert.match(badText, /nicht unterstützt/);
  assert.match(badText, /ℹ /);
  assert.match(badText, /⚠ /);
  assert.equal(badInfo.code, 'exe');
});

test('round 32 PSX: text that is not a valid PolyCore hex test program is rejected', () => {
  const reject = (bytes, pattern, code) => {
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, pattern);
    if (code) assert.equal(parsed.code, code);
  };
  reject(encode('2408ffff\n00000000\n'), /missing @origin/, 'origin');
  reject(encode('@80010000\n'), /no instruction words/, 'format');
  reject(encode('@80010000\nnothex\n'), /Bad hex word/, 'format');
  reject(encode('@zzzz\n2408ffff\n'), /missing @origin|Bad origin/, 'origin');
  reject(encode('@80010002\n2408ffff\n'), /not word-aligned/, 'origin');
  reject(encode('@c0010000\n2408ffff\n'), /KSEG2/, 'origin');
  reject(encode('@801ffffc\n2408ffff\n2408ffff\n'), /exceed the 2 MiB main RAM/, 'range');
  reject(encode('@bff00000\n2408ffff\n'), /exceed the 2 MiB main RAM/, 'range');
  // Plain CUE/ISO text and random foreign formats fail on the origin rule.
  reject(encode('FILE "game.bin" BINARY\n  TRACK 01 MODE2/2352\n'), /missing @origin/, 'origin');
});

test('round 32 PSX: ROM info rounds trip DE/EN with facts and ℹ model limits, never warnings', () => {
  const info = inspectPsxRom(readBin('muldiv.hex'));
  assert.equal(info.supported, true);
  assert.equal(info.origin, 0x80010000);
  assert.equal(info.size, info.wordCount * 4);
  assert.equal(info.physical, 0x00010000);

  const de = formatRomInfo(info, 'de');
  const en = formatRomInfo(info, 'en');
  assert.equal(de, formatPsxRomInfo(info, 'de'));
  for (const text of [de, en]) {
    assert.match(text, /^PSX · R3000A \(MIPS-I\)/);
    assert.match(text, /@80010000/);
    assert.match(text, /ℹ /);
    for (const term of ['GPU', 'CD', 'SPU', 'DMA', 'INTC']) assert.ok(text.includes(term), `names ${term}`);
    assert.match(text, /Timer|timer/);
    assert.doesNotMatch(text, /⚠/);
  }
  assert.match(de, /unterstützt/);
  assert.match(en, /supported/);
  assert.match(de, /Modellgrenzen, kein Fehler/);
  assert.match(en, /model limits, not errors/);
  assert.match(de, /keine Spielstände/);
  assert.match(en, /no save states/);
  assert.equal(formatRomInfo(null), '');
  assert.equal(formatPsxRomInfo(null), '');
  assert.equal(inspectRom('mock', readBin('alu.hex')), null);
});

test('round 32 PSX: MIPS-I disassembler decodes arithmetic, memory, branches, jumps and COP0', () => {
  const at = (word, address = 0x80010000) => disassembleMips(() => word, address).text;
  assert.equal(at(0x00000000), 'nop');
  assert.equal(at(0x2408ffff), 'addiu $t0, $zero, -1');
  assert.equal(at(0x3c0d8000), 'lui $t5, 0x8000');
  assert.equal(at(0x34091234), 'ori $t1, $zero, 0x1234');
  assert.equal(at(0x00095100), 'sll $t2, $t1, 4');
  assert.equal(at(0x012a4021), 'addu $t0, $t1, $t2');
  assert.equal(at(0x01090018), 'mult $t0, $t1');
  assert.equal(at(0x0109001b), 'divu $t0, $t1');
  assert.equal(at(0x012a4022), 'sub $t0, $t1, $t2');
  assert.equal(at(0x8e080010), 'lw $t0, 16($s0)');
  assert.equal(at(0xae080010), 'sw $t0, 16($s0)');
  assert.equal(at(0x81080000), 'lb $t0, 0($t0)');
  assert.equal(at(0x11090002), 'beq $t0, $t1, 0x8001000C');
  assert.equal(at(0x1509fffe), 'bne $t0, $t1, 0x8000FFFC');
  assert.equal(at(0x0500fffe), 'bltz $t0, 0x8000FFFC');
  assert.equal(at(0x0501fffe), 'bgez $t0, 0x8000FFFC');
  assert.equal(at(0x08004000), 'j 0x80010000');
  assert.equal(at(0x0c004000), 'jal 0x80010000');
  assert.equal(at(0x03e00008), 'jr $ra');
  assert.equal(at(0x0320f809), 'jalr $t9');
  assert.equal(at(0x0000000c), 'syscall');
  assert.equal(at(0x0000000d), 'break');
  assert.equal(at(0x401a6800), 'mfc0 $k0, $13 (Cause)');
  assert.equal(at(0x40886000), 'mtc0 $t0, $12 (SR)');
  assert.equal(at(0x42000010), 'rfe');
  assert.equal(at(0xffffffff), '.word 0xFFFFFFFF');
  assert.equal(at(0x00000001), '.word 0x00000001');
  assert.equal(at(0x70000000), '.word 0x70000000');
  // Unaligned PC never decodes as an instruction.
  assert.equal(at(0x2408ffff, 0x80010002), '.word 0x2408FFFF');
  assert.deepEqual(MIPS_REGISTER_LABELS.slice(0, 4), ['$zero', '$at', '$v0', '$v1']);
  assert.equal(MIPS_REGISTER_LABELS.length, 32);
});

test('round 32 PSX: adapter disassemble/disassembleAround returns aligned lines with bytes and text', () => {
  const adapter = makeAdapter('alu.hex');
  const lines = adapter.disassemble(0x80010000, 3);
  assert.equal(lines.length, 3);
  assert.equal(lines[0].address, 0x80010000);
  assert.deepEqual(lines[0].bytes, [0xff, 0xff, 0x08, 0x24]);
  assert.equal(lines[0].length, 4);
  assert.equal(lines[0].text, 'addiu $t0, $zero, -1');
  assert.equal(lines[1].address, 0x80010004);
  assert.equal(lines[1].text, 'ori $t1, $zero, 0x1234');
  assert.equal(lines[2].address, 0x80010008);
  assert.equal(lines[2].text, 'sll $t2, $t1, 4');

  const around = adapter.disassembleAround(0x80010004, 1, 2);
  assert.deepEqual(around.map((line) => line.address), [0x80010000, 0x80010004, 0x80010008, 0x8001000c]);
  assert.equal(around[1].text, 'ori $t1, $zero, 0x1234');

  const zero = disassembleAroundMips((a) => (a === 0 ? 0x2408ffff : 0), 0, 3, 1);
  assert.deepEqual(zero.map((line) => line.address), [0x00000000, 0x00000004]);
  assert.equal(zero[0].text, 'addiu $t0, $zero, -1');

  const atHalt = adapter.runFrame(0);
  assert.equal(atHalt.stopped, 'halt');
  const haltLine = adapter.disassemble(adapter.getDebugSnapshot().registers.PC, 2);
  assert.match(haltLine[0].text, /^j 0x8001/);
  assert.equal(haltLine[1].text, 'nop');
});
