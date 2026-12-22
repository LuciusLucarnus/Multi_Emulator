import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { NES_PALETTE_RGB, Nes } from '../../systems/nes/index.js';
import { buildSprite0ChrRom, buildSprite0Rom } from '../../scripts/make-test-rom.js';
import { bytesEqual, paletteRgb, pixelAt } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-sprite0.nes');
const SCREENSHOT_PATH = join(ROOT, 'tests', 'roms', 'polycore-sprite0-frame6.png');

function makeSystem() {
  return new Nes(new NesCartridge(parseInes(readFileSync(ROM_PATH))));
}

/** Minimal PNG reader for the checked-in RGBA8 reference screenshot. */
function decodePng(bytes) {
  assert.deepEqual(
    Array.from(bytes.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'PNG signature',
  );
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (pos < bytes.length) {
    const length = bytes.readUInt32BE(pos);
    const type = bytes.toString('ascii', pos + 4, pos + 8);
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, '8-bit PNG');
      assert.equal(data[9], 6, 'RGBA PNG');
      assert.equal(data[12], 0, 'non-interlaced PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      let decoded;
      if (filter === 0) decoded = value;
      else if (filter === 1) decoded = (value + left) & 0xff;
      else if (filter === 2) decoded = (value + up) & 0xff;
      else if (filter === 3) decoded = (value + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        decoded = (value + paeth) & 0xff;
      } else {
        throw new Error(`Unsupported PNG filter ${filter}`);
      }
      out[y * stride + x] = decoded;
    }
  }
  return { width, height, data: out };
}

test('Sprite-0 timing ROM: generator, header and frame-exact screenshot comparison', () => {
  const romBytes = new Uint8Array(readFileSync(ROM_PATH));
  const cartridge = new NesCartridge(parseInes(romBytes));
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(bytesEqual(buildSprite0Rom(), romBytes), true, 'checked-in ROM matches generator');
  assert.equal(bytesEqual(buildSprite0ChrRom(), cartridge.chrRom), true, 'CHR ROM matches generator');

  // Frame 6 is checked in as a PNG screenshot; the comparison is exact per frame.
  const sys = makeSystem();
  for (let frame = 0; frame < 6; frame++) sys.runFrame();
  assert.equal(sys.ppu.frame, 6);
  const frame6 = Buffer.from(sys.ppu.framebuffer);
  const png = decodePng(readFileSync(SCREENSHOT_PATH));
  assert.equal(png.width, 256);
  assert.equal(png.height, 240);
  assert.equal(bytesEqual(frame6, png.data), true, 'frame 6 framebuffer equals reference screenshot');

  // The same frame number is deterministic across independent runs and two
  // frames later the screen is in the same steady state.
  const fresh = makeSystem();
  for (let frame = 0; frame < 6; frame++) fresh.runFrame();
  assert.equal(bytesEqual(fresh.ppu.framebuffer, frame6), true, 'fresh system renders identical frame 6');
  sys.runFrame();
  sys.runFrame();
  assert.equal(bytesEqual(sys.ppu.framebuffer, frame6), true, 'frame 8 equals frame 6 in steady state');

  // Row-80 grayscale boundary and lower-field fine-X split encode sprite-0 timing.
  const blue = paletteRgb(NES_PALETTE_RGB, 0x12);
  const white = paletteRgb(NES_PALETTE_RGB, 0x30);
  const grayBlue = paletteRgb(NES_PALETTE_RGB, 0x10);
  const red = paletteRgb(NES_PALETTE_RGB, 0x16);
  assert.deepEqual(pixelAt(frame6, 0, 20), blue, 'top field starts with colour 1');
  assert.deepEqual(pixelAt(frame6, 4, 20), white, 'top stripe colour 2');
  assert.deepEqual(pixelAt(frame6, 103, 80), red, 'sprite-0 ball pixel at x=103');
  assert.deepEqual(pixelAt(frame6, 96, 80), blue, 'coloured background before sprite-0 hit');
  assert.deepEqual(pixelAt(frame6, 135, 80), white, 'coloured stripe before the grayscale boundary');
  assert.deepEqual(pixelAt(frame6, 155, 80), blue, 'coloured background before sprite-0 poll response');
  assert.deepEqual(pixelAt(frame6, 159, 80), white, 'last coloured stripe pixel before grayscale');
  assert.deepEqual(pixelAt(frame6, 160, 80), grayBlue, 'row 80 grayscale starts at poll-response dot');
  assert.deepEqual(pixelAt(frame6, 0, 81), white, 'lower field shifted by fine-X 4');
  assert.deepEqual(pixelAt(frame6, 4, 81), grayBlue, 'lower field keeps grayscale and shifted colour 1');
});
