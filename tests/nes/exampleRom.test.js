import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { NES_PALETTE_RGB, Nes } from '../../systems/nes/index.js';
import { buildExampleChrRom, buildExampleRom } from '../../scripts/make-test-rom.js';
import { decodePngRgba } from '../../scripts/png.js';
import { bytesEqual, paletteRgb, pixelAt } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-example.nes');
const GOLDEN_PATH = join(ROOT, 'tests', 'roms', 'polycore-example-frame12.png');
const GOLDEN_FRAME = 12;

function makeSystem() {
  return new Nes(new NesCartridge(parseInes(readFileSync(ROM_PATH))));
}

function runFrames(sys, count) {
  for (let i = 0; i < count; i++) sys.runFrame();
  return sys;
}

function assertGray(pixel, label) {
  const spread = Math.max(pixel[0], pixel[1], pixel[2]) - Math.min(pixel[0], pixel[1], pixel[2]);
  assert.ok(spread <= 1, `${label}: expected grayscale pixel, got ${pixel.join(',')}`);
}

test('example game ROM: generator matches checked-in image, header and CHR', () => {
  const romBytes = new Uint8Array(readFileSync(ROM_PATH));
  const generated = buildExampleRom();
  assert.equal(bytesEqual(romBytes, generated), true, 'checked-in ROM matches generator');
  const cartridge = new NesCartridge(parseInes(romBytes));
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.header.mirroring, 'vertical');
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(bytesEqual(cartridge.chrRom, buildExampleChrRom()), true, 'CHR ROM matches generator');
});

test('example game: sprite-0 split, moving sprite and visible colorful scene at frame 12', () => {
  const sys = runFrames(makeSystem(), GOLDEN_FRAME);
  assert.equal(sys.ppu.frame, GOLDEN_FRAME);
  // Zero-page markers: hitCount ($10), frameCounter ($11), spriteX ($12).
  assert.equal(sys.ram[0x10], 9, 'sprite-0 hit counter after 12 frames');
  assert.equal(sys.ram[0x11], 10, 'NMI frame counter after 12 frames');
  assert.equal(sys.ram[0x12], 104, 'sprite X at frame 12');
  assert.deepEqual(Array.from(sys.ppu.oam.subarray(0, 4)), [95, 3, 0, 104], 'OAM sprite 0');
  assert.equal(sys.mapper.irqLine, false, 'no IRQ line asserted');

  const fb = sys.ppu.framebuffer;
  const colours = new Set();
  for (let i = 0; i < fb.length; i += 4) colours.add(`${fb[i]},${fb[i + 1]},${fb[i + 2]}`);
  assert.ok(colours.size >= 8, `expected a colorful scene, got ${colours.size} colours`);

  // Above the sprite-0 row the scene is colored; below it grayscale + fine-X split.
  const topColors = new Set();
  for (let x = 0; x < 256; x++) {
    const pixel = pixelAt(fb, x, 20);
    const spread = Math.max(pixel[0], pixel[1], pixel[2]) - Math.min(pixel[0], pixel[1], pixel[2]);
    assert.ok(spread > 20, `row 20 x=${x} should be colored, got ${pixel.join(',')}`);
    topColors.add(pixel.join(','));
  }
  assert.ok(topColors.size >= 4, `top row should span several palette blocks, got ${[...topColors].join(' ')}`);
  for (let x = 0; x < 256; x++) assertGray(pixelAt(fb, x, 120), `row 120 x=${x}`);

  // Row 96 contains the sprite-0 hit row: colored part before the poll
  // response and grayscale after it, with the two red top pixels of the ball.
  let coloredOnHitRow = 0;
  let grayOnHitRow = 0;
  for (let x = 0; x < 256; x++) {
    const pixel = pixelAt(fb, x, 96);
    const spread = Math.max(pixel[0], pixel[1], pixel[2]) - Math.min(pixel[0], pixel[1], pixel[2]);
    if (spread > 20) coloredOnHitRow++;
    else if (spread <= 1) grayOnHitRow++;
  }
  assert.ok(coloredOnHitRow > 100, `colored pixels on hit row: ${coloredOnHitRow}`);
  assert.ok(grayOnHitRow > 10, `grayscale pixels on hit row: ${grayOnHitRow}`);
  // The framebuffer shows the frame before the trailing NMI updated the
  // shadow/marker from X=100 (rendered) to X=104 (next frame).
  const renderedBallX = sys.ram[0x12] - 4;
  const red = paletteRgb(NES_PALETTE_RGB, 0x16);
  assert.deepEqual(pixelAt(fb, renderedBallX + 3, 96), red, 'ball top row pixel at x=103');
  assert.deepEqual(pixelAt(fb, renderedBallX + 4, 96), red, 'ball top row pixel at x=104');
});

test('example game: frame 12 matches the golden PNG exactly and is deterministic', () => {
  const golden = decodePngRgba(readFileSync(GOLDEN_PATH));
  assert.equal(golden.width, 256);
  assert.equal(golden.height, 240);
  const sys = runFrames(makeSystem(), GOLDEN_FRAME);
  assert.equal(bytesEqual(Buffer.from(sys.ppu.framebuffer), golden.data), true, 'frame 12 equals golden PNG pixels');

  const fresh = runFrames(makeSystem(), GOLDEN_FRAME);
  assert.equal(bytesEqual(Buffer.from(fresh.ppu.framebuffer), golden.data), true, 'fresh run reproduces golden frame');
  assert.equal(fresh.ram[0x10], 9);
  assert.equal(fresh.ram[0x12], 104);
});
