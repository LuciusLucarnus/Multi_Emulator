import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GbAdapter, toGbButtons, parsePgb5Graphics, migrateGbV5StateBlob } from '../src/gb-adapter.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';
import { base64ToBytes, bytesToBase64, fnv1a32, hashHex } from '../src/bytes.js';
import { SaveStateStore } from '../src/save-states.js';
import { createMemoryStorage } from '../src/storage.js';
import { describeSaveStateError } from '../src/recording.js';
import createGbCore from '../../systems/gb/wasm/gb_core.mjs';
import { gbAudioRows } from '../../debugger/src/gb-graphics.js';

// Deterministic host clock for this file. The core's MBC3 RTC reads the host
// clock through Emscripten (`std::time` -> `emscripten_date_now` ->
// `Date.now()`), and `Rtc::serialize()` syncs elapsed host time into the
// save-state blob on every `saveState()`. With the real clock, two identical
// captures around a second boundary differ in the RTC seconds, so snapshot
// side-effect checks ("state blob untouched") and the legacy rejected-load
// check flaked when the wall clock ticked between the calls. Freezing the
// clock keeps those checks strict (any real state mutation still shows up)
// and makes the RTC catch-up tests below deterministic; the raw-WASM HuC3 and
// TAMA5 tests keep using the core's own injectable time source.
const REAL_DATE_NOW = Date.now;
Date.now = () => 1_700_000_000_000;
test.after(() => {
  Date.now = REAL_DATE_NOW;
});

const GB = findSystem('gb');
const romUrl = (name) => new URL(`../../tests/roms/gb/${name}`, import.meta.url);
const ROMS = {
  dmg: new Uint8Array(readFileSync(romUrl('dmg_basic.gb'))),
  cgb: new Uint8Array(readFileSync(romUrl('cgb_basic.gb'))),
  apu: new Uint8Array(readFileSync(romUrl('apu_test.gb'))),
  mbc1: new Uint8Array(readFileSync(romUrl('mbc1_test.gb'))),
  mbc2: new Uint8Array(readFileSync(romUrl('mbc2_test.gb'))),
  mbc3: new Uint8Array(readFileSync(romUrl('mbc3_test.gb'))),
  rtc: new Uint8Array(readFileSync(romUrl('mbc3_rtc_test.gb'))),
  mbc5: new Uint8Array(readFileSync(romUrl('mbc5_test.gb'))),
  mbc5Large: new Uint8Array(readFileSync(romUrl('mbc5_large_test.gb'))),
  doubleSpeed: new Uint8Array(readFileSync(romUrl('double_speed_test.gb'))),
  serialMaster: new Uint8Array(readFileSync(romUrl('serial_link_master.gb'))),
  serialSlave: new Uint8Array(readFileSync(romUrl('serial_link_slave.gb'))),
  audioWave: new Uint8Array(readFileSync(romUrl('audio_wave_test.gb'))),
  ppuTiming: new Uint8Array(readFileSync(romUrl('ppu_timing_test.gb'))),
  ppuStat: new Uint8Array(readFileSync(romUrl('ppu_stat_test.gb'))),
  apuQuirks: new Uint8Array(readFileSync(romUrl('apu_quirks_test.gb'))),
  oamDma: new Uint8Array(readFileSync(romUrl('oam_dma_test.gb'))),
  hdmaGdma: new Uint8Array(readFileSync(romUrl('hdma_gdma_test.gb'))),
  bootState: new Uint8Array(readFileSync(romUrl('boot_state_test.gb'))),
  ppuFifo: new Uint8Array(readFileSync(romUrl('ppu_fifo_test.gb'))),
  oamBug: new Uint8Array(readFileSync(romUrl('oam_bug_test.gb'))),
  lcdGlitch: new Uint8Array(readFileSync(romUrl('lcd_glitch_test.gb'))),
  dmaBus: new Uint8Array(readFileSync(romUrl('dma_bus_test.gb'))),
  sgb: new Uint8Array(readFileSync(romUrl('sgb_test.gb'))),
  rumble: new Uint8Array(readFileSync(romUrl('rumble_test.gb'))),
  ir: new Uint8Array(readFileSync(romUrl('ir_test.gb'))),
  stop: new Uint8Array(readFileSync(romUrl('stop_test.gb'))),
  mbc1m: new Uint8Array(readFileSync(romUrl('mbc1m_test.gb'))),
  huc1: new Uint8Array(readFileSync(romUrl('huc1_test.gb'))),
  huc3: new Uint8Array(readFileSync(romUrl('huc3_test.gb'))),
  mmm01: new Uint8Array(readFileSync(romUrl('mmm01_test.gb'))),
  tama5: new Uint8Array(readFileSync(romUrl('tama5_test.gb'))),
  camera: new Uint8Array(readFileSync(romUrl('camera_test.gb'))),
  mbc7: new Uint8Array(readFileSync(romUrl('mbc7_test.gb'))),
  mbc6: new Uint8Array(readFileSync(romUrl('mbc6_test.gb'))),
  amp: new Uint8Array(readFileSync(romUrl('apu_amp_lfsr_test.gb'))),
  linkCgbMaster: new Uint8Array(readFileSync(romUrl('link_echo_cgb_master.gb'))),
  linkCgbSlave: new Uint8Array(readFileSync(romUrl('link_echo_cgb_slave.gb'))),
};

// Original test boot ROMs (same byte sequences as systems/gb/tests/test_system.cpp).
function makeTestDmgBoot() {
  const boot = new Uint8Array(0x100);
  boot.set([0x3e, 0x42, 0xe0, 0x80, 0x3e, 0x01, 0xc3, 0xfe, 0x00], 0);
  boot[0xfe] = 0xe0;
  boot[0xff] = 0x50; // LDH (0x50),A at 0x00FE disables the boot ROM
  return boot;
}

// Original 256-byte scroll boot ROM (same bytes as make_scroll_boot() in
// systems/gb/tests/test_system.cpp): scroll/window/palette writes, LY wait,
// marker at 0x00D0 and FF50 unmap at 0x00FE.
function makeScrollBoot() {
  const boot = new Uint8Array(0x100);
  boot.set([
    0xf3, 0x31, 0xfe, 0xff, 0xaf, 0xe0, 0x40, 0x21, 0x00, 0x80, 0x06, 0x08,
    0x3e, 0xff, 0x22, 0xaf, 0x22, 0x05, 0x20, 0xf8,
    0x21, 0x10, 0x80, 0x06, 0x08, 0xaf, 0x22, 0x3e, 0xff, 0x22, 0x05, 0x20, 0xf8,
    0x3e, 0x01, 0xea, 0x21, 0x98,
    0x3e, 0xe4, 0xe0, 0x47, 0xe0, 0x48, 0xe0, 0x49,
    0x3e, 0x08, 0xe0, 0x43, 0xe0, 0x42,
    0x3e, 0x91, 0xe0, 0x40,
    0xf0, 0x44, 0xfe, 0x02, 0x38, 0xfa,
    0xc3, 0xd0, 0x00,
  ], 0);
  boot.set([0x3e, 0x5a, 0xe0, 0x80, 0x3e, 0x01, 0xc3, 0xfe, 0x00], 0xd0);
  boot[0xfe] = 0xe0;
  boot[0xff] = 0x50; // LDH (0x50),A at 0x00FE disables the boot ROM
  return boot;
}

function makeTestCgbBoot(dmgCompatKey0) {
  const boot = new Uint8Array(0x900);
  boot.set([0xc3, 0x00, 0x02], 0); // JP 0x0200
  // Round 11 disables BCPS auto-increment in DMG compatibility mode, so the
  // boot ROM selects every palette byte index explicitly (works in CGB too).
  const p = [
    0x3e, 0x00, 0xe0, 0x68, 0x3e, 0x00, 0xe0, 0x69, // index 0: color 0 low
    0x3e, 0x01, 0xe0, 0x68, 0x3e, 0x00, 0xe0, 0x69, // index 1: color 0 high
    0x3e, 0x02, 0xe0, 0x68, 0x3e, 0x1f, 0xe0, 0x69, // index 2: color 1 low (red)
    0x3e, 0x03, 0xe0, 0x68, 0x3e, 0x00, 0xe0, 0x69, // index 3: color 1 high
    0x3e, 0x04, 0xe0, 0x68, 0x3e, 0xe0, 0xe0, 0x69, // index 4: color 2 low (green)
    0x3e, 0x05, 0xe0, 0x68, 0x3e, 0x03, 0xe0, 0x69, // index 5: color 2 high
    0x3e, 0x06, 0xe0, 0x68, 0x3e, 0x00, 0xe0, 0x69, // index 6: color 3 low (blue)
    0x3e, 0x07, 0xe0, 0x68, 0x3e, 0x7c, 0xe0, 0x69, // index 7: color 3 high
    0x3e, 0x5a, 0xea, 0x00, 0xc0, // WRAM[0] = 0x5A
  ];
  if (dmgCompatKey0) p.push(0x3e, 0x04, 0xe0, 0x4c); // KEY0 = 0x04
  p.push(0x3e, 0x01, 0xc3, 0xfe, 0x00); // LD A,1; JP 0x00FE
  boot.set(p, 0x200);
  boot[0xfe] = 0xe0;
  boot[0xff] = 0x50;
  return boot;
}

const le32 = (u8, off) => (u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16) | (u8[off + 3] << 24)) >>> 0;
function writeLe32(u8, off, value) {
  u8[off] = value & 0xff;
  u8[off + 1] = (value >>> 8) & 0xff;
  u8[off + 2] = (value >>> 16) & 0xff;
  u8[off + 3] = (value >>> 24) & 0xff;
}

// Synthetic MBC1 + 8 KiB RAM ROM and legacy PGB1 blob writer (JS port of
// make_conv_rom / make_legacy_blob in systems/gb/tests/test_round10.cpp).
function makeConvRom() {
  const rom = new Uint8Array(32768).fill(0xff);
  rom[0x100] = 0x00;
  rom[0x101] = 0xc3;
  rom[0x102] = 0x50;
  rom[0x103] = 0x01;
  for (let i = 0; i < 8; i++) rom[0x134 + i] = 'CONVTEST'.charCodeAt(i);
  rom[0x147] = 0x03; // MBC1 + RAM + battery
  rom[0x148] = 0x00; // 32 KiB
  rom[0x149] = 0x02; // 8 KiB RAM
  let sum = 0;
  for (let a = 0x134; a <= 0x14c; a++) sum = (sum - rom[a] - 1) & 0xff;
  rom[0x14d] = sum;
  return rom;
}

// Layouts: 1 (v1), 31/32/33 (three v3 variants), 4 (v4).
function makeLegacyBlob(layout) {
  const chunks = [];
  const u8 = (v) => { chunks.push(v & 0xff); };
  const bool = (v) => u8(v ? 1 : 0);
  const u16 = (v) => { u8(v); u8(v >>> 8); };
  const i16 = (v) => u16(v & 0xffff);
  const u32 = (v) => { u8(v); u8(v >>> 8); u8(v >>> 16); u8(v >>> 24); };
  const i32 = (v) => u32(v >>> 0);
  const i64 = (v) => {
    const b = BigInt.asUintN(64, BigInt(v));
    u32(Number(b & 0xffffffffn));
    u32(Number((b >> 32n) & 0xffffffffn));
  };
  const fill = (n, v = 0) => { for (let i = 0; i < n; i++) u8(v); };
  const bytes = (arr) => { for (const b of arr) u8(b); };
  const v1 = layout === 1;
  const v4 = layout === 4;
  const hasScan = layout === 32 || layout === 33 || layout === 4;
  const hasFifo = layout === 33 || layout === 4;
  const marker = layout === 31 ? 0x31 : layout === 32 ? 0x32 : layout === 33 ? 0x33 : layout === 4 ? 0x44 : layout === 2 ? 0x12 : 0x11;
  u32(0x31424750); // "PGB1"
  u32(v1 ? 1 : layout === 2 ? 2 : v4 ? 4 : 3);
  u32(2); // ROM banks (32 KiB)
  u32(8192);

  // Cartridge
  bool(true); u8(0x12); u8(0x02); u8(0x01); u16(0x1234); u8(0x03); u8(0x77);
  if (v4) { bool(true); bool(true); u16(0x1111); u16(0x2222); u8(0x80); }
  u32(8192);
  for (let i = 0; i < 8192; i++) u8(i * 7 + 3);
  u32(0x00012345);
  u8(0); u8(1);
  bytes([1, 2, 3, 4, 0x85]);

  // CPU
  u8(0x42); u8(0xb0); u8(0x12); u8(0x34); u8(0x56); u8(0x78); u8(0x9a); u8(0xbc);
  u16(0xd000); u16(0x0150);
  bool(true); bool(false); bool(false); bool(false); bool(false);
  if (v4) { bool(false); u16(77); }

  // PPU
  bool(false);
  if (!v1) bool(false);
  u8(0x91); u8(0x00); u8(0x11); u8(0x22); u8(0x33); u8(0xe4); u8(0x12); u8(0x34);
  u8(0x55); u8(0x66); u8(1); u8(0x85); u8(0x86); u8(0); u8(34); i16(123); u8(1);
  u8(0); u8(0);
  if (!v1) u8(0);
  u8(0); u8(0);
  if (hasScan) {
    u8(1); u8(2); fill(10); u8(1); fill(40); fill(10); fill(10); u8(1); u8(0);
    u8(0); u8(0xff); u8(2);
    if (layout === 32) u8(1);
    u8(0); u8(0); i16(77); i16(92); i16(0); i16(140); u8(0); u8(0);
  }
  if (hasFifo) {
    i16(3); i16(6); u8(0); fill(48); i16(0); fill(96); u8(0); u8(0); fill(48);
    u8(2); u8(0); u16(0); u16(0); u8(0); u8(0); u8(0); u8(0); u8(0); u16(0);
    u8(0); u8(0); u8(0); u8(0); u8(0); i32(0);
  }
  const vram = new Uint8Array(16384);
  vram[0] = 0xaa;
  bytes(vram);
  const oam = new Uint8Array(160);
  oam[0] = 0x99;
  bytes(oam);
  fill(64);
  fill(64);
  const fb = new Uint8Array(160 * 144 * 4);
  fb.set([0xdd, 0xcc, 0xbb, 0xaa], 0);
  fb.set([0x44, 0x33, 0x22, 0x11], (7 * 160 + 5) * 4);
  bytes(fb);
  if (v4) { const shade = new Uint8Array(160 * 144); shade[0] = 3; bytes(shade); }
  fill(16);

  // APU
  bool(true); u8(3);
  if (!v1) u8(7);
  fill(32);
  fill(16);
  if (hasScan) { u8(4); i32(9); i64(0); i64(0); }
  const square = (vol, timer) => {
    u8(1); u8(1); u8(2); u8(vol); i32(34); i32(timer); i32(7); i32(0x1234);
    u8(1); u8(0); i32(8); i32(0x100);
    if (!v1) { u8(1); u8(2); u8(3); }
  };
  square(0x0c, 56);
  square(0x0d, 0x2222);
  u8(1); u8(1); u8(5); u8(9); i32(44); i32(0x3333); i32(0x4444);
  u8(1); u8(1); u8(0x0b); i32(55); i32(0x5555); i32(6); u16(0x7ffe);
  if (!v1) { u8(1); u8(2); u8(3); }
  u32(0); i64(0); i64(0); u32(0);
  if (!v1) { u32(2); i16(0x1234); i16(-1234); }

  // Timer, serial, joypad
  u16(0x1234); u8(0x56); u8(0x78); u8(5); u8(3); u8(1);
  u8(0xab); u8(0); u8(0); u8(0); i16(0);
  u8(0x20); u8(0x05); u8(0);
  if (v4) bool(true);

  // GameBoy top level
  const wram = new Uint8Array(32768);
  wram[0x1234] = 0x5c;
  wram[0x0fff] = 0xa5;
  u32(wram.length);
  bytes(wram);
  const hram = new Uint8Array(127);
  hram[5] = 0x77;
  hram[6] = marker;
  bytes(hram);
  u8(1); u8(0x05); u8(0x03); bool(false);
  if (!v1) { bool(false); bool(false); u8(1); bool(false); bool(false); }
  bool(false); u8(0);
  u8(0); u8(0); u8(0); u8(0);
  u16(0x8000); u16(0x8100); u8(5); u8(0);
  if (layout === 32 || layout === 33 || layout === 4) { u8(0); u8(0); u8(0); u8(0); }
  if (!v1) u16(0);
  if (layout === 33 || layout === 4) u8(0);
  u8(1);
  if (v4) {
    bool(true);
    bool(false); bool(false); u16(0); fill(112); fill(0x54);
    bool(false); bool(false); bool(false); u32(0); fill(32); fill(360); u8(0);
    u8(0); u8(0); u8(0); u8(0); u8(0); u32(0); u32(0); fill(160 * 144 * 4);
    bool(false); u8(1); bool(true);
  }

  let hash = 2166136261;
  for (const b of chunks) {
    hash ^= b;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  u32(hash);
  return Uint8Array.from(chunks);
}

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
// RGB555-quantised DMG shades seeded for DMG compatibility mode on CGB hardware.
const SHADE1 = [140, 173, 8, 255]; // 0xFF8CAD08
const SHADE2 = [49, 99, 49, 255]; //  0xFF316331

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

  for (let i = 0; i < 4; i++) core.runFrame(0);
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
  for (let i = 0; i < 5; i++) core.runFrame(0);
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
  assert.equal(gfx.format, 'pgb5');
  assert.equal(gfx.version, 5);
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
  for (let i = 0; i < 5; i++) core.runFrame(0);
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

test('MBC5 large ROM: 9-bit ROM banks, 4-bit RAM banks and 128 KiB save RAM', () => {
  const core = boot('mbc5Large');
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.mapper, { id: 'mbc5', name: 'MBC5' });
  assert.equal(snap.header.cartType, 0x1b);
  assert.equal(snap.header.battery, true);
  assert.equal(snap.header.rumble, false);
  assert.equal(snap.header.romBanks, 512);
  assert.equal(snap.header.ramSize, 128 * 1024);
  assert.equal(snap.romSize, 8 * 1024 * 1024);
  assert.equal(core.readMemory(0xc010, 1)[0], 0x5a);

  const ram = core.getSaveRam();
  assert.equal(ram.length, 128 * 1024);
  assert.equal(ram[0], 0x11);
  assert.equal(ram[5 * 0x2000], 0x55);
  assert.equal(ram[15 * 0x2000], 0x15);
  const nonZero = [];
  for (let i = 0; i < ram.length; i++) if (ram[i] !== 0) nonZero.push(i);
  assert.deepEqual(nonZero, [0, 5 * 0x2000, 15 * 0x2000]);
});

test('double speed ROM switches via KEY1/STOP, measures ~2x CPU rate and reports doubleSpeed', () => {
  const core = boot('doubleSpeed');
  for (let i = 0; i < 6; i++) core.runFrame(0);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.mapper, { id: 'rom-only', name: 'ROM-only' });
  assert.equal(snap.header.cgbFlag, 0x80);
  assert.equal(snap.doubleSpeed, true);
  assert.equal(core.readMemory(0xc010, 1)[0], 0x5a);
  assert.equal(core.readMemory(0xc004, 1)[0] & 0x81, 0x80);
  assert.equal(core.readMemory(0xff4d, 1)[0] & 0x81, 0x80);
  const normal = core.readMemory(0xc000, 1)[0] | (core.readMemory(0xc001, 1)[0] << 8);
  const dual = core.readMemory(0xc002, 1)[0] | (core.readMemory(0xc003, 1)[0] << 8);
  assert.ok(normal > 1200 && normal < 2200, `normal loop count ${normal}`);
  assert.ok(dual > normal * 1.7 && dual < normal * 2.3, `double loop count ${dual} vs ${normal}`);

  // Double speed is part of the save-state blob (PGB1 version 5).
  const state = core.saveState();
  const blob = base64ToBytes(state.state);
  assert.equal(String.fromCharCode(blob[0], blob[1], blob[2], blob[3]), 'PGB1');
  assert.equal(blob[4], 5);
  core.loadState(state);
  assert.equal(core.getDebugSnapshot().doubleSpeed, true);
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
  for (let i = 0; i < 5; i++) core.runFrame(0);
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
  // The round-26 analog HPF+RC-LPF chain overshoots the steady +/-0.25
  // plateau at the square-wave edges (roughly +0.37/-0.39) without clipping.
  const peak = Math.max(...samples);
  const trough = Math.min(...samples);
  assert.ok(peak > 0.34 && peak <= 0.40, `high-pass positive overshoot ${peak}`);
  assert.ok(trough < -0.36 && trough >= -0.42, `high-pass negative overshoot ${trough}`);
  assert.equal(core.drainAudio().length, 0, 'drain empties the buffer');

  // The next frame generates another slice of audio.
  core.runFrame(0);
  const next = core.drainAudio();
  assert.ok(next.length > 700 && next.length < 800, `next samples ${next.length}`);

  // stepInstruction discards pending samples generated by the previous frame.
  core.runFrame(0);
  core.stepInstruction();
  assert.equal(core.drainAudio().length, 0, 'step discards queued audio');

  // Round 11 post-boot registers leave APU on with CH1 at the highest,
  // inaudible frequency and minimum net level; the DMG demo emits only a
  // small high-pass ripple instead of full-scale tones (round-26 analog chain
  // raises the absolute DAC excursion to about 0.09).
  const dmg = boot('dmg');
  dmg.runFrame(0);
  const silent = dmg.drainAudio();
  assert.ok(silent.length > 0, 'core still emits samples');
  assert.ok(silent.every((v) => Number.isFinite(v) && Math.abs(v) < 0.12), 'quiet post-boot APU ripple only');
  assert.equal(dmg.getGraphicsSnapshot().audio.channels[0], true, 'post-boot CH1 active');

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
  assert.equal(saved.version, 5);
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

// ------------------------------------------------------------------ boot ROM / hardware modes

test('boot ROM option: DMG boot ROM runs from power-on and maps until FF50', () => {
  const bootRom = makeTestDmgBoot();
  assert.throws(() => new GbAdapter({ system: GB, rom: ROMS.dmg, bootRom: new Uint8Array(100) }), /boot ROM/);
  assert.throws(() => new GbAdapter({ system: GB, rom: ROMS.dmg, hardware: 'sgb' }), /hardware/);

  const core = new GbAdapter({ system: GB, rom: ROMS.dmg, bootRom });
  let snap = core.getDebugSnapshot();
  assert.equal(snap.registers.PC, 0x0000);
  assert.equal(snap.registers.A, 0x00);
  assert.equal(snap.registers.SP, 0x0000);
  assert.equal(snap.bootRomActive, true);
  assert.equal(snap.hardwareCgb, false);
  assert.equal(snap.dmgCompat, false);
  assert.equal(snap.ppu.lcdOn, false);
  assert.deepEqual(Array.from(core.readMemory(0x0000, 4)), [0x3e, 0x42, 0xe0, 0x80]);
  assert.deepEqual(Array.from(core.readMemory(0x00fe, 2)), [0xe0, 0x50]);
  assert.equal(core.readMemory(0x0100, 1)[0], ROMS.dmg[0x0100]); // cart header still visible

  const s1 = core.stepInstruction(); // LD A,0x42
  assert.equal(s1.cycles, 8);
  assert.equal(s1.pc, 0x0002);
  const s2 = core.stepInstruction(); // LDH (0x80),A
  assert.equal(s2.cycles, 12);
  assert.equal(core.readMemory(0xff80, 1)[0], 0x42);
  core.stepInstruction(); // LD A,0x01
  const s4 = core.stepInstruction(); // JP 0x00FE
  assert.equal(s4.pc, 0x00fe);
  assert.equal(core.getDebugSnapshot().bootRomActive, true);
  const s5 = core.stepInstruction(); // LDH (0x50),A disables the boot ROM
  assert.equal(s5.cycles, 12);
  assert.equal(s5.pc, 0x0100);
  snap = core.getDebugSnapshot();
  assert.equal(snap.bootRomActive, false);
  assert.equal(snap.registers.A, 0x01);
  assert.equal(core.readMemory(0x0000, 1)[0], ROMS.dmg[0x0000]);

  // Save-state taken while the boot ROM is mapped: restoring works with the
  // boot ROM and is rejected without it.
  const bootCore = new GbAdapter({ system: GB, rom: ROMS.dmg, bootRom });
  const bootState = bootCore.saveState();
  bootCore.stepInstruction();
  assert.equal(bootCore.getDebugSnapshot().registers.A, 0x42);
  bootCore.loadState(bootState);
  snap = bootCore.getDebugSnapshot();
  assert.equal(snap.bootRomActive, true);
  assert.equal(snap.registers.PC, 0x0000);
  assert.equal(snap.registers.A, 0x00);
  bootCore.stepInstruction();
  assert.equal(bootCore.getDebugSnapshot().registers.A, 0x42);
  assert.deepEqual(core.bootRom, bootRom);
  assert.equal(bootCore.bootRom.length, 0x100);
  const noBoot = boot('dmg');
  assert.throws(() => noBoot.loadState(bootState), /boot ROM/);

  // loadBootRom() swaps/clears the image and resets; null returns to post-boot.
  const swapped = new GbAdapter({ system: GB, rom: ROMS.dmg, bootRom });
  swapped.loadBootRom(null);
  snap = swapped.getDebugSnapshot();
  assert.equal(snap.bootRomActive, false);
  assert.equal(snap.registers.PC, 0x0100);
  assert.equal(snap.registers.A, 0x01);
  assert.equal(swapped.bootRom, null);
  assert.equal(swapped.readMemory(0x0000, 1)[0], ROMS.dmg[0x0000]);
  swapped.loadBootRom(bootRom);
  snap = swapped.getDebugSnapshot();
  assert.equal(snap.bootRomActive, true);
  assert.equal(snap.registers.PC, 0x0000);

  // The cartridge runs normally after boot.
  for (let i = 0; i < 3; i++) swapped.runFrame(0);
  assert.equal(swapped.getDebugSnapshot().bootRomActive, false);
  assert.deepEqual(pixel(swapped, 0, 0), COLOR2);
  assert.deepEqual(pixel(swapped, 8, 0), COLOR1);
});

test('DMG compatibility colour mode on CGB hardware (boot ROM and seeded palettes)', () => {
  const bootRom = makeTestCgbBoot(true);
  const core = new GbAdapter({ system: GB, rom: ROMS.dmg, bootRom, hardware: 'cgb' });
  let snap = core.getDebugSnapshot();
  assert.equal(snap.hardwareCgb, true);
  assert.equal(snap.dmgCompat, true);
  assert.equal(snap.cgb, false);
  assert.equal(snap.bootRomActive, true);
  assert.equal(snap.header.cgbFlag, 0);
  assert.deepEqual(Array.from(core.readMemory(0x0000, 3)), [0xc3, 0x00, 0x02]);
  assert.deepEqual(Array.from(core.readMemory(0x0200, 1)), [0x3e]); // second boot half
  assert.equal(core.readMemory(0x0900, 1)[0], ROMS.dmg[0x0900]);
  const jp = core.stepInstruction(); // JP 0x0200
  assert.equal(jp.cycles, 16);
  assert.equal(jp.pc, 0x0200);
  assert.equal(core.getDebugSnapshot().bootRomActive, true);

  for (let i = 0; i < 8; i++) core.runFrame(0);
  snap = core.getDebugSnapshot();
  assert.equal(snap.bootRomActive, false);
  assert.equal(snap.hardwareCgb, true);
  assert.equal(snap.dmgCompat, true);
  assert.equal(snap.cgb, false);
  assert.equal(core.readMemory(0xc000, 1)[0], 0x5a); // boot ROM marker
  assert.equal(core.readMemory(0xff4f, 1)[0], 0xfe); // VBK disabled in compat reads $FE (round 11)
  assert.equal(core.readMemory(0xff4d, 1)[0], 0xff); // KEY1 disabled in compat
  // Boot ROM colourised CGB palette 0; BGP 0xE4 indexes it: index 2 green, 1 red.
  assert.deepEqual(pixel(core, 0, 0), GREEN);
  assert.deepEqual(pixel(core, 8, 0), RED);
  for (let i = 0; i < 3; i++) core.runFrame(INPUT_BITS.A);
  assert.deepEqual(pixel(core, 0, 0), RED);
  assert.deepEqual(pixel(core, 8, 0), GREEN);

  // Without a boot ROM: seeded DMG-like RGB555 palette through CGB palette RAM.
  const compat = new GbAdapter({ system: GB, rom: ROMS.dmg, hardware: 'cgb' });
  snap = compat.getDebugSnapshot();
  assert.equal(snap.hardwareCgb, true);
  assert.equal(snap.dmgCompat, true);
  assert.equal(snap.cgb, false);
  assert.equal(snap.bootRomActive, false);
  for (let i = 0; i < 3; i++) compat.runFrame(0);
  assert.deepEqual(pixel(compat, 0, 0), SHADE2);
  assert.deepEqual(pixel(compat, 8, 0), SHADE1);
  for (let i = 0; i < 3; i++) compat.runFrame(INPUT_BITS.A);
  assert.deepEqual(pixel(compat, 0, 0), SHADE1);
  assert.deepEqual(pixel(compat, 8, 0), SHADE2);

  // CGB cartridge with a CGB boot ROM runs in full CGB mode.
  const cgb = new GbAdapter({ system: GB, rom: ROMS.cgb, bootRom: makeTestCgbBoot(false) });
  snap = cgb.getDebugSnapshot();
  assert.equal(snap.cgb, true);
  assert.equal(snap.dmgCompat, false);
  assert.equal(snap.hardwareCgb, true);
  assert.equal(snap.bootRomActive, true);
  for (let i = 0; i < 8; i++) cgb.runFrame(0);
  snap = cgb.getDebugSnapshot();
  assert.equal(snap.bootRomActive, false);
  assert.equal(snap.cgb, true);
  assert.equal(cgb.readMemory(0xc000, 1)[0], 0x5a);
  assert.deepEqual(pixel(cgb, 0, 0), RED);
  assert.deepEqual(pixel(cgb, 8, 0), GREEN);

  // CGB-only cartridges are rejected on forced DMG hardware.
  const cgbOnly = Uint8Array.from(ROMS.cgb);
  cgbOnly[0x143] = 0xc0;
  assert.throws(() => new GbAdapter({ system: GB, rom: cgbOnly, hardware: 'dmg' }), /CGB-only/);
});

// ------------------------------------------------------------------ MBC2 / MBC3 RTC save files

test('MBC2 mapper: 4-bit 512-byte save RAM, mapper id and size checks', () => {
  const core = boot('mbc2');
  for (let i = 0; i < 6; i++) core.runFrame(0);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.mapper, { id: 'mbc2', name: 'MBC2' });
  assert.equal(snap.header.cartType, 0x06);
  assert.equal(snap.header.battery, true);
  assert.equal(snap.header.rtc, false);
  assert.equal(snap.header.romBanks, 8);
  assert.equal(snap.header.ramSize, 512);
  assert.equal(snap.romSize, ROMS.mbc2.length);

  const ram = core.getSaveRam();
  assert.ok(ram instanceof Uint8Array);
  assert.equal(ram.length, 512);
  assert.equal(ram[0], 0x0b); // wrote 0x5A then 0xAB -> low nibble 0xB
  assert.equal(ram[1], 0x05); // wrote 0xF5 -> low nibble 5
  for (let i = 2; i < 512; i++) assert.equal(ram[i], 0, `RAM[${i}]`);

  const pattern = new Uint8Array(512);
  pattern[0] = 0x03;
  pattern[511] = 0x0c;
  core.loadSaveRam(pattern);
  assert.deepEqual(core.getSaveRam(), pattern);
  assert.throws(() => core.loadSaveRam(new Uint8Array(8192)), /expected 512 bytes, got 8192/);
});

test('MBC3 RTC: .sav trailer and host-time catch-up on load', () => {
  const core = boot('rtc');
  for (let i = 0; i < 6; i++) core.runFrame(0);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.mapper, { id: 'mbc3', name: 'MBC3' });
  assert.equal(snap.header.rtc, true);
  assert.equal(snap.header.ramSize, 8192);

  const sav = core.getSaveRam();
  assert.equal(sav.length, 8208); // 8 KiB RAM + 16-byte "RTC1" trailer
  assert.equal(sav[0], 0x42);
  assert.equal(String.fromCharCode(sav[8192], sav[8193], sav[8194], sav[8195]), 'RTC1');
  assert.equal(sav[8196], 1); // trailer version
  assert.equal(sav[8197], 0); // flags: running, no carry
  const expected = 0x10 * 86400 + 3 * 3600 + 2 * 60 + 5;
  const secs = le32(sav, 8198);
  assert.ok(secs >= expected && secs <= expected + 5, `RTC seconds ${secs}`);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Math.abs(now - le32(sav, 8202)) <= 5, 'saved host timestamp');

  // Loading a save from one hour ago adds the elapsed host time (no jump).
  const mod = Uint8Array.from(sav);
  writeLe32(mod, 8198, 100);
  mod[8197] = 0;
  writeLe32(mod, 8202, now - 3600);
  core.loadSaveRam(mod);
  const synced = core.getSaveRam();
  const syncedSecs = le32(synced, 8198);
  assert.ok(syncedSecs >= 3700 && syncedSecs < 3810, `synced RTC seconds ${syncedSecs}`);
  assert.ok(Math.abs(Math.floor(Date.now() / 1000) - le32(synced, 8202)) <= 5, 'timestamp refreshed');

  // Halted RTC: host time does not advance the clock, halt bit is kept.
  const halted = Uint8Array.from(sav);
  writeLe32(halted, 8198, 500);
  halted[8197] = 1;
  writeLe32(halted, 8202, now - 7200);
  core.loadSaveRam(halted);
  const afterHalt = core.getSaveRam();
  const haltSecs = le32(afterHalt, 8198);
  assert.ok(haltSecs >= 500 && haltSecs <= 505, `halted RTC seconds ${haltSecs}`);
  assert.equal(afterHalt[8197] & 1, 1);

  // Raw RAM without trailer, wrong size and bad magic are rejected.
  assert.throws(() => core.loadSaveRam(new Uint8Array(8192)), /expected 8208 bytes, got 8192/);
  const badMagic = Uint8Array.from(sav);
  badMagic[8192] = 0x58;
  assert.throws(() => core.loadSaveRam(badMagic), /rejected/);
});

// ------------------------------------------------------------------ save-state v3 audio/frame

test('save-state blob is PGB1 version 5 and mutated old version bytes fail the checksum', () => {
  const core = boot('dmg');
  const state = core.saveState();
  const blob = base64ToBytes(state.state);
  assert.equal(String.fromCharCode(blob[0], blob[1], blob[2], blob[3]), 'PGB1');
  assert.equal(blob[4], 5);
  // The core checks the checksum before converting legacy layouts, so only
  // changing the version byte of a v5 blob is rejected as corrupt.
  for (const version of [1, 2, 3, 4]) {
    const old = Uint8Array.from(blob);
    old[4] = version;
    assert.throws(
      () => core.loadState({ ...state, state: bytesToBase64(old) }),
      /save-state checksum mismatch/,
    );
  }
  core.loadState(state); // current version still loads
  assert.equal(core.getDebugSnapshot().registers.A, 0x01);
});

test('serial host sendByte completes external-clock transfers and fires the callback', () => {
  const events = [];
  const core = new GbAdapter({
    system: GB,
    rom: ROMS.serialSlave,
    onSerialByte: (sent, received) => events.push([sent, received]),
  });
  core.runFrame(0); // ROM arms its first external-clock transfer and polls SC.7
  assert.equal(core.readMemory(0xff02, 1)[0] & 0x80, 0x80);
  assert.equal(core.sendByte(0x31), true);
  assert.equal(core.readMemory(0xff01, 1)[0], 0x31);
  assert.equal(core.readMemory(0xff02, 1)[0] & 0x80, 0x00);
  assert.deepEqual(events, [[0xa1, 0x31]]);

  core.runFrame(0); // ROM stores the byte and arms the second transfer
  assert.equal(core.readMemory(0xff02, 1)[0] & 0x80, 0x80);
  assert.equal(core.sendByte(0x32), true);
  core.runFrame(0);
  assert.equal(core.readMemory(0xc000, 1)[0], 0x31);
  assert.equal(core.readMemory(0xc001, 1)[0], 0x32);
  assert.equal(core.readMemory(0xc010, 1)[0], 0x5a);
  assert.deepEqual(events, [[0xa1, 0x31], [0xa2, 0x32]]);
  assert.equal(core.sendByte(0x00), false); // nothing pending
  core.destroy();
  assert.throws(() => core.sendByte(0x00), /destroyed/);
});

test('two adapters coupled via connectSerial exchange bytes full duplex', () => {
  const masterEvents = [];
  const slaveEvents = [];
  const master = new GbAdapter({
    system: GB,
    rom: ROMS.serialMaster,
    onSerialByte: (sent, received) => masterEvents.push([sent, received]),
  });
  const slave = new GbAdapter({
    system: GB,
    rom: ROMS.serialSlave,
    onSerialByte: (sent, received) => slaveEvents.push([sent, received]),
  });
  assert.equal(master.connectSerial(slave), true);
  assert.throws(() => master.connectSerial(master), /itself/);

  const stepUntil = (core, pred, limit) => {
    for (let i = 0; i < limit; i++) {
      core.stepInstruction();
      if (pred()) return true;
    }
    return false;
  };
  const sc7 = (core) => core.readMemory(0xff02, 1)[0] & 0x80;

  slave.runFrame(0); // slave arms its first external-clock transfer
  assert.equal(sc7(slave), 0x80);
  // Master starts byte 0, then completes it by clocking the slave bit-by-bit.
  assert.equal(stepUntil(master, () => sc7(master) === 0x80, 5000), true);
  assert.equal(stepUntil(master, () => sc7(master) === 0x00, 5000), true);
  slave.runFrame(0); // slave stores 0x31 and arms the second transfer
  assert.equal(sc7(slave), 0x80);
  // Master stores the reply, waits, starts byte 1 and completes it.
  assert.equal(stepUntil(master, () => sc7(master) === 0x80, 10000), true);
  assert.equal(stepUntil(master, () => sc7(master) === 0x00, 5000), true);
  assert.equal(stepUntil(master, () => master.readMemory(0xc001, 1)[0] === 0xa2, 100), true);
  slave.runFrame(0); // slave stores 0x32, verifies both bytes, writes marker

  assert.equal(master.readMemory(0xc000, 1)[0], 0xa1);
  assert.equal(master.readMemory(0xc001, 1)[0], 0xa2);
  assert.equal(slave.readMemory(0xc000, 1)[0], 0x31);
  assert.equal(slave.readMemory(0xc001, 1)[0], 0x32);
  assert.equal(slave.readMemory(0xc010, 1)[0], 0x5a);
  assert.deepEqual(slaveEvents, [[0xa1, 0x31], [0xa2, 0x32]]);
  assert.deepEqual(masterEvents.slice(0, 2), [[0x31, 0xa1], [0x32, 0xa2]]);
  assert.equal(master.disconnectSerial(), true);
  master.destroy();
  slave.destroy();
});

test('audio wave ROM produces full-scale wave samples at 44100 Hz', () => {
  const core = boot('audioWave');
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const audio = core.drainAudio();
  assert.equal(core.getAudioSampleRate(), 44100);
  assert.ok(audio.length > 1500, `audio frames ${audio.length}`);
  let maxAbs = 0;
  let transitions = 0;
  let prev = 0;
  for (const v of audio) {
    maxAbs = Math.max(maxAbs, Math.abs(v));
    if (v !== 0) {
      const sign = v > 0 ? 1 : -1;
      if (prev !== 0 && sign !== prev) transitions++;
      prev = sign;
    }
  }
  // HPF overshoot at the wave edges pushes the peak slightly above the raw
  // +/-0.25 DAC level.
  assert.ok(maxAbs > 0.2501 && maxAbs <= 0.32, `max amplitude ${maxAbs}`);
  assert.ok(transitions > 150, `wave transitions ${transitions}`);
});

// ------------------------------------------------------------------ round 6 accuracy ROMs

function serialBoot(name, opts = {}) {
  const serial = [];
  const core = new GbAdapter({
    system: GB,
    rom: ROMS[name],
    audio: true,
    ...opts,
    onSerialByte: (sent) => serial.push(String.fromCharCode(sent & 0xff)),
  });
  return { core, serial };
}

function runUntilSerial(core, serial, expected, maxFrames = 12) {
  for (let i = 0; i < maxFrames && serial.join('').length < expected.length; i++) core.runFrame(0);
  return serial.join('');
}

test('round 6 PPU timing ROM: LYC/STAT IRQ, mid-frame scroll/window, DMG sprite X priority', () => {
  const { core, serial } = serialBoot('ppuTiming');
  assert.equal(runUntilSerial(core, serial, 'PPUOK'), 'PPUOK');
  // First frame: the LYC handler fired on scanline 10, so lines 0-9 show the
  // initial state and lines 10+ the changed SCX/window state.
  assert.deepEqual(pixel(core, 0, 7), COLOR1);
  assert.deepEqual(pixel(core, 8, 7), COLOR2);
  assert.deepEqual(pixel(core, 80, 7), COLOR1);
  assert.deepEqual(pixel(core, 0, 11), COLOR2);
  assert.deepEqual(pixel(core, 8, 11), COLOR1);
  assert.deepEqual(pixel(core, 80, 11), COLOR3);
  assert.deepEqual(pixel(core, 159, 11), COLOR3);
  // DMG priority: smaller X wins in the overlap x=40..43 (sprite 1).
  assert.deepEqual(pixel(core, 37, 17), COLOR2);
  assert.deepEqual(pixel(core, 41, 17), COLOR2);
  assert.deepEqual(pixel(core, 45, 17), COLOR3);
  core.destroy();
});

test('round 6 PPU STAT ROM: DMG mode-2 write quirk and no mode-3 quirk', () => {
  const { core, serial } = serialBoot('ppuStat');
  assert.equal(runUntilSerial(core, serial, 'STATOK'), 'STATOK');
  core.destroy();
});

test('round 6 APU quirks ROM: sweep overflow, power bits, wave retrigger/window', () => {
  const { core, serial } = serialBoot('apuQuirks');
  assert.equal(runUntilSerial(core, serial, 'APU2OK'), 'APU2OK');
  core.destroy();
});

test('round 6 OAM DMA ROM: only VRAM/OAM conflict, live WRAM source', () => {
  const { core, serial } = serialBoot('oamDma');
  assert.equal(runUntilSerial(core, serial, 'DMAOK'), 'DMAOK');
  core.destroy();
});

test('round 6 HDMA/GDMA ROM: multi-block GDMA, VRAM banks and HBlank HDMA', () => {
  const { core, serial } = serialBoot('hdmaGdma');
  assert.equal(runUntilSerial(core, serial, 'HDMAOK', 15), 'HDMAOK');
  assert.equal(core.getDebugSnapshot().hardwareCgb, true);
  assert.equal(core.readMemory(0xff55, 1)[0], 0xff);
  assert.equal(core.readMemory(0x9800, 1)[0], 0x30);
  assert.equal(core.readMemory(0x981f, 1)[0], 0x4f);
  assert.equal(core.readMemory(0x9810, 1)[0], 0x40);
  assert.equal(core.readMemory(0x9900, 1)[0], 0x30);
  assert.equal(core.readMemory(0x991f, 1)[0], 0x4f);
  core.destroy();
});

test('round 6 boot ROM: 256-byte scroll boot run with boot_state_test cartridge', () => {
  const bootRom = makeScrollBoot();
  const { core, serial } = serialBoot('bootState', { bootRom });
  let snap = core.getDebugSnapshot();
  assert.equal(snap.bootRomActive, true);
  assert.equal(snap.registers.PC, 0x0000);
  const mapped = core.readMemory(0x0000, 0x100);
  for (let i = 0; i < 0x100; i++) assert.equal(mapped[i], bootRom[i], `boot[0x${i.toString(16)}]`);
  assert.equal(core.readMemory(0x0100, 1)[0], ROMS.bootState[0x0100]);
  assert.equal(runUntilSerial(core, serial, 'BOOTOK', 10), 'BOOTOK');
  snap = core.getDebugSnapshot();
  assert.equal(snap.bootRomActive, false);
  assert.equal(core.readMemory(0xff80, 1)[0], 0x5a);
  assert.equal(core.readMemory(0xff40, 1)[0], 0x91);
  assert.equal(core.readMemory(0xff42, 1)[0], 0x08);
  assert.equal(core.readMemory(0xff43, 1)[0], 0x08);
  assert.equal(core.readMemory(0xff47, 1)[0], 0xe4);
  assert.equal(core.readMemory(0x0000, 1)[0], ROMS.bootState[0x0000]);
  for (let i = 0; i < 4; i++) core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), COLOR2);
  assert.deepEqual(pixel(core, 8, 0), COLOR1);
  assert.deepEqual(pixel(core, 0, 1), COLOR2);
  assert.deepEqual(pixel(core, 8, 1), COLOR1);
  core.destroy();
});

// ------------------------------------------------------------------ round 7 accuracy ROMs

test('round 7 PPU FIFO ROM: data latch, window line count, OBJ FIFO overlap', () => {
  const { core, serial } = serialBoot('ppuFifo');
  assert.equal(runUntilSerial(core, serial, 'FIFOOK'), 'FIFOOK');
  // The ROM switches the LCD off mid-frame at startup, so after the serial
  // marker come the blank LCD-on frame, the DMG glitch frame and then steady
  // frames with WX=7: window line 0 on scanline 0, line 1 on scanline 1.
  for (let i = 0; i < 4; i++) core.runFrame(0);
  assert.deepEqual(pixel(core, 0, 0), COLOR1);
  assert.deepEqual(pixel(core, 159, 0), COLOR1);
  assert.deepEqual(pixel(core, 0, 1), COLOR2);
  assert.deepEqual(pixel(core, 159, 1), COLOR2);
  assert.deepEqual(pixel(core, 0, 2), COLOR2);
  assert.deepEqual(pixel(core, 12, 16), COLOR1);
  assert.deepEqual(pixel(core, 16, 16), COLOR1);
  assert.deepEqual(pixel(core, 19, 16), COLOR1);
  assert.deepEqual(pixel(core, 20, 16), COLOR3);
  assert.deepEqual(pixel(core, 24, 16), COLOR1);
  core.destroy();
});

test('round 7 OAM bug ROM: mode-2 write corrupts one DMG row with the formula', () => {
  const { core, serial } = serialBoot('oamBug');
  assert.equal(runUntilSerial(core, serial, 'OAMOK'), 'OAMOK');
  assert.equal(core.getDebugSnapshot().ppu.lcdOn, false);
  const oam = core.readMemory(0xfe00, 160);
  const corrupted = [];
  for (let row = 0; row < 20; row++) {
    let differs = false;
    for (let j = 0; j < 8; j++) {
      if (oam[row * 8 + j] !== row * 8 + j) differs = true;
    }
    if (differs) corrupted.push(row);
  }
  assert.equal(corrupted.length, 1);
  const row = corrupted[0];
  assert.ok(row >= 1 && row <= 19, `row ${row}`);
  const base = row * 8;
  const prev = base - 8;
  const a = base | ((base + 1) << 8);
  const b = prev | ((prev + 1) << 8);
  const c = (prev + 4) | ((prev + 5) << 8);
  const expected = (((a ^ c) & (b ^ c)) ^ c) & 0xffff;
  assert.equal(oam[base], expected & 0xff);
  assert.equal(oam[base + 1], expected >> 8);
  for (let j = 2; j < 8; j++) assert.equal(oam[base + j], prev + j);
  for (let j = 0; j < 8; j++) assert.equal(oam[j], j);
  core.destroy();
});

test('round 7 LCD glitch ROM: mid-frame off/on recovers and reports LCDOK', () => {
  const { core, serial } = serialBoot('lcdGlitch');
  assert.equal(runUntilSerial(core, serial, 'LCDOK'), 'LCDOK');
  const snap = core.getDebugSnapshot();
  assert.equal(snap.ppu.lcdOn, true);
  assert.equal(core.readMemory(0xff40, 1)[0] & 0x80, 0x80);
  core.destroy();
});

test('round 7 DMA bus ROM: CGB OAM DMA and GDMA/HDMA byte placement', () => {
  const { core, serial } = serialBoot('dmaBus');
  assert.equal(runUntilSerial(core, serial, 'DMAOK'), 'DMAOK');
  assert.equal(core.getDebugSnapshot().cgb, true);
  assert.equal(core.getDebugSnapshot().ppu.lcdOn, false);
  assert.equal(core.readMemory(0xfe00, 1)[0], 0x40);
  assert.equal(core.readMemory(0xfe1f, 1)[0], 0x5f);
  assert.equal(core.readMemory(0x9800, 1)[0], 0x40);
  assert.equal(core.readMemory(0x980f, 1)[0], 0x4f);
  assert.equal(core.readMemory(0x9900, 1)[0], 0x40);
  assert.equal(core.readMemory(0x991f, 1)[0], 0x5f);
  core.destroy();
});

test('save state restores pending audio and framebuffer immediately', () => {
  const core = boot('apu');
  core.runFrame(0);
  const state = core.saveState();
  const expectedAudio = core.drainAudio();
  assert.ok(expectedAudio.length > 700, `audio frames ${expectedAudio.length}`);

  core.runFrame(0);
  core.drainAudio();
  core.loadState(state);
  const restored = core.drainAudio();
  assert.deepEqual(restored, expectedAudio);

  // Framebuffer and PPU position are restored immediately (before any run).
  const dmg = boot('dmg');
  dmg.runFrame(0);
  dmg.runFrame(0);
  const state2 = dmg.saveState();
  const snap2 = dmg.getDebugSnapshot();
  const fb2 = Array.from(dmg.getFramebuffer());
  dmg.runFrame(INPUT_BITS.A);
  dmg.runFrame(0);
  assert.notDeepEqual(Array.from(dmg.getFramebuffer()), fb2);
  dmg.loadState(state2);
  assert.deepEqual(Array.from(dmg.getFramebuffer()), fb2);
  const snapAfter = dmg.getDebugSnapshot();
  assert.deepEqual(snapAfter.registers, snap2.registers);
  assert.deepEqual(snapAfter.ppu, snap2.ppu);
  assert.equal(snapAfter.frames, snap2.frames);

  // Continuing from the restored state is deterministic, including audio.
  const r1 = dmg.runFrame(INPUT_BITS.B);
  const audio1 = dmg.drainAudio();
  const fb1 = Array.from(dmg.getFramebuffer());
  dmg.loadState(state2);
  const r2 = dmg.runFrame(INPUT_BITS.B);
  const audio2 = dmg.drainAudio();
  assert.deepEqual(r2, r1);
  assert.deepEqual(audio2, audio1);
  assert.deepEqual(Array.from(dmg.getFramebuffer()), fb1);
});

// ------------------------------------------------------------------ round 6: debugger serial/audio, legacy v1/v2

test('getGraphicsSnapshot exposes serial registers, transfer state and audio status without side effects', () => {
  // Slave ROM: after one frame it waits in an external-clock transfer (SB = 0xA1).
  const slave = new GbAdapter({ system: GB, rom: ROMS.serialSlave, audio: true });
  slave.runFrame(0);
  const beforeSnap = slave.getDebugSnapshot();
  const beforeState = slave.saveState().state;
  let gfx = slave.getGraphicsSnapshot();
  assert.deepEqual(gfx.serial, {
    sb: 0xa1,
    sc: 0xfe,
    scStored: 0x80,
    bitsLeft: 8,
    shiftOut: 0,
    timer: 0,
    transferring: true,
    internalClock: false,
    externalClock: true,
    linked: false,
  });
  assert.equal(typeof gfx.audio.powered, 'boolean');
  assert.equal(gfx.audio.channels.length, 4);
  assert.equal(gfx.audio.nr52, (0x70 | (gfx.audio.powered ? 0x80 : 0) | gfx.audio.channels.reduce((m, on, i) => m | (on ? 1 << i : 0), 0)) & 0xff);
  assert.deepEqual(coreSnapshotState(gfx), coreSnapshotState(slave.getGraphicsSnapshot()), 'a second call returns identical state');
  assert.deepEqual(slave.getDebugSnapshot(), beforeSnap, 'debug snapshot untouched');
  assert.equal(slave.saveState().state, beforeState, 'state blob untouched');

  // Completing the transfer clears SC.7, stores the received byte in SB and fires the callback.
  const events = [];
  const slave2 = new GbAdapter({ system: GB, rom: ROMS.serialSlave, onSerialByte: (sent, received) => events.push([sent, received]) });
  slave2.runFrame(0);
  assert.equal(slave2.sendByte(0x31), true);
  gfx = slave2.getGraphicsSnapshot();
  assert.equal(gfx.serial.sb, 0x31);
  assert.equal(gfx.serial.sc, 0x7e);
  assert.equal(gfx.serial.scStored, 0);
  assert.equal(gfx.serial.bitsLeft, 0);
  assert.equal(gfx.serial.transferring, false);
  assert.equal(gfx.serial.internalClock, false);
  assert.equal(gfx.serial.externalClock, false);
  assert.deepEqual(events, [[0xa1, 0x31]]);
  slave2.destroy();

  // Linked flag follows connectSerial/disconnectSerial on both adapters.
  const master = new GbAdapter({ system: GB, rom: ROMS.serialMaster, audio: false });
  const partner = new GbAdapter({ system: GB, rom: ROMS.serialSlave, audio: false });
  master.connectSerial(partner);
  assert.equal(master.getGraphicsSnapshot().serial.linked, true);
  assert.equal(partner.getGraphicsSnapshot().serial.linked, true);
  master.disconnectSerial();
  assert.equal(master.getGraphicsSnapshot().serial.linked, false);
  assert.equal(partner.getGraphicsSnapshot().serial.linked, false);
  master.destroy();
  partner.destroy();

  // APU status from real ROMs: CH2 square wave (apu_test) and CH3 wave (audio_wave_test).
  const apu = boot('apu');
  apu.runFrame(0);
  const apuAudio = apu.getGraphicsSnapshot().audio;
  // Round 11 post-boot APU leaves CH1 active (inaudible $7FF frequency), so
  // the apu_test ROM adds CH2 on top: NR52 $F3 with CH1 and CH2 on.
  assert.deepEqual(apuAudio, { powered: true, nr52: 0xf3, nr50: 0x77, nr51: 0xff, channels: [true, true, false, false] });
  const wave = boot('audioWave');
  wave.runFrame(0);
  const waveAudio = wave.getGraphicsSnapshot().audio;
  assert.deepEqual(waveAudio, { powered: true, nr52: 0xf5, nr50: 0x77, nr51: 0x44, channels: [true, false, true, false] });
  apu.destroy();
  wave.destroy();
  slave.destroy();
});

function coreSnapshotState(gfx) {
  return {
    format: gfx.format,
    version: gfx.version,
    serial: gfx.serial,
    audio: gfx.audio,
    registers: gfx.registers,
  };
}

// ------------------------------------------------------------------ round 7: KEY1, PPU pipeline, DMA, boot ROM, ROM info

test('getGraphicsSnapshot exposes KEY1, PPU pipeline, DMA, boot ROM and ROM info without side effects', () => {
  // Double speed: KEY1 bit 7 set in the live snapshot; ROM info carries mapper/rumble.
  const ds = boot('doubleSpeed');
  for (let i = 0; i < 6; i++) ds.runFrame(0);
  const beforeSnap = ds.getDebugSnapshot();
  const beforeState = ds.saveState().state;
  let gfx = ds.getGraphicsSnapshot();
  assert.deepEqual(gfx.key1, { value: 0xfe, currentSpeed: true, prepare: false, cgb: true });
  assert.deepEqual(gfx.rom.mapper, { id: 'rom-only', name: 'ROM-only' });
  assert.equal(gfx.rom.rumble, false);
  assert.equal(gfx.rom.rumbleActive, false);
  assert.equal(gfx.rom.romBanks, 2);
  assert.deepEqual(ds.getDebugSnapshot(), beforeSnap, 'debug snapshot untouched');
  assert.equal(ds.saveState().state, beforeState, 'state blob untouched');
  ds.destroy();

  // Large MBC5 cart: mapper and save-RAM summary in ROM info.
  const large = boot('mbc5Large');
  for (let i = 0; i < 3; i++) large.runFrame(0);
  gfx = large.getGraphicsSnapshot();
  assert.equal(gfx.rom.mapper.name, 'MBC5');
  assert.equal(gfx.rom.romBanks, 512);
  assert.equal(gfx.rom.ramSize, 128 * 1024);
  assert.equal(gfx.rom.rumble, false);
  large.destroy();

  // PPU pipeline: stop inside mode 3 once the BG FIFO holds a fetched tile.
  const dmg = boot('dmg');
  for (let i = 0; i < 5; i++) dmg.runFrame(0);
  let active = null;
  for (let i = 0; i < 400 && !active; i++) {
    dmg.runSlice(0, 16);
    const probe = dmg.getGraphicsSnapshot();
    if (probe.registers.mode === 3 && probe.ppuTiming.bgFifoCount > 0) active = probe;
  }
  assert.ok(active, 'reached mode 3 with a non-empty BG FIFO');
  assert.ok(active.ppuTiming.bgFifoCount <= 16, `BG FIFO ${active.ppuTiming.bgFifoCount}`);
  assert.equal(active.ppuTiming.objFifoCount, 0);
  assert.ok(active.ppuTiming.mode3Length > 0, `mode 3 length ${active.ppuTiming.mode3Length}`);
  assert.ok(active.ppuTiming.firstPixelDot >= 80, `first pixel dot ${active.ppuTiming.firstPixelDot}`);
  assert.equal(typeof active.ppuTiming.bgFetcherStep, 'number');
  assert.equal(typeof active.ppuTiming.lcdOffDots, 'number');
  assert.equal(dmg.getGraphicsSnapshot().key1.value, 0xff, 'DMG KEY1 reads $FF');
  dmg.destroy();

  // HDMA/GDMA registers: hdma_gdma_test leaves HDMA1-4 pointing at $C020 -> $1920, HDMA5 idle ($FF).
  const hdma = boot('hdmaGdma');
  for (let i = 0; i < 15; i++) hdma.runFrame(0);
  gfx = hdma.getGraphicsSnapshot();
  assert.equal(gfx.dma.hdma1, 0xc0);
  assert.equal(gfx.dma.hdma2, 0x20);
  assert.equal(gfx.dma.hdma3, 0x19);
  assert.equal(gfx.dma.hdma4, 0x20);
  assert.equal(gfx.dma.hdmaSource, 0xc020);
  assert.equal(gfx.dma.hdmaDest, 0x1920);
  assert.equal(gfx.dma.hdma5, 0xff);
  assert.equal(gfx.dma.hdmaActive, false);
  assert.equal(gfx.key1.value, 0x7e);
  hdma.destroy();

  // Boot ROM: mapped with FF50 = $00 before the boot code runs; unmapped after its write.
  const booted = new GbAdapter({ system: GB, rom: ROMS.bootState, audio: true, bootRom: makeTestDmgBoot() });
  gfx = booted.getGraphicsSnapshot();
  assert.deepEqual(gfx.boot, { mapped: true, cgbActive: false, ff50: 0 });
  assert.equal(booted.getDebugSnapshot().bootRomActive, true);
  booted.runFrame(0);
  gfx = booted.getGraphicsSnapshot();
  assert.deepEqual(gfx.boot, { mapped: false, cgbActive: false, ff50: 1 });
  assert.equal(booted.getDebugSnapshot().bootRomActive, false);
  booted.destroy();
});

test('old GB save-state envelopes v1-v4 are accepted and load current v5 blobs', () => {
  const core = boot('dmg');
  core.runFrame(0);
  core.runFrame(0);
  const state = core.saveState();
  assert.equal(state.version, 5);

  for (const version of [1, 2, 3, 4, 5]) {
    core.runFrame(0);
    core.loadState({ ...state, version });
    const snap = core.getDebugSnapshot();
    assert.equal(snap.frames, state.frames, `envelope v${version} loads the v5 blob`);
    assert.equal(core.getGraphicsSnapshot().version, 5);
  }
  assert.throws(() => core.loadState({ ...state, version: 6 }), /Unsupported Game Boy save state version: 6/);
  assert.throws(() => core.loadState({ ...state, version: '5' }), /Unsupported Game Boy save state version: 5/);

  // A corrupt blob still leaves the running machine untouched.
  const snapBefore = core.getDebugSnapshot();
  const fbBefore = Array.from(core.getFramebuffer());
  const bad = base64ToBytes(state.state);
  bad[bad.length - 5] ^= 0x01;
  assert.throws(() => core.loadState({ ...state, state: bytesToBase64(bad) }), /save-state checksum mismatch/);
  assert.deepEqual(core.getDebugSnapshot(), snapBefore);
  assert.deepEqual(Array.from(core.getFramebuffer()), fbBefore);
  assert.equal(core.runFrame(0).stopped, 'frame');
});

test('legacy save-state blobs v1 and v3 load through the core converter and restore the old machine', () => {
  const rom = makeConvRom();
  for (const [layout, version, marker] of [[1, 1, 0x11], [33, 3, 0x33]]) {
    const blob = makeLegacyBlob(layout);
    const core = new GbAdapter({ system: GB, rom });
    const state = {
      system: 'gb',
      version,
      format: 'polycore-gb-wasm',
      romSize: rom.length,
      romHash: hashHex(fnv1a32(rom)),
      frames: 0,
      ticks: 0,
      state: bytesToBase64(blob),
    };
    core.loadState(state);

    const converted = base64ToBytes(core.saveState().state);
    assert.equal(String.fromCharCode(converted[0], converted[1], converted[2], converted[3]), 'PGB1');
    assert.equal(converted[4], 5, `v${version} blob converts to v5`);

    // CPU registers and flags.
    const snap = core.getDebugSnapshot();
    assert.deepEqual(snap.registers, { A: 0x42, F: 0xb0, B: 0x12, C: 0x34, D: 0x56, E: 0x78, H: 0x9a, L: 0xbc, PC: 0x0150, SP: 0xd000 });
    assert.equal(snap.ime, true);
    assert.equal(snap.halted, false);
    assert.deepEqual(snap.mapper, { id: 'mbc1', name: 'MBC1' });
    assert.deepEqual(snap.header, { cgbFlag: 0xff, cartType: 0x03, battery: true, rtc: false, rumble: false, romBanks: 2, ramSize: 8192 });

    // WRAM, HRAM, IO and cartridge RAM.
    assert.equal(core.readMemory(0xd234, 1)[0], 0x5c);
    assert.equal(core.readMemory(0xcfff, 1)[0], 0xa5);
    assert.equal(core.readMemory(0xff85, 1)[0], 0x77);
    assert.equal(core.readMemory(0xff86, 1)[0], marker);
    assert.equal(core.readMemory(0xff0f, 1)[0] & 0x1f, 0x05);
    assert.equal(core.readMemory(0xffff, 1)[0], 0x03);
    const sav = core.getSaveRam();
    assert.equal(sav.length, 8192);
    assert.equal(sav[0], 3);
    assert.equal(sav[42], 0x29);

    // PPU, VRAM/OAM, serial and PPU pipeline from the converted v5 layout.
    const gfx = core.getGraphicsSnapshot();
    assert.equal(gfx.format, 'pgb5');
    assert.equal(gfx.version, 5);
    assert.equal(gfx.registers.lcdc, 0x91);
    assert.equal(gfx.registers.mode, 1);
    assert.equal(gfx.registers.line, 34);
    assert.equal(gfx.registers.dot, 123);
    assert.equal(gfx.registers.scy, 0x11);
    assert.equal(gfx.registers.scx, 0x22);
    assert.equal(gfx.registers.lyc, 0x33);
    assert.equal(gfx.registers.bgp, 0xe4);
    assert.equal(gfx.vram[0], 0xaa);
    assert.equal(gfx.oam[0], 0x99);
    assert.equal(gfx.serial.sb, 0xab);
    assert.equal(gfx.audio.powered, true);
    assert.equal(gfx.ppuTiming.bgFifoCount, layout === 1 ? 0 : 6);

    // The converted v5 state saves and reloads as a regular state.
    const saved = core.saveState();
    core.runFrame(0);
    core.loadState(saved);
    assert.equal(core.readMemory(0xff86, 1)[0], marker);
    assert.equal(core.getDebugSnapshot().registers.PC, 0x0150);
    core.destroy();
  }

  // A legacy blob with a bad checksum fails and leaves the machine untouched.
  const bad = makeLegacyBlob(1);
  bad[bad.length - 1] ^= 0x01;
  const guarded = new GbAdapter({ system: GB, rom: makeConvRom() });
  guarded.runFrame(0);
  const before = guarded.saveState();
  assert.throws(() => guarded.loadState({ system: 'gb', version: 1, state: bytesToBase64(bad) }), /save-state checksum mismatch/);
  assert.deepEqual(guarded.saveState(), before);
  guarded.destroy();
});

// ------------------------------------------------------------------ round 8 peripherals

// Separate raw WASM instance for direct C API checks (SGB, IR, STOP, callbacks).
const rawWasm = await createGbCore();

function rawAlloc(bytes) {
  const ptr = rawWasm._malloc(bytes.length) >>> 0;
  assert.ok(ptr, 'malloc failed');
  rawWasm.HEAPU8.set(bytes, ptr);
  return ptr;
}

function rawLoadRomInto(core, rom) {
  const ptr = rawAlloc(rom);
  const ok = rawWasm._gb_load_rom(core, ptr, rom.length);
  rawWasm._free(ptr);
  assert.equal(ok, 1, rawWasm.UTF8ToString(rawWasm._gb_last_error(core)));
}

function rawLoadRom(rom) {
  const core = rawWasm._gb_create() >>> 0;
  assert.ok(core);
  rawLoadRomInto(core, rom);
  return core;
}

function rawSetBootRom(core, boot) {
  const ptr = rawAlloc(boot);
  const ok = rawWasm._gb_set_boot_rom(core, ptr, boot.length);
  rawWasm._free(ptr);
  assert.equal(ok, 1, rawWasm.UTF8ToString(rawWasm._gb_last_error(core)));
}

const rawRead = (core, addr) => rawWasm._gb_bus_read(core, addr) & 0xff;

function rawDebug(core, index) {
  const ptr = rawWasm._gb_debug_u32(core) >>> 2;
  return rawWasm.HEAPU32[ptr + index] >>> 0;
}

function rawRunFrame(core) {
  rawWasm._gb_run_frame_raw(core);
  rawWasm._gb_clear_audio(core);
}

function rawRunUntil(core, pred, maxFrames = 20) {
  for (let i = 0; i < maxFrames && !pred(); i++) rawRunFrame(core);
  return pred();
}

function rawSaveState(core) {
  const size = rawWasm._gb_save_state(core, 0, 0) >>> 0;
  assert.ok(size > 100000, `state size ${size}`);
  const ptr = rawWasm._malloc(size) >>> 0;
  try {
    rawWasm._gb_save_state(core, ptr, size);
    return rawWasm.HEAPU8.slice(ptr, ptr + size);
  } finally {
    rawWasm._free(ptr);
  }
}

function rawLoadState(core, bytes) {
  const ptr = rawAlloc(bytes);
  try {
    return rawWasm._gb_load_state(core, ptr, bytes.length);
  } finally {
    rawWasm._free(ptr);
  }
}

// JS port of make_sgb_boot() in systems/gb/tests/test_peripherals.cpp.
function makeSgbBoot(badChecksum = false) {
  const code = [
    0xf3, 0x31, 0xfe, 0xff, 0x21, 0x70, 0x00, 0x06, 0x06, 0xaf, 0xe0, 0x00, 0x3e, 0x30,
    0xe0, 0x00, 0xc5, 0x0e, 0x10, 0x7e, 0x23, 0xcd, 0x2f, 0x00, 0x0d, 0x20, 0xf8, 0xc1,
    0x3e, 0x20, 0xe0, 0x00, 0x3e, 0x30, 0xe0, 0x00, 0x05, 0x20, 0xe2, 0x01, 0x14, 0x00,
    0x3e, 0x01, 0xc3, 0xfe, 0x00, 0x57, 0x06, 0x08, 0x7a, 0xe6, 0x01, 0x28, 0x04, 0x3e,
    0x10, 0x18, 0x02, 0x3e, 0x20, 0xe0, 0x00, 0x3e, 0x30, 0xe0, 0x00, 0xcb, 0x3a, 0x05,
    0x20, 0xea, 0xc9,
  ];
  const boot = new Uint8Array(0x100);
  boot.set(code, 0);
  const content = new Uint8Array(84);
  for (let i = 0; i < 48; i++) content[i] = 0x10 + i;
  content[0x42] = 0x03;
  content[0x47] = 0x33;
  for (let p = 0; p < 6; p++) {
    const dst = 0x70 + p * 16;
    boot[dst] = 0xf1 + p * 2;
    let sum = 0;
    for (let i = 0; i < 14; i++) {
      boot[dst + 2 + i] = content[p * 14 + i];
      sum = (sum + boot[dst + 2 + i]) & 0xff;
    }
    boot[dst + 1] = sum;
  }
  if (badChecksum) boot[0x71] ^= 0x01;
  boot[0xfe] = 0xe0;
  boot[0xff] = 0x50;
  return boot;
}

test('round 8 SGB: boot-ROM handshake, packets, palettes/attributes and frame', () => {
  const core = rawWasm._gb_create() >>> 0;
  assert.equal(rawWasm._gb_set_sgb(core, 1), 1);
  assert.equal(rawWasm._gb_sgb_hardware(core), 1);
  assert.equal(rawWasm._gb_sgb_active(core), 0);
  rawSetBootRom(core, makeSgbBoot());
  rawLoadRomInto(core, ROMS.sgb);
  const done = rawRunUntil(
    core,
    () => rawWasm._gb_sgb_command_count(core) === 9 && rawRead(core, 0xc010) === 0x5a,
    25,
  );
  assert.equal(done, true);
  rawRunFrame(core);
  rawRunFrame(core);
  assert.equal(rawWasm._gb_sgb_active(core), 1);
  assert.equal(rawWasm._gb_sgb_mask_mode(core), 0);
  assert.equal(rawWasm._gb_sgb_last_command(core), 0x17);
  assert.equal(rawWasm._gb_sgb_sound(core) >>> 0, 0x44332211);
  assert.equal(rawWasm._gb_sgb_palette(core, 0, 1), 0x7c00);
  assert.equal(rawWasm._gb_sgb_palette(core, 0, 2), 0x7fff);
  assert.equal(rawWasm._gb_sgb_palette(core, 0, 3), 0x03e0);
  assert.equal(rawWasm._gb_sgb_palette(core, 1, 0), 0x001f);
  assert.equal(rawWasm._gb_sgb_palette(core, 1, 1), 0x03ff);
  assert.equal(rawWasm._gb_sgb_palette(core, 1, 2), 0x7fe0);
  assert.equal(rawWasm._gb_sgb_palette(core, 2, 1), 0x7fff);
  assert.equal(rawWasm._gb_sgb_palette(core, 3, 1), 0x7fe0);
  assert.equal(rawWasm._gb_sgb_palette(core, 3, 3), 0x03ff);
  assert.equal(rawWasm._gb_sgb_palette(core, 4, 0), -1);
  assert.equal(rawWasm._gb_sgb_attribute(core, 0, 0), 0);
  assert.equal(rawWasm._gb_sgb_attribute(core, 1, 0), 1);
  assert.equal(rawWasm._gb_sgb_attribute(core, 2, 0), 2);
  assert.equal(rawWasm._gb_sgb_attribute(core, 3, 0), 3);
  assert.equal(rawWasm._gb_sgb_attribute(core, 6, 5), 3);
  assert.equal(rawWasm._gb_sgb_attribute(core, 7, 5), 0);
  assert.equal(rawWasm._gb_sgb_attribute(core, 8, 1), 3);
  assert.equal(rawWasm._gb_sgb_attribute(core, 9, 4), 1);
  assert.equal(rawWasm._gb_sgb_attribute(core, 20, 0), -1);
  const d9 = rawDebug(core, 9);
  assert.ok((d9 & (1 << 1)) !== 0, 'SGB hardware flag');
  assert.ok((d9 & (1 << 2)) !== 0, 'SGB active flag');
  const fb = rawWasm._gb_framebuffer(core) >>> 2;
  const px = rawWasm.HEAPU32;
  assert.equal(px[fb + 0] >>> 0, 0xff0000ff);
  assert.equal(px[fb + 8] >>> 0, 0xff00ffff);
  assert.equal(px[fb + 16] >>> 0, 0xffffffff);
  assert.equal(px[fb + 8 * 160] >>> 0, 0xff00ff00);

  const blob = rawSaveState(core);
  assert.equal(blob[4], 5);
  const old = Uint8Array.from(blob);
  old[4] = 3;
  assert.equal(rawLoadState(core, old), 0);
  assert.match(rawWasm.UTF8ToString(rawWasm._gb_last_error(core)), /save-state checksum mismatch/);
  assert.equal(rawLoadState(core, blob), 1);
  rawWasm._gb_destroy(core);

  // Without a boot ROM an explicit gb_set_sgb(1) enables SGB directly and
  // accepts commands without the header handshake (round 16).
  const noBoot = rawWasm._gb_create() >>> 0;
  assert.equal(rawWasm._gb_set_sgb(noBoot, 1), 1);
  rawLoadRomInto(noBoot, ROMS.sgb);
  assert.equal(rawWasm._gb_sgb_active(noBoot), 1);
  rawRunFrame(noBoot);
  rawRunFrame(noBoot);
  rawRunFrame(noBoot);
  assert.equal(rawWasm._gb_sgb_active(noBoot), 1);
  assert.equal(rawWasm._gb_sgb_command_count(noBoot), 9);
  assert.equal(rawWasm._gb_sgb_last_command(noBoot), 0x17);
  rawWasm._gb_destroy(noBoot);
});

test('round 8 rumble: MBC5 rumble ROM prints RUMBLEOK and fires the callback', () => {
  const { core, serial } = serialBoot('rumble');
  assert.equal(core.getDebugSnapshot().header.rumble, true);
  assert.equal(runUntilSerial(core, serial, 'RUMBLEOK', 10), 'RUMBLEOK');
  assert.equal(core.readMemory(0xc010, 1)[0], 0x5a);
  core.destroy();

  const raw = rawLoadRom(ROMS.rumble);
  assert.ok((rawDebug(raw, 8) & (1 << 18)) !== 0, 'rumble header flag');
  assert.equal(rawWasm._gb_rumble_active(raw), 0);
  const events = [];
  const cb = rawWasm.addFunction((_user, active) => {
    events.push(active & 1);
  }, 'vii');
  rawWasm._gb_set_rumble_callback(raw, 0, cb);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a && events.length === 4, 10);
  assert.equal(done, true);
  assert.deepEqual(events, [1, 0, 1, 0]);
  assert.equal(rawWasm._gb_rumble_active(raw), 0);
  rawWasm._gb_set_rumble_callback(raw, 0, 0);
  rawWasm.removeFunction(cb);
  rawWasm._gb_destroy(raw);
});

test('round 8 GBC IR: FF56 state, coupling and two cores running ir_test.gb', () => {
  const cgb = rawLoadRom(ROMS.cgb);
  assert.equal(rawWasm._gb_is_cgb(cgb), 1);
  assert.equal(rawRead(cgb, 0xff56), 0x3e);
  rawWasm._gb_bus_write(cgb, 0xff56, 0xc0);
  assert.equal(rawRead(cgb, 0xff56), 0xfe);
  rawWasm._gb_bus_write(cgb, 0xff56, 0x01);
  assert.equal(rawRead(cgb, 0xff56), 0x3f);
  rawWasm._gb_destroy(cgb);

  const dmg = rawLoadRom(ROMS.dmg);
  assert.equal(rawRead(dmg, 0xff56), 0xff);
  const a = rawLoadRom(ROMS.cgb);
  const b = rawLoadRom(ROMS.cgb);
  assert.equal(rawWasm._gb_ir_connect(dmg, a), 0);
  assert.equal(rawWasm._gb_ir_connect(a, a), 0);
  assert.equal(rawWasm._gb_ir_connect(a, b), 1);
  rawWasm._gb_bus_write(a, 0xff56, 0xc1);
  rawWasm._gb_bus_write(b, 0xff56, 0xc0);
  rawWasm._gb_step_instruction(b);
  assert.equal(rawRead(b, 0xff56) & 0x02, 0x00);
  assert.ok((rawDebug(a, 9) & (1 << 7)) !== 0, 'A LED on flag');
  assert.ok((rawDebug(b, 9) & (1 << 8)) !== 0, 'B light flag');
  assert.equal(rawWasm._gb_ir_disconnect(a), 1);
  rawWasm._gb_bus_write(a, 0xff56, 0xc0);
  rawWasm._gb_bus_write(a, 0xff56, 0xc1);
  rawWasm._gb_step_instruction(b);
  assert.equal(rawRead(b, 0xff56) & 0x02, 0x02);
  rawWasm._gb_destroy(a);
  rawWasm._gb_destroy(b);
  rawWasm._gb_destroy(dmg);

  const master = rawLoadRom(ROMS.ir);
  const slave = rawLoadRom(ROMS.ir);
  assert.equal(rawWasm._gb_is_cgb(master), 1);
  assert.equal(rawWasm._gb_is_cgb(slave), 1);
  assert.equal(rawWasm._gb_ir_connect(master, slave), 1);
  rawWasm._gb_set_buttons(master, 0x80); // Start selects the master role
  let masterCycles = 0;
  let slaveCycles = 0;
  let guard = 0;
  while (guard++ < 200000) {
    if ((guard & 63) === 0 && rawRead(master, 0xc010) === 0x5a && rawRead(slave, 0xc010) === 0x5a) break;
    if (masterCycles <= slaveCycles) masterCycles += rawWasm._gb_step_instruction(master);
    else slaveCycles += rawWasm._gb_step_instruction(slave);
  }
  assert.equal(rawRead(master, 0xc000), 0x5a);
  assert.equal(rawRead(master, 0xc001), 0x5a);
  assert.equal(rawRead(master, 0xc010), 0x5a);
  assert.equal(rawRead(slave, 0xc000), 0xa5);
  assert.equal(rawRead(slave, 0xc001), 0x5a);
  assert.equal(rawRead(slave, 0xc010), 0x5a);
  assert.ok(masterCycles > 10000 && masterCycles < 400000, `master cycles ${masterCycles}`);
  rawWasm._gb_destroy(master);
  rawWasm._gb_destroy(slave);
});

test('round 8 STOP: DMG halt waits for joypad and save-state v4 restores it', () => {
  const core = rawLoadRom(ROMS.stop);
  rawRunFrame(core);
  assert.equal(rawRead(core, 0xc000), 0x01);
  assert.equal(rawRead(core, 0xc001), 0x00);
  assert.ok((rawDebug(core, 9) & (1 << 5)) !== 0, 'DMG STOP halt flag');
  assert.ok((rawDebug(core, 9) & (1 << 4)) === 0, 'no speed-switch wait');
  const divBefore = rawRead(core, 0xff04);
  for (let i = 0; i < 20; i++) rawWasm._gb_step_instruction(core);
  assert.equal(rawRead(core, 0xff04), divBefore);
  assert.ok((rawDebug(core, 9) & (1 << 5)) !== 0, 'still halted after steps');

  const blob = rawSaveState(core);
  assert.equal(blob[4], 5);
  rawWasm._gb_set_buttons(core, 0x10); // A wakes the DMG core
  for (let i = 0; i < 6 && rawRead(core, 0xc001) !== 0x5a; i++) rawRunFrame(core);
  assert.equal(rawRead(core, 0xc001), 0x5a);
  assert.equal(rawRead(core, 0xc010), 0x5a);
  assert.ok((rawDebug(core, 9) & (1 << 5)) === 0, 'halt cleared after wake');

  const restored = rawLoadRom(ROMS.stop);
  assert.equal(rawLoadState(restored, blob), 1);
  assert.ok((rawDebug(restored, 9) & (1 << 5)) !== 0, 'restored halt flag');
  assert.equal(rawRead(restored, 0xc001), 0x00);
  rawWasm._gb_set_buttons(restored, 0x20); // B wakes it instead
  for (let i = 0; i < 6 && rawRead(restored, 0xc001) !== 0x5a; i++) rawRunFrame(restored);
  assert.equal(rawRead(restored, 0xc001), 0x5a);
  rawWasm._gb_destroy(core);
  rawWasm._gb_destroy(restored);
});

test('round 8 MBC1M: hardened detection, serial ROM and raw debug flags', () => {
  const { core, serial } = serialBoot('mbc1m');
  assert.equal(runUntilSerial(core, serial, 'MBC1MOK', 10), 'MBC1MOK');
  assert.equal(core.readMemory(0xc010, 1)[0], 0x5a);
  assert.equal(core.readMemory(0x4800, 1)[0], 0x0f);
  assert.deepEqual(core.getDebugSnapshot().mapper, { id: 'mbc1m', name: 'MBC1M' });
  assert.equal(core.getDebugSnapshot().mbc1Multicart, true);
  core.destroy();

  const raw = rawLoadRom(ROMS.mbc1m);
  assert.equal(rawWasm._gb_mbc1_multicart(raw), 1);
  assert.equal(rawDebug(raw, 5), 1);
  assert.ok((rawDebug(raw, 9) & (1 << 3)) !== 0, 'MBC1M flag');
  rawWasm._gb_destroy(raw);
  const normal = rawLoadRom(ROMS.mbc1);
  assert.equal(rawWasm._gb_mbc1_multicart(normal), 0);
  rawWasm._gb_destroy(normal);
});

// ------------------------------------------------------------------ round 9 mappers

function cameraExpected(levelFn) {
  const out = new Uint8Array(3584);
  for (let ty = 0; ty < 14; ty++) {
    for (let tx = 0; tx < 16; tx++) {
      const base = (ty * 16 + tx) * 16;
      for (let row = 0; row < 8; row++) {
        let low = 0;
        let high = 0;
        for (let col = 0; col < 8; col++) {
          const px = levelFn(tx * 8 + col, ty * 8 + row) & 3;
          const bit = 0x80 >> col;
          if (px & 1) low |= bit;
          if (px & 2) high |= bit;
        }
        out[base + row * 2] = low;
        out[base + row * 2 + 1] = high;
      }
    }
  }
  return out;
}

test('round 9 HuC1: MBC1 banking, IR stub and save-state v5 checksum guard', () => {
  const raw = rawLoadRom(ROMS.huc1);
  rawWasm._gb_set_huc1_ir_light(raw, 1);
  assert.equal(rawWasm._gb_huc1_ir_light(raw), 1);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a, 12);
  assert.equal(done, true);
  assert.equal(rawRead(raw, 0xa000), 0x11);
  assert.equal(rawWasm._gb_huc1_ir_mode(raw), 0);
  assert.equal(rawWasm._gb_huc1_ir_led(raw), 1);
  assert.equal(rawWasm._gb_huc1_ir_light(raw), 1);
  assert.equal(rawDebug(raw, 5), 7);
  const d10 = rawDebug(raw, 10);
  assert.ok((d10 & (1 << 1)) !== 0, 'HuC1 LED flag');
  assert.ok((d10 & (1 << 2)) !== 0, 'HuC1 light flag');
  const blob = rawSaveState(raw);
  assert.equal(blob[4], 5);
  for (const version of [1, 2, 3, 4]) {
    const old = Uint8Array.from(blob);
    old[4] = version;
    assert.equal(rawLoadState(raw, old), 0);
    assert.match(rawWasm.UTF8ToString(rawWasm._gb_last_error(raw)), /save-state checksum mismatch/);
  }
  assert.equal(rawLoadState(raw, blob), 1);
  rawWasm._gb_destroy(raw);
});

test('round 9 HuC3: banking, RTC command registers, host clock and IR stub', () => {
  const raw = rawWasm._gb_create() >>> 0;
  let fakeNow = 1700000000;
  const timeFn = rawWasm.addFunction(() => fakeNow, 'ii');
  rawWasm._gb_set_time_source(raw, 0, timeFn);
  rawLoadRomInto(raw, ROMS.huc3);
  fakeNow += 86400 + 123 * 60; // 1 day + 123 minutes after load
  rawWasm._gb_set_huc3_ir_light(raw, 1);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a, 25);
  assert.equal(done, true);
  assert.equal(rawWasm._gb_huc3_ir_mode(raw), 1);
  assert.equal(rawWasm._gb_huc3_ir_led(raw), 1);
  assert.equal(rawWasm._gb_huc3_ir_light(raw), 1);
  assert.equal(rawRead(raw, 0xa000), 0x91);
  assert.equal(rawWasm._gb_huc3_rtc_minutes(raw), 45);
  assert.equal(rawWasm._gb_huc3_rtc_days(raw), 2);
  assert.equal(rawWasm._gb_huc3_register(raw, 0), 0x0d);
  assert.equal(rawWasm._gb_huc3_register(raw, 3), 2);
  assert.equal(rawWasm._gb_huc3_register(raw, 256), -1);
  assert.equal(rawDebug(raw, 5), 8);
  const d10 = rawDebug(raw, 10);
  assert.ok((d10 & (1 << 3)) !== 0, 'HuC3 IR mode flag');
  assert.ok((d10 & (1 << 4)) !== 0, 'HuC3 LED flag');
  assert.ok((d10 & (1 << 5)) !== 0, 'HuC3 light flag');
  rawWasm.removeFunction(timeFn);
  rawWasm._gb_destroy(raw);
});

test('round 9 MMM01: footer header, boot mapping, unlock and RAM banking', () => {
  const raw = rawLoadRom(ROMS.mmm01);
  assert.equal(rawWasm._gb_mmm01_mapped(raw), 0);
  assert.equal(rawWasm._gb_mmm01_header_offset(raw), 512 * 1024 - 0x8000);
  assert.equal(rawDebug(raw, 5), 9);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a, 12);
  assert.equal(done, true);
  assert.equal(rawWasm._gb_mmm01_mapped(raw), 1);
  assert.ok((rawDebug(raw, 10) & (1 << 6)) !== 0, 'MMM01 mapped flag');
  rawWasm._gb_destroy(raw);
});

test('round 9 TAMA5: 4-bit ports, RTC, MCU commands and rejection', () => {
  const raw = rawWasm._gb_create() >>> 0;
  const fakeNow = 946684800 + 86400 + 3 * 3600 + 4 * 60 + 5; // 2000-01-02 03:04:05 UTC
  const timeFn = rawWasm.addFunction(() => fakeNow, 'ii');
  rawWasm._gb_set_time_source(raw, 0, timeFn);
  rawLoadRomInto(raw, ROMS.tama5);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a, 25);
  assert.equal(done, true);
  assert.equal(rawWasm._gb_tama5_rejections(raw), 2);
  assert.equal(rawWasm._gb_tama5_last_rejected(raw), 0x43);
  assert.equal(rawWasm._gb_tama5_rtc_nibble(raw, 0, 2), 5);
  assert.equal(rawWasm._gb_tama5_rtc_nibble(raw, 0, 3), 2);
  assert.equal(rawWasm._gb_tama5_rtc_nibble(raw, 4, 0), -1);
  assert.equal(rawDebug(raw, 5), 10);
  rawWasm.removeFunction(timeFn);
  rawWasm._gb_destroy(raw);
});

test('round 9 MBC7: accelerometer callback, rumble bit, 93C56 EEPROM and ROM', () => {
  const raw = rawLoadRom(ROMS.mbc7);
  let accelCalls = 0;
  const accelFn = rawWasm.addFunction((_user, xPtr, yPtr) => {
    rawWasm.HEAPU16[xPtr >>> 1] = 0x1234;
    rawWasm.HEAPU16[yPtr >>> 1] = 0xabcd;
    accelCalls++;
  }, 'viii');
  rawWasm._gb_set_accelerometer_callback(raw, 0, accelFn);
  const events = [];
  const rumbleFn = rawWasm.addFunction((_user, active) => {
    events.push(active & 1);
  }, 'vii');
  rawWasm._gb_set_rumble_callback(raw, 0, rumbleFn);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a, 10);
  assert.equal(done, true);
  assert.equal(rawRead(raw, 0xc000), 0x34);
  assert.equal(rawRead(raw, 0xc001), 0x12);
  assert.equal(rawRead(raw, 0xc002), 0xcd);
  assert.equal(rawRead(raw, 0xc003), 0xab);
  assert.equal(rawRead(raw, 0xc004), 0xca);
  assert.equal(rawRead(raw, 0xc005), 0xfe);
  assert.equal(accelCalls, 1);
  assert.equal(rawWasm._gb_mbc7_accel_x(raw), 0x1234);
  assert.equal(rawWasm._gb_mbc7_accel_y(raw), 0xabcd);
  assert.equal(rawWasm._gb_mbc7_latched(raw), 1);
  assert.equal(rawWasm._gb_mbc7_eeprom_size(raw), 256);
  assert.equal(rawWasm._gb_mbc7_eeprom_byte(raw, 10), 0xfe);
  assert.equal(rawWasm._gb_mbc7_eeprom_byte(raw, 11), 0xca);
  assert.equal(rawWasm._gb_mbc7_eeprom_byte(raw, 256), -1);
  assert.equal(rawWasm._gb_mbc7_eeprom_ewen(raw), 1);
  assert.equal(rawWasm._gb_rumble_active(raw), 0);
  assert.deepEqual(events, [1, 0]);
  assert.equal(rawDebug(raw, 5), 6);
  assert.ok((rawDebug(raw, 9) & (1 << 9)) !== 0, 'MBC7 mapper flag');
  const d10 = rawDebug(raw, 10);
  assert.ok((d10 & (1 << 7)) !== 0, 'MBC7 latched flag');
  assert.ok((d10 & (1 << 8)) === 0, 'MBC7 rumble off flag');
  assert.ok((d10 & (1 << 11)) !== 0, 'MBC7 EWEN flag');
  assert.equal(rawDebug(raw, 11), (0x1234 | (0xabcd << 16)) >>> 0);
  rawWasm._gb_set_accelerometer_callback(raw, 0, 0);
  rawWasm._gb_set_rumble_callback(raw, 0, 0);
  rawWasm.removeFunction(accelFn);
  rawWasm.removeFunction(rumbleFn);
  rawWasm._gb_destroy(raw);
});

test('round 9 Game Boy Camera: mock image callback, capture timing and rejection', () => {
  const raw = rawLoadRom(ROMS.camera);
  let cameraCalls = 0;
  const cameraFn = rawWasm.addFunction((_user, ptr, width, height) => {
    cameraCalls++;
    const heap = rawWasm.HEAPU8;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) heap[ptr + y * width + x] = (x + 2 * y) & 3;
    }
  }, 'viiii');
  rawWasm._gb_set_camera_image_callback(raw, 0, cameraFn);
  const done = rawRunUntil(raw, () => rawRead(raw, 0xc010) === 0x5a, 14);
  assert.equal(done, true);
  assert.equal(cameraCalls, 1);
  assert.equal(rawWasm._gb_camera_active(raw), 0);
  assert.equal(rawWasm._gb_camera_total(raw), 32446);
  assert.equal(rawWasm._gb_camera_remaining(raw), 0);
  assert.equal(rawWasm._gb_camera_rejections(raw), 0);
  assert.equal(rawWasm._gb_camera_last_rejected(raw), 0);
  const expected = cameraExpected((x, y) => (x + 2 * y) & 3);
  assert.equal(rawRead(raw, 0xc000), expected[0]);
  assert.equal(rawRead(raw, 0xc001), expected[1]);
  assert.equal(rawRead(raw, 0xc002), expected[3583]);
  assert.equal(rawDebug(raw, 5), 11);
  const d10 = rawDebug(raw, 10);
  assert.ok((d10 & (1 << 9)) === 0, 'camera regs deselected after capture');
  assert.ok((d10 & (1 << 10)) === 0, 'camera idle flag');
  rawWasm._gb_set_camera_image_callback(raw, 0, 0);
  rawWasm.removeFunction(cameraFn);
  rawWasm._gb_destroy(raw);
});

// ------------------------------------------------------------------ round 8/9: adapter mappers, v5 state and debugger fields

test('adapter reports MBC1M, HuC1, HuC3, MMM01, TAMA5, MBC7, Camera and MBC6 mapper names', () => {
  const cases = [
    ['mbc1m', 'mbc1m', 'MBC1M'],
    ['huc1', 'huc1', 'HuC1'],
    ['huc3', 'huc3', 'HuC3'],
    ['mmm01', 'mmm01', 'MMM01'],
    ['tama5', 'tama5', 'TAMA5'],
    ['mbc7', 'mbc7', 'MBC7'],
    ['camera', 'camera', 'Game Boy Camera'],
    ['mbc6', 'mbc6', 'MBC6'],
  ];
  for (const [rom, id, name] of cases) {
    const core = new GbAdapter({ system: GB, rom: ROMS[rom] });
    const snap = core.getDebugSnapshot();
    assert.deepEqual(snap.mapper, { id, name }, `${rom} mapper name`);
    assert.equal(snap.mapper.name.startsWith('Unknown'), false);
    if (rom === 'mbc1m') assert.equal(snap.mbc1Multicart, true);
    const gfx = core.getGraphicsSnapshot();
    assert.deepEqual(gfx.rom.mapper, { id, name });
    core.destroy();
  }
});

test('round 8 SGB via adapter: option, boot handshake and debugger fields (PAL set, attributes, MASK_EN)', () => {
  const sgb = new GbAdapter({ system: GB, rom: ROMS.sgb, sgb: true, bootRom: makeSgbBoot() });
  let done = false;
  for (let i = 0; i < 25 && !done; i++) {
    sgb.runFrame(0);
    done = sgb.readMemory(0xc010, 1)[0] === 0x5a;
  }
  assert.equal(done, true);
  sgb.runFrame(0);
  const snap = sgb.getDebugSnapshot();
  assert.deepEqual(snap.sgb, { hardware: true, active: true });
  const gfx = sgb.getGraphicsSnapshot();
  assert.equal(gfx.sgb.hardware, true);
  assert.equal(gfx.sgb.active, true);
  assert.equal(gfx.sgb.maskMode, 0);
  assert.equal(gfx.sgb.commandCount, 9);
  assert.equal(gfx.sgb.lastCommand, 0x17);
  assert.equal(gfx.sgb.sound, 0x44332211);
  assert.equal(gfx.sgb.palettes.length, 4);
  assert.equal(gfx.sgb.palettes[0].length, 4);
  assert.equal(gfx.sgb.palettes[0][1], 0x7c00);
  assert.equal(gfx.sgb.palettes[0][2], 0x7fff);
  assert.equal(gfx.sgb.palettes[0][3], 0x03e0);
  assert.equal(gfx.sgb.palettes[1][0], 0x001f);
  assert.equal(gfx.sgb.palettes[1][1], 0x03ff);
  assert.equal(gfx.sgb.palettes[3][3], 0x03ff);
  assert.equal(gfx.sgb.attributes.length, 20 * 18);
  assert.equal(gfx.sgb.attributes[0], 0);
  assert.equal(gfx.sgb.attributes[1], 1);
  assert.equal(gfx.sgb.attributes[2], 2);
  assert.equal(gfx.sgb.attributes[3], 3);
  assert.equal(gfx.sgb.attributes[5 * 20 + 6], 3);
  assert.equal(gfx.sgb.attributes[5 * 20 + 7], 0);
  assert.equal(gfx.sgb.attributes[1 * 20 + 8], 3);
  assert.equal(gfx.sgb.attributes[4 * 20 + 9], 1);
  sgb.destroy();

  // Without the option the SGB hardware stays off.
  const plain = new GbAdapter({ system: GB, rom: ROMS.sgb });
  assert.deepEqual(plain.getDebugSnapshot().sgb, { hardware: false, active: false });
  plain.destroy();
});

test('round 8 rumble and IR port fields: MBC5 output, FF56 sender/receiver and save-state v5', () => {
  const events = [];
  const rumble = new GbAdapter({ system: GB, rom: ROMS.rumble, onSerialByte: (b) => events.push(b) });
  assert.deepEqual(rumble.getDebugSnapshot().mapper, { id: 'mbc5', name: 'MBC5' });
  assert.equal(rumble.getDebugSnapshot().header.rumble, true);
  // The round-10 rumble ROM holds the motor on for the first pulse across
  // several frames, then switches it off and pulses once more.
  let onFrames = 0;
  let done = false;
  for (let i = 0; i < 40 && !done; i++) {
    rumble.runFrame(0);
    if (rumble.getDebugSnapshot().rumbleActive) onFrames++;
    done = rumble.readMemory(0xc010, 1)[0] === 0x5a && !rumble.getDebugSnapshot().rumbleActive;
  }
  assert.equal(done, true, 'rumble ROM reached RUMBLEOK and switched the motor off');
  assert.ok(onFrames >= 3, `MBC5 rumble output stayed on across frames (${onFrames})`);
  assert.equal(rumble.getDebugSnapshot().rumbleActive, false);
  const rumbleGfx = rumble.getGraphicsSnapshot();
  assert.deepEqual(rumbleGfx.rumble, { active: false, mbc5: true, mbc7: false, header: true });
  assert.equal(rumbleGfx.rom.rumbleActive, false);
  rumble.destroy();

  const cgb = new GbAdapter({ system: GB, rom: ROMS.cgb });
  assert.deepEqual(cgb.getDebugSnapshot().ir, { ledOn: false, receivingLight: false });
  const gfx = cgb.getGraphicsSnapshot();
  assert.equal(gfx.ir.ledOn, false);
  assert.equal(gfx.ir.receivingLight, false);
  assert.deepEqual(gfx.ir.huc1, { mode: false, led: false, light: false });
  assert.deepEqual(gfx.ir.huc3, { mode: false, led: false, light: false });
  assert.equal(cgb.saveState().version, 5);
  cgb.destroy();
});

test('round 9 MBC7 via adapter: sensor X/Y, rumble flag, EEPROM state and v5 save-state roundtrip', () => {
  const core = new GbAdapter({ system: GB, rom: ROMS.mbc7 });
  assert.deepEqual(core.getDebugSnapshot().mapper, { id: 'mbc7', name: 'MBC7' });
  core.setAccelerometer(0x1234, 0xabcd);
  let done = false;
  for (let i = 0; i < 10 && !done; i++) {
    core.runFrame(0);
    done = core.readMemory(0xc010, 1)[0] === 0x5a;
  }
  assert.equal(done, true);
  assert.deepEqual([...core.readMemory(0xc000, 6)], [0x34, 0x12, 0xcd, 0xab, 0xca, 0xfe]);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.mbc7, {
    present: true,
    latched: true,
    rumble: false,
    eepromEwen: true,
    accelX: 0x1234,
    accelY: 0xabcd,
  });
  const gfx = core.getGraphicsSnapshot();
  assert.equal(gfx.mbc7.present, true);
  assert.equal(gfx.mbc7.latched, true);
  assert.equal(gfx.mbc7.rumble, false);
  assert.equal(gfx.mbc7.eepromEwen, true);
  assert.equal(gfx.mbc7.eepromSize, 256);
  assert.equal(gfx.mbc7.eeprom.length, 256);
  assert.equal(gfx.mbc7.eeprom[10], 0xfe);
  assert.equal(gfx.mbc7.eeprom[11], 0xca);
  assert.equal(gfx.mbc7.accelX, 0x1234);
  assert.equal(gfx.mbc7.accelY, 0xabcd);
  assert.deepEqual(gfx.rumble, { active: false, mbc5: false, mbc7: false, header: true });
  assert.equal(gfx.camera.present, false);

  // Save-state v5 restores the latched sensor values and the EEPROM contents.
  const state = core.saveState();
  assert.equal(state.version, 5);
  assert.equal(base64ToBytes(state.state)[4], 5);
  core.runFrame(0);
  const restored = new GbAdapter({ system: GB, rom: ROMS.mbc7 });
  restored.loadState(state);
  const rsnap = restored.getDebugSnapshot();
  assert.equal(rsnap.mbc7.latched, true);
  assert.equal(rsnap.mbc7.eepromEwen, true);
  assert.equal(rsnap.mbc7.accelX, 0x1234);
  assert.equal(rsnap.mbc7.accelY, 0xabcd);
  const rgfx = restored.getGraphicsSnapshot();
  assert.equal(rgfx.mbc7.eeprom[10], 0xfe);
  assert.equal(rgfx.mbc7.eeprom[11], 0xca);
  restored.destroy();
  core.destroy();
});

test('round 9 Camera via adapter: capture status, registers, mock image and mapper name', () => {
  const cam = new GbAdapter({ system: GB, rom: ROMS.camera });
  assert.deepEqual(cam.getDebugSnapshot().mapper, { id: 'camera', name: 'Game Boy Camera' });
  let done = false;
  for (let i = 0; i < 14 && !done; i++) {
    cam.runFrame(0);
    done = cam.readMemory(0xc010, 1)[0] === 0x5a;
  }
  assert.equal(done, true);
  const snap = cam.getDebugSnapshot();
  assert.equal(snap.camera.busy, false);
  assert.equal(snap.camera.regsSelected, false);
  const gfx = cam.getGraphicsSnapshot();
  assert.equal(gfx.camera.present, true);
  assert.equal(gfx.camera.busy, false);
  assert.equal(gfx.camera.regsSelected, false);
  assert.equal(gfx.camera.total, 32446);
  assert.equal(gfx.camera.remaining, 0);
  assert.equal(gfx.camera.rejections, 0);
  assert.equal(gfx.camera.lastRejected, 0);
  assert.equal(gfx.camera.registers.length, 0x36);
  assert.equal(gfx.camera.registers[0], 0x03);
  assert.equal(gfx.camera.registers[1], 0x80);
  assert.equal(gfx.camera.imageWidth, 128);
  assert.equal(gfx.camera.imageHeight, 112);
  assert.equal(gfx.camera.image instanceof Uint8Array, true);
  assert.equal(gfx.camera.image.length, 128 * 112);
  // Deterministic mock block pattern: ((x/16) + (y/16)) & 3.
  assert.equal(gfx.camera.image[0], 0);
  assert.equal(gfx.camera.image[16], 1);
  assert.equal(gfx.camera.image[16 * 128], 1);
  assert.equal(gfx.camera.image[16 * 128 + 16], 2);
  assert.equal(gfx.camera.image[48 * 128 + 48], 2);
  // Returned image is a copy.
  gfx.camera.image.fill(3);
  assert.equal(cam.getGraphicsSnapshot().camera.image[0], 0);
  cam.destroy();
});

test('round 10 MBC6 via adapter: mapper name, debug flags bits 12-14, snapshot and v5 save-state', () => {
  const core = new GbAdapter({ system: GB, rom: ROMS.mbc6 });
  const bootSnap = core.getDebugSnapshot();
  assert.deepEqual(bootSnap.mapper, { id: 'mbc6', name: 'MBC6' });
  assert.deepEqual(bootSnap.mbc6, { present: true, flashEnabled: false, flashWriteEnabled: false, sector0Protected: false });
  assert.equal(bootSnap.header.cartType, 0x20);
  assert.equal(bootSnap.header.romBanks, 64);
  assert.equal(bootSnap.header.ramSize, 32768);
  let done = false;
  for (let i = 0; i < 20 && !done; i++) {
    core.runFrame(0);
    done = core.readMemory(0xc010, 1)[0] === 0x5a;
  }
  assert.equal(done, true);
  const snap = core.getDebugSnapshot();
  assert.deepEqual(snap.mbc6, { present: true, flashEnabled: true, flashWriteEnabled: true, sector0Protected: false });
  const gfx = core.getGraphicsSnapshot();
  assert.equal(gfx.format, 'pgb5');
  assert.equal(gfx.version, 5);
  assert.deepEqual(gfx.rom.mapper, { id: 'mbc6', name: 'MBC6' });
  assert.equal(gfx.mbc6.present, true);
  assert.equal(gfx.mbc6.flashEnabled, snap.mbc6.flashEnabled);
  assert.equal(gfx.mbc6.flashWriteEnabled, snap.mbc6.flashWriteEnabled);
  assert.equal(gfx.mbc6.sector0Protected, snap.mbc6.sector0Protected);
  // Round 50 live flash operation fields from the C API getters.
  assert.equal(gfx.mbc6.busy, false);
  assert.equal(gfx.mbc6.remaining, 0);
  assert.equal(gfx.mbc6.timeout, false);
  assert.equal(gfx.mbc6.mode, 0);
  assert.equal(gfx.mbc6.pendingOp, 0);
  assert.equal(gfx.mbc6.togglePhase, 1);
  // The MBC6 flash tail is skipped: the parsed PPU position matches the debug word.
  assert.equal(gfx.registers.mode, snap.ppu.mode);
  assert.equal(gfx.registers.line, snap.ppu.line);
  assert.equal(gfx.registers.dot, snap.ppu.dot);
  assert.equal(gfx.registers.lcdOn, snap.ppu.lcdOn);
  assert.equal(gfx.audio.powered, true);

  const state = core.saveState();
  assert.equal(state.version, 5);
  assert.equal(base64ToBytes(state.state)[4], 5);
  const restored = new GbAdapter({ system: GB, rom: ROMS.mbc6 });
  restored.loadState(state);
  assert.equal(restored.readMemory(0xc010, 1)[0], 0x5a);
  assert.deepEqual(restored.getDebugSnapshot().mbc6, snap.mbc6);
  assert.deepEqual(restored.getGraphicsSnapshot().rom.mapper, { id: 'mbc6', name: 'MBC6' });
  restored.destroy();
  core.destroy();
});

test('round 12 GBC color correction: default off, live toggle, kept on reset/loadROM, not in save state', () => {
  const hasColor = (fb, r, g, b, a = 255) => {
    for (let i = 0; i < fb.length; i += 4) {
      if (fb[i] === r && fb[i + 1] === g && fb[i + 2] === b && fb[i + 3] === a) return true;
    }
    return false;
  };
  const off = new GbAdapter({ system: GB, rom: ROMS.cgb, audio: false });
  const on = new GbAdapter({ system: GB, rom: ROMS.cgb, audio: false, colorCorrection: true });
  assert.equal(off.colorCorrection, false);
  assert.equal(on.colorCorrection, true);
  assert.equal(off.getDebugSnapshot().colorCorrection, false);
  assert.equal(on.getDebugSnapshot().colorCorrection, true);
  assert.equal(on.getGraphicsSnapshot().colorCorrection, true);
  assert.equal(off.getGraphicsSnapshot().colorCorrection, false);

  for (let i = 0; i < 2; i++) { off.runFrame(0); on.runFrame(0); }
  const fbOff = off.getFramebuffer();
  const fbOn = on.getFramebuffer();
  let diff = 0;
  for (let i = 0; i < fbOff.length; i++) if (fbOff[i] !== fbOn[i]) diff++;
  assert.ok(diff > 1000, `corrected frame differs (${diff} bytes)`);
  assert.equal(hasColor(fbOff, 255, 0, 0), true, 'uncorrected red stays 255,0,0');
  assert.equal(hasColor(fbOn, 207, 0, 0), true, 'corrected red is 207,0,0');
  assert.equal(hasColor(fbOn, 31, 191, 127), true, 'corrected green is 31,191,127');

  // Live toggle off without reset: the next frame matches the uncorrected core.
  assert.equal(on.setColorCorrection(false), false);
  assert.equal(on.colorCorrection, false);
  on.runFrame(0);
  off.runFrame(0);
  assert.deepEqual(on.getFramebuffer(), off.getFramebuffer(), 'toggling off restores uncorrected pixels without reload');
  assert.equal(on.setColorCorrection(true), true);

  // Host option survives reset and loadROM, but is not part of save states.
  on.reset();
  assert.equal(on.colorCorrection, true);
  assert.equal(on.getGraphicsSnapshot().colorCorrection, true);
  on.loadROM(ROMS.cgb);
  assert.equal(on.colorCorrection, true);
  const state = on.saveState();
  assert.equal(state.version, 5);
  assert.equal('colorCorrection' in state, false);
  const restored = new GbAdapter({ system: GB, rom: ROMS.cgb, audio: false });
  restored.loadState(state);
  assert.equal(restored.colorCorrection, false);

  // Plain DMG hardware is never colour-corrected even with the option on.
  const dmgOff = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: false });
  const dmgOn = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: false, colorCorrection: true });
  for (let i = 0; i < 2; i++) { dmgOff.runFrame(0); dmgOn.runFrame(0); }
  assert.equal(dmgOn.colorCorrection, true);
  assert.deepEqual(dmgOn.getFramebuffer(), dmgOff.getFramebuffer(), 'DMG framebuffer is unaffected');
  for (const core of [off, on, restored, dmgOff, dmgOn]) core.destroy();
});

// ------------------------------------------------------------------ round 13

test('round 13: CGB PCM12/PCM34 taps, audible output level and round-12 v5 state migration', () => {
  const GBC = findSystem('gbc');
  const cgb = new GbAdapter({ system: GBC, rom: ROMS.cgb, audio: true });
  const w = cgb.w;
  const core = cgb.core;
  // Power on the APU, CH1 off, CH2 50% duty at volume 15 -> PCM12 = 0xF0.
  w._gb_bus_write(core, 0xff26, 0x80);
  w._gb_bus_write(core, 0xff12, 0x00);
  w._gb_bus_write(core, 0xff24, 0x77);
  w._gb_bus_write(core, 0xff25, 0xff);
  w._gb_bus_write(core, 0xff16, 0x80);
  w._gb_bus_write(core, 0xff17, 0xf0);
  w._gb_bus_write(core, 0xff18, 0x00);
  w._gb_bus_write(core, 0xff19, 0x86);
  w._gb_bus_write(core, 0xff76, 0x12); // read-only: must be ignored
  const pcmGfx = cgb.getGraphicsSnapshot();
  assert.equal(pcmGfx.cgb, true);
  assert.equal(pcmGfx.pcm.pcm12, 0xf0);
  assert.equal(pcmGfx.pcm.pcm12 & 0xff, w._gb_bus_read(core, 0xff76) & 0xff);
  assert.equal(pcmGfx.pcm.pcm34 & 0xff, w._gb_bus_read(core, 0xff77) & 0xff);
  // NR50/NR51 changes do not affect the direct digital taps.
  w._gb_bus_write(core, 0xff24, 0x00);
  w._gb_bus_write(core, 0xff25, 0x00);
  assert.equal(cgb.getGraphicsSnapshot().pcm.pcm12, 0xf0);

  const dmg = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: true });
  assert.equal(dmg.getGraphicsSnapshot().pcm, null);
  assert.equal(dmg.w._gb_bus_read(dmg.core, 0xff76) & 0xff, 0xff, 'DMG FF76 reads $FF');
  assert.equal(dmg.w._gb_bus_read(dmg.core, 0xff77) & 0xff, 0xff, 'DMG FF77 reads $FF');

  // Round 14: direct WASM PCM exports (gb_pcm) replace the JS register bridge.
  assert.equal(typeof w._gb_pcm, 'function', '_gb_pcm WASM export is present');
  assert.equal(typeof w._gb_serial_connect_ring, 'function', '_gb_serial_connect_ring WASM export is present');
  assert.equal(typeof w._gb_set_serial_cable_delay, 'function', '_gb_set_serial_cable_delay WASM export is present');
  assert.equal(w._gb_pcm(core, 0x76), 0xf0, 'CGB PCM12 tap returns $F0');
  assert.equal(w._gb_pcm(core, 0x77), pcmGfx.pcm.pcm34 & 0xff, 'CGB PCM34 tap matches snapshot');
  assert.equal(w._gb_pcm(core, 0x9999), -1, 'invalid PCM register returns -1');
  assert.equal(w._gb_pcm(0, 0x76), -1, 'null core returns -1');
  assert.equal(dmg.w._gb_pcm(dmg.core, 0x76), 0xff, 'DMG PCM12 tap reads $FF');
  assert.equal(dmg.w._gb_pcm(dmg.core, 0x77), 0xff, 'DMG PCM34 tap reads $FF');

  // Audible output: the amplitude/LFSR test ROM produces non-silent audio and
  // the side-effect-free snapshot reports the last drained level.
  const amp = new GbAdapter({ system: GB, rom: ROMS.amp, audio: true });
  let peak = 0;
  let loudGfx = null;
  for (let i = 0; i < 24; i++) {
    amp.runFrame(0);
    const block = amp.drainAudio();
    let blockPeak = 0;
    for (let j = 0; j < block.length; j++) blockPeak = Math.max(blockPeak, Math.abs(block[j]));
    peak = Math.max(peak, blockPeak);
    if (blockPeak > 0.05) loudGfx = amp.getGraphicsSnapshot();
  }
  assert.ok(peak > 0.05, `audible output peak ${peak}`);
  assert.ok(loudGfx, 'at least one frame produced a loud audio block');
  assert.ok(loudGfx.audioOutput.lastPeak > 0.01, 'last drained peak recorded');
  assert.ok(loudGfx.audioOutput.lastRms > 0);
  assert.equal(typeof loudGfx.audioOutput.pendingFrames, 'number');
  assert.equal(gbAudioRows(loudGfx.audio, loudGfx).some(([name, value]) => name === 'Audio output' && /Peak \d+%/.test(value)), true);

  // A save state from the current core uses the round-13 v5 APU layout.
  const a = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: true });
  for (let i = 0; i < 3; i++) a.runFrame(0);
  a.w._gb_bus_write(a.core, 0xc123, 0x5a);
  const state = a.saveState();
  assert.equal(state.version, 5);
  const current = base64ToBytes(state.state);
  assert.equal(parsePgb5Graphics(current).apuLayout, 'round13');

  // Rebuild an old round-12 v5 blob by removing the 40-byte DAC fade/HPF block
  // at the start of the pending-sample section and refreshing the checksum.
  const stripToRound12 = (blob, apuBase) => {
    const out = new Uint8Array(blob.length - 40);
    out.set(blob.subarray(0, apuBase + 198), 0);
    out.set(blob.subarray(apuBase + 198 + 40, blob.length - 4), apuBase + 198);
    const bodyLen = out.length - 4;
    const sum = fnv1a32(out.subarray(0, bodyLen));
    writeLe32(out, bodyLen, sum);
    return out;
  };
  const readU32 = (bytes, off) => (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
  const ramSize = readU32(current, 12);
  const apuBase = 847 + ramSize + 132229;
  const oldBlob = stripToRound12(current, apuBase);
  assert.equal(parsePgb5Graphics(oldBlob).apuLayout, 'round12', 'old v5 guest layout is recognised');
  assert.equal(parsePgb5Graphics(oldBlob).serial.linked, false);
  const migrated = migrateGbV5StateBlob(oldBlob);
  assert.equal(migrated.length, current.length);
  assert.equal(parsePgb5Graphics(migrated).apuLayout, 'round13');
  assert.equal(oldBlob.length, current.length - 40, 'migration does not mutate its input');

  const b = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: true });
  b.loadState({ ...state, state: bytesToBase64(oldBlob) });
  assert.equal(b.frames, state.frames);
  assert.equal(b.ticks, state.ticks);
  assert.equal(b.readMemory(0xc123, 1)[0], 0x5a, 'old v5 state restores WRAM');
  assert.deepEqual(b.getFramebuffer(), a.getFramebuffer(), 'old v5 state restores the picture');
  // Current layout states are unaffected.
  const c = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: false });
  c.loadState(state);
  assert.equal(c.ticks, state.ticks);

  // A damaged old v5 blob is still rejected as corrupt.
  const badOld = oldBlob.slice();
  badOld[100] ^= 0x01;
  assert.throws(() => c.loadState({ ...state, state: bytesToBase64(badOld) }), /checksum|corrupt/i);

  // MBC6 carts have the 1 MiB flash tail before the PPU block; migration
  // detects that offset without being told the mapper.
  const mbc6 = new GbAdapter({ system: GB, rom: ROMS.mbc6, audio: false });
  mbc6.runFrame(0);
  const mbc6State = mbc6.saveState();
  const mbc6Current = base64ToBytes(mbc6State.state);
  const mbc6Ram = readU32(mbc6Current, 12);
  const mbc6Apu = 847 + mbc6Ram + 1049108 + 132229;
  const mbc6Old = stripToRound12(mbc6Current, mbc6Apu);
  assert.equal(parsePgb5Graphics(mbc6Old, { mapperId: 12 }).apuLayout, 'round12');
  assert.equal(migrateGbV5StateBlob(mbc6Old).length, mbc6Current.length);
  const mbc6Fresh = new GbAdapter({ system: GB, rom: ROMS.mbc6, audio: false });
  mbc6Fresh.loadState({ ...mbc6State, state: bytesToBase64(mbc6Old) });
  assert.equal(mbc6Fresh.ticks, mbc6State.ticks);
  assert.equal(mbc6Fresh.readMemory(0xc000, 4)[0], mbc6.readMemory(0xc000, 4)[0]);

  for (const adapter of [cgb, dmg, amp, a, b, c, mbc6, mbc6Fresh]) adapter.destroy();
});

test('adapter setSgb toggles Super Game Boy hardware live and resets the DMG core', () => {
  const adapter = new GbAdapter({ system: GB, rom: ROMS.sgb, audio: false });
  assert.equal(adapter.sgb, false);
  assert.deepEqual(adapter.getDebugSnapshot().sgb, { hardware: false, active: false });
  adapter.runFrame(0);
  adapter.w._gb_bus_write(adapter.core, 0xc123, 0x5a);
  assert.equal(adapter.readMemory(0xc123, 1)[0], 0x5a);
  adapter.setSgb(true);
  assert.equal(adapter.sgb, true);
  assert.deepEqual(adapter.getDebugSnapshot().sgb, { hardware: true, active: true });
  assert.equal(adapter.readMemory(0xc123, 1)[0], 0x00, 'core reset clears WRAM');
  adapter.setSgb(true); // no-op when already on
  adapter.w._gb_bus_write(adapter.core, 0xc123, 0x5a);
  adapter.setSgb(true);
  assert.equal(adapter.readMemory(0xc123, 1)[0], 0x5a, 'same mode does not reset');
  assert.equal(adapter.sgb, true);
  adapter.setSgb(false);
  assert.equal(adapter.sgb, false);
  assert.deepEqual(adapter.getDebugSnapshot().sgb, { hardware: false, active: false });
  adapter.destroy();
});

test('GB save states round-trip through the save-state slots; foreign or wrong-version states keep their core message', () => {
  const storage = createMemoryStorage();
  const store = new SaveStateStore(storage, { now: () => 1_700_000_000_000 });
  const core = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: false });
  for (let i = 0; i < 3; i++) core.runFrame(0);
  const before = {
    fb: Uint8Array.from(core.getFramebuffer()),
    regs: core.getDebugSnapshot().registers,
    frames: core.getDebugSnapshot().frames,
    ticks: core.ticks,
  };
  const saved = store.save('gb', 0, {
    romName: 'dmg_basic.gb',
    romHash: core.romHash,
    thumbnail: '',
    state: core.saveState(),
  });
  assert.equal(saved.entry.systemId, 'gb');
  assert.equal(store.count('gb'), 1);
  assert.equal(store.load('gb', 0).state.format, 'polycore-gb-wasm');
  assert.equal(store.load('nes', 0), null, 'GB slots stay separate from other systems');

  // Run with A pressed so palette and frame counters change, then load the slot.
  for (let i = 0; i < 20; i++) core.runFrame(INPUT_BITS.A);
  assert.notDeepEqual(Uint8Array.from(core.getFramebuffer()), before.fb);
  const entry = store.load('gb', 0);
  core.loadState(JSON.parse(JSON.stringify(entry.state)));
  assert.deepEqual(Uint8Array.from(core.getFramebuffer()), before.fb);
  assert.deepEqual(core.getDebugSnapshot().registers, before.regs);
  assert.equal(core.getDebugSnapshot().frames, before.frames);
  assert.equal(core.ticks, before.ticks);

  // Tampered slot with a newer version: readable error, state message kept.
  const fbSaved = Uint8Array.from(core.getFramebuffer());
  assert.throws(
    () => core.loadState({ ...entry.state, version: 99 }),
    /Unsupported Game Boy save state version: 99 \(expected 5\)/,
  );
  const versionInfo = describeSaveStateError('Unsupported Game Boy save state version: 99 (expected 5)');
  assert.equal(versionInfo.reason, 'Falsche Version: gefunden 99, erwartet 5.');
  assert.equal(versionInfo.coreMessage, 'Unsupported Game Boy save state version: 99 (expected 5)');
  assert.deepEqual(Uint8Array.from(core.getFramebuffer()), fbSaved, 'rejected load leaves the machine untouched');

  // Same-size foreign ROM: the core's ROM checksum trailer rejects the slot.
  const otherRom = Uint8Array.from(ROMS.dmg);
  otherRom[0x7fff] ^= 0xff;
  const foreign = new GbAdapter({ system: GB, rom: otherRom, audio: false });
  foreign.runFrame(0);
  let foreignError = '';
  try {
    foreign.loadState(entry.state);
  } catch (error) {
    foreignError = error.message;
  }
  assert.match(foreignError, /belongs to a different ROM \(state checksum [0-9a-f]{8}, current ROM checksum [0-9a-f]{8}\)/);
  const foreignInfo = describeSaveStateError(foreignError);
  assert.equal(foreignInfo.reason, 'Der Zustand gehört zu einem anderen ROM.');
  assert.equal(foreignInfo.coreMessage, foreignError);

  // Another cartridge shape is rejected as well.
  const mbc1 = new GbAdapter({ system: GB, rom: ROMS.mbc1, audio: false });
  assert.throws(() => mbc1.loadState(entry.state), /save-state does not match the loaded cartridge/);
  assert.equal(
    describeSaveStateError('save-state does not match the loaded cartridge').reason,
    'Der Zustand gehört zu einem anderen ROM oder einer anderen Cartridge.',
  );

  core.destroy();
  foreign.destroy();
  mbc1.destroy();
});

test('round 19 rumble events: adapter exposes the core event counter and only real transitions change it', () => {
  const core = new GbAdapter({ system: GB, rom: ROMS.rumble, audio: false });
  const start = core.getRumbleInfo();
  assert.deepEqual(start, { supported: true, active: false, events: 0 });
  assert.equal(core.getRumbleEvents(), 0);
  assert.equal(core.getRumbleActive(), false);

  const transitions = [];
  let lastEvents = start.events;
  let framesWithMotorOn = 0;
  const frames = 300;
  for (let i = 0; i < frames; i++) {
    core.runFrame(0);
    const info = core.getRumbleInfo();
    if (info.events !== lastEvents) {
      transitions.push({ frame: i + 1, events: info.events, active: info.active });
      lastEvents = info.events;
    }
    if (info.active) framesWithMotorOn += 1;
  }

  // rumble_test.gb pulses the motor ON (frame 1), OFF (5), ON (6), OFF (7),
  // then leaves it off for the remaining 293 frames: four real transitions.
  assert.deepEqual(transitions, [
    { frame: 1, events: 1, active: true },
    { frame: 5, events: 2, active: false },
    { frame: 6, events: 3, active: true },
    { frame: 7, events: 4, active: false },
  ]);
  assert.equal(framesWithMotorOn, 5, 'motor was on during frames 1-4 and 6 only');
  assert.ok(transitions.length < frames / 50, 'event counter does not change every frame');
  assert.equal(core.getRumbleEvents(), 4);
  assert.equal(core.getRumbleEvents(), lastEvents >>> 0);
  assert.equal(core.getRumbleActive(), false);
  core.destroy();

  // A ROM without a rumble cartridge never reports an event or active motor.
  const plain = new GbAdapter({ system: GB, rom: ROMS.dmg, audio: false });
  for (let i = 0; i < 30; i++) plain.runFrame(0);
  assert.deepEqual(plain.getRumbleInfo(), { supported: true, active: false, events: 0 });
  plain.destroy();
});
