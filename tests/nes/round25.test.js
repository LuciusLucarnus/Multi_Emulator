import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Apu,
  DENDY_TIMING,
  EMPHASIS_ATTENUATION,
  MAPPER87_CHR_BANK_SIZE,
  MAPPER87_MAX_CHR_SIZE,
  MAPPER87_PRG_SIZE,
  MAPPER89_CHR_BANK_SIZE,
  MAPPER89_MAX_CHR_SIZE,
  MAPPER89_MAX_PRG_SIZE,
  MAPPER89_PRG_BANK_SIZE,
  MAPPER93_CHR_RAM_SIZE,
  MAPPER93_MAX_PRG_SIZE,
  MAPPER93_PRG_BANK_SIZE,
  MAPPER113_CHR_BANK_SIZE,
  MAPPER113_MAX_CHR_SIZE,
  MAPPER113_MAX_PRG_SIZE,
  MAPPER113_PRG_BANK_SIZE,
  MAPPER113_REGISTER_MASK,
  MAPPER113_REGISTER_VALUE,
  Mapper87,
  Mapper89,
  Mapper93,
  Mapper113,
  NES_PALETTE_RGB,
  Nes,
  NesCartridge,
  PAL_TIMING,
  Ppu,
  createMapper,
  hashNesState,
  isMapperSupported,
  parseInes,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  createPpuFixture,
  makeInesRom,
  paletteRgb,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
  bytesEqual,
} from '../helpers/fixtures.js';
import {
  buildFrameIrqRom,
  buildMapper87Rom,
  buildMapper89Rom,
  buildMapper93Rom,
  buildMapper113Rom,
  buildPpuEdgeRom,
} from '../../scripts/make-test-rom.js';
import {
  BENCH_SLOWEST_FRAMES,
  DEFAULT_BENCH_FRAMES,
  benchmarkRom,
  formatBenchReport,
  percentile,
  runBenchmark,
  summarizeFrameTimes,
} from '../../scripts/bench.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;
const GREEN = 0x2a;

function romBytes(file) {
  return new Uint8Array(readFileSync(join(ROM_DIR, file)));
}

function loadRom(file, options = {}) {
  const bytes = romBytes(file);
  const cartridge = new NesCartridge(parseInes(bytes));
  const sys = new Nes(cartridge, { rewind: false, ...options });
  return { sys, cartridge, bytes };
}

function fillNametable(ppu, base, tile) {
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(base + i, tile);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(base + 0x3c0 + i, 0);
}

function setSprite(ppu, index, y, tile, attr, x) {
  ppu.oam[index * 4] = y;
  ppu.oam[index * 4 + 1] = tile;
  ppu.oam[index * 4 + 2] = attr;
  ppu.oam[index * 4 + 3] = x;
}

function warmUp(ppu) {
  ppu.stepDots(341 * 262);
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
}

function expectedEmphasisRgb(rawValue, grey, emphasis, timingName = 'ntsc') {
  const masked = grey ? rawValue & 0x30 : rawValue & 0x3f;
  let r = NES_PALETTE_RGB[masked * 3];
  let g = NES_PALETTE_RGB[masked * 3 + 1];
  let b = NES_PALETTE_RGB[masked * 3 + 2];
  let e = emphasis;
  if (timingName !== 'ntsc') e = ((e & 1) << 1) | ((e & 2) >> 1) | (e & 4);
  if ((masked & 0x0f) <= 0x0d && e !== 0) {
    let rr = r;
    let gg = g;
    let bb = b;
    if (e & 1) {
      gg *= EMPHASIS_ATTENUATION;
      bb *= EMPHASIS_ATTENUATION;
    }
    if (e & 2) {
      rr *= EMPHASIS_ATTENUATION;
      bb *= EMPHASIS_ATTENUATION;
    }
    if (e & 4) {
      rr *= EMPHASIS_ATTENUATION;
      gg *= EMPHASIS_ATTENUATION;
    }
    r = Math.trunc(rr);
    g = Math.trunc(gg);
    b = Math.trunc(bb);
  }
  return [r, g, b, 255];
}

/* ------------------------------------------------------------------ */
/* 1. Bild-Randfälle                                                   */
/* ------------------------------------------------------------------ */

test('Round 25 PPU frame skip: odd rendered frames alternate by one dot, rendering-gated and NTSC-only', () => {
  const { ppu, mapper } = createPpuFixture({ mirroring: 'vertical' });
  ppu.writeReg(1, 0x1e); // BG + sprites, left columns shown
  const measureFrame = () => {
    const start = ppu.frame;
    let dots = 0;
    while (ppu.frame === start) {
      ppu.tick();
      dots++;
    }
    return dots;
  };
  const lengths = [];
  for (let i = 0; i < 6; i++) lengths.push(measureFrame());
  assert.deepEqual(lengths, [89342, 89341, 89342, 89341, 89342, 89341]);

  // Sprite-only rendering also skips the dot on odd frames.
  {
    const spriteOnly = createPpuFixture({ mirroring: 'vertical' }).ppu;
    spriteOnly.writeReg(1, 0x10);
    const start = spriteOnly.frame;
    while (spriteOnly.frame === start) spriteOnly.tick();
    let dots = 0;
    const nextStart = spriteOnly.frame;
    while (spriteOnly.frame === nextStart) {
      spriteOnly.tick();
      dots++;
    }
    assert.equal(dots, 89341, 'sprite-only rendering on an odd frame');
  }

  // Exact skip point: pre-render dot 339 jumps straight to scanline 0 dot 0.
  {
    const exact = createPpuFixture({ mirroring: 'vertical' }).ppu;
    exact.writeReg(1, 0x08);
    exact.stepDots(341 * 262); // frame 0 -> frame 1, rendering delay expired
    assert.equal(exact.scanline, 0);
    assert.equal(exact.dot, 0);
    assert.equal(exact.oddFrame, true);
    exact.scanline = 261;
    exact.dot = 339;
    const frame = exact.frame;
    exact.tick();
    assert.equal(exact.scanline, 0);
    assert.equal(exact.dot, 0);
    assert.equal(exact.frame, frame + 1);
    assert.equal(exact.oddFrame, false);
  }

  // Rendering disabled: the odd frame keeps the full 89342 dots.
  {
    const off = createPpuFixture({ mirroring: 'vertical' }).ppu;
    off.stepDots(341 * 262);
    assert.equal(off.oddFrame, true);
    off.writeReg(1, 0x00);
    const start = off.frame;
    let dots = 0;
    while (off.frame === start) {
      off.tick();
      dots++;
    }
    assert.equal(dots, 89342);
  }

  // PAL and Dendy never skip the dot (312 scanlines, odd rendering frames).
  for (const timing of [PAL_TIMING, DENDY_TIMING]) {
    const pal = new Ppu({ mapper, mirroring: 'vertical', timing });
    pal.writeReg(1, 0x1e);
    pal.stepDots(timing.dotsPerScanline * timing.scanlinesPerFrame);
    assert.equal(pal.oddFrame, true);
    const start = pal.frame;
    let dots = 0;
    while (pal.frame === start) {
      pal.tick();
      dots++;
    }
    assert.equal(dots, timing.dotsPerScanline * timing.scanlinesPerFrame, `${timing.name} odd frame`);
    assert.equal(pal.scanline, 0);
    assert.equal(pal.dot, 0);
  }

  // Save state keeps oddFrame and the skip point.
  {
    const saved = createPpuFixture({ mirroring: 'vertical' }).ppu;
    saved.writeReg(1, 0x08);
    saved.stepDots(341 * 262);
    saved.scanline = 261;
    saved.dot = 339;
    assert.equal(saved.oddFrame, true);
    const snapshot = saved.saveState();
    const restored = new Ppu({ mapper: saved.mapper, mirroring: 'vertical' });
    restored.loadState(snapshot);
    assert.equal(restored.oddFrame, true);
    restored.tick();
    assert.equal(restored.scanline, 0);
    assert.equal(restored.dot, 0);
  }
});

test('Round 25 PPU sprite-0 hit with hidden left columns: masks, first hit at x=8, headless and helper parity', () => {
  const setup = (mask, headless = false) => {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // BG colour 3 (blue)
    writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0x00)); // sprite colour 1 (red)
    writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
    writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    fillNametable(ppu, 0x2000, 1);
    ppu.oam.fill(0xff);
    setSprite(ppu, 0, 9, 5, 0x00, 2); // opaque 8x8 sprite over x=2..9, top line 10
    ppu.writeReg(0, 0x00);
    ppu.writeReg(1, mask);
    if (headless) {
      ppu.headless = true;
      ppu.renderPixels = false;
    }
    return { ppu, chassis: ppu };
  };

  const runToX7 = (ppu) => {
    warmUp(ppu);
    ppu.stepDots(10 * 341);
    ppu.stepDots(9); // dots 0..8 -> pixels x=0..7
  };

  // Both left columns hidden (mask $18): nothing rendered at x<8, no hit until x=8.
  {
    const { ppu } = setup(0x18);
    runToX7(ppu);
    assert.equal(ppu.status & 0x40, 0, 'mask $18: no hit in clipped left column');
    assert.deepEqual(pixelAt(ppu.framebuffer, 2, 10), paletteRgb(NES_PALETTE_RGB, BLACK));
    ppu.stepDots(1); // x=8, both layers unclipped
    assert.ok(ppu.status & 0x40, 'mask $18: hit starts at x=8');
    assert.deepEqual(pixelAt(ppu.framebuffer, 8, 10), paletteRgb(NES_PALETTE_RGB, RED));
  }

  // BG left shown, sprites left hidden (mask $1a): sprite row clipped, BG visible.
  {
    const { ppu } = setup(0x1a);
    runToX7(ppu);
    assert.equal(ppu.status & 0x40, 0, 'mask $1a: no hit while sprite left is clipped');
    assert.deepEqual(pixelAt(ppu.framebuffer, 2, 10), paletteRgb(NES_PALETTE_RGB, BLUE));
    ppu.stepDots(1);
    assert.ok(ppu.status & 0x40, 'mask $1a: hit starts at x=8');
    assert.deepEqual(pixelAt(ppu.framebuffer, 8, 10), paletteRgb(NES_PALETTE_RGB, RED));
  }

  // BG left hidden, sprites left shown (mask $1c): sprite visible, BG begins at x=8.
  {
    const { ppu } = setup(0x1c);
    runToX7(ppu);
    assert.equal(ppu.status & 0x40, 0, 'mask $1c: no hit while background left is clipped');
    assert.deepEqual(pixelAt(ppu.framebuffer, 2, 10), paletteRgb(NES_PALETTE_RGB, RED));
    ppu.stepDots(1);
    assert.ok(ppu.status & 0x40, 'mask $1c: hit starts at x=8');
    assert.deepEqual(pixelAt(ppu.framebuffer, 8, 10), paletteRgb(NES_PALETTE_RGB, RED));
  }

  // Both left columns shown (mask $1e): first overlap at x=2 already sets the flag.
  {
    const { ppu } = setup(0x1e);
    warmUp(ppu);
    ppu.stepDots(10 * 341);
    ppu.stepDots(4); // dots 0..3 -> pixels x=0..2
    assert.ok(ppu.status & 0x40, 'mask $1e: hit at x=2');
    assert.deepEqual(pixelAt(ppu.framebuffer, 2, 10), paletteRgb(NES_PALETTE_RGB, RED));
  }

  // Headless no-pixel path computes the exact same sprite-0 hit timing.
      for (const mask of [0x18, 0x1a, 0x1c, 0x1e]) {
    const { ppu } = setup(mask, true);
    warmUp(ppu);
    ppu.stepDots(10 * 341);
    ppu.stepDots(9);
    assert.equal(ppu.status & 0x40, mask === 0x1e ? 0x40 : 0, `headless mask $${mask.toString(16)} before x=8`);
    ppu.stepDots(1);
    assert.ok(ppu.status & 0x40, `headless mask $${mask.toString(16)} at x=8`);
  }

  // renderScanline helper matches the same clip rules.
  for (const mask of [0x18, 0x1a, 0x1c, 0x1e]) {
    const { ppu } = setup(mask);
    ppu.status &= ~0x40;
    ppu.renderScanline(10);
    assert.ok(ppu.status & 0x40, `renderScanline mask $${mask.toString(16)} hit at x=8+`);
  }
});

test('Round 25 open bus reads used by games: $4015 bit 5, $2002 low bits, palette top bits, ROM', () => {
  // $4015 bit 5 is CPU open bus; Apu.readStatus() itself stays APU-only.
  {
    const cart = new NesCartridge(parseInes(makeInesRom({ mapper: 0, prg: new Uint8Array(16384) })));
    const sys = new Nes(cart, { headless: true, rewind: false });
    sys.apu.frameIrqInhibit = false;
    sys.apu.frameIrq = true;
    sys.bus.openBusValue = 0x20;
    assert.equal(sys.apu.readStatus() & 0x20, 0, 'pure APU status keeps bit 5 clear');
    sys.apu.frameIrq = true;
    assert.equal(sys.peekIo(0x4015), 0x60, 'peek merges open bus without clearing IRQ');
    assert.equal(sys.apu.frameIrq, true, 'peek did not clear the frame IRQ flag');
    assert.equal(sys.peekRead(0x4015), 0x60);
    assert.equal(sys.readIo(0x4015), 0x60, 'frame IRQ bit 6 + open bus bit 5');
    assert.equal(sys.apu.frameIrq, false, 'real read still clears the frame IRQ');
    sys.bus.openBusValue = 0xff;
    assert.equal(sys.readIo(0x4015) & 0x20, 0x20);
    sys.bus.openBusValue = 0xdf;
    assert.equal(sys.readIo(0x4015) & 0x20, 0);
    sys.bus.openBusValue = 0x77;
    assert.equal(sys.readIo(0x4000), 0x77, 'write-only APU register returns CPU open bus');
    assert.equal(sys.readIo(0x4018), 0x77, 'test-mode space returns CPU open bus');
  }

  // PPU open bus: write-only registers, $2002 low bits, palette $2007 top bits.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.openBus = 0x9c;
    for (const reg of [0, 1, 3, 5, 6]) {
      assert.equal(ppu.readReg(reg), 0x9c, `PPU write-only register $200${reg}`);
      assert.equal(ppu.peekReg(reg), 0x9c);
      ppu.openBus = 0x9c;
    }
    ppu.status = 0;
    ppu.openBus = 0x15;
    assert.equal(ppu.readReg(2), 0x15, '$2002 low 5 bits from open bus');
    assert.equal(ppu.status & 0x80, 0);
    ppu.status = 0xe0;
    ppu.openBus = 0x0a;
    assert.equal(ppu.readReg(2), 0xea, '$2002 status upper bits + open bus low bits');
    assert.equal(ppu.status & 0x80, 0, 'vblank flag cleared');
    ppu.paletteWrite(0x3f01, 0x2a);
    ppu.v = 0x3f01;
    ppu.openBus = 0xc0;
    assert.equal(ppu.peekReg(7), 0xea, 'peek palette read merges open bus top bits');
    assert.equal(ppu.readReg(7), 0xea, 'palette read returns 6-bit value + open bus top 2 bits');
    ppu.v = 0x3f01;
    ppu.openBus = 0x40;
    assert.equal(ppu.peekReg(7), 0x6a, 'peek palette read also merges open bus top bits');
    ppu.v = 0x3f02;
    ppu.paletteWrite(0x3f02, 0x15);
    ppu.openBus = 0x80;
    assert.equal(ppu.readReg(7), 0x95);
    // $2004 read drives its byte onto the PPU bus and updates open bus.
    ppu.oam[0] = 0x7b;
    ppu.oamAddr = 0;
    assert.equal(ppu.readReg(4), 0x7b);
    assert.equal(ppu.openBus, 0x7b);
  }

  // ROM-level self-tests ($2002/$2007/$4018 open bus) and the clip self-test.
  {
    const { sys, bytes } = loadRom('polycore-ppuedge.nes', { headless: true, renderPixels: true });
    assert.equal(bytesEqual(buildPpuEdgeRom(), bytes), true, 'ppuedge ROM matches generator');
    for (let i = 0; i < 16; i++) sys.runFrame();
    assert.equal(sys.ram[0], 0x5e);
    assert.equal(sys.ram[1], 1, '$2002 low bits from open bus');
    assert.equal(sys.ram[2], 1, 'palette read top bits from open bus (+$2000 latch)');
    assert.equal(sys.ram[3], 1, 'CPU $4018 open bus');
    assert.equal(sys.ram[4], 1, 'no sprite-0 hit while the left column is hidden');
    assert.equal(sys.ram[5], 1, 'sprite-0 hit when the left column is shown');
    assert.equal(sys.ram[6], 1, 'fixed scene ready');
  }
});

test('Round 25 greyscale + emphasis: all colors/combinations match the reference and the fixed ROM image', () => {
  // Exhaustive: 64 palette values x 8 emphasis values x greyscale x two render paths.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    for (let raw = 0; raw < 64; raw++) {
      ppu.palette[0] = raw;
      for (let grey = 0; grey <= 1; grey++) {
        for (let emphasis = 0; emphasis < 8; emphasis++) {
          const mask = grey | (emphasis << 5);
          ppu.writeReg(1, mask);
          const expected = expectedEmphasisRgb(raw, grey, emphasis, 'ntsc');
          ppu.v = 0;
          ppu.scanline = 0;
          ppu.dot = 0;
          ppu.stepDots(4);
          assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected, `pipeline raw ${raw} mask $${mask.toString(16)}`);
          ppu.renderScanline(0);
          assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected, `helper raw ${raw} mask $${mask.toString(16)}`);
        }
      }
    }
  }

  // The $xE/$xF columns are untouched by emphasis without greyscale, but
  // greyscale masks them first ($0F -> $00, $1E -> $10), so emphasis applies.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    const renderDot0 = (mask) => {
      ppu.writeReg(1, mask);
      ppu.scanline = 0;
      ppu.dot = 0;
      ppu.stepDots(4);
    };
    ppu.palette[0] = 0x0f;
    renderDot0(0x20);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, 0x0f), 'no emphasis on $0F column');
    renderDot0(0x21);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expectedEmphasisRgb(0x0f, true, 1), 'grey makes $0F -> $00, then emphasis');
    ppu.palette[0] = 0x1e;
    renderDot0(0x20);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, 0x1e), 'no emphasis on $1E column');
    renderDot0(0x21);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expectedEmphasisRgb(0x1e, true, 1));
  }

  // Headless renderPixels path shares the same output.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.headless = true;
    ppu.renderPixels = true;
    for (const raw of [0x00, 0x0f, 0x16, 0x1e, 0x2a, 0x35, 0x0d, 0x2d]) {
      ppu.palette[0] = raw;
      for (const mask of [0x01, 0x21, 0x41, 0x61, 0x81, 0xa1, 0xc1, 0xe1]) {
        ppu.writeReg(1, mask);
        ppu.scanline = 0;
        ppu.dot = 0;
        ppu.stepDots(4);
        assert.deepEqual(
          pixelAt(ppu.framebuffer, 0, 0),
          expectedEmphasisRgb(raw, mask & 1, (mask >> 5) & 7, 'ntsc'),
          `headless raw ${raw} mask $${mask.toString(16)}`,
        );
      }
    }
  }

  // PAL and Dendy swap red and green emphasis.
  for (const timing of [PAL_TIMING, DENDY_TIMING]) {
    const { ppu, mapper } = createPpuFixture({ mirroring: 'vertical' });
    const palPpu = new Ppu({ mapper, mirroring: 'vertical', timing });
    for (const raw of [0x00, 0x0f, 0x16, 0x1e, 0x2a, 0x0d]) {
      palPpu.palette[0] = raw;
      for (const emphasis of [1, 2, 3, 4, 5, 6, 7]) {
        for (const grey of [0, 1]) {
          const mask = grey | (emphasis << 5);
          palPpu.writeReg(1, mask);
          palPpu.scanline = 0;
          palPpu.dot = 0;
          palPpu.stepDots(4);
          assert.deepEqual(
            pixelAt(palPpu.framebuffer, 0, 0),
            expectedEmphasisRgb(raw, grey, emphasis, timing.name),
            `${timing.name} raw ${raw} mask $${mask.toString(16)}`,
          );
          palPpu.renderScanline(0);
          assert.deepEqual(pixelAt(palPpu.framebuffer, 0, 0), expectedEmphasisRgb(raw, grey, emphasis, timing.name));
        }
      }
    }
    assert.ok(ppu);
  }

  // Fixed ROM image: greyscale + red emphasis, static tiles/sprite. Compare
  // the complete 256x240 framebuffer against an independent reference.
  {
    const { sys, bytes } = loadRom('polycore-ppuedge.nes', { headless: true, renderPixels: true });
    for (let i = 0; i < 16; i++) sys.runFrame();
    assert.equal(sys.ram[0], 0x5e);
    assert.equal(sys.ram[6], 1);
    assert.equal(sys.ppu.mask, 0x3f);
    const bgPalette = [0x0f, 0x16, 0x2a, 0x1e];
    const expectedPixelAt = (x, y) => {
      let raw = bgPalette[0];
      if (y < 8) {
        const col = x >> 3;
        const dx = x & 7;
        if (col === 1) raw = bgPalette[3]; // tile 1 solid colour 3
        else if (col === 2) {
          const bit = 7 - dx;
          const pixel = ((0xaa >> bit) & 1) | (((0x55 >> bit) & 1) << 1);
          raw = bgPalette[pixel]; // tile 2 alternating colour 1/2
        } else if (col === 3) raw = bgPalette[2]; // tile 3 solid colour 2
        else if (col === 4) raw = bgPalette[1]; // tile 4 solid colour 1
      }
      if (x >= 64 && x <= 71 && y >= 80 && y <= 87) raw = 0x2a; // sprite palette color 1
      return expectedEmphasisRgb(raw, true, 1, 'ntsc');
    };
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 256; x++) {
        const expected = expectedPixelAt(x, y);
        const actual = pixelAt(sys.framebuffer, x, y);
        if (actual[0] !== expected[0] || actual[1] !== expected[1] || actual[2] !== expected[2] || actual[3] !== expected[3]) {
          assert.deepEqual(actual, expected, `fixed image pixel (${x},${y})`);
        }
      }
    }
    // Explicit reference samples (grey tiers and attenuated columns).
    assert.deepEqual(pixelAt(sys.framebuffer, 0, 0), [102, 85, 85, 255]);
    assert.deepEqual(pixelAt(sys.framebuffer, 8, 0), [173, 145, 145, 255]);
    assert.deepEqual(pixelAt(sys.framebuffer, 17, 0), [255, 213, 214, 255]);
    assert.deepEqual(pixelAt(sys.framebuffer, 64, 80), [255, 213, 214, 255]);
    assert.equal(bytesEqual(buildPpuEdgeRom(), bytes), true);
  }

  // Headless and non-headless fixed frame plus save-state round trip.
  {
    const headless = loadRom('polycore-ppuedge.nes', { headless: true, renderPixels: true }).sys;
    const normal = loadRom('polycore-ppuedge.nes', { rewind: false }).sys;
    for (let i = 0; i < 16; i++) {
      headless.runFrame();
      normal.runFrame();
    }
    assert.equal(Buffer.compare(Buffer.from(headless.framebuffer), Buffer.from(normal.framebuffer)), 0);
    const savedState = JSON.parse(JSON.stringify(normal.serializeState()));
    const restored = loadRom('polycore-ppuedge.nes', { rewind: false }).sys;
    restored.deserializeState(savedState);
    const expectedHash = hashNesState(normal.serializeState());
    for (let i = 0; i < 4; i++) {
      restored.runFrame();
      normal.runFrame();
    }
    assert.equal(hashNesState(restored.serializeState()), hashNesState(normal.serializeState()));
    assert.equal(Buffer.compare(Buffer.from(restored.framebuffer), Buffer.from(normal.framebuffer)), 0);
    assert.ok(expectedHash);
  }
});

/* ------------------------------------------------------------------ */
/* 2. Mapper 87, 89, 93, 113                                           */
/* ------------------------------------------------------------------ */

function bankedPrg(bankSize, bankCount, fill = 0xee) {
  const prg = new Uint8Array(bankSize * bankCount);
  prg.fill(fill);
  for (let bank = 0; bank < bankCount; bank++) prg[bank * bankSize] = (0x40 + bank) & 0xff;
  return prg;
}

function signatureChr(bankSize, bankCount) {
  const chr = new Uint8Array(bankSize * bankCount);
  for (let bank = 0; bank < bankCount; bank++) {
    chr.fill((0x80 + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  return chr;
}

test('Round 25 Mapper 87 (J87): fixed PRG, swapped CHR banks, open bus and test ROM', () => {
  assert.equal(isMapperSupported(87), true);
  assert.ok(supportedMappers().includes(87));
  assert.equal(MAPPER87_PRG_SIZE, 32768);
  assert.equal(MAPPER87_CHR_BANK_SIZE, 8192);
  assert.equal(MAPPER87_MAX_CHR_SIZE, 32768);

  // 32 KiB PRG (fixed banks at $8000/$C000), 32 KiB CHR (4 banks).
  {
    const prg = new Uint8Array(32768).fill(0xee);
    prg[0] = 0x40;
    prg[0x4000] = 0x41;
    const chr = signatureChr(8192, 4);
    const cartridge = new NesCartridge(parseInes(makeInesRom({ mapper: 87, prg, chr })));
    const mapper = createMapper(cartridge);
    assert.ok(mapper instanceof Mapper87);
    assert.equal(mapper.name, 'J87');
    assert.equal(mapper.id, 87);
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    assert.equal(mapper.cpuRead(0xbfff), 0xee);
    assert.equal(mapper.cpuRead(0xc000), 0x41);
    assert.equal(mapper.ppuRead(0x0000), 0x80);
    assert.equal(mapper.ppuRead(0x1fff), 0x80);

    // Swapped CHR bank bits: 1 -> bank 2, 2 -> bank 1, 3 -> bank 3.
    mapper.cpuWrite(0x6000, 0x01);
    assert.equal(mapper.ppuRead(0x0000), 0x82);
    assert.equal(mapper.ppuRead(0x1fff), 0x82);
    mapper.cpuWrite(0x7fff, 0x02);
    assert.equal(mapper.ppuRead(0x0000), 0x81);
    mapper.cpuWrite(0x6abc, 0x03);
    assert.equal(mapper.ppuRead(0x0000), 0x83);
    mapper.cpuWrite(0x6000, 0x00);
    assert.equal(mapper.ppuRead(0x0000), 0x80);

    // Writes above $7FFF and below $6000 are ignored; reads return CPU open bus.
    mapper.cpuWrite(0x7fff, 0x03);
    mapper.cpuWrite(0x8000, 0x01);
    mapper.cpuWrite(0xffff, 0x02);
    mapper.cpuWrite(0x5fff, 0x00);
    assert.equal(mapper.ppuRead(0x0000), 0x83);
    mapper.openBus = () => 0xa7;
    assert.equal(mapper.cpuRead(0x6000), 0xa7);
    assert.equal(mapper.cpuRead(0x7fff), 0xa7);
    assert.equal(mapper.cpuRead(0x5fff), 0xa7);

    const saved = mapper.saveState();
    assert.equal(saved.version, 1);
    const restored = createMapper(cartridge);
    restored.loadState(saved);
    assert.equal(restored.ppuRead(0x0000), 0x83);
  }

  // 16 KiB PRG mirrors at $8000/$C000; 16 KiB CHR wraps with the swapped bits.
  {
    const prg = new Uint8Array(16384).fill(0x55);
    prg[0] = 0x40;
    prg[0x3fff] = 0x99;
    const chr = signatureChr(8192, 2);
    const cartridge = new NesCartridge(parseInes(makeInesRom({ mapper: 87, prg, chr })));
    const mapper = createMapper(cartridge);
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    assert.equal(mapper.cpuRead(0xc000), 0x40);
    assert.equal(mapper.cpuRead(0xffff), 0x99);
    mapper.cpuWrite(0x6000, 0x02); // raw 1 -> bank 1
    assert.equal(mapper.ppuRead(0x0000), 0x81);
    mapper.cpuWrite(0x6000, 0x01); // raw 2 -> bank 0 on 16 KiB CHR
    assert.equal(mapper.ppuRead(0x0000), 0x80);
  }

  // 24 KiB CHR banks wrap modulo 3.
  {
    const cartridge = new NesCartridge(parseInes(makeInesRom({
      mapper: 87,
      prg: new Uint8Array(16384),
      chr: signatureChr(8192, 3),
    })));
    const mapper = createMapper(cartridge);
    mapper.cpuWrite(0x6000, 0x03); // raw 3 -> bank 0
    assert.equal(mapper.ppuRead(0x0000), 0x80);
    mapper.cpuWrite(0x6000, 0x01); // raw 2 -> bank 2
    assert.equal(mapper.ppuRead(0x0000), 0x82);
  }

  // Validation.
  const rawMapper = (prg, chr, hasChrRam = false) => new Mapper87({
    mapperId: 87,
    prgRom: prg,
    chrRom: chr,
    chrRam: hasChrRam ? new Uint8Array(8192) : null,
    hasChrRam,
    mirroring: 'vertical',
  });
  assert.throws(() => rawMapper(new Uint8Array(24576), signatureChr(8192, 1)), /16 KiB or 32 KiB PRG/);
  assert.throws(() => rawMapper(new Uint8Array(65536), signatureChr(8192, 1)), /16 KiB or 32 KiB PRG/);
  assert.throws(() => rawMapper(new Uint8Array(32768), new Uint8Array(0), true), /CHR ROM/);
  assert.throws(() => rawMapper(new Uint8Array(32768), new Uint8Array(12 * 1024)), /CHR ROM/);
  assert.throws(() => rawMapper(new Uint8Array(32768), new Uint8Array(40 * 1024)), /CHR ROM/);

  // Test ROM.
  const { sys, bytes } = loadRom('polycore-mapper87.nes', { headless: true });
  assert.equal(bytesEqual(buildMapper87Rom(), bytes), true);
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 87);
  assert.equal(parsed.prgRom.length, 32768);
  assert.equal(parsed.chrRom.length, 32768);
  for (let i = 0; i < 10; i++) sys.runFrame();
  assert.equal(sys.ram[0], 0x5e);
  assert.equal(sys.ram[1], 1, 'fixed PRG markers');
  assert.equal(sys.ram[2], 1, 'swapped CHR banks');
  assert.equal(sys.ram[3], 1, '$6000 open bus read');
  assert.equal(sys.ram[4], 0x80);
  assert.ok(sys.cpu.pc >= 0xc000 && sys.cpu.pc < 0xffff, 'still looping in fixed PRG code');
});

test('Round 25 Mapper 89 (Sunsoft-2 on Sunsoft-3): bus conflicts, banking, one-screen mirroring and test ROM', () => {
  assert.equal(isMapperSupported(89), true);
  assert.ok(supportedMappers().includes(89));
  assert.equal(MAPPER89_PRG_BANK_SIZE, 16384);
  assert.equal(MAPPER89_CHR_BANK_SIZE, 8192);
  assert.equal(MAPPER89_MAX_PRG_SIZE, 128 * 1024);
  assert.equal(MAPPER89_MAX_CHR_SIZE, 128 * 1024);

  const makeMapper = () => {
    const prg = bankedPrg(16384, 8);
    for (let bank = 0; bank < 8; bank++) {
      const base = bank * 16384;
      prg[base + 0x100] = 0x12;
      prg[base + 0x101] = 0xf0;
      prg[base + 0x102] = 0xd9;
    }
    const chr = signatureChr(8192, 16);
    const cartridge = new NesCartridge(parseInes(makeInesRom({
      mapper: 89,
      prg,
      chr,
      mirroring: 'vertical',
    })));
    const mapper = createMapper(cartridge);
    return { mapper, cartridge };
  };

  {
    const { mapper, cartridge } = makeMapper();
    assert.ok(mapper instanceof Mapper89);
    assert.equal(mapper.name, 'Sunsoft-2 (Sunsoft-3)');
    assert.equal(mapper.id, 89);
    assert.equal(mapper.mirroring, 'single-low', 'reset overrides header mirroring');
    const seen = [];
    mapper.onMirroring = (mode) => seen.push(mode);
    mapper.reset();
    assert.deepEqual(seen, ['single-low']);
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    assert.equal(mapper.cpuRead(0xc000), 0x47, 'last 16 KiB bank fixed at $C000');
    assert.equal(mapper.ppuRead(0x0000), 0x80);

    // Bus-safe write: $12 -> PRG 1, CHR 2, one-screen low.
    mapper.cpuWrite(0x8100, 0x12);
    assert.equal(mapper.prgBank, 1);
    assert.equal(mapper.chrBank, 2);
    assert.equal(mapper.mirroring, 'single-low');
    assert.equal(mapper.cpuRead(0x8000), 0x41);
    assert.equal(mapper.cpuRead(0xc000), 0x47);
    assert.equal(mapper.ppuRead(0x0000), 0x82);
    assert.equal(mapper.ppuRead(0x1fff), 0x82);

    // $D9 -> bit7 CHR bit 3 (bank 9), PRG 5, bit3 one-screen high.
    mapper.cpuWrite(0x8102, 0xd9);
    assert.equal(mapper.prgBank, 5);
    assert.equal(mapper.chrBank, 9);
    assert.equal(mapper.mirroring, 'single-high');
    assert.deepEqual(seen.slice(-1), ['single-high']);
    assert.equal(mapper.cpuRead(0x8000), 0x45);
    assert.equal(mapper.ppuRead(0x0000), 0x89);

    // AND bus conflicts: $FF & $12 = $12 (bit 7 cleared, CHR stays bank 2).
    mapper.cpuWrite(0x8100, 0xff);
    assert.equal(mapper.prgBank, 1);
    assert.equal(mapper.chrBank, 2);
    assert.equal(mapper.mirroring, 'single-low');
    assert.equal(mapper.ppuRead(0x0000), 0x82);

    // $7F & $F0 = $70 -> PRG 7, CHR 0, single-low.
    mapper.cpuWrite(0x8101, 0x7f);
    assert.equal(mapper.prgBank, 7);
    assert.equal(mapper.chrBank, 0);
    assert.equal(mapper.cpuRead(0x8000), 0x47);
    assert.equal(mapper.ppuRead(0x0000), 0x80);

    // Bus conflicts also apply in the fixed bank at $C000-$FFFF ($EE byte).
    mapper.cpuWrite(0x8102, 0x00); // effective 0 -> bank 0
    mapper.cpuWrite(0xf000, 0x12); // $12 & $EE = $02 -> PRG 0, CHR 2, low
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrBank, 2);
    assert.equal(mapper.mirroring, 'single-low');
    assert.equal(mapper.ppuRead(0x0000), 0x82);

    mapper.openBus = () => 0x5c;
    assert.equal(mapper.cpuRead(0x6000), 0x5c);
    assert.equal(mapper.cpuRead(0x5fff), 0x5c);

    mapper.cpuWrite(0x8102, 0xd9);
    const saved = mapper.saveState();
    assert.equal(saved.version, 1);
    const restored = createMapper(cartridge);
    restored.loadState(saved);
    assert.equal(restored.prgBank, 5);
    assert.equal(restored.chrBank, 9);
    assert.equal(restored.mirroring, 'single-high');
    assert.equal(restored.ppuRead(0x0000), 0x89);

    // Legacy/partial state without bankSelect reconstructs the register.
    const legacy = createMapper(cartridge);
    legacy.loadState({ prgBank: 3, chrBank: 9, mirroring: 'single-high' });
    assert.equal(legacy.prgBank, 3);
    assert.equal(legacy.chrBank, 9);
    assert.equal(legacy.mirroring, 'single-high');
    assert.equal(legacy.cpuRead(0x8000), 0x43);
    assert.equal(legacy.ppuRead(0x0000), 0x89);
  }

  // Validation.
  const rawMapper = (prgLength, chr, hasChrRam = false) => new Mapper89({
    mapperId: 89,
    prgRom: new Uint8Array(prgLength),
    chrRom: chr,
    chrRam: hasChrRam ? new Uint8Array(8192) : null,
    hasChrRam,
    mirroring: 'vertical',
  });
  assert.throws(() => rawMapper(24576, signatureChr(8192, 1)), /16 KiB banks/);
  assert.throws(() => rawMapper(9 * 16384, signatureChr(8192, 1)), /at most 128 KiB PRG/);
  assert.throws(() => rawMapper(16384, new Uint8Array(0), true), /CHR ROM/);
  assert.throws(() => rawMapper(16384, new Uint8Array(12 * 1024)), /CHR ROM/);
  assert.throws(() => rawMapper(16384, new Uint8Array(17 * 8192)), /CHR ROM/);

  // Test ROM.
  const { sys, bytes } = loadRom('polycore-mapper89.nes', { headless: true });
  assert.equal(bytesEqual(buildMapper89Rom(), bytes), true);
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 89);
  assert.equal(parsed.prgRom.length, 128 * 1024);
  assert.equal(parsed.chrRom.length, 128 * 1024);
  for (let i = 0; i < 10; i++) sys.runFrame();
  assert.equal(sys.ram[0], 0x5e);
  assert.equal(sys.ram[1], 1, 'PRG banks');
  assert.equal(sys.ram[2], 1, 'CHR banks including bit 7');
  assert.equal(sys.ram[3], 1, 'one-screen low/high mirroring');
  assert.equal(sys.ram[4], 1, 'AND bus conflicts');
  assert.equal(sys.ram[5], 0x89);
  assert.equal(sys.mapper.mirroring, 'single-low');
});

test('Round 25 Mapper 93 (Sunsoft-2 on Sunsoft-3R): bus conflicts, CHR-RAM enable and test ROM', () => {
  assert.equal(isMapperSupported(93), true);
  assert.ok(supportedMappers().includes(93));
  assert.equal(MAPPER93_PRG_BANK_SIZE, 16384);
  assert.equal(MAPPER93_MAX_PRG_SIZE, 128 * 1024);
  assert.equal(MAPPER93_CHR_RAM_SIZE, 8192);

  {
    const prg = bankedPrg(16384, 8);
    for (let bank = 0; bank < 8; bank++) {
      const base = bank * 16384;
      prg[base + 0x100] = 0x51;
      prg[base + 0x101] = 0x01;
      prg[base + 0x102] = 0x11;
      prg[base + 0x103] = 0x00;
    }
    const cartridge = new NesCartridge(parseInes(makeInesRom({
      mapper: 93,
      prg,
      chr: new Uint8Array(0),
      mirroring: 'horizontal',
    })));
    assert.equal(cartridge.hasChrRam, true);
    const mapper = createMapper(cartridge);
    assert.ok(mapper instanceof Mapper93);
    assert.equal(mapper.name, 'Sunsoft-2 (Sunsoft-3R)');
    assert.equal(mapper.id, 93);
    assert.equal(mapper.mirroring, 'horizontal', 'fixed from header');
    assert.equal(mapper.chrRamEnabled, false, 'CHR RAM off at reset');
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    assert.equal(mapper.cpuRead(0xc000), 0x47);

    // CHR RAM disabled: writes ignored, reads return PPU open bus / 0.
    mapper.ppuWrite(0x0000, 0x33);
    assert.equal(mapper.chrRam[0], 0);
    assert.equal(mapper.ppuRead(0x0000), 0);
    mapper.ppu = { openBus: 0xa5 };
    assert.equal(mapper.ppuRead(0x0000), 0xa5);
    mapper.ppu = null;

    // Enable via bus-safe $01 write and write/read both ends of the 8 KiB.
    mapper.cpuWrite(0x8101, 0x01);
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrRamEnabled, true);
    mapper.ppuWrite(0x0000, 0x5a);
    mapper.ppuWrite(0x1fff, 0x77);
    assert.equal(mapper.ppuRead(0x0000), 0x5a);
    assert.equal(mapper.ppuRead(0x1fff), 0x77);

    // Disable: writes are ignored, reads open bus; re-enable keeps old RAM.
    mapper.cpuWrite(0x8103, 0x00);
    assert.equal(mapper.chrRamEnabled, false);
    mapper.ppuWrite(0x0000, 0x11);
    mapper.ppuWrite(0x1fff, 0x22);
    mapper.ppu = { openBus: 0x6c };
    assert.equal(mapper.ppuRead(0x0000), 0x6c);
    mapper.ppu = null;
    mapper.cpuWrite(0x8101, 0x01);
    assert.equal(mapper.ppuRead(0x0000), 0x5a);
    assert.equal(mapper.ppuRead(0x1fff), 0x77);

    // Bus-safe PRG 5 + AND conflicts ($41 & $11 = $01, $FF & $51 = $51).
    mapper.cpuWrite(0x8100, 0x51);
    assert.equal(mapper.prgBank, 5);
    assert.equal(mapper.chrRamEnabled, true);
    assert.equal(mapper.cpuRead(0x8000), 0x45);
    assert.equal(mapper.cpuRead(0xc000), 0x47);
    mapper.cpuWrite(0x8100, 0xff); // $FF & $51 = $51
    assert.equal(mapper.prgBank, 5);
    assert.equal(mapper.chrRamEnabled, true);
    mapper.cpuWrite(0x8102, 0x41); // $41 & $11 = $01 -> PRG 0, CHR on
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrRamEnabled, true);
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    mapper.cpuWrite(0x8101, 0xff); // $FF & $01 = $01
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrRamEnabled, true);
    assert.equal(mapper.mirroring, 'horizontal', 'register bits 3/4/7 do not change mirroring');

    // Open bus at $6000-$7FFF; writes there ignored.
    mapper.openBus = () => 0x3d;
    assert.equal(mapper.cpuRead(0x6000), 0x3d);
    assert.equal(mapper.cpuRead(0x7fff), 0x3d);

    mapper.cpuWrite(0x8100, 0x51);
    const saved = mapper.saveState();
    assert.equal(saved.version, 1);
    const restored = createMapper(cartridge);
    restored.loadState(saved);
    assert.equal(restored.prgBank, 5);
    assert.equal(restored.chrRamEnabled, true);
    assert.equal(restored.ppuRead(0x0000), 0x5a);
    const legacy = createMapper(cartridge);
    legacy.loadState({ prgBank: 2, chrRamEnabled: true, mirroring: 'horizontal' });
    assert.equal(legacy.prgBank, 2);
    assert.equal(legacy.chrRamEnabled, true);
    assert.equal(legacy.mirroring, 'horizontal');
  }

  // Validation.
  const rawMapper = (prgLength, chrLength, hasChrRam) => new Mapper93({
    mapperId: 93,
    prgRom: new Uint8Array(prgLength),
    chrRom: new Uint8Array(chrLength),
    chrRam: hasChrRam ? new Uint8Array(8192) : null,
    hasChrRam,
    mirroring: 'vertical',
  });
  assert.throws(() => rawMapper(16384, 8192, false), /needs 8 KiB CHR RAM/);
  assert.throws(() => rawMapper(24576, 0, true), /16 KiB banks/);
  assert.throws(() => rawMapper(9 * 16384, 0, true), /at most 128 KiB PRG/);

  // Test ROM.
  const { sys, bytes } = loadRom('polycore-mapper93.nes', { headless: true });
  assert.equal(bytesEqual(buildMapper93Rom(), bytes), true);
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 93);
  assert.equal(parsed.prgRom.length, 128 * 1024);
  assert.equal(parsed.chrRomSize, 0);
  for (let i = 0; i < 10; i++) sys.runFrame();
  assert.equal(sys.ram[0], 0x5e);
  assert.equal(sys.ram[1], 1, 'PRG banks');
  assert.equal(sys.ram[2], 1, 'AND bus conflicts');
  assert.equal(sys.ram[3], 1, 'CHR RAM enable / disabled write protection');
  assert.equal(sys.ram[4], 0x45);
  assert.equal(sys.mapper.chrRam[0], 0x5a);
  assert.equal(sys.mapper.chrRam[0x1fff], 0x77);
  assert.equal(sys.mapper.chrRamEnabled, true);
});

test('Round 25 Mapper 113 (HES NTD-8): register decode, banking, mirroring, no latch and test ROM', () => {
  assert.equal(isMapperSupported(113), true);
  assert.ok(supportedMappers().includes(113));
  assert.equal(MAPPER113_PRG_BANK_SIZE, 32768);
  assert.equal(MAPPER113_CHR_BANK_SIZE, 8192);
  assert.equal(MAPPER113_MAX_PRG_SIZE, 256 * 1024);
  assert.equal(MAPPER113_MAX_CHR_SIZE, 128 * 1024);
  assert.equal(MAPPER113_REGISTER_MASK, 0xe100);
  assert.equal(MAPPER113_REGISTER_VALUE, 0x4100);

  {
    const prg = new Uint8Array(8 * 32768);
    for (let bank = 0; bank < 8; bank++) {
      prg.fill((0x40 + bank) & 0xff, bank * 32768, (bank + 1) * 32768);
    }
    const chr = signatureChr(8192, 16);
    const cartridge = new NesCartridge(parseInes(makeInesRom({
      mapper: 113,
      prg,
      chr,
      mirroring: 'vertical',
    })));
    const mapper = createMapper(cartridge);
    assert.ok(mapper instanceof Mapper113);
    assert.equal(mapper.name, 'HES NTD-8');
    assert.equal(mapper.id, 113);
    assert.equal(mapper.mirroring, 'vertical', 'header mirroring until first write');
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrBank, 0);
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    assert.equal(mapper.ppuRead(0x0000), 0x80);
    const seen = [];
    mapper.onMirroring = (mode) => seen.push(mode);

    // All eight 32 KiB PRG banks.
    for (let bank = 0; bank < 8; bank++) {
      mapper.cpuWrite(0x4100, bank << 3);
      assert.equal(mapper.prgBank, bank);
      assert.equal(mapper.cpuRead(0x8000), 0x40 + bank);
      assert.equal(mapper.cpuRead(0xffff), 0x40 + bank);
    }

    // All valid register pages decode with (address & $E100) == $4100.
    const validPages = [
      0x4100, 0x41ff, 0x4300, 0x43ff, 0x4500, 0x4700, 0x4900, 0x4b00,
      0x4d00, 0x4f00, 0x5100, 0x5300, 0x5500, 0x5700, 0x5900, 0x5b00,
      0x5d00, 0x5fff,
    ];
    validPages.forEach((address, index) => {
      const bank = index % 8;
      mapper.cpuWrite(address, (bank << 3) | 0x80); // vertical + PRG bank
      assert.equal(mapper.prgBank, bank, `valid page $${address.toString(16)}`);
      assert.equal(mapper.mirroring, 'vertical');
      assert.equal(mapper.cpuRead(0x8000), 0x40 + bank);
    });

    // Invalid pages and the $8000-$FFFF window must not touch the latch.
    mapper.cpuWrite(0x4100, 0x18); // PRG 3, CHR 0, horizontal
    assert.equal(mapper.prgBank, 3);
    assert.equal(mapper.mirroring, 'horizontal');
    const before = mapper.saveState();
    for (const address of [
      0x3f00, 0x4000, 0x4200, 0x4400, 0x4600, 0x4800, 0x4a00, 0x4c00,
      0x4e00, 0x5000, 0x5200, 0x5400, 0x5600, 0x5800, 0x5a00, 0x5c00,
      0x5e00, 0x6000, 0x7fff, 0x8000, 0x8001, 0xffff, 0xc000,
    ]) {
      mapper.cpuWrite(address, 0xff);
      assert.deepEqual(mapper.saveState(), before, `ignored write at $${address.toString(16)}`);
    }

    // No bus conflicts: write $FF selects every bit (PRG 7, CHR 15, vertical)
    // even though reading $4100 returns the open-bus byte.
    mapper.openBus = () => 0xa7;
    assert.equal(mapper.cpuRead(0x4100), 0xa7);
    mapper.cpuWrite(0x4100, 0xff);
    assert.equal(mapper.prgBank, 7);
    assert.equal(mapper.chrBank, 15);
    assert.equal(mapper.mirroring, 'vertical');
    assert.equal(mapper.cpuRead(0x8000), 0x47);
    assert.equal(mapper.ppuRead(0x0000), 0x8f);
    assert.equal(mapper.ppuRead(0x1fff), 0x8f);

    // Mirroring bit 7: 0 horizontal, 1 vertical.
    mapper.cpuWrite(0x4300, 0x00);
    assert.equal(mapper.mirroring, 'horizontal');
    assert.equal(mapper.chrBank, 0);
    mapper.cpuWrite(0x5f00, 0x80);
    assert.equal(mapper.mirroring, 'vertical');
    assert.equal(mapper.chrBank, 0);
    assert.deepEqual(seen.slice(-2), ['horizontal', 'vertical']);

    // All sixteen 8 KiB CHR banks (bit 6 supplies CHR bank bit 3).
    for (let bank = 0; bank < 16; bank++) {
      const value = (bank & 7) | ((bank & 8) << 3);
      mapper.cpuWrite(0x4100, value);
      assert.equal(mapper.prgBank, 0, `CHR bank ${bank} keeps PRG 0`);
      assert.equal(mapper.ppuRead(0x0000), 0x80 + bank);
      assert.equal(mapper.ppuRead(0x1fff), 0x80 + bank);
    }

    // Combined writes: $F4 -> PRG 6, CHR 12, vertical; $1D -> PRG 3, CHR 5, horizontal.
    mapper.cpuWrite(0x4100, 0xf4);
    assert.equal(mapper.prgBank, 6);
    assert.equal(mapper.chrBank, 12);
    assert.equal(mapper.mirroring, 'vertical');
    assert.equal(mapper.cpuRead(0x8000), 0x46);
    assert.equal(mapper.ppuRead(0x0000), 0x8c);
    mapper.cpuWrite(0x4100, 0x1d);
    assert.equal(mapper.prgBank, 3);
    assert.equal(mapper.chrBank, 5);
    assert.equal(mapper.mirroring, 'horizontal');
    assert.equal(mapper.cpuRead(0x8000), 0x43);
    assert.equal(mapper.ppuRead(0x0000), 0x85);

    // Open bus in expansion/PRG-RAM space; writes to $6000-$7FFF ignored.
    assert.equal(mapper.cpuRead(0x6000), 0xa7);
    mapper.cpuWrite(0x6000, 0xff);
    assert.equal(mapper.prgBank, 3);
    assert.equal(mapper.chrBank, 5);

    mapper.cpuWrite(0x4100, 0xf4);
    const saved = mapper.saveState();
    assert.equal(saved.version, 1);
    const restored = createMapper(cartridge);
    restored.loadState(saved);
    assert.equal(restored.prgBank, 6);
    assert.equal(restored.chrBank, 12);
    assert.equal(restored.mirroring, 'vertical');
    assert.equal(restored.ppuRead(0x0000), 0x8c);
    const legacy = createMapper(cartridge);
    legacy.loadState({ prgBank: 3, chrBank: 9, mirroring: 'vertical' });
    assert.equal(legacy.prgBank, 3);
    assert.equal(legacy.chrBank, 9);
    assert.equal(legacy.mirroring, 'vertical');
    assert.equal(legacy.ppuRead(0x0000), 0x89);
  }

  // CHR RAM is accepted and bank-wrapped like mapper 79.
  {
    const cartridge = new NesCartridge(parseInes(makeInesRom({
      mapper: 113,
      prg: new Uint8Array(2 * 32768),
      chr: new Uint8Array(0),
    })));
    const mapper = createMapper(cartridge);
    assert.equal(cartridge.hasChrRam, true);
    mapper.ppuWrite(0x0000, 0x42);
    mapper.ppuWrite(0x1fff, 0x99);
    assert.equal(mapper.ppuRead(0x0000), 0x42);
    assert.equal(mapper.ppuRead(0x1fff), 0x99);
    mapper.cpuWrite(0x4100, 0x41); // CHR bank 9 wraps to the single CHR RAM bank
    assert.equal(mapper.chrBank, 9);
    assert.equal(mapper.ppuRead(0x0000), 0x42);
    assert.equal(mapper.ppuRead(0x1fff), 0x99);
  }

  // Validation.
  const rawMapper = (prgLength, chr, hasChrRam = false) => new Mapper113({
    mapperId: 113,
    prgRom: new Uint8Array(prgLength),
    chrRom: chr,
    chrRam: hasChrRam ? new Uint8Array(8192) : null,
    hasChrRam,
    mirroring: 'vertical',
  });
  assert.throws(() => rawMapper(0, signatureChr(8192, 1)), /32 KiB banks/);
  assert.throws(() => rawMapper(24576, signatureChr(8192, 1)), /32 KiB banks/);
  assert.throws(() => rawMapper(9 * 32768, signatureChr(8192, 1)), /at most 256 KiB PRG/);
  assert.throws(() => rawMapper(32768, new Uint8Array(12 * 1024)), /CHR ROM/);
  assert.throws(() => rawMapper(32768, new Uint8Array(17 * 8192)), /CHR ROM/);

  // Test ROM.
  const { sys, bytes } = loadRom('polycore-mapper113.nes', { headless: true });
  assert.equal(bytesEqual(buildMapper113Rom(), bytes), true);
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 113);
  assert.equal(parsed.prgRom.length, 256 * 1024);
  assert.equal(parsed.chrRom.length, 128 * 1024);
  for (let i = 0; i < 10; i++) sys.runFrame();
  assert.equal(sys.ram[0], 0x5e);
  assert.equal(sys.ram[1], 1, 'PRG banks and register addresses');
  assert.equal(sys.ram[2], 1, 'CHR banks and combined writes');
  assert.equal(sys.ram[3], 1, 'horizontal/vertical mirroring');
  assert.equal(sys.ram[4], 1, 'no $8000-$FFFF latch');
  assert.equal(sys.ram[5], 1, '$5F00 open bus read');
  assert.equal(sys.ram[6], 0x8c);
  assert.equal(sys.mapper.mirroring, 'horizontal');
  assert.equal(sys.mapper.prgBank, 0);
  assert.equal(sys.mapper.chrBank, 0);
});

/* ------------------------------------------------------------------ */
/* 3. APU-Frame-Counter                                                */
/* ------------------------------------------------------------------ */

test('Round 25 APU frame counter: 29830-cycle 4-step cadence, $4017 inhibit, 5-step silence, re-enable', () => {
  const apu = new Apu({ sampleRate: 44100, rcFilter: false });
  apu.step(29827);
  assert.equal(apu.irqLine, false);
  apu.step(1);
  assert.equal(apu.clock.cycles, 29828);
  assert.equal(apu.frameIrq, true, '4-step frame IRQ flag set at cycle 29828');
  assert.equal(apu.irqLine, true);
  apu.step(2); // the readable flag window spans 29828-29830
  assert.equal(apu.clock.cycles, 29830);
  assert.equal(apu.readStatus() & 0x40, 0x40, '$4015 reports the frame IRQ flag');
  assert.equal(apu.frameIrq, false, 'reading $4015 clears the frame IRQ');
  apu.step(1);
  assert.equal(apu.irqLine, false);

  while (!apu.irqLine) apu.step(1);
  assert.equal(apu.clock.cycles, 29828 + 29830, 'next 4-step IRQ exactly one period later');

  // Disable via $4017 bit 6: clears the pending flag immediately, no new IRQ.
  apu.writeReg(0x4017, 0x40);
  assert.equal(apu.frameIrq, false, '$4017 bit 6 clears a pending frame IRQ');
  assert.equal(apu.irqLine, false);
  assert.equal(apu.frameIrqInhibit, true);
  let inhibitedLine = false;
  for (let i = 0; i < 2 * 29830; i++) {
    apu.step(1);
    if (apu.irqLine) inhibitedLine = true;
  }
  assert.equal(inhibitedLine, false, 'inhibited 4-step mode never asserts the IRQ line');
  apu.step(2); // leave the two-cycle readable flag window of the inhibit point
  assert.equal(apu.frameIrq, false);

  // Re-enable 4-step via $4017 bit 6 = 0; next IRQ one period later.
  apu.writeReg(0x4017, 0x00);
  let after = 0;
  while (!apu.irqLine && after < 40000) {
    apu.step(1);
    after++;
  }
  assert.equal(after, 29830, 're-enabled 4-step IRQ after one frame-counter period');
  apu.readStatus();

  // 5-step mode from reset: never sets the frame IRQ flag.
  const five = new Apu({ sampleRate: 44100, rcFilter: false });
  five.writeReg(0x4017, 0x80);
  five.step(2 * 29830);
  assert.equal(five.frameMode5, true);
  assert.equal(five.frameIrq, false, '5-step mode never raises the frame IRQ');
  assert.equal(five.irqLine, false);
  assert.equal(five.readStatus() & 0x40, 0);
  five.step(2 * 37282);
  assert.equal(five.irqLine, false, '5-step mode stays quiet past its period');
});

test('Round 25 APU frame-counter ROM: 4-step/5-step and $4017 inhibit are frame-accurate, save-state safe', () => {
  const { sys, bytes } = loadRom('polycore-frameirq.nes', { headless: true });
  assert.equal(bytesEqual(buildFrameIrqRom(), bytes), true);
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 0);
  assert.equal(parsed.prgRom.length, 16384);

  const prg = bytes.slice(16, 16 + 16384);
  const irqVector = prg[0x3ffe] | (prg[0x3fff] << 8);
  const entries = [];
  const originalStep = sys.cpu.step.bind(sys.cpu);
  sys.cpu.step = () => {
    const beforeCpu = sys.cpu.cycles;
    const pcBefore = sys.cpu.pc;
    const cycles = originalStep();
    if (sys.cpu.pc === irqVector && pcBefore !== irqVector && cycles === 7) {
      entries.push(beforeCpu + cycles);
    }
    return cycles;
  };

  const irqCounts = [];
  for (let frame = 0; frame < 26; frame++) {
    sys.runFrame();
    irqCounts.push(sys.ram[1]);
  }

  assert.equal(sys.ram[2], 0x5e, 'test ROM marker');
  assert.equal(sys.ram[4], 1, '$4017=$40 inhibit holds over four frames');
  assert.equal(sys.ram[5], 1, '5-step mode raises no IRQ over four frames');
  assert.equal(sys.ram[6], 1, 're-enabling $4017=$00 resumes IRQs');
  assert.equal(sys.ram[7], 10, '10 frame IRQs serviced in total');
  assert.equal(sys.ram[8], 20, 'NMI frame clock reached frame 20');
  assert.equal(sys.ram[9] & 0x40, 0x40, 'IRQ handler read $4015 with frame IRQ bit set');
  assert.equal(entries.length, 10, 'CPU entered the IRQ handler 10 times');

  // Frame-scale accuracy: frames with 4-step enabled get one IRQ each;
  // inhibit and 5-step frames get none; re-enabled frames get one each.
  const deltas = [];
  for (let frame = 0; frame < 26; frame++) {
    deltas.push(irqCounts[frame] - (frame === 0 ? 0 : irqCounts[frame - 1]));
  }
  assert.deepEqual(deltas.slice(0, 8), [0, 1, 1, 1, 1, 1, 1, 1], 'one IRQ per frame in 4-step mode');
  assert.deepEqual(deltas.slice(8, 17), [0, 0, 0, 0, 0, 0, 0, 0, 0], 'no IRQ while inhibited or in 5-step mode');
  assert.deepEqual(deltas.slice(17, 20), [1, 1, 1], 'IRQs resume once per frame after $4017=$00');
  assert.deepEqual(deltas.slice(20), [0, 0, 0, 0, 0, 0], 'final $4017=$40 inhibits again');

  // CPU-level timing: 4-step IRQ handler entries are one frame-counter period
  // (29830 cycles, +-instruction alignment) apart; the disable/5-step gap is
  // many frames wide and contains no entry.
  for (let i = 1; i < 7; i++) {
    const interval = entries[i] - entries[i - 1];
    assert.ok(interval >= 29827 && interval <= 29833, `4-step interval ${interval} near 29830`);
  }
  const gap = entries[7] - entries[6];
  assert.ok(gap > 250000, `no IRQ entries during inhibit/5-step gap (${gap} cycles)`);
  for (let i = 8; i < entries.length; i++) {
    const interval = entries[i] - entries[i - 1];
    assert.ok(interval >= 29827 && interval <= 29833, `re-enabled interval ${interval} near 29830`);
  }

  // Save state during the inhibited window reproduces the later phases.
  {
    const fresh = loadRom('polycore-frameirq.nes', { headless: true }).sys;
    const restored = loadRom('polycore-frameirq.nes', { headless: true }).sys;
    for (let i = 0; i < 10; i++) fresh.runFrame();
    const snapshot = JSON.parse(JSON.stringify(fresh.serializeState()));
    restored.deserializeState(snapshot);
    for (let i = 0; i < 16; i++) {
      fresh.runFrame();
      restored.runFrame();
    }
    assert.equal(hashNesState(restored.serializeState()), hashNesState(fresh.serializeState()));
    assert.equal(restored.ram[2], 0x5e);
    assert.equal(restored.ram[4], 1);
    assert.equal(restored.ram[5], 1);
    assert.equal(restored.ram[6], 1);
    assert.equal(restored.ram[7], 10);
    assert.equal(restored.ram[8], 20);
  }
});

/* ------------------------------------------------------------------ */
/* 4. Bench: langsamste Einzelframes und P95                           */
/* ------------------------------------------------------------------ */

test('Round 25 bench: p95 and slowest individual frames per ROM and overall, JSON and text', () => {
  assert.equal(DEFAULT_BENCH_FRAMES, 300);
  assert.equal(BENCH_SLOWEST_FRAMES, 3);
  assert.equal(percentile([], 0.95), 0);
  assert.equal(percentile([5], 0.95), 5);
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(hundred, 0.95), 95, 'nearest-rank 95th percentile');
  assert.equal(percentile(hundred, 0.5), 50);

  const summary = summarizeFrameTimes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 100]);
  assert.equal(summary.p95Ms, 19);
  assert.deepEqual(summary.slowestFrames, [
    { frame: 20, ms: 100 },
    { frame: 19, ms: 19 },
    { frame: 18, ms: 18 },
  ]);
  assert.deepEqual(summarizeFrameTimes([4, 8, 8, 2], 2).slowestFrames, [
    { frame: 2, ms: 8 },
    { frame: 3, ms: 8 },
  ]);

  const dir = mkdtempSync(join(tmpdir(), 'polycore-bench25-'));
  try {
    copyFileSync(join(ROM_DIR, 'polycore-demo.nes'), join(dir, 'a-demo.nes'));
    copyFileSync(join(ROM_DIR, 'polycore-mapper87.nes'), join(dir, 'b-j87.nes'));
    const single = benchmarkRom(join(dir, 'a-demo.nes'), 4);
    assert.equal(typeof single.ms, 'number');
    assert.ok(single.ms > 0);
    assert.ok(single.fps > 0);
    assert.equal(single.mapper, 0);
    assert.ok(single.p95Ms > 0);
    assert.equal(single.slowestFrames.length, 3);
    assert.ok(single.slowestFrames[0].ms >= single.slowestFrames[1].ms);
    assert.ok(single.slowestFrames[1].ms >= single.slowestFrames[2].ms);
    for (const entry of single.slowestFrames) {
      assert.ok(entry.frame >= 1 && entry.frame <= 4);
      assert.ok(entry.ms > 0);
    }

    const report = runBenchmark({ frames: 3, roms: dir });
    assert.equal(report.frames, 3);
    assert.equal(report.roms.length, 2);
    assert.equal(report.totalFrames, 6);
    assert.ok(report.totalMs > 0);
    assert.ok(report.totalFps > 0);
    assert.ok(report.p95Ms > 0);
    assert.equal(report.slowestFrames.length, 5, 'global slowest list capped at 5');
    for (let i = 1; i < report.slowestFrames.length; i++) {
      assert.ok(report.slowestFrames[i - 1].ms >= report.slowestFrames[i].ms, 'global slowest sorted');
    }
    for (const entry of report.slowestFrames) {
      assert.ok(entry.file === 'a-demo.nes' || entry.file === 'b-j87.nes');
      assert.equal(typeof entry.mapper, 'number');
      assert.ok(entry.frame >= 1 && entry.frame <= 3);
      assert.ok(entry.ms > 0);
    }
    for (const rom of report.roms) {
      assert.equal(rom.frames, 3);
      assert.ok(rom.ms > 0);
      assert.ok(rom.fps > 0);
      assert.equal(typeof rom.mapper, 'number');
      assert.ok(rom.p95Ms > 0);
      assert.equal(rom.slowestFrames.length, 3);
      assert.ok(rom.slowestFrames[0].ms >= rom.slowestFrames[1].ms);
      assert.ok(rom.slowestFrames[1].ms >= rom.slowestFrames[2].ms);
    }

    // JSON keeps the old fields and adds p95/slowest on every level.
    const parsed = JSON.parse(JSON.stringify(report));
    assert.equal(parsed.totalFrames, 6);
    assert.equal(typeof parsed.totalFps, 'number');
    assert.equal(typeof parsed.p95Ms, 'number');
    assert.ok(Array.isArray(parsed.slowestFrames) && parsed.slowestFrames.length === 5);
    assert.ok(parsed.roms.every((rom) => Array.isArray(rom.slowestFrames) && rom.slowestFrames.length === 3));
    assert.ok(parsed.roms.every((rom) => typeof rom.p95Ms === 'number'));

    const text = formatBenchReport(report);
    assert.match(text, /^PolyCore NES headless benchmark \(3 frames per ROM\)/);
    assert.match(text, /ROM\s+M\s+ms\s+FPS\s+P95ms/i);
    assert.match(text, /TOTAL \(2 ROMs, 6 frames\): \d+\.\d ms, \d+\.\d FPS/);
    assert.match(text, /P95 frame time: \d+\.\d ms \(95% of all frames at or below\)/);
    assert.match(text, /Slowest individual frames:/);
    assert.match(text, /1\. (?:a-demo|b-j87)\.nes frame [1-3] \(M(?:0|87)\): \d+\.\d ms/);
    assert.ok(text.endsWith('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Deterministic synthetic report formatting.
  const synthetic = {
    frames: 20,
    roms: [
      {
        file: 'a.nes', frames: 20, ms: 100, fps: 200, mapper: 0, p95Ms: 19,
        slowestFrames: [{ frame: 20, ms: 100 }, { frame: 19, ms: 19 }, { frame: 18, ms: 18 }],
      },
    ],
    totalFrames: 20,
    totalMs: 100,
    totalFps: 200,
    p95Ms: 19,
    slowestFrames: [{ file: 'a.nes', mapper: 0, frame: 20, ms: 100 }],
  };
  const out = formatBenchReport(synthetic);
  assert.match(out, /^a\.nes\s+0\s+100\.0\s+200\.0\s+19\.0$/m);
  assert.match(out, /TOTAL \(1 ROMs, 20 frames\): 100\.0 ms, 200\.0 FPS/);
  assert.match(out, /P95 frame time: 19\.0 ms/);
  assert.match(out, /1\. a\.nes frame 20 \(M0\): 100\.0 ms/);
});
