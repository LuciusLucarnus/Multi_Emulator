import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GbAdapter, toGbButtons } from '../src/gb-adapter.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';
import { base64ToBytes, bytesToBase64, fnv1a32, hashHex } from '../src/bytes.js';

const GB = findSystem('gb');
const romUrl = (name) => new URL(`../../tests/roms/gb/${name}`, import.meta.url);
const ROMS = {
  dmg: new Uint8Array(readFileSync(romUrl('dmg_basic.gb'))),
  cgb: new Uint8Array(readFileSync(romUrl('cgb_basic.gb'))),
  apu: new Uint8Array(readFileSync(romUrl('apu_test.gb'))),
  mbc1: new Uint8Array(readFileSync(romUrl('mbc1_test.gb'))),
  mbc3: new Uint8Array(readFileSync(romUrl('mbc3_test.gb'))),
  mbc5: new Uint8Array(readFileSync(romUrl('mbc5_test.gb'))),
};

function boot(name, opts = {}) {
  return new GbAdapter({ system: GB, rom: ROMS[name], audio: true, ...opts });
}

function pixel(core, x, y) {
  const fb = core.getFramebuffer();
  const o = (y * 160 + x) * 4;
  return [fb[o], fb[o + 1], fb[o + 2], fb[o + 3]];
}

const COLOR1 = [139, 172, 15, 255]; // 0xFF8BAC0F
const COLOR2 = [48, 98, 48, 255]; //   0xFF306230
const COLOR3 = [15, 56, 15, 255]; //   0xFF0F380F
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];

// ------------------------------------------------------------------ helpers

test('toGbButtons maps the frontend mask to the GB joypad bits', () => {
  assert.equal(toGbButtons(0), 0);
  assert.equal(toGbButtons(INPUT_BITS.RIGHT), 0x01);
  assert.equal(toGbButtons(INPUT_BITS.LEFT), 0x02);
  assert.equal(toGbButtons(INPUT_BITS.UP), 0x04);
  assert.equal(toGbButtons(INPUT_BITS.DOWN), 0x08);
  assert.equal(toGbButtons(INPUT_BITS.A), 0x10);
  assert.equal(toGbButtons(INPUT_BITS.B), 0x20);
  assert.equal(toGbButtons(INPUT_BITS.SELECT), 0x40);
  assert.equal(toGbButtons(INPUT_BITS.START), 0x80);
  assert.equal(toGbButtons(INPUT_BITS.RIGHT | INPUT_BITS.UP | INPUT_BITS.A), 0x15);
  assert.equal(toGbButtons(INPUT_BITS.SELECT | INPUT_BITS.START | INPUT_BITS.DOWN | INPUT_BITS.LEFT), 0xca);
  assert.equal(toGbButtons(INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R), 0);
  assert.equal(toGbButtons(0xffff), 0xff);
});

// ------------------------------------------------------------------ construction / descriptor

test('constructor validates inputs, exposes the descriptor and copies the ROM', () => {
  assert.equal(GbAdapter.coreInfo.id, 'gb');
  assert.equal(GbAdapter.coreInfo.mock, false);
  assert.equal(GbAdapter.coreInfo.name, 'Game Boy / Color');
  for (const key of ['debugger', 'saveStates', 'audio', 'breakpoints', 'disassembleAround', 'stepInstruction']) {
    assert.equal(GbAdapter.coreInfo.capabilities[key], true, key);
  }

  assert.throws(() => new GbAdapter({ system: GB }), /needs a ROM image/);
  assert.throws(() => new GbAdapter({ system: GB, rom: new Uint8Array(0) }), /ROM file is empty/);
  assert.throws(() => new GbAdapter({ system: GB, rom: new Uint8Array(8) }), /ROM is too small/);
  assert.throws(() => new GbAdapter({ rom: ROMS.dmg }), TypeError);

  const source = Uint8Array.from(ROMS.dmg);
  const core = new GbAdapter({ system: GB, rom: source, audio: true });
  assert.equal(core.coreInfo, GbAdapter.coreInfo);
  assert.deepEqual(core.getScreenSize(), { width: 160, height: 144 });
  assert.equal(core.getMemorySize(), 0x10000);
  assert.ok(Math.abs(core.fps - 59.7275) < 0.001, `fps ${core.fps}`);
  assert.equal(core.getAudioSampleRate(), 44100);
  assert.equal(core.isHalted(), false);
  assert.deepEqual(core.getBreakpoints(), []);

  // Mutating the caller's buffer after construction must not affect the core.
  source[0] = 0xee;
  source[0x100] = 0xee;
  assert.equal(core.getDebugSnapshot().romHash, hashHex(fnv1a32(ROMS.dmg)));
  assert.equal(core.readMemory(0x0100, 1)[0], 0x00);
});

test('boot state: DMG snapshot has SM83 registers, flags, pairs, mapper and ROM info', () => {
  const core = boot('dmg');
  const snap = core.getDebugSnapshot();
  assert.equal(snap.core, 'gb');
  assert.equal(snap.coreName, 'GB/GBC SM83');
  assert.equal(snap.arch, 'sm83');
  assert.equal(snap.system, 'gb');
  assert.deepEqual(snap.registers, {
    A: 0x01, F: 0xb0, B: 0x00, C: 0x13, D: 0x00, E: 0xd8, H: 0x01, L: 0x4d, PC: 0x0100, SP: 0xfffe,
  });
  assert.deepEqual(snap.flags, { z: true, n: false, h: true, c: true });
  assert.deepEqual(snap.pairs, { BC: 0x0013, DE: 0x00d8, HL: 0x014d });
  assert.equal(snap.frames, 0);
  assert.equal(snap.ticks, 0);
  assert.equal(snap.cyclesPerFrame, 70224);
  assert.equal(snap.instructions, 0);
  assert.equal(snap.halted, false);
  assert.equal(snap.haltReason, null);
  assert.equal(snap.inputMask, 0);
  assert.equal(snap.romSize, 32768);
  assert.equal(snap.romHash, hashHex(fnv1a32(ROMS.dmg)));
  assert.match(snap.romHash, /^[0-9A-F]{8}$/);
  assert.equal(snap.memorySize, 0x10000);
  assert.deepEqual(snap.mapper, { id: 'rom-only', name: 'ROM-only' });
  assert.equal(snap.ime, false);
  assert.equal(snap.eiPending, false);
  assert.equal(snap.locked, false);
  assert.equal(snap.haltBug, false);
  assert.equal(snap.cgb, false);
  assert.equal(snap.doubleSpeed, false);
  assert.equal(snap.ppu.lcdOn, true);
  assert.equal(snap.ppu.mode, 2);
  assert.equal(snap.ppu.line, 0);
  assert.equal(snap.ppu.dot, 0);
  assert.deepEqual(snap.header, {
    cgbFlag: 0,
    cartType: 0,
    battery: false,
    rtc: false,
    rumble: false,
    romBanks: 2,
    ramSize: 0,
  });
});

test('CGB boot state: A/F and pairs match the CGB post-boot values', () => {
  const core = boot('cgb');
  const snap = core.getDebugSnapshot();
  assert.equal(snap.cgb, true);
  assert.equal(snap.registers.A, 0x11);
  assert.equal(snap.registers.F, 0x80);
  assert.equal(snap.registers.PC, 0x0100);
  assert.equal(snap.registers.SP, 0xfffe);
  assert.deepEqual(snap.pairs, { BC: 0x0000, DE: 0xff56, HL: 0x000d });
  assert.deepEqual(snap.flags, { z: true, n: false, h: false, c: false });
  assert.equal(snap.header.cgbFlag, 0x80);
  assert.equal(snap.mapper.id, 'rom-only');
});

// ------------------------------------------------------------------ video

test('dmg_basic renders background, window and sprite pixels', () => {
  const core = boot('dmg');
  const result = core.runFrame(0);
  assert.equal(result.stopped, 'frame');
  assert.equal(result.breakpoint, null);
  assert.equal(result.frames, 1);
  assert.ok(result.cycles > 0, `cycles ${result.cycles}`);
  assert.ok(result.instructions > 1000, `instructions ${result.instructions}`);
  assert.equal(result.ticks, core.getDebugSnapshot().ticks);

  core.runFrame(0);
  core.runFrame(0);
  const fb = core.getFramebuffer();
  assert.equal(fb, core.getFramebuffer(), 'framebuffer array is reused');
  assert.ok(fb instanceof Uint8ClampedArray);
  assert.equal(fb.length, 160 * 144 * 4);
  for (let i = 3; i < fb.length; i += 4) assert.equal(fb[i], 255);

  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.deepEqual(pixel(core, 8, 0), COLOR1);
  assert.deepEqual(pixel(core, 159, 143), COLOR1);
  // Sprite at (16,16): 8x8 tile with transparent corners.
  assert.deepEqual(pixel(core, 16, 16), COLOR3);
  assert.deepEqual(pixel(core, 23, 23), COLOR3);
  assert.deepEqual(pixel(core, 16, 15), COLOR1);
  assert.deepEqual(pixel(core, 24, 16), COLOR1);
  assert.deepEqual(pixel(core, 16, 24), COLOR1);
});

test('cgb_basic renders CGB palette colours', () => {
  const core = boot('cgb');
  for (let i = 0; i < 3; i++) core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), RED);
  assert.deepEqual(pixel(core, 7, 7), RED);
  assert.deepEqual(pixel(core, 16, 0), RED);
  assert.deepEqual(pixel(core, 159, 143), RED);
  assert.deepEqual(pixel(core, 8, 0), GREEN);
  assert.deepEqual(pixel(core, 15, 0), GREEN);
});

// ------------------------------------------------------------------ graphics snapshot (peek)

test('getGraphicsSnapshot reads live DMG PPU state, VRAM, OAM and palettes without side effects', () => {
  const core = boot('dmg');
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const beforeSnap = core.getDebugSnapshot();
  const beforeState = core.saveState().state;
  const gfx = core.getGraphicsSnapshot();

  assert.equal(gfx.kind, 'gb');
  assert.equal(gfx.format, 'pgb1');
  assert.equal(gfx.cgb, false);
  assert.equal(gfx.system, 'gb');
  assert.equal(gfx.vram instanceof Uint8Array, true);
  assert.equal(gfx.vram.length, 0x4000);
  assert.equal(gfx.oam instanceof Uint8Array, true);
  assert.equal(gfx.oam.length, 0xa0);
  assert.equal(gfx.bgCram.length, 0x40);
  assert.equal(gfx.objCram.length, 0x40);
  assert.deepEqual(gfx.dmgColors, [[155, 188, 15], [139, 172, 15], [48, 98, 48], [15, 56, 15]]);

  // LCD registers come from the live PPU block: LCDC $93, BGP/OBP $E4, STAT reflects VBlank mode 1.
  assert.equal(gfx.registers.lcdc, 0x93);
  assert.equal(gfx.registers.stat, 0x81);
  assert.equal(gfx.registers.lcdOn, true);
  assert.equal(gfx.registers.bgp, 0xe4);
  assert.equal(gfx.registers.obp0, 0xe4);
  assert.equal(gfx.registers.obp1, 0xe4);
  assert.equal(gfx.registers.scx, 0);
  assert.equal(gfx.registers.scy, 0);
  assert.equal(gfx.registers.lyc, 0);
  assert.equal(gfx.registers.wx, 0);
  assert.equal(gfx.registers.wy, 0);
  assert.equal(gfx.registers.mode, beforeSnap.ppu.mode);
  assert.equal(gfx.registers.ly, beforeSnap.ppu.line);
  assert.equal(gfx.registers.dot, beforeSnap.ppu.dot);

  // VRAM/OAM match the live memory (bus reads are allowed in VBlank).
  assert.deepEqual([...gfx.vram.slice(0, 16)], [...core.readMemory(0x8000, 16)]);
  assert.deepEqual([...gfx.vram.slice(0x1800, 0x1820)], [...core.readMemory(0x9800, 0x20)]);
  assert.deepEqual([...gfx.oam], [...core.readMemory(0xfe00, 0xa0)]);
  // dmg_basic data: tile 0 = $FF/$00 rows, BG map cell 0 = tile 1, sprite 0 at (Y=32, X=24, tile 2).
  assert.equal(gfx.vram[0], 0xff);
  assert.equal(gfx.vram[1], 0x00);
  assert.equal(gfx.vram[0x1800], 1);
  assert.deepEqual([...gfx.oam.slice(0, 4)], [32, 24, 2, 0]);

  // Side-effect free: no frame/register/state change and a second call is identical.
  assert.deepEqual(core.getDebugSnapshot(), beforeSnap);
  assert.equal(core.saveState().state, beforeState);
  const again = core.getGraphicsSnapshot();
  assert.deepEqual([...again.vram], [...gfx.vram]);
  assert.deepEqual([...again.oam], [...gfx.oam]);
  assert.deepEqual(again.registers, gfx.registers);
  assert.equal(core.frames, 3);

  // Returned arrays/colours are copies: mutating them must not touch the core or later snapshots.
  const vramCopy = gfx.vram.slice();
  const oamCopy = gfx.oam.slice();
  gfx.vram.fill(0xaa);
  gfx.oam.fill(0x55);
  gfx.dmgColors[0][0] = 0;
  const fresh = core.getGraphicsSnapshot();
  assert.deepEqual([...fresh.vram], [...vramCopy]);
  assert.deepEqual([...fresh.oam], [...oamCopy]);
  assert.deepEqual(fresh.dmgColors[0], [155, 188, 15]);

  // Live updates: A pressed in the ROM inverts BGP to $1B on the next frame.
  core.runFrame(INPUT_BITS.A);
  const pressed = core.getGraphicsSnapshot();
  assert.equal(pressed.registers.bgp, 0x1b);
  assert.equal(pressed.registers.lcdc, 0x93);
});

test('getGraphicsSnapshot reads live CGB palette RAM and VRAM bank 1 attributes', () => {
  const core = boot('cgb');
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const beforeSnap = core.getDebugSnapshot();
  const beforeState = core.saveState().state;
  const gfx = core.getGraphicsSnapshot();

  assert.equal(gfx.kind, 'gb');
  assert.equal(gfx.cgb, true);
  assert.equal(gfx.system, 'gbc');
  assert.equal(gfx.registers.lcdc, 0x91); // LCD on, BG on, tiles $8000, BG map $9800
  assert.equal(gfx.registers.bgp, 0xfc);
  assert.equal(gfx.registers.bcps, 0x90); // auto-increment left the index at palette 2
  assert.equal(gfx.registers.mode, beforeSnap.ppu.mode);
  assert.equal(gfx.registers.ly, beforeSnap.ppu.line);

  // VRAM bank 1 attribute map: cell 1 (x=1, y=0) selects BG palette 1.
  assert.equal(gfx.vram[0x2000 + 0x1800], 0);
  assert.equal(gfx.vram[0x2000 + 0x1801], 1);
  // BG map in bank 0 is all tile 0; tile 0 at $8000 is pixel 1 in every row.
  assert.equal(gfx.vram[0x1800], 0);
  assert.equal(gfx.vram[0], 0xff);
  // BG palette 0: colour 0 black, colour 1 red ($001F); palette 1 colour 1 green ($03E0).
  assert.deepEqual([...gfx.bgCram.slice(0, 16)], [
    0x00, 0x00, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0xe0, 0x03, 0x00, 0x00, 0x00, 0x00,
  ]);
  assert.deepEqual([...gfx.objCram.slice(0, 16)], new Array(16).fill(0));
  assert.deepEqual([...gfx.oam], new Array(0xa0).fill(0));
  assert.deepEqual([...gfx.vram.slice(0x1800, 0x1820)], [...core.readMemory(0x9800, 0x20)]);
  assert.deepEqual([...gfx.oam], [...core.readMemory(0xfe00, 0xa0)]);

  // Side-effect free: registers, PPU position and save-state blob are unchanged.
  assert.deepEqual(core.getDebugSnapshot(), beforeSnap);
  assert.equal(core.saveState().state, beforeState);
  assert.deepEqual(core.getGraphicsSnapshot().bgCram, gfx.bgCram);
  // Returned palette RAM is a copy.
  gfx.bgCram.fill(0xff);
  assert.equal(core.getGraphicsSnapshot().bgCram[2], 0x1f);
});

// ------------------------------------------------------------------ input

test('input: A and B toggle the palette, X/Y/L/R are ignored', () => {
  const core = boot('dmg');
  core.runFrame(0);
  core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.deepEqual(pixel(core, 8, 0), COLOR1);

  const pressedA = core.runFrame(INPUT_BITS.A);
  assert.equal(pressedA.stopped, 'frame');
  assert.equal(core.getDebugSnapshot().inputMask, INPUT_BITS.A);
  assert.deepEqual(pixel(core, 0, 0), COLOR1);
  assert.deepEqual(pixel(core, 8, 0), COLOR2);

  // A combined with unmapped buttons behaves like A alone.
  core.runFrame(INPUT_BITS.A | INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R);
  assert.equal(core.getDebugSnapshot().inputMask, INPUT_BITS.A | INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R);
  assert.deepEqual(pixel(core, 0, 0), COLOR1);
  assert.deepEqual(pixel(core, 8, 0), COLOR2);

  core.runFrame(INPUT_BITS.B);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.deepEqual(pixel(core, 8, 0), COLOR1);

  core.runFrame(INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.deepEqual(pixel(core, 8, 0), COLOR1);

  core.runFrame(0);
  assert.equal(core.getDebugSnapshot().inputMask, 0);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
});

// ------------------------------------------------------------------ mappers / save RAM

test('MBC cartridges map ROM banks and expose battery save RAM', () => {
  const cases = [
    ['mbc1', 'mbc1', 'MBC1', 0x03, 4, 8192, [[0x0000, 0x5a]]],
    ['mbc3', 'mbc3', 'MBC3', 0x13, 8, 32768, [[0x2000, 0x11], [0x4000, 0x22]]],
    ['mbc5', 'mbc5', 'MBC5', 0x1b, 32, 32768, [[0x4000, 0x77], [0x6000, 0x88]]],
  ];
  for (const [name, mapperId, mapperName, cartType, romBanks, ramSize, expected] of cases) {
    const core = boot(name);
    for (let i = 0; i < 4; i++) core.runFrame(0);
    const snap = core.getDebugSnapshot();
    assert.deepEqual(snap.mapper, { id: mapperId, name: mapperName }, name);
    assert.equal(snap.header.cartType, cartType, name);
    assert.equal(snap.header.battery, true, name);
    assert.equal(snap.header.rtc, false, name);
    assert.equal(snap.header.rumble, false, name);
    assert.equal(snap.header.romBanks, romBanks, name);
    assert.equal(snap.header.ramSize, ramSize, name);
    assert.equal(snap.romSize, ROMS[name].length, name);

    const ram = core.getSaveRam();
    assert.ok(ram instanceof Uint8Array);
    assert.equal(ram.length, ramSize, name);
    for (const [offset, value] of expected) assert.equal(ram[offset], value, `${name} RAM[0x${offset.toString(16)}]`);
    // Everything else is untouched.
    const nonZero = [];
    for (let i = 0; i < ram.length; i++) if (ram[i] !== 0) nonZero.push(i);
    assert.deepEqual(nonZero, expected.map(([offset]) => offset), name);

    // getSaveRam returns a copy; modifying it does not change the cartridge.
    const original = Uint8Array.from(ram);
    ram[0] ^= 0xff;
    assert.deepEqual(core.getSaveRam(), original, name);
    assert.notDeepEqual(core.getSaveRam(), ram, name);
  }
});

test('loadSaveRam replaces the cartridge RAM and validates the size', () => {
  const core = boot('mbc1');
  core.runFrame(0);
  const pattern = new Uint8Array(8192);
  for (let i = 0; i < pattern.length; i++) pattern[i] = (i * 7 + 3) & 0xff;
  core.loadSaveRam(pattern);
  assert.deepEqual(core.getSaveRam(), pattern);

  // A save-state captures the cartridge RAM, so loading it restores old RAM.
  const state = core.saveState();
  const other = new Uint8Array(8192).fill(0xaa);
  core.loadSaveRam(other);
  assert.deepEqual(core.getSaveRam(), other);
  core.loadState(state);
  assert.deepEqual(core.getSaveRam(), pattern);

  assert.throws(() => core.loadSaveRam(new Uint8Array(4096)), /Save RAM size mismatch: expected 8192 bytes, got 4096/);
  assert.throws(() => core.loadSaveRam(new Uint8Array(0)), /Save RAM size mismatch/);

  // ROM-only cartridge: RAM size 0, both directions work for empty images.
  const dmg = boot('dmg');
  assert.equal(dmg.getSaveRam().length, 0);
  dmg.loadSaveRam(new Uint8Array(0));
  assert.throws(() => dmg.loadSaveRam(new Uint8Array(1)), /expected 0 bytes, got 1/);
});

// ------------------------------------------------------------------ stepping / breakpoints / halt

test('stepInstruction executes one instruction, updates PC/ticks and disassembles the next one', () => {
  const core = boot('dmg');
  const before = core.getDebugSnapshot();
  assert.equal(before.registers.PC, 0x0100);
  assert.equal(before.instructions, 0);

  // $0100: NOP
  const step1 = core.stepInstruction();
  assert.equal(step1.executed, true);
  assert.equal(step1.halted, false);
  assert.equal(step1.brk, false);
  assert.equal(step1.pc, 0x0101);
  assert.equal(step1.cycles, 4);
  assert.equal(step1.ticks, 4);
  assert.equal(step1.text, 'JP $0150');
  const snap1 = core.getDebugSnapshot();
  assert.equal(snap1.registers.PC, 0x0101);
  assert.equal(snap1.ticks, 4);
  assert.equal(snap1.frames, 0, 'stepping does not advance the frame counter');
  assert.equal(snap1.instructions, 1);

  // $0101: JP $0150 (16 cycles)
  const step2 = core.stepInstruction();
  assert.equal(step2.pc, 0x0150);
  assert.equal(step2.cycles, 16);
  assert.equal(step2.ticks, 20);
  assert.equal(step2.executed, true);
  assert.equal(step2.halted, false);
  assert.equal(core.getDebugSnapshot().instructions, 2);

  // Running a frame afterwards continues from the stepped state.
  const frame = core.runFrame(0);
  assert.equal(frame.stopped, 'frame');
  assert.equal(frame.ticks, frame.cycles + 20);
  assert.equal(frame.frames, 1);
  for (let i = 0; i < 2; i++) core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.deepEqual(pixel(core, 8, 0), COLOR1);
});

test('breakpoints stop runFrame before the instruction and are skipped once on resume', () => {
  const core = boot('dmg');
  core.setBreakpoints([0x0101, 0x0200, 0x0101, -1, 0x10000, 1.5, 'x']);
  assert.deepEqual(core.getBreakpoints(), [0x0101, 0x0200]);
  assert.deepEqual(core.getBreakpoints(), [0x0101, 0x0200].sort((a, b) => a - b));

  // First run: NOP at $0100 executes (4 cycles), then the breakpoint at $0101 hits.
  const hit = core.runFrame(0);
  assert.equal(hit.stopped, 'breakpoint');
  assert.equal(hit.breakpoint, 0x0101);
  assert.equal(hit.cycles, 4);
  assert.equal(hit.instructions, 1);
  assert.equal(hit.frames, 1);
  assert.equal(hit.ticks, 4);
  assert.equal(core.getDebugSnapshot().registers.PC, 0x0101);
  assert.equal(core.isHalted(), false);

  // Resume: the breakpoint at $0101 is ignored once, so the frame completes.
  const resumed = core.runFrame(0);
  assert.equal(resumed.stopped, 'frame');
  assert.equal(resumed.breakpoint, null);
  assert.equal(resumed.frames, 2);
  assert.ok(resumed.cycles > 1000, `cycles ${resumed.cycles}`);
  assert.equal(resumed.ticks, hit.ticks + resumed.cycles);

  // Clearing the set leaves the fast path; invalid entries are ignored.
  core.setBreakpoints([]);
  assert.deepEqual(core.getBreakpoints(), []);
  const full = core.runFrame(0);
  assert.equal(full.stopped, 'frame');
  assert.equal(full.frames, 3);
  assert.ok(full.instructions > 1000);

  // stepInstruction never checks breakpoints.
  const fresh = boot('dmg');
  fresh.setBreakpoints([0x0101]);
  const stepped = fresh.stepInstruction();
  assert.equal(stepped.executed, true);
  assert.equal(stepped.pc, 0x0101);
  assert.equal(stepped.cycles, 4);
  // The breakpoint at the new PC still fires on the next runFrame.
  const freshHit = fresh.runFrame(0);
  assert.equal(freshHit.stopped, 'breakpoint');
  assert.equal(freshHit.breakpoint, 0x0101);
});

test('CPU HALT is transient: frames keep running and only a locked CPU counts as halted', () => {
  // Modified ROM: HALT at $0100, IME is off and no interrupt is enabled, so
  // the CPU stays in HALT while the PPU keeps producing frames.
  const haltRom = Uint8Array.from(ROMS.dmg);
  haltRom[0x0100] = 0x76;
  const halted = new GbAdapter({ system: GB, rom: haltRom });
  const frame1 = halted.runFrame(0);
  assert.equal(frame1.stopped, 'frame');
  assert.ok(frame1.cycles > 60000, `cycles ${frame1.cycles}`);
  assert.equal(frame1.frames, 1);
  assert.equal(halted.isHalted(), false);
  let snap = halted.getDebugSnapshot();
  assert.equal(snap.halted, true);
  assert.equal(snap.haltReason, null);
  assert.equal(snap.locked, false);
  assert.equal(snap.registers.PC, 0x0101);
  const frame2 = halted.runFrame(0);
  assert.equal(frame2.stopped, 'frame');
  assert.equal(frame2.instructions, 0);
  assert.ok(frame2.cycles >= 70224 && frame2.cycles <= 70240, `cycles ${frame2.cycles}`);
  assert.equal(frame2.frames, 2);

  // Modified ROM: undefined opcode $D3 at $0100 locks the CPU (fatal stop).
  const lockRom = Uint8Array.from(ROMS.dmg);
  lockRom[0x0100] = 0xd3;
  const locked = new GbAdapter({ system: GB, rom: lockRom });
  const stopped = locked.runFrame(0);
  assert.equal(stopped.stopped, 'halt');
  assert.equal(stopped.breakpoint, null);
  assert.equal(stopped.cycles, 4);
  assert.equal(stopped.instructions, 1);
  assert.equal(stopped.frames, 1);
  assert.equal(locked.isHalted(), true);
  snap = locked.getDebugSnapshot();
  assert.equal(snap.halted, true);
  assert.equal(snap.haltReason, 'halt');
  assert.equal(snap.locked, true);
  assert.equal(snap.registers.PC, 0x0101);

  // While halted every runFrame reports halt with zero cycles and still counts frames.
  const again = locked.runFrame(INPUT_BITS.A);
  assert.equal(again.stopped, 'halt');
  assert.equal(again.cycles, 0);
  assert.equal(again.instructions, 0);
  assert.equal(again.frames, 2);
  assert.equal(again.ticks, 4);
  const stuckStep = locked.stepInstruction();
  assert.equal(stuckStep.executed, false);
  assert.equal(stuckStep.halted, true);
  assert.equal(stuckStep.cycles, 0);
  assert.equal(stuckStep.pc, 0x0101);
  assert.equal(stuckStep.ticks, 4);
  assert.equal(typeof stuckStep.text, 'string');

  // reset() clears the halt state.
  locked.reset();
  assert.equal(locked.isHalted(), false);
  assert.equal(locked.getDebugSnapshot().registers.PC, 0x0100);
  assert.equal(locked.getDebugSnapshot().frames, 0);
  assert.equal(locked.getDebugSnapshot().ticks, 0);
  assert.equal(locked.runFrame(0).stopped, 'halt');
});

test('reset restores the boot state, clears counters/audio and keeps breakpoints', () => {
  const core = boot('apu');
  core.runFrame(0);
  assert.ok(core.drainAudio().length > 0);
  core.runFrame(0); // leaves pending audio samples
  core.setBreakpoints([0x0150]);
  core.reset();
  assert.equal(core.drainAudio().length, 0);
  assert.deepEqual(core.getBreakpoints(), [0x0150]);
  const snap = core.getDebugSnapshot();
  assert.equal(snap.frames, 0);
  assert.equal(snap.ticks, 0);
  assert.equal(snap.instructions, 0);
  assert.equal(snap.registers.PC, 0x0100);
  assert.equal(snap.registers.A, 0x01);
  assert.equal(snap.inputMask, 0);

  const dmg = boot('dmg');
  for (let i = 0; i < 3; i++) dmg.runFrame(0);
  dmg.reset();
  assert.equal(dmg.getDebugSnapshot().frames, 0);
  for (let i = 0; i < 3; i++) dmg.runFrame(0);
  assert.deepEqual(pixel(dmg, 0, 0), COLOR2);
  assert.deepEqual(pixel(dmg, 8, 0), COLOR1);
  assert.deepEqual(pixel(dmg, 16, 16), COLOR3);
});

test('loadROM switches cartridges and rejects empty or invalid images', () => {
  const core = boot('dmg');
  core.runFrame(0);
  core.loadROM(ROMS.cgb);
  let snap = core.getDebugSnapshot();
  assert.equal(snap.cgb, true);
  assert.equal(snap.frames, 0);
  assert.equal(snap.ticks, 0);
  assert.equal(snap.romSize, ROMS.cgb.length);
  assert.equal(snap.romHash, hashHex(fnv1a32(ROMS.cgb)));
  assert.equal(snap.registers.A, 0x11);
  for (let i = 0; i < 3; i++) core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), RED);
  assert.deepEqual(pixel(core, 8, 0), GREEN);

  assert.throws(() => core.loadROM(new Uint8Array(0)), /ROM file is empty/);
  assert.throws(() => core.loadROM(new Uint8Array(8)), /ROM is too small/);
  // The core still runs the previous ROM after a rejected load.
  snap = core.getDebugSnapshot();
  assert.equal(snap.cgb, true);
  assert.equal(snap.romSize, ROMS.cgb.length);
  assert.equal(core.runFrame(0).stopped, 'frame');
});

// ------------------------------------------------------------------ audio

test('apu_test produces audible square-wave samples at 44100 Hz and drains once', () => {
  const core = boot('apu');
  assert.equal(core.getAudioSampleRate(), 44100);
  assert.equal(core.drainAudio().length, 0, 'no samples before the first frame');

  const frame = core.runFrame(0);
  assert.equal(frame.stopped, 'frame');
  assert.ok(frame.cycles >= 70224 && frame.cycles <= 70224 + 24, `cycles ${frame.cycles}`);
  const samples = core.drainAudio();
  assert.ok(samples instanceof Float32Array);
  assert.ok(samples.length > 700 && samples.length < 800, `samples ${samples.length}`);
  let pos = 0;
  let neg = 0;
  for (const value of samples) {
    assert.ok(Number.isFinite(value), 'finite sample');
    assert.ok(value >= -1 && value <= 1, `out of range: ${value}`);
    if (value > 0) pos++;
    if (value < 0) neg++;
  }
  assert.ok(pos > 100 && neg > 100, `pos ${pos} neg ${neg}`);
  assert.ok(samples.some((v) => v > 0.2), 'positive plateau');
  assert.ok(samples.some((v) => v < -0.2), 'negative plateau');
  assert.ok(Math.max(...samples) <= 0.26 && Math.min(...samples) >= -0.26, 'square wave amplitude');
  assert.equal(core.drainAudio().length, 0, 'drain empties the buffer');

  // The next frame generates another slice of audio.
  core.runFrame(0);
  const next = core.drainAudio();
  assert.ok(next.length > 700 && next.length < 800, `next samples ${next.length}`);

  // stepInstruction discards pending samples generated by the previous frame.
  core.runFrame(0);
  core.stepInstruction();
  assert.equal(core.drainAudio().length, 0, 'step discards queued audio');

  // The DMG test ROM has the APU off: it only emits silent samples.
  const dmg = boot('dmg');
  dmg.runFrame(0);
  const silent = dmg.drainAudio();
  assert.ok(silent.length > 0, 'core still emits samples');
  assert.ok(silent.every((v) => v === 0), 'silent APU gives zero samples');

  // audio: false disables draining entirely.
  const muted = boot('apu', { audio: false });
  muted.runFrame(0);
  assert.equal(muted.drainAudio().length, 0);
});

// ------------------------------------------------------------------ save states

test('save state is plain JSON, round-trips through JSON and restores pixels, registers and counters', () => {
  const core = boot('dmg');
  core.runFrame(0);
  core.runFrame(0);
  const pressed = core.runFrame(INPUT_BITS.A); // inverts the palette via BGP
  assert.deepEqual(pixel(core, 0, 0), COLOR1);
  const saved = core.saveState();

  assert.equal(saved.system, 'gb');
  assert.equal(saved.version, 1);
  assert.equal(saved.format, 'polycore-gb-wasm');
  assert.equal(saved.romSize, ROMS.dmg.length);
  assert.equal(saved.romHash, hashHex(fnv1a32(ROMS.dmg)));
  assert.equal(saved.frames, 3);
  assert.equal(saved.ticks, pressed.ticks);
  assert.equal(typeof saved.state, 'string');
  assert.ok(saved.state.length > 100000, 'save-state blob is substantial');
  const json = JSON.stringify(saved);
  const parsed = JSON.parse(json);
  assert.deepEqual(parsed, saved, 'state survives a JSON round trip unchanged');

  const savedSnap = core.getDebugSnapshot();
  core.runFrame(INPUT_BITS.B);
  core.runFrame(0);
  core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.notDeepEqual(core.getDebugSnapshot().registers, savedSnap.registers);

  core.setBreakpoints([0x0150]);
  core.loadState(parsed);
  assert.deepEqual(core.getBreakpoints(), [0x0150], 'breakpoints survive loadState');
  let snap = core.getDebugSnapshot();
  assert.deepEqual(snap.registers, savedSnap.registers);
  assert.deepEqual(snap.flags, savedSnap.flags);
  assert.deepEqual(snap.pairs, savedSnap.pairs);
  assert.equal(snap.frames, saved.frames);
  assert.equal(snap.ticks, saved.ticks);
  assert.equal(snap.inputMask, 0);
  assert.deepEqual(pixel(core, 0, 0), COLOR1, 'framebuffer restored');
  assert.deepEqual(pixel(core, 8, 0), COLOR2, 'framebuffer restored');
  assert.equal(core.isHalted(), false);

  // Continuing after loadState is deterministic: replaying the same inputs
  // from the same state gives identical results and pixels.
  core.setBreakpoints([]);
  const r1 = core.runFrame(INPUT_BITS.B);
  const p1 = Array.from(core.getFramebuffer());
  const s1 = core.getDebugSnapshot();
  core.loadState(parsed);
  const r2 = core.runFrame(INPUT_BITS.B);
  const p2 = Array.from(core.getFramebuffer());
  const s2 = core.getDebugSnapshot();
  assert.deepEqual(r2, r1);
  assert.deepEqual(p2, p1);
  assert.deepEqual(s2.registers, s1.registers);
  assert.equal(r1.frames, 4);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
});

test('loadState rejects wrong, incomplete and corrupted states with readable errors', () => {
  const core = boot('dmg');
  core.runFrame(0);
  const state = core.saveState();
  const blob = base64ToBytes(state.state);

  assert.throws(() => core.loadState(null), /Not a Game Boy save state/);
  assert.throws(() => core.loadState('nope'), /Not a Game Boy save state/);
  assert.throws(() => core.loadState({ system: 'nes' }), /Not a Game Boy save state/);
  assert.throws(() => core.loadState({ system: 'gb' }), /save state is incomplete/);
  assert.throws(() => core.loadState({ system: 'gb', state: '' }), /save state is incomplete/);
  assert.throws(() => core.loadState({ system: 'gb', state: 42 }), /save state is incomplete/);
  assert.throws(() => core.loadState({ system: 'gb', version: 99, state: state.state }), /Unsupported Game Boy save state version: 99/);
  assert.throws(() => core.loadState({ system: 'gb', state: '!!!not-base64!!!' }), /invalid data/);

  const corrupt = Uint8Array.from(blob);
  corrupt[100] ^= 0xff;
  assert.throws(() => core.loadState({ ...state, state: bytesToBase64(corrupt) }), /checksum/);
  assert.throws(() => core.loadState({ ...state, state: bytesToBase64(blob.slice(0, 50)) }), /checksum|too short|incomplete/i);

  const mbc1 = boot('mbc1');
  assert.throws(() => mbc1.loadState(state), /does not match the loaded cartridge/);

  // A failed load must leave the running core untouched.
  const snapBefore = core.getDebugSnapshot();
  assert.throws(() => core.loadState({ ...state, state: bytesToBase64(corrupt) }), /checksum/);
  assert.deepEqual(core.getDebugSnapshot().registers, snapBefore.registers);
  assert.equal(core.runFrame(0).stopped, 'frame');
});

test('GBC descriptors tag states as gbc and accept both system tags', () => {
  const core = new GbAdapter({ system: findSystem('gbc'), rom: ROMS.cgb, audio: false });
  core.runFrame(0);
  const saved = core.saveState();
  assert.equal(saved.system, 'gbc');
  assert.equal(core.getDebugSnapshot().system, 'gbc');
  assert.equal(core.getDebugSnapshot().cgb, true);

  // A DMG descriptor still tags states as 'gb'; an old generic tag loads on GBC too.
  const dmg = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: false });
  assert.equal(dmg.saveState().system, 'gb');
  assert.equal(dmg.getDebugSnapshot().system, 'gb');
  core.runFrame(INPUT_BITS.A);
  core.loadState({ ...saved, system: 'gb' });
  assert.equal(core.getDebugSnapshot().cgb, true);
  assert.equal(core.getDebugSnapshot().frames, saved.frames);
});

// ------------------------------------------------------------------ debugger

test('readMemory returns copies clamped to the 64 KiB address space', () => {
  const core = boot('dmg');
  const code = core.readMemory(0x0100, 4);
  assert.ok(code instanceof Uint8Array);
  assert.deepEqual(Array.from(code), [0x00, 0xc3, 0x50, 0x01]);
  assert.deepEqual(core.disassemble(0x0100, 2).map((l) => l.text), ['NOP', 'JP $0150']);

  // It is a copy: mutating the result must not change memory.
  code[0] = 0xff;
  assert.equal(core.readMemory(0x0100, 1)[0], 0x00);

  // Clamping at the end of memory and at zero.
  assert.equal(core.readMemory(0xfffe, 16).length, 2);
  assert.equal(core.readMemory(0xffff, 64).length, 1);
  assert.equal(core.readMemory(0x20000, 4).length, 1);
  assert.equal(core.readMemory(0x0100, 0).length, 0);
  assert.equal(core.readMemory(0x0100, -4).length, 0);
  assert.deepEqual(core.readMemory(-4, 2), core.readMemory(0, 2));

  // WRAM is readable and a bus read has no side effects.
  assert.equal(core.readMemory(0xc000, 8).length, 8);
  assert.equal(core.readMemory(0xfe00, 0xa0).length, 0xa0);
});

test('disassemble and disassembleAround work on the live memory bus', () => {
  const core = boot('dmg');
  const lines = core.disassemble(0x0100, 4);
  assert.deepEqual(
    lines.map((l) => `${l.address.toString(16)}:${l.text}`),
    ['100:NOP', '101:JP $0150', '104:RST $38', '105:RST $38'],
  );
  for (const line of lines) {
    assert.equal(line.length, line.bytes.length);
    assert.deepEqual(line.bytes, Array.from(core.readMemory(line.address, line.length)));
  }

  const around = core.disassembleAround(0x0100, 2, 3);
  assert.deepEqual(
    around.map((l) => `${l.address.toString(16)}:${l.text}`),
    ['fe:RST $38', 'ff:RST $38', '100:NOP', '101:JP $0150', '104:RST $38', '105:RST $38'],
  );
  for (let i = 1; i < around.length; i++) {
    assert.equal(around[i].address, around[i - 1].address + around[i - 1].length);
  }

  const atPc = core.disassembleAround(0x0101, 0, 1);
  assert.equal(atPc[0].address, 0x0101);
  assert.equal(atPc[0].text, 'JP $0150');
  assert.deepEqual(atPc[0].bytes, [0xc3, 0x50, 0x01]);
  assert.equal(atPc.length, 2);

  const zero = core.disassembleAround(0x0000, 3, 1);
  assert.equal(zero[0].address, 0);
});

test('debug snapshot tracks counters, PPU position, input mask and disassembly after stepping', () => {
  const core = boot('dmg');
  const first = core.runFrame(INPUT_BITS.START | INPUT_BITS.DOWN);
  let snap = core.getDebugSnapshot();
  assert.equal(snap.frames, 1);
  assert.equal(snap.ticks, first.ticks);
  assert.equal(snap.instructions, first.instructions);
  assert.equal(snap.inputMask, INPUT_BITS.START | INPUT_BITS.DOWN);
  assert.ok(snap.ppu.line >= 0 && snap.ppu.line <= 153, `line ${snap.ppu.line}`);
  assert.ok(snap.ppu.mode >= 0 && snap.ppu.mode <= 3, `mode ${snap.ppu.mode}`);
  assert.ok(snap.ppu.dot >= 0 && snap.ppu.dot < 456, `dot ${snap.ppu.dot}`);
  assert.equal(snap.ppu.lcdOn, true);

  // Execute the instruction the CPU is stopped at and check the next text.
  const pcBefore = snap.registers.PC;
  const line = core.disassemble(pcBefore, 1)[0];
  const step = core.stepInstruction();
  assert.equal(step.executed, true);
  assert.equal(step.pc, (pcBefore + line.length) & 0xffff);
  assert.equal(step.text, core.disassemble(step.pc, 1)[0].text);
  snap = core.getDebugSnapshot();
  assert.equal(snap.registers.PC, step.pc);
  assert.equal(snap.ticks, first.ticks + step.cycles);
  assert.equal(snap.frames, 1, 'stepInstruction does not advance frames');
});
