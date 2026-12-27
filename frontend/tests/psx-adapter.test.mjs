import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

import {
  PsxAdapter,
  parsePsxTestProgram,
  psxCdImageForProgram,
  psxCdImageInfo,
  normalizePsxCdImage,
  PSX_CD_IMAGE_CATALOG,
  psxProgramUsesGte,
  psxProgramUsesTlb,
  psxProgramUsesCache,
  psxOtSlot,
  PSX_3D_POLYGON_LOG_LIMIT,
  PSX_3D_FRAME_HISTORY_LIMIT,
  PSX_ADAPTER_MEMORY_SIZE,
  PSX_CYCLES_PER_FRAME,
  PSX_CPU_CLOCK,
  PSX_HEX_FORMAT,
} from '../src/psx-adapter.js';
import { disassembleMips, disassembleAroundMips, MIPS_GPR_NAMES, MIPS_REGISTER_LABELS } from '../src/psx-disasm.js';
import { INPUT_BITS } from '../src/input.js';
import { inspectPsxRom, inspectRom, formatPsxRomInfo, formatRomInfo } from '../src/rom-info.js';
import { findSystem, detectSystemByFilename } from '../src/systems.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import { ROUND48_IMAGE_PATH, ROUND48_IMAGE_TRACKS } from '../../systems/psx/tools/psx-r48-cd-images.js';
import { coreIdForSystem, hasRealCore } from '../src/core-registry.js';

const PSX = findSystem('ps1');
const BIN_DIR = new URL('../../tests/psx/bins/', import.meta.url);
const readBin = (name) => new Uint8Array(readFileSync(new URL(name, BIN_DIR)));
const PROGRAM_DIR = new URL('../../tests/psx/programs/', import.meta.url);
const readProgram = (name) => new Uint8Array(readFileSync(new URL(name, PROGRAM_DIR)));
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
  assert.equal(info.capabilities.audio, true);
  assert.equal(info.capabilities.saveStates, true);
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
  // Round 33: the GPU core starts with display off, so the first frame is black
  // (no placeholder pixels).
  assert.deepEqual([...adapter.getFramebuffer().slice(0, 4)], [0, 0, 0, 255]);
  // Round 41: core save-state v5 and the core rewind ring; no PPU mask. PSX input is a plain runFrame mask.
  assert.equal(typeof adapter.saveState, 'function');
  assert.equal(typeof adapter.loadState, 'function');
  assert.equal(typeof adapter.getRewindInfo, 'function');
  assert.equal(typeof adapter.rewindFrames, 'function');
  assert.equal(typeof adapter.forwardFrames, 'function');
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
  assert.equal(before.memory.tlb, true);
  assert.deepEqual(before.memory.regions.map((r) => r.name), ['KUSEG', 'KSEG0', 'KSEG1', 'KSEG2']);
  for (const region of before.memory.regions.slice(0, 3)) assert.equal(region.mapped, true);
  assert.equal(before.memory.regions[3].mapped, true);
  assert.equal(before.memory.regions[3].tlb, true);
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
  assert.equal(gfx.audio.supported, true);
  assert.equal(gfx.saveState.supported, true);
  assert.equal(gfx.saveState.version, 5);
  assert.deepEqual(gfx.saveState.blocks, ['cpu', 'tlb', 'cache', 'gte', 'spu', 'gpu', 'dma', 'ot', 'memory', 'debug', 'timers', 'intc', 'pads', 'sio', 'cdrom']);
  assert.equal(gfx.saveState.migrated, false);
  assert.equal(gfx.gpu3d.coreDebug.available, true);
  assert.equal(gfx.gpu3d.coreDebug.frameHashInfo.bytes, 230400);
  assert.equal(gfx.controller.supported, true);
  assert.equal(typeof gfx.controller.mode, 'number', 'graphics snapshot keeps the live controller registers');
  assert.ok(gfx.controller.pad && gfx.controller.pad.present, 'graphics snapshot keeps the DigitalPad state');
  assert.equal(gfx.inputs.supported, true);
  assert.deepEqual([...gfx.modelLimits], ['BIOS/HLE']);
  assert.equal(gfx.program.origin, 0x80010000);
  assert.equal(typeof gfx.cdrom.hsts, 'number', 'graphics snapshot carries the live CD-ROM controller state');
  assert.equal(gfx.cdrom.imageLoaded, false, 'the frontend loads no CD image');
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
    for (const term of ['GPU', 'CD', 'SPU', 'DMA', 'INTC', 'BIOS']) assert.ok(text.includes(term), `names ${term}`);
    assert.match(text, /Timer|timer/);
    assert.match(text, /Controller|controller/);
    assert.match(text, /Hinweis zur GPU|GPU note/);
    assert.match(text, /1 MiB VRAM/);
    assert.doesNotMatch(text, /⚠/);
  }
  assert.match(de, /unterstützt/);
  assert.match(en, /supported/);
  assert.match(de, /Modellgrenzen, kein Fehler/);
  assert.match(en, /model limits, not errors/);
  assert.match(de, /Spielstände v5/);
  assert.match(en, /save states v5/);
  assert.match(de, /alle 15 Blöcke/);
  assert.match(en, /all 15 blocks/);
  for (const term of ['GTE', 'TLB', 'Cache', 'cache', 'BIOS/HLE']) {
    assert.ok(de.includes(term) || en.includes(term), `info names ${term}`);
  }
  assert.match(de, /Hinweis zum TLB-Modell \(kein Fehler\): Die echte PlayStation 1 hat keinen TLB/);
  assert.match(en, /TLB model note \(not an error\): the real PlayStation 1 has no TLB/);
  assert.match(de, /Hinweis zum Cache-Modell \(kein Fehler\): 256 I-Cache-Tags/);
  assert.match(en, /Cache model note \(not an error\): 256 I-cache tags/);
  assert.match(de, /Hinweis zum GTE \(kein Fehler\): Die GTE rechnet/);
  assert.match(en, /GTE note \(not an error\): the GTE computes/);
  for (const term of ['GTE→GPU', 'Runde 45', '3d-*.hex', 'RTPT/RTPS', 'NCLIP', 'GP0', 'R39', 'readLzcr']) {
    assert.ok(de.includes(term), `GTE note DE names ${term}`);
  }
  for (const term of ['GTE→GPU', 'round 45', '3d-*.hex', 'RTPT/RTPS', 'NCLIP', 'GP0', 'R39', 'readLzcr']) {
    assert.ok(en.includes(term), `GTE note EN names ${term}`);
  }
  assert.doesNotMatch(de, /⚠/);
  assert.doesNotMatch(en, /⚠/);
  // Round 39: the R45 model values are an info note in the ROM info of 3d-* programs.
  const threeDRom = new Uint8Array(readFileSync(new URL('../../tests/psx/programs/3d-flat.hex', import.meta.url)));
  const threeDInfo = inspectPsxRom(threeDRom);
  const threeDDe = formatRomInfo(threeDInfo, 'de', '3d-flat.hex');
  const threeDEn = formatRomInfo(threeDInfo, 'en', '3d-flat.hex');
  for (const term of ['H=128', 'TRZ=128', 'H/SZ3', 'FLAG.17', '15 - min(15, SZ3>>5)', 'Textur-/CLUT-Muster', 'SHA-256', 'kein Fehler', 'keine Hardware-Werte']) {
    assert.ok(threeDDe.includes(term), `3D note DE names ${term}`);
  }
  for (const term of ['H=128', 'TRZ=128', 'H/SZ3', 'FLAG.17', '15 - min(15, SZ3>>5)', 'texture/CLUT pattern', 'SHA-256', 'not an error', 'not hardware values']) {
    assert.ok(threeDEn.includes(term), `3D note EN names ${term}`);
  }
  assert.doesNotMatch(threeDDe, /⚠/);
  assert.doesNotMatch(threeDEn, /⚠/);
  assert.doesNotMatch(de, /Hinweis zu 3D-Modellwerten/, '3D model value note only for 3d-* programs');
  assert.match(threeDDe, /^PSX · R3000A \(MIPS-I\)/);
  assert.match(de, /Hinweis zum CD-ROM-Modell \(kein Fehler\): Timings 120\/240\/300\/600 CPU-Zyklen/);
  assert.match(en, /CD-ROM model note \(not an error\): timings 120\/240\/300\/600 CPU cycles/);
  assert.match(de, /Test-20h-Antwort fest 99h,02h,01h,C3h/);
  assert.match(en, /fixed Test-20h answer 99h,02h,01h,C3h/);
  assert.match(de, /XA-ADPCM \(18 Sound-Gruppen, 4 Filterpaare, Mono\/Stereo, 37,8\/18,9 kHz, 4-Bit; 8-Bit als Modell\) und CDDA \(2352-Byte-Sektoren, 588 Stereo-Frames, 44,1 kHz\) werden dekodiert und in den SPU-CD-Eingang gemischt, Mute\/Demute und die ATV-Matrix \(80h = 100 %\) wirken auf die Ausgabe/);
  assert.match(en, /XA-ADPCM \(18 sound groups, 4 filter pairs, mono\/stereo, 37\.8\/18\.9 kHz, 4 bit; 8 bit as model\) and CDDA \(2352-byte sectors, 588 stereo frames, 44\.1 kHz\) are decoded and mixed into the SPU CD path, Mute\/Demute and the ATV matrix \(80h = 100 %\) act on the output/);
  for (const term of ['4-Tap-Gauss-Resampler', 'EDC (CRC-32 0xD8018001)', 'ECC (Reed-Solomon GF 0x11D, P/Q)', 'Mode 1 und Mode 2 Form 1', 'Form 2 nur 4-Byte-EDC', 'Subchannel-Q (12 Byte, CRC-16 0x1021)', '8-Sektor-Ring', 'BFRD lädt die Datensicht', 'DMA3 liest die CD-FIFO nach RAM, DMA4 ist getimt', 'Fehlerzähler EDC/ECC/Sektor/Q-CRC und GetlocP sind live']) {
    assert.ok(de.includes(term), `CD-ROM note DE names ${term}`);
  }
  for (const term of ['4-tap Gaussian resampler', 'EDC (CRC-32 0xD8018001)', 'ECC (Reed-Solomon GF 0x11D, P/Q)', 'Mode 1 and Mode 2 Form 1', 'Form 2 4-byte EDC only', 'subchannel Q (12 bytes, CRC-16 0x1021)', '8-sector ring', 'BFRD loads the data view', 'DMA3 copies the CD FIFO to RAM, DMA4 is timed', 'error counters EDC/ECC/sector/Q CRC and GetlocP are live']) {
    assert.ok(en.includes(term), `CD-ROM note EN names ${term}`);
  }
  assert.match(de, /DMA \(Kanäle 2 GPU, 3 CD-ROM, 4 SPU und 6 OTC\)/);
  assert.match(en, /DMA \(channels 2 GPU, 3 CD-ROM, 4 SPU and 6 OTC\)/);
  assert.match(de, /Blockversion 1/);
  assert.match(en, /block version 1/);
  assert.match(de, /Hinweis zum SPU-Modell \(kein Fehler\):.* CD-Eingang \(CD-DA\/XA aus dem CD-ROM-Dekoder\) wird bei SPUCNT-Bit 0 gemischt/);
  assert.match(en, /SPU model note \(not an error\):.* the CD input \(CD-DA\/XA from the CD-ROM decoder\) is mixed when SPUCNT bit 0 is set/);
  assert.match(de, /Hinweis zu Timer und Controller: Dotclock als Videotakt geteilt durch N \(10\/8\/7\/5\/4 für 256\/320\/368\/512\/640 px\), HBlank alle 2154 CPU-Zyklen/);
  assert.match(en, /Timer and controller note: dot clock is the video clock divided by N \(10\/8\/7\/5\/4 for 256\/320\/368\/512\/640 px\), HBlank every 2154 CPU cycles/);
  assert.match(de, /ACK-Verzögerung 100 und \/ACK-Puls 100 CPU-Zyklen/);
  assert.match(en, /ACK delay 100 and \/ACK pulse 100 CPU cycles/);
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

// ---- Round 33: GPU, DMA, VRAM and real 320x240 frames ---------------------

const PROG_DIR = new URL('../../tests/psx/programs/', import.meta.url);
const readProg = (name) => new Uint8Array(readFileSync(new URL(name, PROG_DIR)));
function makeProgram(name, options = {}) {
  return new PsxAdapter({ system: PSX, rom: readProg(name), audio: false, ...options });
}
function rgbPixel(adapter, x, y) {
  const fb = adapter.getFramebuffer();
  const i = (y * 320 + x) * 4;
  return [fb[i], fb[i + 1], fb[i + 2], fb[i + 3]];
}
function sha256Frame(adapter) {
  const fb = adapter.getFramebuffer();
  const rgb = Buffer.alloc((fb.length / 4) * 3);
  for (let i = 0, j = 0; i < fb.length; i += 4, j += 3) {
    rgb[j] = fb[i];
    rgb[j + 1] = fb[i + 1];
    rgb[j + 2] = fb[i + 2];
  }
  return createHash('sha256').update(rgb).digest('hex');
}

test('round 33 PSX: GPU and DMA snapshots start clean and the first frame is black (display off)', () => {
  const adapter = makeProgram('gpu-fill.hex');
  assert.deepEqual(rgbPixel(adapter, 0, 0), [0, 0, 0, 255]);
  const snap = adapter.getDebugSnapshot();
  assert.equal(snap.gpu.status, 0x14802000);
  assert.equal(snap.gpu.displayDisabled, true);
  assert.equal(snap.gpu.vramWidth, 1024);
  assert.equal(snap.gpu.vramHeight, 512);
  assert.ok(snap.gpu.vram instanceof Uint16Array);
  assert.equal(snap.gpu.vram.length, 1024 * 512);
  assert.ok(snap.gpu.vram === adapter.gpu.vram, 'snapshot points at the live VRAM');
  assert.deepEqual(snap.gpu.commandLog, { gp0: [], gp1: [] });
  assert.equal(snap.gpu.commandsExecuted, 0);
  assert.equal(snap.gpu.pending, null);
  assert.equal(snap.dma.dpcr, 0x07654321);
  assert.equal(snap.dma.dicr, 0);
  assert.equal(snap.dma.irqLine, false);
  assert.equal(snap.dma.channels.length, 7);
  assert.deepEqual(snap.dma.channels.map((c) => c.name), ['MDECin', 'MDECout', 'GPU', 'CDROM', 'SPU', 'PIO', 'OTC']);
  for (const ch of snap.dma.channels) {
    assert.equal(ch.remainingWords, 0);
    assert.equal(ch.dicrFlag, false);
    assert.equal(ch.dicrMask, false);
    assert.equal(ch.madr, 0);
    assert.equal(ch.bcr, 0);
  }
  const gfx = adapter.getGraphicsSnapshot();
  assert.equal(gfx.kind, 'psx');
  assert.ok(gfx.gpu && gfx.dma && gfx.timers && gfx.interrupts && gfx.controller, 'graphics snapshot carries GPU, DMA, timer, INTC and controller state');
  assert.deepEqual([...gfx.modelLimits], ['BIOS/HLE']);
  assert.equal(gfx.cdrom.imageLoaded, false);
});

test('round 33 PSX: gpu-fill.hex and gpu-rect.hex render the real 320x240 frame and log only command starts', () => {
  const fill = makeProgram('gpu-fill.hex');
  assert.equal(fill.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(fill, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(rgbPixel(fill, 16, 16), [0, 255, 0, 255]);
  assert.deepEqual(rgbPixel(fill, 319, 239), [255, 0, 0, 255]);
  const fsnap = fill.getDebugSnapshot();
  assert.equal(fsnap.gpu.displayDisabled, false);
  assert.equal(fsnap.gpu.displayMode, 0x01);
  assert.equal(fsnap.gpu.commandLog.gp0.length, 5, 'parameter words are not logged as commands');
  assert.deepEqual(fsnap.gpu.commandLog.gp0.map((c) => c.name), [
    'Draw Area Top Left', 'Draw Area Bottom Right', 'Mask Settings', 'Fill Rectangle', 'Fill Rectangle',
  ]);
  for (const cmd of fsnap.gpu.commandLog.gp0) {
    assert.equal(cmd.port, 'GP0');
    assert.equal(cmd.address, 0x1f801810);
    assert.equal(typeof cmd.word, 'number');
    assert.ok(cmd.word >= 0 && cmd.word <= 0xffffffff);
  }
  const gp1Names = fsnap.gpu.commandLog.gp1.map((c) => c.name);
  assert.equal(fsnap.gpu.commandLog.gp1.length, 6);
  assert.ok(gp1Names.includes('Reset GPU'));
  assert.ok(gp1Names.includes('Display Enable'));
  assert.ok(gp1Names.includes('Display Mode'));
  for (const cmd of fsnap.gpu.commandLog.gp1) {
    assert.equal(cmd.port, 'GP1');
    assert.equal(cmd.address, 0x1f801814);
  }
  assert.ok(fsnap.gpu.vram[(16 << 10) | 16] !== 0, 'VRAM holds the drawn pixels');

  const rect = makeProgram('gpu-rect.hex');
  assert.equal(rect.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(rect, 0, 0), [16, 16, 16, 255]);
  assert.deepEqual(rgbPixel(rect, 40, 40), [255, 255, 0, 255]);
  const rlog = rect.getDebugSnapshot().gpu.commandLog.gp0;
  assert.equal(rlog.length, 10, 'command log is capped at the last 10 entries');
  const names = rlog.map((c) => c.name);
  for (const expected of ['Rectangle (variable size)', 'Rectangle (16x16)', 'Rectangle (1x1)', 'Rectangle (8x8)', 'Rectangle (variable size, semi-transparent)']) {
    assert.ok(names.includes(expected), `log contains ${expected}`);
  }
  assert.equal(names[names.length - 1], 'Rectangle (variable size, semi-transparent)');
});

test('round 33 PSX: CPU-to-VRAM uploads log one header per upload, not their pixel data', () => {
  const adapter = makeProgram('gpu-sprite-textured.hex');
  assert.equal(adapter.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(adapter, 16, 16), [16, 16, 16, 255]);
  assert.notDeepEqual(rgbPixel(adapter, 0, 0), [0, 0, 0, 255], 'textured sprite output is visible');
  const log = adapter.getDebugSnapshot().gpu.commandLog.gp0;
  assert.equal(log.length, 10);
  assert.equal(log.filter((c) => c.name === 'CPU-to-VRAM Upload').length, 2);
  assert.ok(log.some((c) => c.name === 'Rectangle (variable size, textured)'));
  assert.ok(log.some((c) => c.name === 'Rectangle (variable size, textured, semi-transparent)'));
  assert.ok(log.some((c) => c.name === 'Rectangle (variable size, textured, raw)'));
  assert.ok(log.every((c) => !/^GP0\(/.test(c.name)), 'no upload data words decoded as commands');
  assert.ok(adapter.getGraphicsSnapshot().gpu.commandsExecuted > 0);
});

test('round 33 PSX: stepInstruction updates the framebuffer and reset restores the black display-off frame', () => {
  const adapter = makeProgram('gpu-fill.hex');
  let steps = 0;
  let sawRed = false;
  let last = null;
  while (steps < 2000) {
    last = adapter.stepInstruction();
    steps += 1;
    const px = rgbPixel(adapter, 0, 0);
    if (px[0] === 255 && px[1] === 0 && px[2] === 0) sawRed = true;
    if (last.halted) break;
  }
  assert.ok(last && last.halted, 'reaches halt by stepping');
  assert.ok(sawRed, 'frame was synced while stepping');
  assert.deepEqual(rgbPixel(adapter, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(rgbPixel(adapter, 16, 16), [0, 255, 0, 255]);
  adapter.reset();
  const after = adapter.getDebugSnapshot();
  assert.equal(after.gpu.displayDisabled, true);
  assert.equal(after.gpu.commandLog.gp0.length, 0);
  assert.equal(after.gpu.commandLog.gp1.length, 0);
  assert.equal(after.dma.dicr, 0);
  assert.deepEqual(rgbPixel(adapter, 0, 0), [0, 0, 0, 255]);
});

test('round 33 PSX: dma-block.hex and dma-linked-list.hex drive the GPU through DMA and expose channels/DICR', () => {
  const block = makeProgram('dma-block.hex');
  assert.equal(block.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(block, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(rgbPixel(block, 40, 40), [255, 255, 0, 255]);
  const snap = block.getDebugSnapshot();
  assert.equal(snap.gpu.status >>> 29, 2, 'GP1(04h) selected DMA direction WFEP');
  assert.equal(snap.dma.dicr, 0x84840000);
  assert.equal(snap.dma.irqLine, true);
  const ch2 = snap.dma.channels.find((c) => c.index === 2);
  assert.equal(ch2.name, 'GPU');
  assert.equal(ch2.direction, 'from-ram');
  assert.equal(ch2.syncName, 'block');
  assert.equal(ch2.remainingWords, 0);
  assert.equal(ch2.remainingBytes, 0);
  assert.equal(ch2.madr, 0x12018);
  assert.equal(ch2.dicrFlag, true);
  assert.equal(ch2.dicrMask, true);
  assert.equal(ch2.dpcrEnabled, true);
  assert.equal(ch2.start, false);
  const gp0 = snap.gpu.commandLog.gp0.map((c) => c.name);
  assert.ok(gp0.includes('Fill Rectangle'));
  assert.ok(gp0.includes('Rectangle (variable size)'));
  const gp1 = snap.gpu.commandLog.gp1.map((c) => c.name);
  assert.ok(gp1.includes('DMA Direction'));
  assert.equal((snap.dma.dpcr >>> (2 * 4 + 3)) & 1, 1);

  const linked = makeProgram('dma-linked-list.hex');
  assert.equal(linked.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(linked, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(rgbPixel(linked, 40, 40), [0, 255, 0, 255]);
  const lsnap = linked.getDebugSnapshot();
  assert.equal(lsnap.dma.dicr, 0xc4c40000);
  assert.equal(lsnap.dma.irqLine, true);
  const lch2 = lsnap.dma.channels[2];
  assert.equal(lch2.name, 'GPU');
  assert.equal(lch2.direction, 'from-ram');
  assert.equal(lch2.sync, 2);
  assert.equal(lch2.syncName, 'linked list');
  assert.equal(lch2.remainingWords, null, 'linked lists have no word count in CHCR/BCR');
  assert.equal(lch2.remainingBytes, null);
  assert.equal(lch2.madr, 0xffffff);
  assert.equal(lch2.dicrFlag, true);
  const otc = lsnap.dma.channels[6];
  assert.equal(otc.name, 'OTC');
  assert.equal(otc.direction, 'to-ram');
  assert.equal(otc.syncName, 'burst');
  assert.equal(otc.remainingWords, 0);
  assert.equal(otc.madr, 0x1400c);
  assert.equal(otc.dicrFlag, true);
  assert.equal((lsnap.dma.dpcr >>> (6 * 4 + 3)) & 1, 1);
  assert.equal(lsnap.gpu.commandLog.gp0.filter((c) => c.name === 'Fill Rectangle').length, 1);
});

// ---- Round 34: timers, INTC, controller and input -------------------------

const LOG = 0x8001f000;
const logWord = (adapter, offset) => readLe32(adapter, LOG + offset);

test('round 34 PSX: the four round-40 programs run through PsxSystem and match the core golden frames and logs', () => {
  const compare = makeProgram('timer-compare-irq.hex');
  assert.equal(compare.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(compare, 0, 0), [49, 90, 90, 255]);
  assert.deepEqual(rgbPixel(compare, 319, 239), [49, 90, 90, 255]);
  assert.equal(logWord(compare, 0x00), 3, 'three Timer2 IRQs handled');
  assert.equal(logWord(compare, 0x04), 0x0c58, 'MODE read shows ZRET|CMP|REPT + INTF + EQUF');
  assert.equal(logWord(compare, 0x08), 0x0458, 'second MODE read cleared EQUF');
  assert.equal(logWord(compare, 0x10), 0x600d, 'marker');

  const repeat = makeProgram('timer-repeat-off.hex');
  assert.equal(repeat.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(repeat, 0, 0), [16, 33, 33, 255]);
  assert.equal(logWord(repeat, 0x00), 2, 'one-shot plus re-arm');
  assert.equal(logWord(repeat, 0x04), 1, 'count unchanged after wait');
  assert.equal(logWord(repeat, 0x08), 2, 'MODE re-arm fires once more');
  assert.equal(logWord(repeat, 0x0c), 2, 'then silent again');
  assert.equal(logWord(repeat, 0x10), 0x600d, 'marker');

  const intc = makeProgram('intc-ack.hex');
  assert.equal(intc.runFrame(0).stopped, 'halt');
  assert.deepEqual(rgbPixel(intc, 0, 0), [66, 33, 255, 255]);
  assert.equal(logWord(intc, 0x00), 0x40, 'I_STAT Timer2 bit set');
  assert.equal(logWord(intc, 0x04), 0x40, 'write 1 leaves I_STAT unchanged');
  assert.equal(logWord(intc, 0x08), 0, 'write 0 clears I_STAT bit');
  assert.equal(logWord(intc, 0x0c), 0, 'write 1 does not set I_STAT');
  assert.equal(logWord(intc, 0x10), 0x7ff, 'I_MASK enables bits 0-10');
  assert.equal(logWord(intc, 0x14), 0x40, 'I_MASK reduced to Timer2');
  assert.equal(logWord(intc, 0x18), 2, 'two handler acknowledgements');
  assert.equal(logWord(intc, 0x1c), 0x600d, 'marker');

  const pad = makeProgram('pad-query.hex');
  assert.equal(pad.runFrame(INPUT_BITS.SELECT).stopped, 'halt');
  assert.deepEqual(rgbPixel(pad, 0, 0), [66, 255, 66, 255]);
  for (const [offset, value] of [[0x00, 4], [0x04, 0xff], [0x08, 0x41], [0x0c, 0x5a], [0x10, 0xfe], [0x14, 0xff], [0x18, 0], [0x1c, 0x0088], [0x20, 0x000d], [0x24, 0x1001], [0x28, 0x600d]]) {
    assert.equal(logWord(pad, offset), value, `pad-query log +0x${offset.toString(16)}`);
  }
});

test('round 34 PSX: timer snapshot follows the live counters/flags and INTC snapshot shows I_STAT/I_MASK, IRQ line and last exception', () => {
  const adapter = makeProgram('timer-compare-irq.hex');
  let sawCounterChange = false;
  let sawIrqActive = false;
  let lastCounter = null;
  let guard = 0;
  while (guard < 4000) {
    const step = adapter.stepInstruction();
    guard += 1;
    const snap = adapter.getDebugSnapshot();
    assert.equal(snap.timers.channels.length, 3);
    const t2 = snap.timers.channels[2];
    if (lastCounter !== null && t2.counter !== lastCounter) sawCounterChange = true;
    lastCounter = t2.counter;
    if (t2.irqActive) sawIrqActive = true;
    if (step.halted) break;
  }
  assert.ok(sawCounterChange, 'timer counter changes while stepping');
  assert.ok(sawIrqActive, 'I_STAT Timer2 source is active while the IRQ is pending');
  const snap = adapter.getDebugSnapshot();
  assert.deepEqual(snap.timers.channels.map((t) => t.index), [0, 1, 2]);
  const t0 = snap.timers.channels[0];
  assert.equal(t0.target, 0);
  assert.equal(t0.modeBits, 0, 'untouched timer has no mode bits set');
  assert.equal(t0.mode, 0x400, 'untouched timer MODE readback has INTF=1');
  assert.equal(t0.clock, 'system');
  assert.equal(t0.intf, true);
  assert.equal(t0.equf, false);
  assert.equal(t0.ovff, false);
  assert.equal(t0.irqActive, false);
  const t2 = snap.timers.channels[2];
  assert.equal(t2.target, 60);
  assert.equal(t2.modeBits, 0x58, 'ZRET|CMP|REPT stored');
  assert.equal(t2.mode, 0x0c58, 'MODE readback includes INTF(1) and EQUF');
  assert.equal(t2.intf, true);
  assert.equal(t2.equf, true);
  assert.equal(t2.clock, 'system');
  assert.equal(t2.irqActive, true, 'I_STAT bit6 still set after the last Timer2 edge');
  assert.equal(t2.irqEnabled, false, 'I_MASK is 0 after the program');
  // Taking a snapshot must not clear EQUF/OVFF (unlike a real MODE read).
  assert.equal(adapter.getDebugSnapshot().timers.channels[2].equf, true);
  assert.equal(adapter.pads.get(0).buttons, 0xffff);

  const irq = snap.interrupts;
  assert.equal(irq.iStat, 0x40);
  assert.equal(irq.iMask, 0);
  assert.equal(irq.irqLine, false, 'masked source does not assert the CPU line');
  assert.equal(irq.irqEdges, 3);
  assert.equal(irq.causeIp2, false);
  assert.equal(irq.sources.length, 11);
  assert.deepEqual(irq.sources.map((s) => s.name), ['VBLANK', 'GPU', 'CDROM', 'DMA', 'TIMER0', 'TIMER1', 'TIMER2', 'PAD', 'SIO', 'SPU', 'PIO']);
  assert.equal(irq.sources[6].status, true);
  assert.equal(irq.sources[6].mask, false);
  assert.equal(irq.sources[6].active, false);
  assert.equal(irq.sources[0].status, false);
  assert.equal(irq.lastException.code, 0);
  assert.equal(irq.lastException.vector, 0x80000080);
  assert.ok(irq.lastException.epc >= 0x80000200 && irq.lastException.epc < 0x8001f000);

  const intc = makeProgram('intc-ack.hex');
  intc.runFrame(0);
  const isnap = intc.getDebugSnapshot().interrupts;
  assert.equal(isnap.iStat, 0x40);
  assert.equal(isnap.iMask, 0);
  assert.equal(isnap.irqLine, false);
  assert.equal(isnap.irqEdges, 3);
  assert.equal(isnap.lastException.code, 0);

  const repeat = makeProgram('timer-repeat-off.hex');
  repeat.runFrame(0);
  const rsnap = repeat.getDebugSnapshot();
  assert.equal(rsnap.timers.channels[2].target, 30);
  assert.equal(rsnap.timers.channels[2].modeBits, 0x18, 'ZRET|CMP without REPT');
  assert.equal(rsnap.timers.channels[2].equf, true);
  assert.equal(rsnap.interrupts.iStat, 0);
  assert.equal(rsnap.interrupts.iMask, 0x40);
  assert.equal(rsnap.interrupts.irqLine, false);
  assert.equal(rsnap.interrupts.irqEdges, 2);
});

test('round 34 PSX: controller snapshot shows SIO0 registers, Select, RX FIFO, pressed buttons and respects the Select gate', () => {
  const adapter = makeProgram('pad-query.hex');
  const before = adapter.getDebugSnapshot().controller;
  assert.equal(before.select, false);
  assert.equal(before.port, 0);
  assert.equal(before.pad.present, true);
  assert.equal(before.pad.id, 0x5a41);
  assert.deepEqual(before.pad.pressedButtons, []);
  assert.equal(before.pad.buttons, 0xffff);
  assert.equal(before.transfers, 0);
  assert.equal(before.ignoredTransfers, 0);
  assert.equal(before.baud, 0);

  assert.equal(adapter.runFrame(INPUT_BITS.SELECT | INPUT_BITS.START).stopped, 'halt');
  assert.deepEqual(rgbPixel(adapter, 0, 0), [66, 247, 66, 255]);
  assert.equal(logWord(adapter, 0x10), 0xf6, 'Select + Start -> active-low 0xFFF6');
  assert.equal(logWord(adapter, 0x14), 0xff);
  const snap = adapter.getDebugSnapshot().controller;
  assert.equal(snap.mode, 0x000d);
  assert.equal(snap.baud, 0x0088);
  assert.equal(snap.ctrl, 0x1001);
  assert.equal(snap.stat, 0x0005);
  assert.equal(snap.select, false, 'program cleared Select before halting');
  assert.equal(snap.txEnable, true);
  assert.equal(snap.ackIrqEnable, true);
  assert.equal(snap.dsr, false);
  assert.equal(snap.irqFlag, false);
  assert.deepEqual(snap.rxFifo, []);
  assert.equal(snap.rxFifoCapacity, 8);
  assert.equal(snap.pending, null);
  assert.equal(snap.transfers, 5);
  assert.equal(snap.acks, 4);
  assert.equal(snap.ignoredTransfers, 1, 'DR write without Select was ignored by the core');
  assert.equal(snap.bytesWritten, 6);
  assert.match(snap.lastMessage, /ignored: Select \(CTRL\.1\) is not active/);
  assert.deepEqual(snap.lastExchange, { sent: 0, port: 0, response: 0xff, ack: false, addressed: true });
  assert.equal(snap.pad.present, true);
  assert.equal(snap.pad.buttons, 0xfff6);
  assert.equal(snap.pad.pressedMask, 0x0009);
  assert.deepEqual(snap.pad.pressedButtons, ['Select', 'Start']);
  assert.equal(snap.pad.state, 5);
  assert.equal(snap.pad.selected, false);
  assert.equal(snap.pad.addressed, true);
  assert.equal(snap.pad.sessions, 1);
  assert.equal(snap.inputMask, INPUT_BITS.SELECT | INPUT_BITS.START);
  const irq = adapter.getDebugSnapshot().interrupts;
  assert.equal(irq.iStat & 0x80, 0, 'handler acknowledged I_STAT.7');
  assert.equal(irq.irqEdges, 4);
  assert.equal(irq.lastException.code, 0);
});

test('round 34 PSX: runFrame maps generic input bits to the PSX DigitalPad buttons and reset clears input', () => {
  const adapter = makeProgram('gpu-fill.hex');
  adapter.runFrame(0);
  assert.equal(adapter.getDebugSnapshot().controller.pad.buttons, 0xffff);
  const cases = [
    [INPUT_BITS.UP, 0xffef, 'Up'], [INPUT_BITS.DOWN, 0xffbf, 'Down'], [INPUT_BITS.LEFT, 0xff7f, 'Left'], [INPUT_BITS.RIGHT, 0xffdf, 'Right'],
    [INPUT_BITS.A, 0xbfff, 'Cross'], [INPUT_BITS.B, 0xdfff, 'Circle'], [INPUT_BITS.X, 0x7fff, 'Square'], [INPUT_BITS.Y, 0xefff, 'Triangle'],
    [INPUT_BITS.START, 0xfff7, 'Start'], [INPUT_BITS.SELECT, 0xfffe, 'Select'],
  ];
  for (const [mask, buttons, name] of cases) {
    adapter.runFrame(mask);
    const pad = adapter.getDebugSnapshot().controller.pad;
    assert.equal(pad.buttons, buttons, `mask 0x${mask.toString(16)} -> ${name}`);
    assert.deepEqual(pad.pressedButtons, [name]);
  }
  adapter.runFrame(INPUT_BITS.UP | INPUT_BITS.A | INPUT_BITS.START);
  const combo = adapter.getDebugSnapshot().controller.pad;
  assert.deepEqual(combo.pressedButtons, ['Start', 'Up', 'Cross']);
  assert.equal(combo.buttons, 0xffff & ~(0x0010 | 0x0008 | 0x4000));
  adapter.reset();
  assert.equal(adapter.getDebugSnapshot().controller.pad.buttons, 0xffff);
  assert.equal(adapter.getDebugSnapshot().inputMask, 0);
  assert.equal(PsxAdapter.coreInfo.capabilities.inputs, true);
});

// ---- Round 35: CD-ROM controller, no CD images, honest image notice ---------

test('round 35 PSX: the adapter builds the core CD-ROM unit, loads no image and exposes the live controller snapshot', () => {
  const adapter = makeProgram('gpu-fill.hex');
  assert.equal(adapter.cdrom, adapter.machine.cdrom, 'adapter points at the core CD-ROM controller');
  assert.equal(adapter.cdrom.image, null, 'no CD image is loaded');
  const snap = adapter.getDebugSnapshot();
  const cd = snap.cdrom;
  assert.equal(cd.imageLoaded, false);
  assert.equal(cd.image, undefined, 'no image object is exposed');
  assert.equal(cd.index, 0);
  assert.equal(cd.hsts, 0x18, 'reset HSTS: PRMEMPT + PRMWRDY, not busy');
  assert.deepEqual(cd.paramFifo, []);
  assert.deepEqual(cd.resultFifo, []);
  assert.equal(cd.resultReadPos, 0);
  assert.equal(cd.dataFifo, null);
  assert.equal(cd.pendingData, null);
  assert.equal(cd.irqMask, 0);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.irqName, 'None');
  assert.equal(cd.irqLine, false);
  assert.deepEqual(cd.delayedResponses, []);
  assert.equal(cd.lastEvent, null);
  assert.deepEqual(cd.commands, []);
  assert.equal(cd.lastCommand, null);
  assert.equal(cd.sector, null);
  assert.equal(cd.status, 0);
  assert.equal(cd.motorOn, false);
  assert.equal(cd.reading, false);
  assert.equal(cd.mode, 0);
  assert.equal(cd.lastMessage, '');
  assert.equal(cd.counters.commands, 0);
  assert.equal(cd.counters.commandWrites, 0);
  const gfx = adapter.getGraphicsSnapshot();
  assert.ok(gfx.cdrom, 'graphics snapshot carries the CD-ROM state');
  assert.deepEqual(gfx.modelLimits, ['BIOS/HLE']);
  // Reset keeps the snapshot clean and the controller attached.
  adapter.reset();
  assert.equal(adapter.getDebugSnapshot().cdrom.hsts, 0x18);
});

test('round 35 PSX: CD-ROM snapshot shows command log, result FIFO, IRQ flags and data FIFO live from the core', () => {
  const adapter = makeProgram('gpu-fill.hex');
  const cdrom = adapter.cdrom;
  // Getparam (0Fh) without image: ACK with [status, mode, 00h, filterFile, filterChannel].
  cdrom.write8(0, 0);
  cdrom.write8(1, 0x0f);
  let snap = adapter.getDebugSnapshot().cdrom;
  assert.equal(snap.lastCommand.name, 'Getparam');
  assert.equal(snap.lastCommand.command, 0x0f);
  assert.deepEqual(snap.commands, [{ command: 0x0f, name: 'Getparam', params: [] }]);
  assert.equal(snap.hsts & 0x80, 0x80, 'BUSYSTS set while the command is pending');
  // A COMMAND write while busy is ignored by the core and not logged as accepted.
  cdrom.write8(1, 0x01);
  snap = adapter.getDebugSnapshot().cdrom;
  assert.equal(snap.commands.length, 1, 'ignored busy write is not logged as a command');
  assert.equal(snap.counters.ignoredBusyWrites, 1);
  assert.match(snap.lastMessage, /ignored while BUSYSTS/);
  cdrom.tick(200);
  snap = adapter.getDebugSnapshot().cdrom;
  assert.equal(snap.lastCommand.name, 'Getparam');
  assert.equal(snap.hsts & 0x80, 0, 'BUSYSTS cleared after the model command delay');
  assert.equal(snap.irqType, 3);
  assert.equal(snap.irqName, 'Acknowledge');
  assert.equal(snap.irqMask, 0);
  assert.equal(snap.irqLine, false, 'masked HINTSTS does not assert the line');
  assert.deepEqual(snap.resultFifo, [0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.equal(snap.lastEvent.name, 'Acknowledge');
  assert.equal(snap.lastEvent.command, 'Getparam');
  assert.deepEqual(snap.lastEvent.bytes, [0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.equal(snap.counters.commands, 1);
  assert.equal(snap.counters.responses, 1);
  // Unmask HINTSTS type bits (bank 1, 1F801802h): HINTMSK & HINTSTS != 0 asserts the line (INTC source 2).
  cdrom.write8(0, 1);
  cdrom.write8(2, 0x07);
  snap = adapter.getDebugSnapshot().cdrom;
  assert.equal(snap.irqMask, 0x07);
  assert.equal(snap.irqLine, true, 'HINTMSK & HINTSTS asserts the CD-ROM IRQ line');
  assert.equal(adapter.getDebugSnapshot().interrupts.sources[2].name, 'CDROM');
  // Acknowledge (CLRINT, bank 1) drains the result FIFO and clears the IRQ flags.
  cdrom.write8(3, 0x07);
  snap = adapter.getDebugSnapshot().cdrom;
  assert.equal(snap.irqType, 0);
  assert.equal(snap.irqLine, false);
  assert.deepEqual(snap.resultFifo, []);
  assert.equal(snap.resultReadPos, 0);

  // Data FIFO live: synthetic sector bytes in the core's data buffer (no image/file).
  cdrom.dataActive = {
    bytes: Uint8Array.from({ length: 2048 }, (_, i) => i & 0xff),
    pos: 16,
    meta: { viewName: 'data-2048', lba: 0 },
  };
  snap = adapter.getDebugSnapshot().cdrom;
  assert.deepEqual(snap.dataFifo, {
    size: 2048,
    position: 16,
    viewName: 'data-2048',
    sectorLba: 0,
    nextBytes: Array.from({ length: 16 }, (_, i) => (16 + i) & 0xff),
  });
  assert.equal(snap.hsts & 0x40, 0x40, 'DRQSTS set while data bytes remain');
  // Reading bytes advances the snapshot position without inventing data.
  for (let i = 0; i < 4; i++) cdrom.read8(2);
  snap = adapter.getDebugSnapshot().cdrom;
  assert.equal(snap.dataFifo.position, 20);
  assert.equal(snap.dataFifo.nextBytes[0], 20);
  assert.equal(snap.counters.dataBytesRead, 4);
});

const R41_GOLDENS = {
  'cdrom-commands.hex': '737799a98c853ecb30d3c006c99a61f27e320ddf4264eb3a6f753e53f087159a',
  'cdrom-read-mode1.hex': '1b81416b803310f75db557bd9999a7a0421d75ab997d8690cfbd4a512113db7b',
  'cdrom-read-form2-whole.hex': '85c6f9e0518a8a8f30064aec9403770ecf60bf0c151bdb1ee9bedbe1fd105f96',
  'cdrom-error-paths.hex': 'e9f60ffd764f3eb80589b569471a927bb4480076c12d48078703dcc4ebde73f8',
};

test('round 35/43 PSX: the four R41 CD-ROM programs need the R41 image, run with it and match the core goldens (Mode 1/Form 2/EDC/ECC)', () => {
  const passCounts = { 'cdrom-commands.hex': 25, 'cdrom-read-mode1.hex': 9, 'cdrom-read-form2-whole.hex': 24, 'cdrom-error-paths.hex': 23 };
  const image = readFileSync(new URL('../../tests/psx/images/polycore-r41-cd.img', import.meta.url));
  assert.equal(image.length, 90 * 2352, 'core-owned R41 test image: 90 raw 2352-byte sectors');
  const meta = psxCdImageInfo('polycore-r41-cd.img');
  assert.equal(meta.round, 41);
  assert.equal(meta.sectors, 90);
  assert.deepEqual(meta.tracks, [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 75 }]);
  for (const file of Object.keys(R41_GOLDENS)) {
    const bytes = readProg(file);
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true, `${file} is valid PolyCore hex`);
    assert.equal(parsed.usesCdrom, true, `${file} builds the CD-ROM register window`);
    let missing = null;
    try { new PsxAdapter({ system: PSX, rom: bytes, audio: false }); } catch (error) { missing = error; }
    assert.ok(missing, `${file} needs an image`);
    for (const pattern of [/needs a CD-ROM image/, /polycore-r41-cd\.img/, /polycore-r48-cd\.img/, /polycore-r49-cd\.img/, /DMA channel 4/, /raw test images from tests\/psx\/images/]) {
      assert.match(missing.message, pattern, `${file} error names ${pattern}`);
    }
    assert.doesNotMatch(missing.message, /loads no CD images/);
    const info = inspectPsxRom(bytes);
    assert.equal(info.supported, true, `${file} is supported with an image`);
    assert.equal(info.code, undefined);
    assert.equal(info.needsImage, true);
    assert.equal(info.warning, null);
    const de = formatPsxRomInfo(info, 'de', file);
    const en = formatPsxRomInfo(info, 'en', file);
    assert.match(de, /unterstützt/);
    assert.match(de, /R41: tests\/psx\/images\/polycore-r41-cd\.img/);
    assert.match(de, /lädt das passende Image beim Start aus dem Picker/);
    assert.match(de, /\(polycore-r41-cd\.img\)/);
    assert.match(en, /supported/);
    assert.match(en, /R41: tests\/psx\/images\/polycore-r41-cd\.img/);
    assert.match(en, /loads the matching image at start from the picker/);
    assert.doesNotMatch(de, /nicht unterstützt|⚠/);
    assert.doesNotMatch(en, /not supported|⚠/);

    const adapter = new PsxAdapter({ system: PSX, rom: bytes, audio: false, image: { file: 'polycore-r41-cd.img', bytes: image } });
    assert.ok(adapter.cdrom.image, `${file} image loaded in the core`);
    let frames = 0;
    while (frames < 8 && !adapter.machine.isSelfJump()) { adapter.runFrame(); frames += 1; }
    assert.equal(adapter.machine.isSelfJump(), true, `${file} reaches the halt loop`);
    assert.equal(frames, 1, `${file} halts in one frame`);
    assert.equal(logWord(adapter, 0x00), passCounts[file], `${file} self-test passes`);
    assert.equal(logWord(adapter, 0x04), 0x600d, `${file} log marker 600Dh`);
    assert.equal(sha256Frame(adapter), R41_GOLDENS[file], `${file} framebuffer matches the core golden`);
    const snap = adapter.getDebugSnapshot();
    assert.equal(snap.cdrom.imageLoaded, true);
    assert.deepEqual(snap.cdImage, {
      loaded: true, file: 'polycore-r41-cd.img', name: 'polycore-r41-cd.img', round: 41,
      sectorCount: 90, byteLength: 211680, region: 'SCEE', discType: 'mode2',
      tracks: [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 75 }],
    });
    assert.equal(snap.saveState.version, 5);
    assert.equal(snap.saveState.blocks.length, 15);
    assert.equal(snap.saveState.blockVersion, 1);
    assert.equal(snap.saveState.blockVersions.cdrom, 1);
    assert.equal(snap.saveState.blockVersions.cpu, null);

    if (file === 'cdrom-read-mode1.hex') {
      // Mode 1 sector read: 2048-byte view, EDC/ECC valid, Q from track/LBA.
      assert.deepEqual(snap.cdrom.lastSectorCheck, { lba: 1, edcOk: true, eccOk: true, dataError: false, subchannelCrcOk: true });
      assert.equal(snap.cdrom.subchannelQ.lba, 1);
      assert.equal(snap.cdrom.subchannelQ.track, 1);
      assert.equal(snap.cdrom.subchannelQ.index, 1);
      assert.equal(snap.cdrom.subchannelQ.crcOk, true);
      assert.deepEqual(snap.cdrom.subchannelQ.locP, [1, 1, 0, 0, 1, 0, 2, 1]);
      assert.deepEqual(snap.cdrom.subchannelQ.relativeBcd, [0, 0, 1]);
      assert.deepEqual(snap.cdrom.subchannelQ.absoluteBcd, [0, 2, 1]);
      assert.equal(snap.cdrom.ring.capacity, 8);
      assert.equal(snap.cdrom.ring.length, 0);
      assert.equal(snap.cdrom.ring.overruns, 15);
      assert.equal(snap.cdrom.ring.sectorsSkipped, 15);
      assert.equal(snap.cdrom.ring.sectorsBuffered, 25);
      assert.equal(snap.cdrom.ring.pendingLba, 1);
      assert.equal(snap.cdrom.counters.edcErrors + snap.cdrom.counters.eccErrors + snap.cdrom.counters.sectorDataErrors, 0);
      assert.equal(snap.cdrom.dataRequest.dataActive, true);
      assert.equal(snap.cdrom.dataRequest.pos, 2048);
      assert.equal(snap.cdrom.dataRequest.size, 2048);
      assert.equal(snap.cdrom.dataRequest.lba, 0);
      assert.equal(snap.cdrom.dataRequest.bfrdReloads, 1);
    }
    if (file === 'cdrom-read-form2-whole.hex') {
      // Mode 2 Form 1/Form 2 whole-sector views (918h/924h) and several BFRD reloads.
      assert.deepEqual(snap.cdrom.lastSectorCheck, { lba: 8, edcOk: true, eccOk: true, dataError: false, subchannelCrcOk: true });
      assert.equal(snap.cdrom.subchannelQ.lba, 8);
      assert.equal(snap.cdrom.subchannelQ.crcOk, true);
      assert.equal(snap.cdrom.ring.overruns, 51);
      assert.equal(snap.cdrom.ring.sectorsBuffered, 81);
      assert.equal(snap.cdrom.dataRequest.bfrdReloads, 3);
      assert.equal(snap.cdrom.dataRequest.lba, 7);
    }
    if (file === 'cdrom-commands.hex' || file === 'cdrom-error-paths.hex') {
      assert.equal(snap.cdrom.lastSectorCheck, null, `${file} reads no sector`);
      assert.equal(snap.cdrom.subchannelQ, null);
      assert.equal(snap.cdrom.ring.sectorsBuffered, 0);
    }
  }
  // The older programs and bins do not touch the CD-ROM window and load no image.
  for (const file of ['alu.hex', 'timer-compare-irq.hex', 'pad-query.hex', 'gpu-fill.hex']) {
    const bytes = file.startsWith('alu') ? readBin(file) : readProg(file);
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.usesCdrom, false, `${file} does not build the CD-ROM register window`);
    const adapter = new PsxAdapter({ system: PSX, rom: bytes, audio: false });
    assert.equal(adapter.cdrom.image, null);
    assert.equal(adapter.getDebugSnapshot().cdrom.imageLoaded, false);
  }
});

// ---- Round 36: SPU in the adapter, stereo audio, honest silence ------------

const SPU_PROGRAMS_R42 = [
  'spu-adsr.hex',
  'spu-loop.hex',
  'spu-noise.hex',
  'spu-pitch.hex',
  'spu-reverb.hex',
  'spu-transfer.hex',
  'spu-irq.hex',
];

test('round 36 PSX: the adapter builds the core SPU and exposes the live register and voice snapshot', () => {
  const adapter = makeProgram('gpu-fill.hex');
  assert.equal(adapter.spu, adapter.machine.spu, 'adapter points at the core SPU');
  const snap = adapter.getDebugSnapshot();
  const spu = snap.spu;
  assert.ok(spu && typeof spu === 'object');
  assert.equal(spu.voiceCount, 24);
  assert.equal(spu.sampleRate, 44100);
  assert.equal(spu.cyclesPerSample, 768);
  assert.equal(spu.control, 0);
  assert.equal(spu.status, 0);
  assert.equal(spu.enabled, false);
  assert.equal(spu.unmuted, false);
  assert.equal(spu.transferAddressReg, 0);
  assert.equal(spu.transferAddress, 0);
  assert.equal(spu.transferMode, 0);
  assert.equal(spu.transferModeName, 'Stopped');
  assert.deepEqual(spu.transferFifo, []);
  assert.equal(spu.transferFifoCapacity, 32);
  assert.deepEqual(spu.mainVolumeRegisters, [0, 0]);
  assert.deepEqual(spu.mainVolumes, [0, 0]);
  assert.equal(spu.reverbPreset, 'Custom');
  assert.equal(spu.reverbRegisters.length, 32);
  assert.equal(spu.reverbRegisterCount, 32);
  assert.equal(spu.reverbMBase, 0);
  assert.equal(spu.reverbBaseByteAddress, 0);
  assert.equal(spu.reverbWorkAreaSize, 0x80000);
  assert.equal(spu.irqAddress, 0);
  assert.equal(spu.irqByteAddress, 0);
  assert.equal(spu.irq9Flag, false);
  assert.equal(spu.irqLine, false);
  assert.equal(spu.irq9Enable, false);
  assert.equal(spu.keyOnRegister, 0);
  assert.equal(spu.keyOffRegister, 0);
  assert.equal(spu.pitchModulationRegister, 0);
  assert.equal(spu.noiseModeRegister, 0);
  assert.equal(spu.reverbOnRegister, 0);
  assert.equal(spu.endxRegister, 0);
  assert.equal(spu.noiseLevel, 1);
  assert.equal(spu.noiseStep, 4);
  assert.equal(spu.noiseShift, 0);
  assert.equal(spu.voices.length, 24);
  for (const voice of spu.voices) {
    assert.equal(voice.active, false);
    assert.equal(voice.phase, 0);
    assert.equal(voice.phaseName, 'Off');
    assert.equal(voice.endx, false);
    assert.equal(voice.adsrLevel, 0);
  }
  assert.equal(spu.audio.enabled, false, 'makeProgram builds the adapter with audio: false');
  assert.equal(spu.audio.sampleRate, 44100);
  assert.equal(spu.audio.channels, 2);
  assert.equal(spu.audio.generatedFrames, 0);
  assert.equal(spu.audio.drainedFrames, 0);
  assert.equal(spu.audio.lastPeak, 0);
  const gfx = adapter.getGraphicsSnapshot();
  assert.equal(gfx.audio.supported, true);
  assert.equal(gfx.audio.sampleRate, 44100);
  assert.equal(gfx.audio.channels, 2);
  assert.equal(gfx.audio.stereo, true);
  assert.match(gfx.audio.source, /PsxSpu stereo samples callback/);
  assert.equal(gfx.audioOutput.enabled, false);
  assert.ok(gfx.spu && gfx.spu.voices.length === 24, 'graphics snapshot carries the SPU state');
  assert.deepEqual([...gfx.modelLimits], ['BIOS/HLE']);
  // Reset keeps the SPU attached and the snapshot clean.
  adapter.reset();
  assert.equal(adapter.spu, adapter.machine.spu);
  assert.equal(adapter.getDebugSnapshot().spu.audio.generatedFrames, 0);
});

test('round 36 PSX: the seven R42 SPU programs run without an image and drive registers, voices and stereo audio', () => {
  for (const file of SPU_PROGRAMS_R42) {
    const bytes = readProg(file);
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true, `${file} is valid PolyCore hex`);
    assert.equal(parsed.usesCdrom, false, `${file} needs no CD-ROM window`);
    const info = inspectPsxRom(bytes);
    assert.equal(info.supported, true, `${file} runs in the frontend`);
    const adapter = new PsxAdapter({ system: PSX, rom: bytes, audio: true });
    let result = adapter.runFrame(0);
    for (let i = 0; i < 8 && !adapter.isHalted(); i++) result = adapter.runFrame(0);
    assert.equal(adapter.isHalted(), true, `${file} reaches its halt loop`);
    assert.ok(result.instructions > 0);
    const snap = adapter.getDebugSnapshot().spu;
    assert.ok(snap.audio.generatedFrames > 0, `${file} SPU generated stereo frames`);
    assert.equal(snap.audio.enabled, true);
    const stereo = adapter.drainAudioStereo();
    assert.ok(stereo.left.length > 0 && stereo.left.length === stereo.right.length, `${file} drains L/R`);
    assert.equal(stereo.mono, false);
    for (let i = 0; i < stereo.left.length; i++) {
      assert.ok(Math.abs(stereo.left[i]) <= 1 && Math.abs(stereo.right[i]) <= 1, `${file} sample in range`);
      assert.ok(Number.isFinite(stereo.left[i]) && Number.isFinite(stereo.right[i]));
    }
    const after = adapter.getDebugSnapshot().spu;
    assert.equal(after.audio.drainedFrames, stereo.left.length);
    assert.equal(after.audio.generatedFrames, stereo.left.length, `${file} all frames drained`);
    assert.ok(after.audio.lastPeak > 0.001, `${file} output is audible, not silent`);
    assert.ok(after.audio.lastRms > 0);
    assert.equal(after.audio.queuedFrames, 0);
    assert.equal(adapter.drainAudioStereo().left.length, 0, 'second drain is empty');
    assert.equal(adapter.drainAudio().length, 0);
  }
});

test('round 36 PSX: live SPU state shows KON/ENDX, the Hall reverb preset and IRQ9; silent output is reported as silent', () => {
  const loop = new PsxAdapter({ system: PSX, rom: readProg('spu-loop.hex') });
  loop.runFrame(0);
  let spu = loop.getDebugSnapshot().spu;
  assert.equal(spu.enabled, true);
  assert.equal(spu.unmuted, true);
  assert.equal(spu.keyOnRegister, 0x3);
  assert.equal(spu.endxRegister & 0x3, 0x3);
  assert.equal(spu.voices[0].active, true);
  assert.equal(spu.voices[0].endx, true);
  assert.equal(spu.voices[0].phaseName, 'Sustain');
  assert.ok(spu.voices[0].adsrLevel > 0);
  assert.ok(spu.voices[0].currentLeft > 0);
  assert.equal(spu.voices[1].active, false);
  assert.equal(spu.voices[2].active, false);

  const reverb = new PsxAdapter({ system: PSX, rom: readProg('spu-reverb.hex') });
  reverb.runFrame(0);
  spu = reverb.getDebugSnapshot().spu;
  assert.equal(spu.reverbPreset, 'Hall');
  assert.equal(spu.reverbMBase, 0xea44);
  assert.equal(spu.reverbBaseByteAddress, (0xea44 << 3) & 0x7ffff);
  assert.equal(spu.reverbRegisters.length, 32);
  assert.ok(spu.reverbRegisters.some((value) => value !== 0), 'Hall registers are live');
  assert.equal(spu.reverbMasterEnable, true);

  const irq = new PsxAdapter({ system: PSX, rom: readProg('spu-irq.hex') });
  irq.runFrame(0);
  const irqSnap = irq.getDebugSnapshot();
  spu = irqSnap.spu;
  assert.equal(spu.irqAddress, 0x0400);
  assert.equal(spu.irqByteAddress, 0x2000);
  assert.equal(spu.irq9Enable, false, 'handler cleared SPUCNT bit 6');
  assert.equal(spu.irq9Flag, false, 'acknowledged at the halt loop');
  assert.equal(spu.irqLine, false, 'IRQ9 enable cleared, line released');
  assert.equal(irqSnap.interrupts.sources[9].name, 'SPU');
  // The program log records the IRQ9 flag and pending I_STAT.9 seen during the run.
  const logAt = (offset) => {
    const bytes = irq.readMemory(0x8001f000 + offset, 4);
    return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
  };
  assert.equal(logAt(0x08), 1, 'handler ran exactly once');
  assert.equal(logAt(0x20), 0x0040, 'late masked RAM IRQ saw STATX.IRQ9');
  assert.equal(logAt(0x24), 0x0200, 'late masked RAM IRQ left I_STAT.9 pending');

  // Silent program with host audio enabled: an enabled SPU renders frames, all samples are zero.
  const alu = new PsxAdapter({ system: PSX, rom: readBin('alu.hex'), audio: true });
  alu.spu.write16(0x1aa, 0xc000); // SPUCNT: enable + unmute, no voice keyed on
  alu.spu.tick(768 * 1200); // 1200 stereo frames with no voice playing
  alu.spu.flushSamples();
  const before = alu.getDebugSnapshot().spu.audio;
  assert.ok(before.generatedFrames > 0, 'the SPU renders frames even when no voice plays');
  assert.equal(before.enabled, true);
  const stereo = alu.drainAudioStereo();
  assert.ok(stereo.left.length > 0);
  assert.ok(stereo.left.every((value) => value === 0) && stereo.right.every((value) => value === 0));
  const after = alu.getDebugSnapshot().spu.audio;
  assert.equal(after.drainedFrames, stereo.left.length);
  assert.equal(after.lastPeak, 0, 'silence is reported as silence, never as audible output');
  assert.equal(after.lastRms, 0);
  // Raw drain keeps the stereo L,R order as normalized floats.
  const tone = new PsxAdapter({ system: PSX, rom: readProg('spu-adsr.hex'), audio: true });
  tone.runFrame(0);
  const raw = tone.drainAudio();
  assert.ok(raw.length > 0 && raw.length % 2 === 0);
  assert.ok(raw.some((value) => value !== 0));
});

test('round 37 PSX: all 26 GTE programs run without CD image and expose the live GTE snapshot', async () => {
  const { PSX_GTE_CATALOG } = await import('../../systems/psx/tools/gte-catalog.js');
  const progDir = new URL('../../tests/psx/programs/', import.meta.url);
  const names = PSX_GTE_CATALOG.map((entry) => entry.file).sort();
  assert.equal(names.length, 26);
  for (const name of names) {
    const bytes = new Uint8Array(readFileSync(new URL(name, progDir)));
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true, `${name} parses`);
    assert.equal(parsed.usesGte, true, `${name} uses COP2/LWC2/SWC2`);
    const adapter = new PsxAdapter({ system: PSX, rom: bytes, audio: false });
    assert.equal(adapter.gte, adapter.machine.gte, `${name}: adapter exposes the core GTE`);
    assert.equal(adapter.program.usesGte, true, `${name}: program flag usesGte`);
    const before = adapter.getDebugSnapshot().gte;
    assert.equal(before.present, true);
    assert.equal(before.programUsesGte, true);
    assert.equal(before.dataRegisters.length, 32);
    assert.equal(before.controlRegisters.length, 32);
    assert.ok(before.dataRegisters.every((value) => value === 0), `${name}: data registers start at 0`);
    assert.ok(before.controlRegisters.every((value) => value === 0), `${name}: control registers start at 0`);
    assert.equal(before.flag, 0);
    assert.equal(before.lzcr, adapter.machine.gte.readLzcr(), `${name}: LZCR starts at the core value (32 for LZCS=0)`);
    assert.equal(before.commands, 0);
    assert.equal(before.unknownCommands, 0);
    assert.equal(adapter.getDebugSnapshot().cdrom.imageLoaded, false, `${name}: no CD image`);

    const result = adapter.runFrame(0);
    assert.equal(result.stopped, 'halt', `${name} halts without a CD image or BIOS`);
    const gfx = adapter.getGraphicsSnapshot();
    assert.ok(gfx.gte, `${name}: graphics snapshot carries the GTE state`);
    const g = gfx.gte;
    assert.equal(g.present, true);
    assert.equal(g.programUsesGte, true);
    assert.equal(g.dataRegisters.length, 32);
    assert.equal(g.controlRegisters.length, 32);
    assert.ok(g.dataRegisters.every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff), `${name}: 32-bit data registers`);
    assert.ok(g.controlRegisters.every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff), `${name}: 32-bit control registers`);
    assert.equal(g.flag, g.controlRegisters[31], `${name}: FLAG is control register 31`);
    assert.equal(g.flag, adapter.machine.gte.flag);
    assert.equal(g.lzcr, adapter.machine.gte.readLzcr(), `${name}: LZCR comes from readLzcr()`);
    assert.equal(g.lastCycles, adapter.machine.gte.lastCycles, `${name}: last command cycles`);
    assert.equal(g.lastCommandWord, adapter.machine.gte.lastCommand >>> 0, `${name}: last command word`);
    assert.ok(g.lastCommandOpcode === null || (g.lastCommandOpcode >= 0 && g.lastCommandOpcode <= 0x3f));
    assert.equal(g.dataRegisters[31], g.lastCycles >>> 0, `${name}: data register 31 reads the last command cycles in this core`);
    assert.ok(g.commands > 0 || g.flag !== 0 || g.dataRegisters.some((value) => value !== 0) || g.controlRegisters.some((value) => value !== 0), `${name}: registers change when the program runs`);
    assert.deepEqual([...adapter.getGraphicsSnapshot().modelLimits], ['BIOS/HLE']);
  }

  // Spot checks from the core round 43: register test writes FLAG/LZCR without a command,
  // flags test executes NCLIP with MAC0 negative overflow (FLAG 0x80008000).
  const regs = new PsxAdapter({ system: PSX, rom: new Uint8Array(readFileSync(new URL('gte-registers.hex', progDir))), audio: false });
  regs.runFrame(0);
  const gr = regs.getDebugSnapshot().gte;
  assert.equal(gr.commands, 0);
  assert.equal(gr.unknownCommands, 0);
  assert.equal(gr.flag, 0x1000);
  assert.equal(gr.lzcr, 8);
  assert.equal(gr.lastCycles, 0);
  assert.equal(gr.dataRegisters[31], 0);

  const flags = new PsxAdapter({ system: PSX, rom: new Uint8Array(readFileSync(new URL('gte-flags.hex', progDir))), audio: false });
  flags.runFrame(0);
  const gf = flags.getDebugSnapshot().gte;
  assert.equal(gf.commands, 6);
  assert.equal(gf.lastCommandOpcode, 6, 'last command is NCLIP (opcode 0x06)');
  assert.equal(gf.lastCycles, 8);
  assert.equal(gf.flag, 0x80008000);
  assert.equal(gf.controlRegisters[31], 0x80008000);
  assert.equal(flags.program.usesGte, true);

  // A plain non-GTE PSX program keeps the registers at 0 and reports programUsesGte false.
  const alu = makeAdapter('alu.hex');
  assert.equal(psxProgramUsesGte(parsePsxTestProgram(readBin('alu.hex')).words), false);
  alu.runFrame(0);
  const ga = alu.getDebugSnapshot().gte;
  assert.equal(ga.present, true);
  assert.equal(ga.programUsesGte, false);
  assert.equal(ga.commands, 0);
  assert.ok(ga.dataRegisters.every((value) => value === 0));
  assert.ok(ga.controlRegisters.every((value) => value === 0));
  assert.equal(ga.flag, 0);
  assert.equal(ga.lastCycles, 0);
  assert.equal(ga.lzcr, 32, 'LZCR of LZCS=0 is 32 leading bits straight from readLzcr()');
  assert.equal(alu.program.usesGte, false);
  assert.equal(parsePsxTestProgram(readBin('alu.hex')).usesGte, false);
});


test('round 38 PSX: TLB and cache snapshots stay clean without TLB/cache programs and change live with tlb-*.hex and cache-*.hex', () => {
  const readProg = (file) => new Uint8Array(readFileSync(new URL(`../../tests/psx/programs/${file}`, import.meta.url)));
  const progAdapter = (file) => new PsxAdapter({ system: PSX, rom: readProg(file), audio: false });
  const alu = makeAdapter('alu.hex');
  const before = alu.getDebugSnapshot();
  assert.equal(before.tlb.present, true);
  assert.equal(before.tlb.entryCount, 64);
  assert.equal(before.tlb.entries.length, 64);
  assert.ok(before.tlb.entries.every((entry) => !entry.valid && entry.vpn === 0 && entry.pageSize === 4096));
  assert.deepEqual(before.tlb.registers, {
    index: 0, random: 0x3f00, entryHi: 0, entryLo0: 0, entryLo1: 0, context: 0, badVAddr: 0, epc: 0, pageMask: 0,
  });
  assert.equal(before.tlb.random, 63, 'Random starts at 63');
  assert.deepEqual(before.tlb.counters, { translations: 0, faults: 0, probes: 0 });
  assert.equal(before.tlb.lastUsedIndex, null, 'the core offers no last-used TLB entry, so the adapter invents none');
  assert.equal(before.tlb.programUsesTlb, false);
  assert.equal(before.cache.present, true);
  assert.equal(before.cache.bcc, 0x0001e988, 'BCC reset value from the core');
  assert.equal(before.cache.statusIsC, false);
  assert.equal(before.cache.statusCM, false);
  assert.equal(before.cache.iCacheTags.length, 256);
  assert.equal(before.cache.programUsesCache, false);
  assert.equal(before.cache.lastCpuMapping, null, 'no CPU access recorded yet');
  assert.equal(alu.program.usesTlb, false);
  assert.equal(alu.program.usesCache, false);
  assert.equal(before.modelFlags, undefined);
  assert.equal(parsePsxTestProgram(readBin('alu.hex')).usesTlb, false);
  assert.equal(parsePsxTestProgram(readBin('alu.hex')).usesCache, false);

  // TLB program: 64-entry table, registers and counters change live.
  const tlbFile = 'tlb-registers.hex';
  const tlbParsed = parsePsxTestProgram(readProg(tlbFile));
  assert.equal(tlbParsed.ok, true);
  assert.equal(tlbParsed.usesTlb, true);
  assert.equal(psxProgramUsesTlb(tlbParsed.words), true);
  assert.equal(tlbParsed.usesCache, false);
  assert.equal(psxProgramUsesCache(tlbParsed.words), false);
  const tlbAdapter = progAdapter(tlbFile);
  assert.equal(tlbAdapter.program.usesTlb, true);
  tlbAdapter.runFrame(0);
  const tlbAfter = tlbAdapter.getDebugSnapshot().tlb;
  assert.equal(tlbAfter.programUsesTlb, true);
  assert.ok(tlbAfter.entries.filter((entry) => entry.valid).length >= 1, 'valid TLB entries are live');
  assert.notEqual(tlbAfter.registers.index, 0);
  assert.notEqual(tlbAfter.registers.entryHi, 0);
  assert.notEqual(tlbAfter.registers.entryLo0, 0);
  assert.equal(tlbAfter.registers.pageMask, 0);
  assert.equal(tlbAfter.lastUsedIndex, null);
  assert.ok(tlbAfter.counters.translations + tlbAfter.counters.faults + tlbAfter.counters.probes > 0 || tlbAfter.entries.some((entry) => entry.valid));
  assert.equal(tlbAfter.entries[63].pageSize, 4096);
  assert.equal(tlbAfter.entries[63].singlePage, false);
  assert.equal(tlbAfter.entries[5].pageSize, 16 * 1024 * 1024, 'large PageMask entry decoded');
  assert.equal(tlbAfter.entries[5].singlePage, false, 'PageMask entry is a paired mapping');
  assert.equal(tlbAfter.entries[5].totalSize, 32 * 1024 * 1024);

  // KUSEG accesses map through the TLB model to RAM.
  const mapAdapter = progAdapter('tlb-map-ram.hex');
  assert.equal(mapAdapter.program.usesTlb, true);
  let kusegMapping = null;
  for (let i = 0; i < 4000 && !mapAdapter.halted; i++) {
    mapAdapter.stepInstruction();
    const mapping = mapAdapter.getDebugSnapshot().cache.lastCpuMapping;
    if (mapping && mapping.translatedBy === 'tlb' && mapping.mapped) {
      kusegMapping = mapping;
      break;
    }
  }
  assert.ok(kusegMapping, 'KUSEG access through the TLB is recorded');
  assert.equal(kusegMapping.region, 'KUSEG');
  assert.equal(kusegMapping.regionKey, 'ram');
  assert.equal(kusegMapping.tlbEntryIndex, 0);
  assert.equal(kusegMapping.pageSize, 4096);
  assert.equal(kusegMapping.physical, (0x100000 | (kusegMapping.address & 0xfff)) >>> 0);

  // Cache program: tags, isolated counters, IsC/CM and BCC follow the core.
  const cacheFile = 'cache-icache.hex';
  const cacheParsed = parsePsxTestProgram(readProg(cacheFile));
  assert.equal(cacheParsed.ok, true);
  assert.equal(cacheParsed.usesCache, true);
  assert.equal(psxProgramUsesCache(cacheParsed.words), true);
  assert.equal(cacheParsed.usesTlb, false);
  const cacheAdapter = progAdapter(cacheFile);
  assert.equal(cacheAdapter.program.usesCache, true);
  cacheAdapter.runFrame(0);
  const cacheAfter = cacheAdapter.getDebugSnapshot().cache;
  assert.equal(cacheAfter.programUsesCache, true);
  assert.ok(cacheAfter.iCacheValidLines > 0, 'I-cache lines fill when the program runs');
  assert.ok(cacheAfter.iCacheTags.some((tag) => tag.validBits !== 0 && tag.address !== 0), 'valid tags carry an address');
  assert.ok(cacheAfter.stats.tagWrites > 0 && cacheAfter.stats.isolatedWrites > 0, 'tag/isolation counters are live');
  assert.ok(cacheAfter.lastCpuMapping, 'last CPU address mapping is present after execution');
  assert.ok(['direct', 'tlb', 'internal', 'isolated'].includes(cacheAfter.lastCpuMapping.translatedBy));

  const isolateAdapter = progAdapter('cache-isolate.hex');
  isolateAdapter.runFrame(0);
  const isolate = isolateAdapter.getDebugSnapshot().cache;
  assert.equal(isolate.statusCM, true, 'isolated D-cache miss sets Status.CM');
  assert.ok(isolate.stats.isolatedReads > 0 && isolate.stats.isolatedWrites > 0);
  assert.equal(isolate.iCacheTags.length, 256);
  assert.equal(isolate.stats.tagReads + isolate.stats.iFlushes >= 0, true);

  // Reset restores the power-on state; the TLB/cache stay attached to the machine.
  tlbAdapter.reset();
  const tlbReset = tlbAdapter.getDebugSnapshot().tlb;
  assert.equal(tlbReset.entries.filter((entry) => entry.valid).length, 0);
  assert.equal(tlbAdapter.tlb, tlbAdapter.machine.tlb);
  assert.equal(tlbAdapter.cache, tlbAdapter.machine.cache);
  assert.equal(tlbAdapter.getDebugSnapshot().cache.bcc, 0x0001e988);
});


test('round 39 PSX: 3D chain snapshot observes GP0 polygons, NCLIP results and SZ3 -> OT slot per frame; missing core fields stay null', () => {
  const readProg = (file) => new Uint8Array(readFileSync(new URL(`../../tests/psx/programs/${file}`, import.meta.url)));
  const progAdapter = (file) => new PsxAdapter({ system: PSX, rom: readProg(file), audio: false });

  assert.equal(PSX_3D_POLYGON_LOG_LIMIT, 10);
  assert.equal(PSX_3D_FRAME_HISTORY_LIMIT, 8);
  assert.equal(psxOtSlot(128), 11, 'SZ3 128 -> slot 11 (Round 45 model convention)');
  assert.equal(psxOtSlot(256), 7, 'SZ3 256 -> slot 7');
  assert.equal(psxOtSlot(0), 15);
  assert.equal(psxOtSlot(32), 14);
  assert.equal(psxOtSlot(480), 0);
  assert.equal(psxOtSlot(0xffff), 0);
  assert.equal(psxOtSlot(-5), 15, 'clamped to the 16-bit register range');
  assert.equal(psxOtSlot(null), null);
  assert.equal(psxOtSlot('128'), null);

  // No 3D program: counters stay 0, no polygons, live SZ3 not available, no invented hash/clip count.
  const alu = makeAdapter('alu.hex');
  const before = alu.getDebugSnapshot().gpu3d;
  assert.equal(before.present, true);
  assert.equal(before.programUsesGte, false);
  assert.equal(before.current.polygonsSent, 0);
  assert.equal(before.current.trianglesSent, 0);
  assert.equal(before.current.nclipCalls, 0);
  assert.equal(before.current.gpuClippedTriangles, null);
  assert.equal(before.current.frameHash, null);
  assert.deepEqual(before.polygons, []);
  assert.equal(before.sz3.live, null);
  assert.equal(before.sz3.liveSlot, null);
  assert.equal(before.sz3.lastProjected, null);
  assert.equal(alu.getGraphicsSnapshot().gpu3d.current.polygonsSent, 0);
  alu.runFrame(0);
  const afterAlu = alu.getDebugSnapshot().gpu3d;
  assert.equal(afterAlu.current.polygonsSent, 0);
  assert.equal(afterAlu.current.nclipCalls, 0);

  // Flat triangle: one GP0 20h polygon, one triangle, SZ3 128 -> slot 11.
  const flat = progAdapter('3d-flat.hex');
  assert.equal(flat.program.usesGte, true);
  flat.runFrame(0);
  const flat3d = flat.getDebugSnapshot().gpu3d;
  assert.equal(flat3d.programUsesGte, true);
  assert.equal(flat3d.current.polygonsSent, 1);
  assert.equal(flat3d.current.trianglesSent, 1);
  assert.equal(flat3d.current.texturedPolygons, 0);
  assert.equal(flat3d.current.nclipCalls, 0);
  assert.equal(flat3d.current.lastProjectedSz3, 128);
  assert.equal(flat3d.current.lastProjectedSlot, 11);
  assert.equal(flat3d.sz3.live, 128);
  assert.equal(flat3d.sz3.liveSlot, 11);
  assert.equal(flat3d.polygons.length, 1);
  assert.equal(flat3d.polygons[0].opcode, 0x20);
  assert.equal(flat3d.polygons[0].vertices, 3);
  assert.equal(flat3d.polygons[0].textured, false);
  assert.equal(flat3d.polygons[0].gouraud, false);
  assert.equal(flat3d.polygons[0].triangles, 1);
  assert.match(flat3d.polygons[0].name, /^Polygon \(triangle, flat\)/);
  assert.equal(flat3d.current.gpuClippedTriangles, null, 'the core exports no GPU clip counters');
  assert.equal(flat3d.current.frameHash, null, 'the core exports no frame hashes');

  // Flat quad: one GP0 28h polygon, counted as two triangles.
  const quad = progAdapter('3d-flat-quad.hex');
  quad.runFrame(0);
  const quad3d = quad.getDebugSnapshot().gpu3d;
  assert.equal(quad3d.current.polygonsSent, 1);
  assert.equal(quad3d.current.trianglesSent, 2);
  assert.equal(quad3d.polygons[0].vertices, 4);
  assert.equal(quad3d.polygons[0].triangles, 2);

  // Textured and semi-transparent flags come from the GP0 opcode bits.
  const textured = progAdapter('3d-textured.hex');
  textured.runFrame(0);
  const tex3d = textured.getDebugSnapshot().gpu3d;
  assert.equal(tex3d.current.polygonsSent, 1);
  assert.equal(tex3d.current.texturedPolygons, 1);
  assert.equal(tex3d.polygons[0].vertices, 3);
  assert.equal(tex3d.polygons[0].textured, true);
  assert.equal(tex3d.polygons[0].semiTransparent, false);

  const texturedQuad = progAdapter('3d-textured-quad.hex');
  texturedQuad.runFrame(0);
  const tq3d = texturedQuad.getDebugSnapshot().gpu3d;
  assert.equal(tq3d.current.polygonsSent, 2);
  assert.equal(tq3d.current.trianglesSent, 4);
  assert.equal(tq3d.current.texturedPolygons, 2);
  assert.equal(tq3d.current.semiTransparentPolygons, 1);
  assert.deepEqual(tq3d.polygons.map((p) => [p.opcode, p.vertices, p.textured, p.semiTransparent]), [
    [0x2c, 4, true, false],
    [0x2e, 4, true, true],
  ]);

  const texturedGouraud = progAdapter('3d-textured-gouraud.hex');
  texturedGouraud.runFrame(0);
  const tg3d = texturedGouraud.getDebugSnapshot().gpu3d;
  assert.equal(tg3d.current.gouraudPolygons, 2);
  assert.equal(tg3d.current.texturedPolygons, 2);
  assert.equal(tg3d.current.semiTransparentPolygons, 1);

  // Backface: NCLIP returns -12000 (0xFFFFD120), no GP0 polygon is sent.
  const backface = progAdapter('3d-backface.hex');
  backface.runFrame(0);
  const bf3d = backface.getDebugSnapshot().gpu3d;
  assert.equal(bf3d.current.nclipCalls, 1);
  assert.equal(bf3d.current.nclipDiscarded, 1);
  assert.equal(bf3d.current.nclipKept, 0);
  assert.equal(bf3d.current.lastNclipMac0, 0xffffd120);
  assert.equal(bf3d.current.polygonsSent, 0);
  assert.equal(bf3d.current.trianglesSent, 0);
  assert.deepEqual(bf3d.polygons, []);

  // Degenerate triangles: NCLIP returns 0 twice, two GP0 triangles are still sent.
  const degenerate = progAdapter('3d-degenerate.hex');
  degenerate.runFrame(0);
  const dg3d = degenerate.getDebugSnapshot().gpu3d;
  assert.equal(dg3d.current.nclipCalls, 2);
  assert.equal(dg3d.current.nclipDegenerate, 2);
  assert.equal(dg3d.current.nclipKept, 0);
  assert.equal(dg3d.current.nclipDiscarded, 0);
  assert.equal(dg3d.current.lastNclipMac0, 0);
  assert.equal(dg3d.current.polygonsSent, 2);
  assert.equal(dg3d.current.trianglesSent, 2);

  // Ordering table: second projection SZ3 256 -> slot 7 (live and last projected).
  const order = progAdapter('3d-order-ot.hex');
  order.runFrame(0);
  const ot3d = order.getDebugSnapshot().gpu3d;
  assert.equal(ot3d.current.polygonsSent, 2);
  assert.equal(ot3d.current.lastProjectedSz3, 256);
  assert.equal(ot3d.current.lastProjectedSlot, 7);
  assert.equal(ot3d.sz3.live, 256);
  assert.equal(ot3d.sz3.liveSlot, 7);

  // Clip and offscreen programs send one polygon each; clip/draw counts stay not available.
  for (const file of ['3d-clip.hex', '3d-offscreen.hex']) {
    const a = progAdapter(file);
    a.runFrame(0);
    const g = a.getDebugSnapshot().gpu3d;
    assert.equal(g.current.polygonsSent, 1, `${file} sends one polygon to the GPU`);
    assert.equal(g.current.trianglesSent, 1, `${file} sends one triangle to the GPU`);
    assert.equal(g.current.gpuClippedTriangles, null, `${file}: no invented GPU clip count`);
  }

  // Cube: 12 candidate triangles over 5 frames -> 60 NCLIP calls, 28 kept, 32 discarded by NCLIP;
  // 28 GP0 triangles sent; the polygon log keeps only the last 10.
  const cube = progAdapter('3d-cube.hex');
  cube.runFrame(0);
  const cube3d = cube.getDebugSnapshot().gpu3d;
  assert.equal(cube3d.current.nclipCalls, 60);
  assert.equal(cube3d.current.nclipKept, 28);
  assert.equal(cube3d.current.nclipDiscarded, 32);
  assert.equal(cube3d.current.nclipDegenerate, 0);
  assert.equal(cube3d.current.polygonsSent, 28);
  assert.equal(cube3d.current.trianglesSent, 28);
  assert.equal(cube3d.polygons.length, PSX_3D_POLYGON_LOG_LIMIT);
  assert.ok(cube3d.polygons.every((p) => p.vertices === 3 && p.textured === false && p.gouraud === false));
  assert.equal(cube3d.current.gpuClippedTriangles, null);
  assert.equal(cube3d.current.frameHash, null);
  assert.ok(cube3d.current.lastProjectedSz3 > 0);
  assert.ok(cube3d.current.lastProjectedSlot >= 0 && cube3d.current.lastProjectedSlot <= 15);

  // Reset clears the observed chain and the live SZ3 state.
  cube.reset();
  const reset3d = cube.getDebugSnapshot().gpu3d;
  assert.equal(reset3d.current.polygonsSent, 0);
  assert.equal(reset3d.current.nclipCalls, 0);
  assert.deepEqual(reset3d.polygons, []);
  assert.deepEqual(reset3d.frames, []);
  assert.equal(reset3d.sz3.live, null);
  assert.equal(reset3d.sz3.liveSlot, null);
});

test('round 40 PSX: core debug values for dbg-pixels, dbg-clip and dbg-ot (hash, counters, OT tracker, history)', () => {
  const makeCore = (name) => new PsxAdapter({ system: PSX, rom: readProgram(name), audio: false });

  const pixels = makeCore('dbg-pixels.hex');
  const beforeRun = pixels.getDebugSnapshot().gpu3d.coreDebug;
  assert.equal(beforeRun.available, true);
  assert.equal(beforeRun.frame, 0);
  assert.equal(beforeRun.open, false);
  assert.equal(beforeRun.lastFrame, null);
  assert.deepEqual(beforeRun.frames, []);
  assert.equal(beforeRun.historyLimit, PSX_3D_FRAME_HISTORY_LIMIT);
  assert.equal(pixels.runFrame(0).stopped, 'halt');
  const pixelsGfx = pixels.getGraphicsSnapshot().gpu3d.coreDebug;
  assert.equal(pixelsGfx.frame, 1);
  assert.equal(pixelsGfx.open, false);
  assert.equal(pixelsGfx.frameHash, '1a6f7cd46bc5dc802082be3fa426590e0a682572222b8330dfc2711c2c1199b5');
  assert.deepEqual(pixelsGfx.frameHashInfo, { algorithm: 'sha256', width: 320, height: 240, bytes: 230400 });
  assert.deepEqual(pixelsGfx.counters, { polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 0, dmaBlocks: 0 });
  assert.equal(pixelsGfx.lastFrame.frame, 1);
  assert.equal(pixelsGfx.lastFrame.frameHash, pixelsGfx.frameHash);
  assert.deepEqual(pixelsGfx.lastFrame.counters, { polygonsDrawn: 2, trianglesDrawn: 3, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 106, dmaBlocks: 0 });
  assert.deepEqual(pixelsGfx.total, { polygonsDrawn: 2, trianglesDrawn: 3, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 106, dmaBlocks: 0 });
  assert.equal(pixelsGfx.frames.length, 1);
  assert.equal(pixelsGfx.frames[0].frameHash, pixelsGfx.frameHash);
  assert.deepEqual(pixelsGfx.orderingTable, { base: null, slotCount: 0, usedSlots: [], source: null });

  const clip = makeCore('dbg-clip.hex');
  clip.runFrame(0);
  const clipGfx = clip.getDebugSnapshot().gpu3d.coreDebug;
  assert.equal(clipGfx.frameHash, '00c256686926d995e7ef259e5ff4cb653cbbfbdeef1907164efecaea688d76fd');
  assert.deepEqual(clipGfx.lastFrame.counters, { polygonsDrawn: 1, trianglesDrawn: 1, backfacesRejected: 1, clippedPrimitives: 2, pixelsDrawn: 155, dmaBlocks: 0 });
  assert.deepEqual(clipGfx.total, clipGfx.lastFrame.counters);

  const ot = makeCore('dbg-ot.hex');
  ot.runFrame(0);
  const otGfx = ot.getDebugSnapshot().gpu3d.coreDebug;
  assert.equal(otGfx.frameHash, '518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf');
  assert.deepEqual(otGfx.lastFrame.counters, { polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 500, dmaBlocks: 2 });
  assert.deepEqual(otGfx.orderingTable, { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'dma6' });
  assert.deepEqual(otGfx.lastFrame.orderingTable, otGfx.orderingTable);
  assert.deepEqual(otGfx.liveOrderingTable, otGfx.orderingTable);

  const cube = makeCore('3d-cube.hex');
  cube.runFrame(0);
  const cubeGfx = cube.getDebugSnapshot().gpu3d.coreDebug;
  assert.equal(cubeGfx.frameHash, '002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71');
  assert.deepEqual(cubeGfx.lastFrame.counters, { polygonsDrawn: 28, trianglesDrawn: 28, backfacesRejected: 32, clippedPrimitives: 0, pixelsDrawn: 42557, dmaBlocks: 0 });

  // Reset clears the completed-frame history and returns to frame 0.
  pixels.reset();
  const resetGfx = pixels.getDebugSnapshot().gpu3d.coreDebug;
  assert.equal(resetGfx.frame, 0);
  assert.equal(resetGfx.lastFrame, null);
  assert.deepEqual(resetGfx.frames, []);
  assert.equal(resetGfx.frameHash, beforeRun.frameHash);
  assert.match(resetGfx.frameHash, /^[0-9a-f]{64}$/);
});

test('round 41 PSX: save-state v5 round trip restores all 15 blocks; v4 and v3 states migrate', () => {
  const source = new PsxAdapter({ system: PSX, rom: readProgram('dbg-ot.hex'), audio: false });
  source.runFrame(0);
  const sourceGfx = source.getDebugSnapshot();
  assert.equal(sourceGfx.saveState.supported, true);
  assert.equal(sourceGfx.saveState.version, 5);
  assert.equal(sourceGfx.saveState.migrated, false);
  assert.equal(sourceGfx.saveState.migratedFrom, null);
  assert.deepEqual(sourceGfx.saveState.blocks, ['cpu', 'tlb', 'cache', 'gte', 'spu', 'gpu', 'dma', 'ot', 'memory', 'debug', 'timers', 'intc', 'pads', 'sio', 'cdrom']);

  const saved = source.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5);
  assert.equal(Object.keys(saved.blocks).length, 15);
  assert.deepEqual(Object.keys(saved.blocks).sort(), ['cache', 'cdrom', 'cpu', 'debug', 'dma', 'gpu', 'gte', 'intc', 'memory', 'ot', 'pads', 'sio', 'spu', 'timers', 'tlb']);

  const restored = new PsxAdapter({ system: PSX, rom: readProgram('dbg-ot.hex'), audio: false });
  assert.equal(restored.loadState(JSON.parse(JSON.stringify(saved))), true);
  const restoredSnap = restored.getDebugSnapshot();
  assert.equal(restoredSnap.halted, true);
  assert.equal(restoredSnap.saveState.version, 5);
  assert.equal(restoredSnap.saveState.migrated, false);
  assert.equal(restoredSnap.gpu3d.coreDebug.frameHash, sourceGfx.gpu3d.coreDebug.frameHash);
  assert.equal(restoredSnap.gpu3d.coreDebug.lastFrame.frame, 1);
  assert.deepEqual(restoredSnap.gpu3d.coreDebug.lastFrame.counters, sourceGfx.gpu3d.coreDebug.lastFrame.counters);
  assert.deepEqual(restoredSnap.gpu3d.coreDebug.orderingTable, { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'dma6' });
  assert.equal(restoredSnap.gpu3d.coreDebug.frames.length, 1);

  // A version-3 state has no GPU/VRAM, DMA, OT, RAM, debug or R47 blocks: it
  // loads and is migrated; the snapshot reports the hint and the next save is v5.
  const v3 = JSON.parse(JSON.stringify(saved));
  v3.version = 3;
  for (const key of ['gpu', 'dma', 'ot', 'memory', 'debug', 'timers', 'intc', 'pads', 'sio', 'cdrom']) delete v3.blocks[key];
  const migrated = new PsxAdapter({ system: PSX, rom: readProgram('dbg-pixels.hex'), audio: false });
  assert.equal(migrated.loadState(v3), true);
  const migratedSnap = migrated.getDebugSnapshot();
  assert.equal(migratedSnap.saveState.version, 5);
  assert.equal(migratedSnap.saveState.migrated, true);
  assert.equal(migratedSnap.saveState.migratedFrom, 3);
  assert.equal(migratedSnap.saveState.legacy, false);
  assert.equal(migratedSnap.saveState.blocks.length, 15);
  assert.equal(migratedSnap.gpu3d.coreDebug.available, true);
  assert.equal(migratedSnap.gpu3d.coreDebug.lastFrame, null);
  assert.deepEqual(migratedSnap.gpu3d.coreDebug.frames, []);
  assert.match(migratedSnap.gpu3d.coreDebug.frameHash, /^[0-9a-f]{64}$/);
  const resaved = migrated.saveState();
  assert.equal(resaved.version, 5);
  assert.equal(Object.keys(resaved.blocks).length, 15);
  const resavedSnap = migrated.getDebugSnapshot().saveState;
  assert.equal(resavedSnap.version, 5);
  assert.equal(resavedSnap.migrated, true, 'the migration hint stays for the loaded state until the next load');
  assert.equal(resavedSnap.migratedFrom, 3);

  // A version-4 state (10 blocks, no timers/intc/pads/sio/cdrom) also loads
  // migrated with v4 as source; the restored state keeps its data and the next
  // save writes v5 with all 15 blocks.
  const v4 = JSON.parse(JSON.stringify(saved));
  v4.version = 4;
  for (const key of ['timers', 'intc', 'pads', 'sio', 'cdrom']) delete v4.blocks[key];
  const migratedV4 = new PsxAdapter({ system: PSX, rom: readProgram('dbg-ot.hex'), audio: false });
  assert.equal(migratedV4.loadState(v4), true);
  const migratedV4Snap = migratedV4.getDebugSnapshot();
  assert.equal(migratedV4Snap.saveState.version, 5);
  assert.equal(migratedV4Snap.saveState.migrated, true);
  assert.equal(migratedV4Snap.saveState.migratedFrom, 4);
  assert.equal(migratedV4Snap.saveState.blocks.length, 15);
  assert.equal(migratedV4Snap.gpu3d.coreDebug.frameHash, sourceGfx.gpu3d.coreDebug.frameHash);
  assert.deepEqual(migratedV4Snap.gpu3d.coreDebug.orderingTable, { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'dma6' });
  const resavedV4 = migratedV4.saveState();
  assert.equal(resavedV4.version, 5);
  assert.equal(Object.keys(resavedV4.blocks).length, 15);

  // Legacy CPU-only states (no version, no blocks) are also migrated.
  const legacy = makeAdapter('alu.hex');
  legacy.loadState({ pc: 0x80010000 });
  const legacySnap = legacy.getDebugSnapshot();
  assert.equal(legacySnap.saveState.migrated, true);
  assert.equal(legacySnap.saveState.migratedFrom, null);
  assert.equal(legacySnap.saveState.legacy, true);
  assert.equal(legacySnap.saveState.version, 5);
  assert.equal(legacySnap.saveState.blocks.length, 15);

  // Foreign states and bad input are rejected without touching the machine.
  assert.throws(() => legacy.loadState({ system: 'NES', version: 1 }), /Not a PlayStation save state/);
  assert.throws(() => legacy.loadState(null), /Not a PlayStation save state/);
});

test('round 41 PSX: INTC order, pending masks, next IRQ and the dbg-irq program log come from the core', () => {
  const adapter = new PsxAdapter({ system: PSX, rom: readProgram('dbg-irq.hex'), audio: false });
  adapter.runFrame(0);
  const gfx = adapter.getGraphicsSnapshot();
  const intc = gfx.interrupts;
  assert.deepEqual(intc.priorityOrder, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(intc.programLog, { order: [0, 1, 4, 5, 6], pendingMasks: [0x73, 0x72, 0x70, 0x60, 0x40] });
  assert.equal(intc.iMask, 0x73);
  assert.equal(intc.iStat, 0);
  assert.deepEqual(intc.pendingMasked, []);
  assert.deepEqual(intc.pendingUnmasked, []);
  assert.equal(intc.nextSource, null);
  assert.equal(intc.nextSourceName, null);
  assert.equal(adapter.getDebugSnapshot().interrupts.programLog.order.length, 5);

  // Live pending sources: DMA (bit 3, masked) and TIMER2 (bit 6, enabled);
  // the next serviceable IRQ is TIMER2 in core priority order.
  adapter.intc.raiseIrq(3);
  adapter.intc.raiseIrq(6);
  const live = adapter.getGraphicsSnapshot().interrupts;
  assert.deepEqual(live.pendingMasked, [6]);
  assert.deepEqual(live.pendingUnmasked, [3, 6]);
  assert.equal(live.nextSource, 6);
  assert.equal(live.nextSourceName, 'TIMER2');
  assert.equal(live.programLog.order.length, 5, 'the program log survives live INTC changes');

  const plain = makeAdapter('alu.hex');
  assert.equal(plain.getGraphicsSnapshot().interrupts.programLog, null);
});

test('round 41 PSX: dbg-cpuot shows the CPU-written OT with source cpu next to dma6', () => {
  const adapter = new PsxAdapter({ system: PSX, rom: readProgram('dbg-cpuot.hex'), audio: false });
  adapter.runFrame(0);
  const snap = adapter.getDebugSnapshot();
  const core = snap.gpu3d.coreDebug;
  assert.equal(core.frameHash, '518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf');
  assert.deepEqual(core.orderingTable, { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' });
  assert.deepEqual(core.lastFrame.counters, { polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 500, dmaBlocks: 0 });
  assert.equal(snap.saveState.version, 5);

  const dma = new PsxAdapter({ system: PSX, rom: readProgram('dbg-ot.hex'), audio: false });
  dma.runFrame(0);
  assert.equal(dma.getDebugSnapshot().gpu3d.coreDebug.orderingTable.source, 'dma6');
  assert.equal(dma.getDebugSnapshot().gpu3d.coreDebug.frameHash, core.frameHash, 'same image as the DMA6 OT program');
});

test('round 41 PSX: rewind ring defaults to 300, steps back/forward and restores exact frames', () => {
  // Two-instruction loop (addiu t0,t0,1; j loop) is not a halt self-loop.
  const looping = encode('@80010000\n25080001\n08004000\n00000000\n');
  const adapter = new PsxAdapter({ system: PSX, rom: looping, audio: false });
  const initial = adapter.getGraphicsSnapshot().rewind;
  assert.equal(initial.enabled, true);
  assert.equal(initial.capacity, 300);
  assert.equal(initial.defaultFrames, 300);
  assert.equal(initial.maxFrames, 1800);
  assert.equal(initial.minFrames, 1);
  assert.equal(initial.fps, 60);
  assert.equal(initial.supportsSingleStep, true);
  assert.equal(initial.entries, 0, 'the core seeds the ring lazily on the first frame');
  assert.equal(initial.position, 0);
  assert.equal(initial.canRewind, false);
  assert.equal(initial.canForward, false);

  for (let i = 0; i < 3; i++) {
    assert.equal(adapter.runFrame(0).stopped, 'frame');
  }
  const filled = adapter.getRewindInfo();
  assert.equal(filled.entries, 4);
  assert.equal(filled.position, 4);
  assert.equal(filled.rewindable, 3);
  assert.equal(filled.canRewind, true);
  assert.equal(filled.canForward, false);
  assert.ok(filled.memoryBytes > 0);
  assert.equal(adapter.getRewindMemoryBytes(), filled.memoryBytes);
  assert.equal(adapter.getGraphicsSnapshot().rewind.memoryBytes, filled.memoryBytes);

  // Single-frame step back and forward through the stored ring (redo).
  assert.equal(adapter.rewindFrames(1), 1);
  assert.equal(adapter.getDebugSnapshot().frames, 2);
  assert.equal(adapter.getRewindInfo().position, 3);
  assert.equal(adapter.getRewindInfo().canForward, true);
  assert.equal(adapter.forwardFrames(1), 1);
  assert.equal(adapter.getDebugSnapshot().frames, 3);
  assert.equal(adapter.getRewindInfo().position, 4);
  assert.equal(adapter.getRewindInfo().canForward, false);

  // Several frames back/forward at once.
  assert.equal(adapter.rewindFrames(2), 2);
  assert.equal(adapter.getDebugSnapshot().frames, 1);
  assert.equal(adapter.forwardFrames(2), 2);
  assert.equal(adapter.getDebugSnapshot().frames, 3);

  // Length is adjustable live and clamped to 1..1800; shrinking keeps newest entries.
  assert.equal(adapter.setRewindOptions({ frames: 2 }), true);
  assert.equal(adapter.getRewindInfo().capacity, 2);
  assert.equal(adapter.getRewindInfo().entries, 3);
  assert.equal(adapter.setRewindOptions({ frames: 5000 }), true);
  assert.equal(adapter.getRewindInfo().capacity, 1800);
  assert.equal(adapter.setRewindOptions({ frames: 0 }), true);
  assert.equal(adapter.getRewindInfo().capacity, 1);
  assert.equal(PsxAdapter.coreInfo.capabilities.rewind, true);
});

// ---- Round 42: R48 CD-audio/DMA4 programs are rejected; snapshots carry live CD audio and DMA4 ----

const R48_GOLDENS = {
  'cd-xa.hex': '96810777f151c11ff7170ac6ea5176c10a100738a26d13a6ff18469ecc846ac2',
  'cd-cdda.hex': 'd1d3033330730a629dfba3e3893e7e183a9ee049dab15a7e874df0806ac64b44',
  'dma4.hex': '39477be2cc0c29cc366df9ed200d2752bcf0423653c3b0e5fce01450a4720ff4',
};

test('round 42/43 PSX: the three R48 CD-audio/DMA4 programs need the R48 image, run with it and match the core goldens', () => {
  const image = readFileSync(new URL('../../tests/psx/images/polycore-r48-cd.img', import.meta.url));
  assert.equal(image.length, 24 * 2352, 'core-owned R48 test image: 24 raw 2352-byte sectors');
  const expected = {
    'cd-xa.hex': { usesCdrom: true, usesDma4: true, frames: 2 },
    'cd-cdda.hex': { usesCdrom: true, usesDma4: true, frames: 3 },
    'dma4.hex': { usesCdrom: false, usesDma4: true, frames: 1 },
  };
  for (const [file, flags] of Object.entries(expected)) {
    const bytes = readProg(file);
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true, `${file} is valid PolyCore hex`);
    assert.equal(parsed.usesCdrom, flags.usesCdrom, `${file} usesCdrom`);
    assert.equal(parsed.usesDma4, flags.usesDma4, `${file} usesDma4`);
    let missing = null;
    try { new PsxAdapter({ system: PSX, rom: bytes, audio: false }); } catch (error) { missing = error; }
    assert.ok(missing, `${file} needs an image`);
    for (const pattern of [/needs a CD-ROM image/, /polycore-r41-cd\.img/, /polycore-r48-cd\.img/, /polycore-r49-cd\.img/, /DMA channel 4/, /raw test images from tests\/psx\/images/]) {
      assert.match(missing.message, pattern, `${file} error names ${pattern}`);
    }
    assert.doesNotMatch(missing.message, /loads no CD images/);
    const info = inspectPsxRom(bytes);
    assert.equal(info.supported, true, `${file} is supported with an image`);
    assert.equal(info.code, undefined);
    assert.equal(info.needsImage, true);
    assert.equal(info.warning, null);
    const de = formatPsxRomInfo(info, 'de', file);
    const en = formatPsxRomInfo(info, 'en', file);
    assert.match(de, /unterstützt/);
    assert.match(de, /R48: tests\/psx\/images\/polycore-r48-cd\.img/);
    assert.match(de, /lädt das passende Image beim Start aus dem Picker/);
    assert.match(de, /\(polycore-r48-cd\.img\)/);
    assert.match(en, /supported/);
    assert.match(en, /R48: tests\/psx\/images\/polycore-r48-cd\.img/);
    assert.match(en, /loads the matching image at start from the picker/);
    assert.doesNotMatch(de, /nicht unterstützt|⚠/);
    assert.doesNotMatch(en, /not supported|⚠/);

    const adapter = new PsxAdapter({ system: PSX, rom: bytes, audio: false, image: { file: 'polycore-r48-cd.img', bytes: image } });
    let frames = 0;
    while (frames < 8 && !adapter.machine.isSelfJump()) { adapter.runFrame(); frames += 1; }
    assert.equal(adapter.machine.isSelfJump(), true, `${file} reaches the halt loop`);
    assert.equal(frames, flags.frames, `${file} halts after ${flags.frames} frames`);
    assert.equal(logWord(adapter, 0x00), 1, `${file} self-test passes`);
    assert.equal(logWord(adapter, 0x04), 0x600d, `${file} log marker 600Dh`);
    assert.equal(sha256Frame(adapter), R48_GOLDENS[file], `${file} framebuffer matches the core golden`);
    const snap = adapter.getDebugSnapshot();
    assert.equal(snap.cdrom.imageLoaded, true);
    assert.equal(snap.cdImage.file, 'polycore-r48-cd.img');
    assert.equal(snap.cdImage.round, 48);
    assert.equal(snap.cdImage.sectorCount, 24);
    assert.deepEqual(snap.cdImage.tracks, [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 16 }]);
  }
  // Without an image the running core stays untouched; loadROM(image), setCdImage and clearCdImage work live.
  const ok = makeProgram('gpu-fill.hex');
  assert.equal(ok.cdrom.image, null);
  assert.throws(() => ok.loadROM(readProg('cd-xa.hex')), /polycore-r48-cd\.img/);
  assert.throws(() => ok.loadROM(readProg('cd-cdda.hex')), /polycore-r48-cd\.img/);
  assert.throws(() => ok.loadROM(readProg('dma4.hex')), /DMA channel 4/);
  assert.equal(ok.cdrom.image, null);
  ok.loadROM(readProg('cd-xa.hex'), { image: { file: 'polycore-r48-cd.img', bytes: image } });
  assert.equal(ok.cdImageInfo().loaded, true);
  assert.equal(ok.cdImageInfo().file, 'polycore-r48-cd.img');
  assert.equal(ok.cdImageInfo().round, 48);
  let frames = 0;
  while (frames < 8 && !ok.machine.isSelfJump()) { ok.runFrame(); frames += 1; }
  assert.equal(ok.machine.isSelfJump(), true);
  assert.equal(sha256Frame(ok), R48_GOLDENS['cd-xa.hex']);
  assert.equal(ok.clearCdImage(), null);
  assert.equal(ok.cdrom.image, null);
  assert.equal(ok.cdImageInfo().loaded, false);
  const r49Image = readFileSync(new URL('../../tests/psx/images/polycore-r49-cd.img', import.meta.url));
  const setInfo = ok.setCdImage({ file: 'polycore-r49-cd.img', bytes: r49Image });
  assert.equal(setInfo.loaded, true);
  assert.equal(setInfo.file, 'polycore-r49-cd.img');
  assert.equal(setInfo.round, 49);
  assert.equal(setInfo.sectorCount, 24);
  assert.throws(() => normalizePsxCdImage({ file: 'bad.img', bytes: new Uint8Array(2351) }), /not a multiple of 2352/);
  assert.throws(() => normalizePsxCdImage({ file: 'bad.img', bytes: 'nope' }), /raw 2352-byte sectors/);
  // Every other program in tests/psx/programs keeps loading (no false positives).
  const flagged = readdirSync(new URL('../../tests/psx/programs/', import.meta.url))
    .filter((name) => name.endsWith('.hex'))
    .filter((name) => {
      const parsed = parsePsxTestProgram(readProg(name));
      assert.equal(parsed.ok, true, `${name} parses`);
      return parsed.usesCdrom || parsed.usesDma4;
    })
    .sort();
  assert.deepEqual(flagged, ['cd-cdda.hex', 'cd-shell-door.hex', 'cd-xa.hex', 'cdrom-commands.hex', 'cdrom-error-paths.hex', 'cdrom-read-form2-whole.hex', 'cdrom-read-mode1.hex', 'dma3.hex', 'dma4-timing.hex', 'dma4.hex', 'edcecc-error.hex', 'ring-overflow.hex', 'subchannel-q.hex'].sort());
});

test('round 42 PSX: live snapshots of the three R48 programs expose CD audio, CD volume, Mute/Demute and DMA4 (manual run with the core image, not a frontend load)', () => {
  const runR48 = (file) => {
    const adapter = makeProgram('gpu-fill.hex');
    const bin = parseHex(readFileSync(new URL(`../../tests/psx/programs/${file}`, import.meta.url), 'utf8'));
    adapter.cdrom.loadImage(readFileSync(ROUND48_IMAGE_PATH), { tracks: ROUND48_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2' });
    adapter.bus.loadWords(bin.origin, bin.words);
    adapter.cpu.pc = bin.origin;
    let steps = 0;
    while (steps < 2500000 && !adapter.machine.isSelfJump()) { adapter.machine.step(); steps++; }
    assert.ok(adapter.machine.isSelfJump(), `${file} reaches halt loop (steps=${steps})`);
    return adapter.getGraphicsSnapshot();
  };

  const xa = runR48('cd-xa.hex');
  assert.equal(xa.cdrom.audioActive, true);
  assert.equal(xa.cdrom.audioKind, 'xa');
  assert.equal(xa.cdrom.audioQueueCapacityFrames, 9408);
  assert.ok(xa.cdrom.audioQueueFrames > 0 && xa.cdrom.audioQueueFrames <= 9408, 'audio queue length in frames');
  assert.ok(xa.cdrom.audioFramesProduced > 0, 'audio frames produced');
  assert.equal(xa.cdrom.xaFile, 1);
  assert.equal(xa.cdrom.xaChannel, 2, 'last decoded XA stream after the channel switch');
  assert.equal(xa.cdrom.xaCoding.mono, true);
  assert.equal(xa.cdrom.xaCoding.stereo, false);
  assert.equal(xa.cdrom.xaCoding.sampleRate, 37800);
  assert.equal(xa.cdrom.xaCoding.bitDepth, 4);
  assert.equal(xa.cdrom.xaCoding.emphasis, false);
  assert.equal(xa.cdrom.counters.xaAdpcmSectors, 6);
  assert.equal(xa.cdrom.counters.xaChannelSwitches, 1);
  assert.equal(xa.cdrom.counters.audioFramesDropped, 0);
  assert.deepEqual(xa.cdrom.atv, [0x80, 0, 0x80, 0]);
  assert.deepEqual(xa.spu.cdAudioVolumes, [0x80, 0x80]);
  assert.equal(xa.spu.cdAudioEnable, true);
  assert.equal(xa.spu.externalAudioEnable, false);
  assert.equal(xa.spu.cdAudioReverb, false);
  assert.equal(xa.spu.cdAudioFramesSupplied, xa.cdrom.audioFramesConsumed);
  assert.equal(xa.spu.cdAudioFramesMixed > 0, true);
  assert.equal(xa.dma.counters.spuWords, 256);
  assert.equal(xa.dma.counters.spuTransfers, 4);
  assert.equal(xa.dma.waitingForSpu, false);

  const cdda = runR48('cd-cdda.hex');
  assert.equal(cdda.cdrom.audioActive, true);
  assert.equal(cdda.cdrom.audioKind, 'cdda');
  assert.equal(cdda.cdrom.cddaPlayback, true);
  assert.equal(cdda.cdrom.cddaSectorFrames, 588);
  assert.equal(cdda.cdrom.counters.cddaStarts, 1);
  assert.equal(cdda.cdrom.counters.cddaSectorsDecoded, 3);
  assert.equal(cdda.cdrom.counters.muteCommands, 1);
  assert.equal(cdda.cdrom.counters.demuteCommands, 1);
  assert.equal(cdda.cdrom.audioMuted, false, 'Demute at the end of the program');
  assert.equal(cdda.cdrom.xaCoding, null, 'no XA stream in the CD-DA program');
  assert.deepEqual(cdda.spu.cdAudioVolumes, [0x80, 0x80]);
  assert.equal(cdda.spu.cdAudioFramesMixed > 0, true);
  assert.equal(cdda.dma.counters.spuWords, 384);
  assert.equal(cdda.dma.counters.spuTransfers, 6);

  const dma4 = runR48('dma4.hex');
  assert.equal(dma4.cdrom.audioActive, false);
  assert.equal(dma4.cdrom.audioKind, null);
  assert.equal(dma4.cdrom.audioQueueFrames, 0);
  assert.equal(dma4.cdrom.xaFile, null);
  assert.equal(dma4.cdrom.xaChannel, null);
  assert.equal(dma4.cdrom.xaCoding, null);
  assert.equal(dma4.cdrom.cddaPlayback, false);
  assert.equal(dma4.spu.cdAudioVolumes[0], 0x0000);
  assert.equal(dma4.spu.cdAudioFramesMixed, 0);
  assert.equal(dma4.dma.counters.spuWords, 40);
  assert.equal(dma4.dma.counters.spuBlocks, 6);
  assert.equal(dma4.dma.counters.spuTransfers, 4);
  assert.equal(dma4.dma.waitingForSpu, false);
  assert.equal(dma4.dma.channels[4].name, 'SPU');
  assert.equal(dma4.dma.channels[4].start, false);
  assert.equal((dma4.dma.dicr & (1 << 20)) !== 0, true, 'DICR channel 4 mask set');
  assert.equal((dma4.dma.dicr & (1 << 23)) !== 0, true, 'DICR master enable set');
  assert.equal(dma4.dma.channels[4].dicrMask, true);
  assert.equal(dma4.dma.irq3Pulses >= 1, true, 'DMA IRQ pulses counted');
  const intc = dma4.interrupts.sources.find((entry) => entry.bit === 3);
  assert.ok(intc, 'INTC snapshot lists source 3 (DMA)');
  assert.equal(intc.status, ((dma4.interrupts.iStat >>> 3) & 1) !== 0);
});

// ---- Round 43: R49 CD data path programs, image catalog and save-state block version 1 ----

const R49_GOLDENS = {
  'edcecc-error.hex': '88e695d32a3092d31fdf998b1e360069484b8ba2a69cf0775b7f215b0f0dc9d9',
  'subchannel-q.hex': 'c4e54ccfc092fb00bc898829a3428476bd64f4beebb9c7f071b79785a0d08072',
  'ring-overflow.hex': 'ee3857d61ad7db88aa7480a0551662c9fb75783ba529fb8a9be66b9f7d83ffe9',
  'dma3.hex': 'f5e36c7a2c40fe803e2e55355f4fb345d305c8a73a61b81e92192f56c64b44e5',
  'dma4-timing.hex': '58bd9ed3bca6daaf011837a6695fd2858cf24677381bafbd7478c38f012856f2',
};

const SAVE_STATE_BLOCK_VERSIONS = {
  cpu: null, tlb: 1, cache: 1, gte: 1, spu: 1, gpu: 1, dma: 1,
  ot: 1, memory: 1, debug: 1, timers: 1, intc: 1, pads: 1, sio: 1, cdrom: 1,
};

test('round 43 PSX: five R49 CD data path programs run through the adapter with the R49 image and match the core goldens', () => {
  assert.equal(PSX_CD_IMAGE_CATALOG.length, 3, 'three core-owned test images (R41, R48, R49)');
  assert.deepEqual(PSX_CD_IMAGE_CATALOG.map((entry) => [entry.file, entry.round, entry.sectors, entry.tracks]), [
    ['polycore-r41-cd.img', 41, 90, [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 75 }]],
    ['polycore-r48-cd.img', 48, 24, [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 16 }]],
    ['polycore-r49-cd.img', 49, 24, [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 16 }]],
  ]);
  const autoImages = {
    'cdrom-commands.hex': 'polycore-r41-cd.img',
    'cdrom-read-mode1.hex': 'polycore-r41-cd.img',
    'cdrom-read-form2-whole.hex': 'polycore-r41-cd.img',
    'cdrom-error-paths.hex': 'polycore-r41-cd.img',
    'cd-xa.hex': 'polycore-r48-cd.img',
    'cd-cdda.hex': 'polycore-r48-cd.img',
    'dma4.hex': 'polycore-r48-cd.img',
    'edcecc-error.hex': 'polycore-r49-cd.img',
    'subchannel-q.hex': 'polycore-r49-cd.img',
    'ring-overflow.hex': 'polycore-r49-cd.img',
    'dma3.hex': 'polycore-r49-cd.img',
    'dma4-timing.hex': 'polycore-r49-cd.img',
    'cd-shell-door.hex': 'polycore-r49-cd.img',
  };
  for (const [file, imageFile] of Object.entries(autoImages)) {
    const meta = psxCdImageForProgram(file);
    assert.ok(meta, `${file} has a catalog image`);
    assert.equal(meta.file, imageFile, `${file} maps to ${imageFile}`);
    assert.equal(psxCdImageInfo(meta.file), meta);
  }
  assert.equal(psxCdImageForProgram('alu.hex'), null);
  assert.equal(psxCdImageForProgram('gpu-fill.hex'), null);
  for (const entry of PSX_CD_IMAGE_CATALOG) {
    const bytes = readFileSync(new URL(`../../tests/psx/images/${entry.file}`, import.meta.url));
    assert.equal(bytes.length, entry.sectors * 2352, `${entry.file} file size matches the catalog`);
    assert.equal(bytes.length, entry.byteLength, `${entry.file} byteLength matches the catalog`);
    assert.equal(entry.programs.length, entry.round === 41 ? 4 : entry.round === 48 ? 3 : 6);
  }

  const imageBytesCache = {};
  for (const [file, golden] of Object.entries(R49_GOLDENS)) {
    const bytes = readProg(file);
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true, `${file} is valid PolyCore hex`);
    assert.equal(parsed.usesCdrom || parsed.usesDma4, true, `${file} touches the CD-ROM path`);
    let missing = null;
    try { new PsxAdapter({ system: PSX, rom: bytes, audio: false }); } catch (error) { missing = error; }
    assert.ok(missing, `${file} needs an image`);
    assert.match(missing.message, /needs a CD-ROM image/);
    assert.match(missing.message, /polycore-r49-cd\.img/);
    assert.doesNotMatch(missing.message, /loads no CD images/);
    const info = inspectPsxRom(bytes);
    assert.equal(info.supported, true);
    assert.equal(info.needsImage, true);
    assert.equal(info.warning, null);
    assert.match(formatPsxRomInfo(info, 'de'), /R49: tests\/psx\/images\/polycore-r49-cd\.img/);
    assert.match(formatPsxRomInfo(info, 'en'), /loads the matching image at start from the picker/);

    const meta = psxCdImageForProgram(file);
    const imgBytes = imageBytesCache[meta.file] ??= readFileSync(new URL(`../../tests/psx/images/${meta.file}`, import.meta.url));
    const adapter = new PsxAdapter({ system: PSX, rom: bytes, audio: false, image: { file: meta.file, bytes: imgBytes } });
    let frames = 0;
    while (frames < 8 && !adapter.machine.isSelfJump()) { adapter.runFrame(); frames += 1; }
    assert.equal(adapter.machine.isSelfJump(), true, `${file} reaches the halt loop`);
    assert.equal(frames, 1, `${file} halts in one frame`);
    assert.equal(logWord(adapter, 0x00), 1, `${file} self-test passes`);
    assert.equal(logWord(adapter, 0x04), 0x600d, `${file} log marker 600Dh`);
    assert.equal(sha256Frame(adapter), golden, `${file} framebuffer matches the core golden`);

    const snap = adapter.getDebugSnapshot();
    const gfx = adapter.getGraphicsSnapshot();
    assert.deepEqual(snap.cdImage, {
      loaded: true, file: 'polycore-r49-cd.img', name: 'polycore-r49-cd.img', round: 49,
      sectorCount: 24, byteLength: 56448, region: 'SCEE', discType: 'mode2',
      tracks: [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 16 }],
    });
    assert.equal(snap.cdrom.imageLoaded, true);
    for (const state of [snap.saveState, gfx.saveState]) {
      assert.equal(state.version, 5);
      assert.equal(state.blocks.length, 15);
      assert.equal(state.blockVersion, 1);
      assert.deepEqual(state.blockVersions, SAVE_STATE_BLOCK_VERSIONS);
      assert.equal(state.blockVersions.cpu, null, 'the CPU block has no version field');
      assert.deepEqual(Object.keys(state.blockVersions), state.blocks);
    }
    assert.equal(snap.cdrom.ring.capacity, 8, `${file} snapshot reports the 8-sector ring`);

    if (file === 'edcecc-error.hex') {
      // LBA0 valid, LBA5 has one flipped payload byte: EDC and ECC fail, the sector stays readable.
      assert.deepEqual(snap.cdrom.lastSectorCheck, { lba: 5, edcOk: false, eccOk: false, dataError: true, subchannelCrcOk: true });
      assert.equal(snap.cdrom.counters.edcErrors, 1);
      assert.equal(snap.cdrom.counters.eccErrors, 1);
      assert.equal(snap.cdrom.counters.sectorDataErrors, 1);
      assert.equal(snap.cdrom.counters.subchannelQCrcErrors, 0);
      assert.deepEqual(snap.cdrom.subchannelQ, {
        lba: 5, track: 1, index: 1, controlAdr: 0x41,
        bytes: [0x41, 0x01, 0x01, 0x00, 0x00, 0x05, 0x00, 0x02, 0x05, 0x3e, 0x35, 0x00],
        crcOk: true, relativeBcd: [0, 0, 5], absoluteBcd: [0, 2, 5],
        locP: [1, 1, 0, 0, 5, 0, 2, 5],
      });
      assert.equal(snap.cdrom.ring.length, 0);
      assert.equal(snap.cdrom.ring.pendingLba, 5);
      assert.equal(snap.cdrom.ring.sectorsBuffered, 2);
    }
    if (file === 'subchannel-q.hex') {
      assert.deepEqual(snap.cdrom.subchannelQ, {
        lba: 6, track: 1, index: 1, controlAdr: 0x41,
        bytes: [0x41, 0x01, 0x01, 0x00, 0x00, 0x06, 0x00, 0x02, 0x06, 0x95, 0x8a, 0x00],
        crcOk: true, relativeBcd: [0, 0, 6], absoluteBcd: [0, 2, 6],
        locP: [1, 1, 0, 0, 6, 0, 2, 6],
      });
      assert.deepEqual(snap.cdrom.lastSectorCheck, { lba: 6, edcOk: true, eccOk: true, dataError: false, subchannelCrcOk: true });
      assert.equal(snap.cdrom.counters.edcErrors, 0);
      assert.equal(snap.cdrom.counters.subchannelQCrcErrors, 0);
      assert.equal(snap.cdrom.ring.pendingLba, 6);
      assert.equal(snap.cdrom.ring.sectorsBuffered, 1);
    }
    if (file === 'ring-overflow.hex') {
      assert.equal(snap.cdrom.ring.length, 7);
      assert.equal(snap.cdrom.ring.free, 1);
      assert.deepEqual(snap.cdrom.ring.lbas, [8, 9, 10, 11, 12, 13, 14]);
      assert.equal(snap.cdrom.ring.overruns, 5);
      assert.equal(snap.cdrom.ring.sectorsSkipped, 5);
      assert.equal(snap.cdrom.ring.sectorsBuffered, 15);
      assert.equal(snap.cdrom.ring.overrun, true);
      assert.equal(snap.cdrom.ring.pendingLba, 7);
      assert.equal(snap.cdrom.ring.nextReadLba, 15);
      assert.equal(snap.cdrom.counters.ringOverruns, 5);
      assert.equal(snap.cdrom.counters.ringSectorsSkipped, 5);
      assert.equal(snap.cdrom.counters.ringSectorsBuffered, 15);
      assert.equal(snap.cdrom.subchannelQ.lba, 7);
      assert.equal(snap.cdrom.subchannelQ.track, 1);
      assert.equal(snap.cdrom.subchannelQ.index, 1);
      assert.equal(snap.cdrom.subchannelQ.crcOk, true);
      assert.deepEqual(snap.cdrom.lastSectorCheck, { lba: 7, edcOk: true, eccOk: true, dataError: false, subchannelCrcOk: true });
    }
    if (file === 'dma3.hex') {
      assert.equal(snap.cdrom.dataRequest.dataActive, true);
      assert.equal(snap.cdrom.dataRequest.pos, 2048);
      assert.equal(snap.cdrom.dataRequest.size, 2048);
      assert.equal(snap.cdrom.dataRequest.remainingBytes, 0);
      assert.equal(snap.cdrom.dataRequest.lba, 0);
      assert.equal(snap.cdrom.dataRequest.bfrdReloads, 1);
      assert.equal(snap.cdrom.dataRequest.bfrdMidSectorWrites, 0);
      assert.equal(snap.cdrom.dataRequest.drqsts, false);
      assert.equal(snap.cdrom.counters.bfrdReloads, 1);
      assert.deepEqual({ length: snap.cdrom.ring.length, free: snap.cdrom.ring.free, lbas: snap.cdrom.ring.lbas, pending: snap.cdrom.ring.pendingLba, next: snap.cdrom.ring.nextReadLba, buffered: snap.cdrom.ring.sectorsBuffered }, {
        length: 5, free: 3, lbas: [2, 3, 4, 5, 6], pending: 1, next: 7, buffered: 7,
      });
      assert.equal(snap.dma.waitingForCdrom, false);
      assert.equal(snap.dma.cdromResume, null);
      assert.equal(snap.dma.channels[3].name, 'CDROM');
      assert.equal(snap.dma.channels[3].madr, 0x30800);
      assert.equal(snap.dma.channels[3].bcr, 256);
      assert.equal(snap.dma.channels[3].chcr, 512);
      assert.equal(snap.dma.channels[3].syncName, 'block');
      assert.equal(snap.dma.channels[3].direction, 'to-ram');
      assert.equal(snap.dma.channels[3].start, false);
      assert.equal(snap.dma.channels[3].remainingWords, 0);
      assert.equal(snap.dma.channels[3].dpcrEnabled, true);
      assert.equal(snap.dma.channels[3].dicrMask, true);
      assert.equal(snap.dma.channels[3].dicrFlag, true);
      assert.equal(snap.dma.counters.cdromWords, 512);
      assert.equal(snap.dma.counters.cdromBlocks, 2);
      assert.equal(snap.dma.counters.cdromTransfers, 1);
      assert.equal(snap.dma.counters.spuWords, 0);
    }
    if (file === 'dma4-timing.hex') {
      assert.equal(snap.cdrom.ring.length, 0);
      assert.deepEqual(snap.cdrom.ring.lbas, []);
      assert.equal(snap.cdrom.subchannelQ, null);
      assert.equal(snap.cdrom.lastSectorCheck, null);
      assert.equal(snap.dma.waitingForSpu, false);
      assert.equal(snap.dma.waitingForCdrom, false);
      assert.equal(snap.dma.channels[4].name, 'SPU');
      assert.equal(snap.dma.channels[4].madr, 0x21300);
      assert.equal(snap.dma.channels[4].start, false);
      assert.equal(snap.dma.channels[4].dpcrEnabled, true);
      assert.equal(snap.dma.counters.spuWords, 16);
      assert.equal(snap.dma.counters.spuBlocks, 3);
      assert.equal(snap.dma.counters.spuTransfers, 2);
      assert.equal(snap.dma.counters.spuCycles, 102);
      assert.equal(snap.dma.counters.spuBusConflicts, 3);
      assert.equal(snap.dma.counters.cdromWords, 0);
    }
  }
});

// ---- Round 44: R50 MDEC, CD shell/door and memory card programs ----

const R50_GOLDENS = {
  'mdec-decode.hex': 'bc1e41fcf4e39893d166dfc3a4da0be43a86a292dd10cdd769a3fcd227c57725',
  'cd-shell-door.hex': 'c4e54ccfc092fb00bc898829a3428476bd64f4beebb9c7f071b79785a0d08072',
  'memcard-roundtrip.hex': 'ee3857d61ad7db88aa7480a0551662c9fb75783ba529fb8a9be66b9f7d83ffe9',
};

test('round 44 PSX: the three R50 programs need an image only where the CD path is used, run through the adapter and match the core goldens', () => {
  const r49Image = readFileSync(new URL('../../tests/psx/images/polycore-r49-cd.img', import.meta.url));
  const expected = {
    'mdec-decode.hex': { usesCdrom: false, usesDma4: false, needsImage: false, image: null },
    'cd-shell-door.hex': { usesCdrom: true, usesDma4: false, needsImage: true, image: 'polycore-r49-cd.img' },
    'memcard-roundtrip.hex': { usesCdrom: false, usesDma4: false, needsImage: false, image: null },
  };
  for (const [file, flags] of Object.entries(expected)) {
    const bytes = readProg(file);
    const parsed = parsePsxTestProgram(bytes);
    assert.equal(parsed.ok, true, `${file} is valid PolyCore hex`);
    assert.equal(parsed.usesCdrom, flags.usesCdrom, `${file} usesCdrom`);
    assert.equal(parsed.usesDma4, flags.usesDma4, `${file} usesDma4`);
    const info = inspectPsxRom(bytes);
    assert.equal(info.supported, true, `${file} is supported`);
    assert.equal(info.needsImage, flags.needsImage, `${file} needsImage`);
    assert.equal(info.warning, null);
    if (flags.image) {
      assert.deepEqual(psxCdImageForProgram(file), psxCdImageInfo(flags.image));
      let missing = null;
      try { new PsxAdapter({ system: PSX, rom: bytes, audio: false }); } catch (error) { missing = error; }
      assert.ok(missing, `${file} needs an image`);
      assert.match(missing.message, /needs a CD-ROM image/);
      assert.match(missing.message, /polycore-r49-cd\.img/);
      assert.doesNotMatch(missing.message, /loads no CD images/);
      assert.match(formatPsxRomInfo(info, 'de', file), /R49: tests\/psx\/images\/polycore-r49-cd\.img/);
      assert.match(formatPsxRomInfo(info, 'de', file), /lädt das passende Image beim Start aus dem Picker/);
      assert.match(formatPsxRomInfo(info, 'en', file), /R49: tests\/psx\/images\/polycore-r49-cd\.img/);
      assert.match(formatPsxRomInfo(info, 'en', file), /loads the matching image at start from the picker/);
      assert.doesNotMatch(formatPsxRomInfo(info, 'de') + formatPsxRomInfo(info, 'en'), /nicht unterstützt|not supported|⚠/);
    } else {
      assert.equal(psxCdImageForProgram(file), null, `${file} has no catalog image`);
    }
    const adapter = new PsxAdapter({
      system: PSX, rom: bytes, audio: false,
      ...(flags.image ? { image: { file: flags.image, bytes: r49Image } } : {}),
    });
    let frames = 0;
    while (frames < 8 && !adapter.machine.isSelfJump()) { adapter.runFrame(); frames += 1; }
    assert.equal(adapter.machine.isSelfJump(), true, `${file} reaches the halt loop`);
    assert.equal(frames, 1, `${file} halts in one frame`);
    assert.equal(logWord(adapter, 0x00), 1, `${file} self-test passes`);
    assert.equal(logWord(adapter, 0x04), 0x600d, `${file} log marker 600Dh`);
    assert.equal(sha256Frame(adapter), R50_GOLDENS[file], `${file} framebuffer matches the core golden`);
    const snap = adapter.getDebugSnapshot();
    assert.equal(snap.saveState.version, 5);
    assert.equal(snap.saveState.blocks.length, 15);
    assert.equal(snap.saveState.blockVersion, 1);
    if (flags.image) {
      assert.equal(snap.cdrom.imageLoaded, true);
      assert.equal(snap.cdImage.loaded, true);
      assert.equal(snap.cdImage.file, 'polycore-r49-cd.img');
      assert.equal(snap.cdImage.round, 49);
      assert.equal(adapter.cdImageInfo().loaded, true);
      assert.equal(adapter.cdImageInfo().file, 'polycore-r49-cd.img');
    } else {
      assert.equal(snap.cdrom.imageLoaded, false);
      assert.equal(snap.cdImage.loaded, false);
    }
  }

  // Live loadROM with and without the matching image keeps the Run-state rule.
  const ok = makeProgram('gpu-fill.hex');
  const beforeHash = ok.program.romHash;
  assert.equal(ok.program.usesCdrom, false);
  assert.throws(() => ok.loadROM(readProg('cd-shell-door.hex')), /polycore-r49-cd\.img/);
  assert.equal(ok.program.romHash, beforeHash, 'a rejected loadROM keeps the running program');
  assert.equal(ok.cdImageInfo().loaded, false);
  ok.loadROM(readProg('cd-shell-door.hex'), { image: { file: 'polycore-r49-cd.img', bytes: r49Image } });
  assert.equal(ok.cdImageInfo().file, 'polycore-r49-cd.img');
  assert.equal(ok.program.usesCdrom, true);
  assert.notEqual(ok.program.romHash, beforeHash);
});

test('round 44 PSX: mdec-decode.hex exposes live MDEC status bits, the corrupt-stream flag and the 24x16 VRAM golden picture', () => {
  const adapter = makeProgram('mdec-decode.hex');
  adapter.runFrame();
  assert.equal(adapter.machine.isSelfJump(), true);
  const snap = adapter.getDebugSnapshot();
  const gfx = adapter.getGraphicsSnapshot();
  const mdec = snap.mdec;
  assert.deepEqual(gfx.mdec, mdec, 'debug and graphics snapshots carry the same live MDEC block');
  assert.equal(mdec.present, true);
  assert.equal(mdec.status, 0x0a44ffff, 'status register bits: DREQ1, 8bpp, error bit 22, block 4, remaining FFFFh');
  assert.equal(mdec.busy, false);
  assert.equal(mdec.coreBusy, false);
  assert.equal(mdec.dreqIn, false);
  assert.equal(mdec.dreqOut, true);
  assert.equal(mdec.inFull, false);
  assert.equal(mdec.outEmpty, false);
  assert.equal(mdec.depthBits, 1);
  assert.equal(mdec.depth, '8bpp');
  assert.equal(mdec.errorFlag, true, 'error flag set by the truncated stream');
  assert.equal(mdec.coreErrorFlag, true);
  assert.equal(mdec.lastError, 'MDEC stream truncated: missing block data');
  assert.equal(mdec.currentBlock, 4);
  assert.equal(mdec.remainingWords, 0xffff);
  assert.equal(mdec.outputWords, 16);
  assert.equal(mdec.command, null);
  assert.deepEqual(mdec.vramRegion, { x: 0, y: 0, width: 24, height: 16, halfwords: 384 });
  assert.equal(mdec.qtY.length, 64);
  assert.equal(mdec.qtUV.length, 64);
  assert.equal(mdec.scale.length, 64);
  assert.deepEqual(mdec.counters, {
    commands: 6, decodeCommands: 4, quantCommands: 1, scaleCommands: 1, nopCommands: 0,
    decodeErrors: 1, truncatedStreams: 1, runPast63Errors: 0, wordsIn: 82, wordsOut: 216,
    blocksDecoded: 9, macroblocksDecoded: 4, resets: 1,
  });
  assert.equal(mdec.decodeCommands, 4);
  assert.equal(mdec.quantCommands, 1);
  assert.equal(mdec.scaleCommands, 1);
  assert.equal(mdec.resets, 1);
  assert.equal(mdec.decodeErrors, 1);
  assert.equal(mdec.truncatedStreams, 1);
  assert.equal(mdec.wordsIn, 82);
  assert.equal(mdec.wordsOut, 216);
  assert.equal(mdec.blocksDecoded, 9);
  assert.equal(mdec.macroblocksDecoded, 4);
  // Golden hash over the 24x16 halfword VRAM excerpt (same rule as the core test).
  const region = mdec.vramRegion;
  const raw = [];
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      const halfword = gfx.gpu.vram[y * 1024 + x];
      raw.push(halfword & 0xff, (halfword >>> 8) & 0xff);
    }
  }
  assert.equal(createHash('sha256').update(Buffer.from(raw)).digest('hex'), 'e2da3273db58d049af08f51582359d948979b93f7aa3c60872d0116e84c54fbe', 'VRAM excerpt matches the core golden');
  assert.equal(adapter.cdImageInfo().loaded, false, 'MDEC program runs without a CD image');

  // A running core without MDEC traffic reports a neutral block, not an error.
  const idle = makeProgram('gpu-fill.hex').getDebugSnapshot();
  assert.equal(idle.mdec.present, true);
  assert.equal(idle.mdec.busy, false);
  assert.equal(idle.mdec.errorFlag, false);
  assert.equal(idle.mdec.lastError, null);
  assert.equal(idle.mdec.decodeCommands, 0);
  assert.deepEqual(idle.mdec.vramRegion, { x: 0, y: 0, width: 24, height: 16, halfwords: 384 });
});

test('round 44 PSX: cd-shell-door.hex exposes live CD shell/door, spin-up, seek distance and 1x/2x mode', () => {
  const image = readFileSync(new URL('../../tests/psx/images/polycore-r49-cd.img', import.meta.url));
  const adapter = new PsxAdapter({
    system: PSX, rom: readProg('cd-shell-door.hex'), audio: false,
    image: { file: 'polycore-r49-cd.img', bytes: image },
  });
  adapter.runFrame();
  assert.equal(adapter.machine.isSelfJump(), true);
  const snap = adapter.getDebugSnapshot();
  const gfx = adapter.getGraphicsSnapshot();
  const c = snap.cdrom;
  assert.deepEqual(gfx.cdrom, c, 'debug and graphics snapshots carry the same live CD block');
  assert.equal(c.imageLoaded, true);
  assert.equal(snap.cdImage.file, 'polycore-r49-cd.img');
  assert.equal(snap.cdImage.round, 49);
  assert.equal(c.shellOpen, false, 'shell closed after the program finishes');
  assert.equal(c.shellLatch, false);
  assert.equal(c.shellStatus, 4, 'hook bits: closed, no latch, motor on');
  assert.equal(c.status, 2, 'final Getstat status: motor on, shell closed');
  assert.equal(c.motorOn, true);
  assert.equal(c.spinUpPending, false);
  assert.equal(c.spinUpAt, null);
  assert.equal(c.spinUpRemaining, null);
  assert.equal(c.lastSeekDistance, 10);
  assert.equal(c.seekingActive, false);
  assert.equal(c.seeking, null);
  assert.equal(c.doubleSpeed, false);
  assert.equal(c.sectorPeriod, 600);
  assert.equal(c.shellOpens, 1);
  assert.equal(c.shellCloses, 1);
  assert.equal(c.seekCommands, 1);
  assert.equal(c.seekDistanceTotal, 10);
  assert.equal(c.pauseCommands, 1);
  assert.equal(c.standbyCommands, 1);
  assert.equal(c.doubleSpeedSwitches, 0);
  assert.deepEqual(c.modelTimings, {
    spinUpCycles: 1200, shellCloseCycles: 1200, seekDelayCycles: 300,
    seekDistanceCycles: 32, seekMaxDistanceCycles: 4800, sectorPeriodCycles: 600,
  });
});

test('round 44 PSX: memcard-roundtrip.hex exposes the memory card content, checksums, last command and missing port 2', () => {
  const adapter = makeProgram('memcard-roundtrip.hex');
  adapter.runFrame();
  assert.equal(adapter.machine.isSelfJump(), true);
  const snap = adapter.getDebugSnapshot();
  const gfx = adapter.getGraphicsSnapshot();
  const mc = snap.memoryCard;
  assert.deepEqual(gfx.memoryCard, mc, 'debug and graphics snapshots carry the same live memory-card block');
  assert.equal(mc.supported, true);
  assert.equal(mc.size, 131072);
  assert.equal(mc.sectorSize, 128);
  assert.equal(mc.sectorCount, 1024);
  assert.equal(mc.ports.length, 2);
  assert.equal(mc.port2, null, 'port 2 has no card');
  assert.equal(mc.port2Present, false);
  const p1 = mc.port1;
  assert.ok(p1, 'port 1 holds a card');
  assert.equal(p1.present, true);
  assert.equal(p1.port, 1);
  assert.equal(p1.size, 131072);
  assert.equal(p1.sectorSize, 128);
  assert.equal(p1.sectorCount, 1024);
  assert.equal(p1.flag, 0, 'first write clears FLAG bit 3');
  assert.equal(p1.newCard, false);
  assert.equal(p1.command, null, 'the core clears card.command at session end');
  assert.equal(p1.usedSectorCount, 1);
  assert.equal(p1.usedBytes, 128);
  assert.equal(p1.nonZeroBytes, 127);
  assert.equal(p1.freeBytes, 130944);
  assert.equal(p1.totalSectorBytes, 131072);
  assert.equal(p1.usedSectors.length, 1);
  const sector = p1.usedSectors[0];
  assert.equal(sector.index, 16);
  assert.equal(sector.hex, '0010');
  assert.equal(sector.nonZeroBytes, 127);
  assert.equal(sector.checksum, 0x90, 'XOR checksum of sector 0010h');
  assert.equal(sector.bytes.length, 128);
  assert.deepEqual(sector.bytes.slice(0, 4), [0x40, 0x43, 0x46, 0x49]);
  assert.equal(sector.bytes[64], 0);
  assert.equal(sector.bytes[127], 0xbd);
  assert.deepEqual(p1.counters, { bytes: 290, reads: 1, writes: 1, getIds: 2, checksumErrors: 0, badSectors: 0, invalidCommands: 0, sessions: 15 });
  assert.equal(mc.cardMissing, 2, 'two bytes without /ACK on the empty port 2');
  assert.equal(mc.cardResponses, 290, 'card answers on port 1');
  assert.equal(mc.sessionDevice, null);
  assert.deepEqual(mc.lastCommand, { port: 2, name: 'read', byte: 0x52 });
  assert.deepEqual(mc.lastExchange, { sent: 0x52, port: 1, response: 0xff, ack: false, addressed: false, device: 'card-missing' });
  assert.equal(mc.traffic.lastPort, 2);
  assert.equal(mc.traffic.ports.length, 2);
  assert.equal(mc.traffic.ports[0].port, 1);
  assert.equal(mc.traffic.ports[0].lastCommand, 'read');
  assert.equal(mc.traffic.ports[0].lastCommandByte, 0x52);
  assert.equal(mc.traffic.ports[0].exchanges, 290);
  assert.equal(mc.traffic.ports[1].port, 2);
  assert.equal(mc.traffic.ports[1].lastCommand, 'read');
  assert.equal(mc.traffic.ports[1].lastDevice, 'card-missing');
  assert.equal(mc.traffic.ports[1].exchanges, 2);
  assert.equal(adapter.cdImageInfo().loaded, false, 'memory-card program runs without a CD image');

  // A running core without card traffic shows the default card as empty.
  const idle = makeProgram('gpu-fill.hex').getDebugSnapshot().memoryCard;
  assert.equal(idle.port1.present, true);
  assert.equal(idle.port1.usedSectorCount, 0);
  assert.deepEqual(idle.port1.usedSectors, []);
  assert.equal(idle.lastCommand, null);
  assert.equal(idle.lastExchange, null);
  assert.equal(idle.cardMissing, 0);
  assert.equal(idle.cardResponses, 0);
});
