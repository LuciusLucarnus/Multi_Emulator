import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxBus } from '../../systems/psx/Memory.js';
import { R3000A } from '../../systems/psx/R3000A.js';
import { Gpu, GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';
import { PsxDma } from '../../systems/psx/Dma.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND39_TEST_SOURCES,
  ROUND39_OUT_DIR,
  buildRound39TestBinaries,
} from '../../systems/psx/tools/psx-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');

// SHA-256 over the 320x240 RGB888 framebuffer produced by each hex program.
const GOLDEN_HASHES = {
  'gpu-fill.hex': 'f9af2f6cad96ef73e42724b35e15add757f0cba51d9c5607cf094fd15339241b',
  'gpu-line.hex': '21d155926c9ce1d1e8197c0a7446742601c61c9ede2d40fc1132a5854df9c449',
  'gpu-rect.hex': 'e8753080aad2f00d1fff4de6ef1421d3c6633ffea0e36812c6f74e8cdc29df46',
  'gpu-tri-flat.hex': '052bfd965a15fe4f4acdce435f7e22056b17aad86ebdfcb128ff731bea7e4b75',
  'gpu-tri-gouraud.hex': 'd32eda5751facb951c73407b59a0794e45aff475154ec50690ad396203b9ab20',
  'gpu-sprite-textured.hex': 'd339581e16ddb5b3c39f35190ada0fd583dbbe2315ca9b5d94ee897d6a0c3fff',
  'gpu-mask.hex': 'f022bd434fe7a9508336b56af029ec7bf507d6ccf8c70f0690911ec8762804c9',
  'dma-block.hex': '45118a637be0bcb9f1ea7b031d9a15c26a982c264d9d3cbe7e944cc6762b5dd3',
  'dma-linked-list.hex': 'fb13816964c537bb04d2a640801902a26ef70bfd30fd6c329790ef58af871eda',
};

function isSelfJump(bus, pc) {
  const word = bus.read32(pc);
  if ((word >>> 26) !== 2) return false;
  const target = ((((pc + 4) & 0xf0000000) | ((word & 0x03ffffff) << 2)) >>> 0);
  return target === (pc >>> 0);
}

function runProgram(file) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const bus = new PsxBus();
  bus.loadWords(bin.origin, bin.words);
  const gpu = new Gpu();
  const dma = new PsxDma({ bus, gpu });
  bus.mapRegion(0x1f801810, 0x1f801817, gpu, 'gpu');
  bus.mapRegion(0x1f801080, 0x1f8010ff, dma, 'dma');
  const cpu = new R3000A(bus);
  cpu.pc = bin.origin;
  let steps = 0;
  while (steps < 20000 && !isSelfJump(bus, cpu.pc)) {
    cpu.step();
    steps++;
  }
  assert.ok(isSelfJump(bus, cpu.pc), `${file} must reach its halt loop`);
  assert.equal(cpu.lastException, null, `${file} must not raise a CPU exception`);
  const framebuffer = Buffer.from(gpu.getFramebuffer());
  assert.equal(framebuffer.length, GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3);
  return { bus, gpu, dma, cpu, steps, bin, framebuffer };
}

function rgb(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function hexColor(fb, x, y) {
  return rgb(fb, x, y).toString(16).padStart(6, '0');
}

function countRgb(fb, color) {
  let count = 0;
  for (let i = 0; i < fb.length; i += 3) {
    if (((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]) === color) count++;
  }
  return count;
}

test('Round 39 PSX test programs: checked-in hex files match the generator', () => {
  assert.equal(ROUND39_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(ROUND39_TEST_SOURCES).sort();
  assert.deepEqual(expected, Object.keys(GOLDEN_HASHES).sort());
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')).sort();
  assert.equal(expected.length, 9);
  for (const name of expected) {
    assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  }
  const built = buildRound39TestBinaries();
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-test-bins.js)`,
    );
  }
  // Existing R38 binaries stay untouched in tests/psx/bins (5 files).
  assert.equal(readdirSync(join(HERE, 'bins')).filter((name) => name.endsWith('.hex')).length, 5);
});

test('Round 39 PSX golden hashes: nine programs match the recorded SHA-256 of the 320x240 RGB888 image', () => {
  for (const [file, expected] of Object.entries(GOLDEN_HASHES)) {
    const r = runProgram(file);
    const markerAddress = file.startsWith('dma-') ? 0x8001f00c : 0x8001f000;
    assert.equal(r.bus.read32(markerAddress), 0x600d, `${file} marker`);
    assert.equal(r.gpu.pending, null, `${file} no incomplete GP0 command`);
    assert.equal(r.gpu.unsupportedCommands.size, 0, `${file} no unsupported GPU command`);
    assert.equal(r.gpu.noOpCommands, 0, `${file} no stray no-op GP0 words`);
    assert.equal(r.gpu.cpuWrite, null, `${file} upload finished`);
    assert.equal(r.gpu.vramRead, null, `${file} no active readback`);
    assert.equal(r.dma.stubTransfers, 0, `${file} no stub hit`);
    assert.equal(r.dma.busErrors, 0, `${file} no DMA bus error`);
    const hash = createHash('sha256').update(r.framebuffer).digest('hex');
    assert.equal(hash, expected, `${file} golden hash`);
  }
});

test('Round 39 PSX program gpu-fill: fill ignores mask bits and draw area, clears bit 15', () => {
  const r = runProgram('gpu-fill.hex');
  assert.equal(hexColor(r.framebuffer, 0, 0), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 15, 15), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 16, 16), '00ff00');
  assert.equal(hexColor(r.framebuffer, 31, 31), '00ff00');
  assert.equal(hexColor(r.framebuffer, 32, 32), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 319, 239), 'ff0000');
  assert.equal(r.gpu.drawAreaX2, 0, 'program set draw area BR to (0,0)');
  assert.equal(r.gpu.maskSettings, 3, 'program set PBW+PBC');
  assert.equal(r.gpu.displayDisabled, false);
  assert.equal(r.gpu.readVram(0, 0) & 0x8000, 0, 'fill clears mask bit 15');
  assert.equal(r.gpu.readVram(16, 16), 0x03e0);
});

test('Round 39 PSX program gpu-line: flat and Gouraud lines with dither', () => {
  const r = runProgram('gpu-line.hex');
  assert.equal(hexColor(r.framebuffer, 20, 30), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 300, 200), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 21, 30), '101010');
  assert.equal(hexColor(r.framebuffer, 40, 60), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 280, 160), '00ff00');
  assert.equal(hexColor(r.framebuffer, 160, 110), '7b7b00');
  assert.equal(hexColor(r.framebuffer, 0, 0), '101010');
  assert.equal(r.gpu.drawMode & 0x200, 0x200, 'dither enabled via E1');
  assert.equal(r.gpu.displayMode & 3, 1, '320x240 mode');
});

test('Round 39 PSX program gpu-rect: sizes, additive semi-transparency and clipping', () => {
  const r = runProgram('gpu-rect.hex');
  const fb = r.framebuffer;
  assert.equal(hexColor(fb, 40, 40), 'ffff00');
  assert.equal(hexColor(fb, 139, 99), 'ffff00');
  assert.equal(hexColor(fb, 140, 100), '101010');
  assert.equal(hexColor(fb, 180, 40), '0000ff');
  assert.equal(hexColor(fb, 195, 55), '0000ff');
  assert.equal(hexColor(fb, 196, 56), '101010');
  assert.equal(hexColor(fb, 250, 50), 'ffffff');
  assert.equal(hexColor(fb, 251, 51), '101010');
  assert.equal(hexColor(fb, 260, 50), 'ff0000');
  assert.equal(hexColor(fb, 267, 57), 'ff0000');
  assert.equal(hexColor(fb, 268, 58), '101010');
  assert.equal(hexColor(fb, 60, 120), 'ff1010', 'additive red over 0x101010 background');
  assert.equal(hexColor(fb, 139, 169), 'ff1010');
  assert.equal(hexColor(fb, 140, 170), '101010');
  assert.equal(r.gpu.drawMode & 0x60, 0x20, 'ABR=1 additive');
});

test('Round 39 PSX program gpu-tri-flat: draw offset, top-left triangle and Z-order quad', () => {
  const r = runProgram('gpu-tri-flat.hex');
  const fb = r.framebuffer;
  assert.equal(r.gpu.drawOffsetX, 10);
  assert.equal(r.gpu.drawOffsetY, 5);
  assert.equal(hexColor(fb, 50, 50), 'ff0000');
  assert.equal(hexColor(fb, 119, 30), 'ff0000');
  assert.equal(hexColor(fb, 120, 30), '101010');
  assert.equal(hexColor(fb, 40, 109), 'ff0000');
  assert.equal(hexColor(fb, 40, 110), '101010');
  assert.equal(hexColor(fb, 140, 20), '00ff00');
  assert.equal(hexColor(fb, 219, 20), '00ff00');
  assert.equal(hexColor(fb, 219, 89), '00ff00');
  assert.equal(hexColor(fb, 180, 55), '00ff00');
  assert.equal(hexColor(fb, 140, 90), '101010');
  assert.equal(hexColor(fb, 220, 20), '101010');
  // 80x70 quad = 5600 green pixels (no gaps, no double-drawn edge).
  assert.equal(countRgb(fb, 0x00ff00), 5600);
});

test('Round 39 PSX program gpu-tri-gouraud: interpolated colours and dithered dark triangle', () => {
  const r = runProgram('gpu-tri-gouraud.hex');
  const fb = r.framebuffer;
  assert.equal(hexColor(fb, 160, 100), '4a4a5a');
  assert.equal(hexColor(fb, 200, 100), '297352');
  assert.equal(hexColor(fb, 160, 60), '636321');
  assert.equal(hexColor(fb, 70, 170), '394a52');
  assert.equal(hexColor(fb, 100, 180), '395a52');
  assert.equal(hexColor(fb, 80, 200), '394a63');
  assert.equal(r.gpu.readVram(70, 170), 0x2927);
  assert.equal(r.gpu.drawMode & 0x200, 0x200);
  assert.equal(hexColor(fb, 0, 0), '000000');
});

test('Round 39 PSX program gpu-sprite-textured: upload, CLUT, transparency, raw/semi and X flip', () => {
  const r = runProgram('gpu-sprite-textured.hex');
  const fb = r.framebuffer;
  // CPU->VRAM upload wrote halfword order low-first: word 0x87654020 at (0,0)/(1,0).
  assert.equal(r.gpu.readVram(0, 0), 0x4020);
  assert.equal(r.gpu.readVram(1, 0), 0x8765);
  // CLUT at (16,8): entry 0 transparent, 1 red, 15 = 0x801F (red + STP).
  assert.equal(r.gpu.readVram(16, 8), 0x0000);
  assert.equal(r.gpu.readVram(17, 8), 0x001f);
  assert.equal(r.gpu.readVram(31, 8), 0x801f);
  // Sprite 1 at (40,40): row 0 = indices 0,2,0,4,5,6,7,8.
  const row0 = [40, 41, 42, 43, 44, 45, 46, 47].map((x) => hexColor(fb, x, 40));
  assert.deepEqual(row0, ['101010', '00ff00', '101010', 'ffff00', 'ff00ff', '00ffff', 'ffffff', '848484']);
  // Sprite 2 at (80,40): same texture with ABE=1. STP=0 texels stay opaque;
  // bottom-right texel 15 (index 15, STP=1) is averaged with the background.
  assert.equal(hexColor(fb, 81, 40), '00ff00');
  assert.equal(hexColor(fb, 87, 47), '840808', 'STP=1 red averaged with 0x101010');
  assert.equal(hexColor(fb, 88, 47), '101010');
  // Sprite 3 raw at (120,40): texel 0 at u=0 is transparent (background).
  assert.equal(hexColor(fb, 120, 40), '101010');
  assert.equal(hexColor(fb, 121, 40), '00ff00');
  assert.equal(hexColor(fb, 127, 47), 'ff0000');
  // Sprite 4 at (160,40) with E1 X flip (bit 12) and UV u=7: row reversed.
  const flippedRow = [160, 161, 162, 163, 164, 165, 166, 167].map((x) => hexColor(fb, x, 40));
  assert.deepEqual(flippedRow, ['848484', 'ffffff', '00ffff', 'ff00ff', 'ffff00', '101010', '00ff00', '101010']);
  assert.equal(r.gpu.drawMode & 0x1000, 0x1000, 'X flip bit 12 stays in E1');
});

test('Round 39 PSX program gpu-mask: PBW masks red, PBC clips green, fill ignores PBC and clears bit 15', () => {
  const r = runProgram('gpu-mask.hex');
  const fb = r.framebuffer;
  assert.equal(hexColor(fb, 0, 0), '00ff00');
  assert.equal(hexColor(fb, 31, 32), '00ff00');
  assert.equal(hexColor(fb, 32, 32), 'ff0000');
  assert.equal(hexColor(fb, 95, 95), 'ff0000');
  assert.equal(hexColor(fb, 96, 96), '00ff00');
  assert.equal(hexColor(fb, 127, 127), '00ff00');
  assert.equal(hexColor(fb, 128, 128), '000000');
  assert.equal(hexColor(fb, 40, 40), '0000ff', 'fill overwrote masked red pixel');
  assert.equal(hexColor(fb, 47, 47), '0000ff', 'fill x range is 32..47 (X masked to 0x3F0)');
  assert.equal(hexColor(fb, 48, 48), 'ff0000', 'outside the blue fill x range');
  assert.equal(hexColor(fb, 55, 55), 'ff0000', 'outside the blue fill x range');
  assert.equal(hexColor(fb, 56, 56), 'ff0000');
  assert.equal(r.gpu.readVram(32, 32) & 0x8000, 0x8000, 'red rect wrote mask bit 15');
  assert.equal(r.gpu.readVram(0, 0) & 0x8000, 0, 'green rect wrote bit 15=0');
  assert.equal(r.gpu.readVram(40, 40), 0x7c00, 'fill wrote blue and cleared bit 15');
  assert.equal(r.gpu.maskSettings, 2, 'final mask setting from program');
  // Exact colour areas: 12288 green + 3840 red ring + 256 blue + rest black.
  assert.equal(countRgb(fb, 0x00ff00), 12288);
  assert.equal(countRgb(fb, 0xff0000), 3840);
  assert.equal(countRgb(fb, 0x0000ff), 256);
  assert.equal(countRgb(fb, 0x000000), 76800 - 12288 - 3840 - 256);
});

test('Round 39 PSX program dma-block: channel 2 block transfer fills VRAM and sets CHCR/DICR/MADR', () => {
  const r = runProgram('dma-block.hex');
  assert.equal(r.bus.read32(0x8001f000), 0x00000201, 'CHCR after completion');
  assert.equal(r.bus.read32(0x8001f004), 0x84840000, 'DICR flag bit26 + master bit31');
  assert.equal(r.bus.read32(0x8001f008), 0x00012018, 'MADR end (6 words from 0x12000)');
  assert.equal(r.bus.read32(0x8001f00c), 0x600d);
  assert.equal(r.dma.irqLine, true);
  assert.equal(r.dma.irq3Pulses, 1);
  assert.equal(hexColor(r.framebuffer, 0, 0), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 40, 40), 'ffff00');
  assert.equal(hexColor(r.framebuffer, 139, 99), 'ffff00');
  assert.equal(hexColor(r.framebuffer, 140, 100), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 39, 40), 'ff0000');
  assert.equal(r.gpu.drawMode, 0);
});

test('Round 39 PSX program dma-linked-list: OTC builds the list, DMA2 walks packets with DC/next', () => {
  const r = runProgram('dma-linked-list.hex');
  assert.equal(r.bus.read32(0x8001f000), 0x00000401, 'CHCR after completion');
  assert.equal(r.bus.read32(0x8001f004), 0xc4c40000, 'DICR flags ch6+ch2 with both masks');
  assert.equal(r.bus.read32(0x8001f008), 0x00ffffff, 'MADR ends at 00FFFFFFh');
  assert.equal(r.bus.read32(0x8001f00c), 0x600d);
  assert.equal(r.dma.irqLine, true);
  assert.equal(r.dma.irq3Pulses, 1);
  // Final OT links: ot[3] -> packet 1, ot[2] -> packet 2.
  assert.equal(r.bus.read32(0x80014000), 0x00ffffff, 'OTC last word');
  assert.equal(r.bus.read32(0x80014004), 0x00014000);
  assert.equal(r.bus.read32(0x80014008), 0x00014120);
  assert.equal(r.bus.read32(0x8001400c), 0x00014100);
  assert.equal(r.bus.read32(0x80014100), 0x03014008, 'packet 1: DC=3, next=ot[2]');
  assert.equal(r.bus.read32(0x80014120), 0x03014004, 'packet 2: DC=3, next=ot[1]');
  assert.equal(r.bus.read32(0x80014104), 0x020000ff);
  assert.equal(r.bus.read32(0x80014124), 0x6000ff00);
  assert.equal(hexColor(r.framebuffer, 0, 0), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 39, 40), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 40, 40), '00ff00');
  assert.equal(hexColor(r.framebuffer, 139, 99), '00ff00');
  assert.equal(hexColor(r.framebuffer, 140, 100), 'ff0000');
  assert.equal(hexColor(r.framebuffer, 0, 239), 'ff0000');
  assert.equal(countRgb(r.framebuffer, 0x00ff00), 6000);
  assert.equal(countRgb(r.framebuffer, 0xff0000), 76800 - 6000);
});
