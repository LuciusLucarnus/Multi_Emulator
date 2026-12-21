import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RomLoader } from '../../core/Cartridge.js';
import { SaveStateSlots, deserializeState, serializeState } from '../../core/SaveState.js';
import {
  CONTROLLER_BUTTONS,
  NES_PALETTE_RGB,
  Nes,
  registerNesRomFormat,
} from '../../systems/nes/index.js';
import { bytesEqual, paletteRgb, pixelAt } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEMO_PATH = join(ROOT, 'tests', 'roms', 'polycore-demo.nes');

function loadDemo() {
  const bytes = new Uint8Array(readFileSync(DEMO_PATH));
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  const cartridge = loader.load(bytes, { title: 'PolyCore Demo' });
  const sys = new Nes(cartridge, { sampleRate: 44100 });
  return { sys, cartridge, bytes };
}

test('checked-in demo ROM is a valid iNES NROM image built from original code', () => {
  const { cartridge, bytes, sys } = loadDemo();
  assert.equal(bytes[0], 0x4e);
  assert.equal(bytes[1], 0x45);
  assert.equal(bytes[2], 0x53);
  assert.equal(bytes[3], 0x1a);
  assert.equal(bytes[4], 1, 'one 16 KiB PRG bank');
  assert.equal(bytes[5], 1, 'one 8 KiB CHR bank');
  assert.equal(bytes[6] & 0x0f, 0x01, 'vertical mirroring, no battery/trainer');
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.mirroring, 'vertical');
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(cartridge.title, 'PolyCore Demo');
  assert.equal(sys.mapper.name, 'NROM');
  assert.equal(bytes.length, 16 + 16384 + 8192);
});

test('demo ROM boots, runs NMI/OAM DMA and renders background and sprite', () => {
  const { sys } = loadDemo();
  sys.runFrame();
  sys.runFrame();
  sys.runFrame(); // setup finishes during frame 2; frame 3 renders every scanline
  sys.runFrame();
  const counterBefore = sys.ram[0x02];
  sys.runFrame();
  const counterAfter = sys.ram[0x02];
  assert.equal(counterAfter, (counterBefore + 1) & 0xff, 'NMI handler advances the frame counter');

  assert.equal(sys.ppu.ctrl, 0x80);
  assert.equal(sys.ppu.mask, 0x1e);
  assert.deepEqual(Array.from(sys.ppu.oam.subarray(0, 4)), [99, 3, 0, 50]);
  assert.equal(sys.ppu.oam[4], 0xf0, 'remaining OAM entries hide sprites');
  assert.equal(sys.ram[0x00], 50);
  assert.equal(sys.ram[0x01], 99);

  const fb = sys.ppu.framebuffer;
  // Row 0: tile 1 (solid colour 3) -> background palette 0 colour 3 = $12.
  assert.deepEqual(pixelAt(fb, 0, 0), paletteRgb(NES_PALETTE_RGB, 0x12));
  // Row 4, column 4: tile 2 (alternating colours 1/2) in attribute palette 1 -> $2A and $1A.
  assert.deepEqual(pixelAt(fb, 32, 32), paletteRgb(NES_PALETTE_RGB, 0x2a));
  assert.deepEqual(pixelAt(fb, 33, 32), paletteRgb(NES_PALETTE_RGB, 0x1a));
  // Nametable row 24, column 12 = screen (96, 192): tile 3 (ball) with
  // attribute palette 1. Screen line 195 is ball row 3 (0xFF/0x7E) -> $2A.
  assert.deepEqual(pixelAt(fb, 96, 195), paletteRgb(NES_PALETTE_RGB, 0x2a));
  assert.deepEqual(pixelAt(fb, 97, 195), paletteRgb(NES_PALETTE_RGB, 0x30), 'ball centre colour 3');
  // Sprite 0 (ball tile 3) at X=50, Y=99: line 103 row 3 is 0xFF/0x7E.
  assert.deepEqual(pixelAt(fb, 50, 103), paletteRgb(NES_PALETTE_RGB, 0x16));
  assert.deepEqual(pixelAt(fb, 51, 103), paletteRgb(NES_PALETTE_RGB, 0x30));

  const colors = new Set();
  for (let i = 0; i < fb.length; i += 4) colors.add((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]);
  assert.ok(colors.size >= 6, `expected at least 6 palette colours, got ${colors.size}`);
});

test('controller input moves the demo sprite and OAM DMA mirrors it', () => {
  const { sys } = loadDemo();
  for (let i = 0; i < 4; i++) sys.runFrame();
  const startX = sys.ram[0x00];
  const startY = sys.ram[0x01];
  assert.equal(startX, 50);
  assert.equal(startY, 99);

  sys.setController(0, CONTROLLER_BUTTONS.RIGHT);
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], startX + 5);

  sys.setController(0, CONTROLLER_BUTTONS.LEFT | CONTROLLER_BUTTONS.DOWN);
  for (let i = 0; i < 3; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], startX + 2);
  assert.equal(sys.ram[0x01], startY + 3);

  sys.setController(0, CONTROLLER_BUTTONS.UP);
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.ram[0x01], startY + 1);

  sys.setController(0, 0);
  sys.runFrame();
  assert.equal(sys.ram[0x00], startX + 2, 'sprite stops without input');
  assert.equal(sys.ram[0x01], startY + 1);
  assert.equal(sys.ppu.oam[3], startX + 2, 'OAM DMA copied the updated X');
  assert.equal(sys.ppu.oam[0], startY + 1, 'OAM DMA copied the updated Y');

  // OAM DMA runs during NMI (after the visible scanlines of a frame), so one
  // more frame is needed before the new position appears on screen. OAM Y is
  // top - 1: the sprite starts on screen line Y + 1 and ball row 0 is opaque
  // at X + 3 and X + 4.
  sys.runFrame();
  const spriteLine = sys.ram[0x01] + 1;
  assert.deepEqual(pixelAt(sys.ppu.framebuffer, sys.ram[0x00] + 3, spriteLine), paletteRgb(NES_PALETTE_RGB, 0x16));
  assert.deepEqual(pixelAt(sys.ppu.framebuffer, sys.ram[0x00] + 4, spriteLine), paletteRgb(NES_PALETTE_RGB, 0x16));
  assert.deepEqual(pixelAt(sys.ppu.framebuffer, sys.ram[0x00] + 2, spriteLine), paletteRgb(NES_PALETTE_RGB, 0x30), 'background behind sprite');
});

test('save states round-trip and continue deterministically, even in a fresh console', () => {
  const { sys } = loadDemo();
  for (let i = 0; i < 6; i++) sys.runFrame();
  const slots = new SaveStateSlots(['slot1', 'slot2']);
  const snapshot = sys.serializeState();
  slots.save('slot1', snapshot);
  const storedBytes = slots.getBytes('slot1');

  // Serialization envelope round-trip.
  const decoded = deserializeState(serializeState(snapshot));
  assert.equal(decoded.system, 'nes');
  assert.equal(decoded.cpu.pc, snapshot.cpu.pc);
  assert.equal(decoded.ram.length, 2048);
  assert.equal(decoded.ppu.vram.length, 4096);

  sys.setController(0, CONTROLLER_BUTTONS.RIGHT);
  for (let i = 0; i < 5; i++) sys.runFrame();
  const expectedFramebuffer = sys.ppu.framebuffer.slice();
  const expectedRam = Array.from(sys.ram);
  const expectedState = JSON.stringify(sys.serializeState());

  // Restore in-place and replay the same 5 frames.
  sys.deserializeState(slots.load('slot1'));
  assert.equal(sys.ram[0x00], 50, 'sprite position restored');
  sys.setController(0, CONTROLLER_BUTTONS.RIGHT);
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.deepEqual(Array.from(sys.ram), expectedRam);
  assert.equal(bytesEqual(sys.ppu.framebuffer, expectedFramebuffer), true, 'framebuffer replay matches');
  assert.equal(JSON.stringify(sys.serializeState()), expectedState);

  // Restore into a completely new console instance.
  const fresh = loadDemo().sys;
  fresh.deserializeState(slots.load('slot1'));
  assert.equal(fresh.ram[0x00], 50);
  fresh.setController(0, CONTROLLER_BUTTONS.RIGHT);
  for (let i = 0; i < 5; i++) fresh.runFrame();
  assert.equal(bytesEqual(fresh.ppu.framebuffer, expectedFramebuffer), true, 'fresh console replay matches');
  assert.equal(JSON.stringify(fresh.serializeState()), expectedState);

  // Raw serialized bytes can be stored in slots as well.
  slots.setBytes('slot2', storedBytes);
  assert.deepEqual(slots.load('slot2'), slots.load('slot1'));
});

test('demo ROM produces buffered audio samples (silent, because it never uses the APU)', () => {
  const { sys } = loadDemo();
  sys.runFrame();
  sys.apu.drainSamples();
  sys.runFrame();
  const samples = sys.apu.drainSamples();
  assert.ok(samples.length > 700 && samples.length < 800, `samples per frame: ${samples.length}`);
  assert.ok(samples.every((value) => value === 0));
});
