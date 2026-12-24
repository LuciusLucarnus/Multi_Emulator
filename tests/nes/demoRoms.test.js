import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RomLoader } from '../../core/Cartridge.js';
import { NES_PALETTE_RGB, Nes, mixChannels, registerNesRomFormat } from '../../systems/nes/index.js';
import {
  buildApuTimingRom,
  buildAxromRom,
  buildMapper6Rom,
  buildMmc1Rom,
  buildMmc2Rom,
  buildMmc3Rom,
  buildMmc5Rom,
  buildMmc5aRom,
  buildScrollYRom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, paletteRgb, pixelAt } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MMC1_PATH = join(ROOT, 'tests', 'roms', 'polycore-mmc1-scroll.nes');
const MMC3_PATH = join(ROOT, 'tests', 'roms', 'polycore-mmc3.nes');
const SCROLL_Y_PATH = join(ROOT, 'tests', 'roms', 'polycore-scroll-y.nes');
const APU_TIMING_PATH = join(ROOT, 'tests', 'roms', 'polycore-apu-timing.nes');
const MMC5_PATH = join(ROOT, 'tests', 'roms', 'polycore-mmc5.nes');
const MMC5A_PATH = join(ROOT, 'tests', 'roms', 'polycore-mmc5a.nes');
const MAPPER6_PATH = join(ROOT, 'tests', 'roms', 'polycore-mapper6.nes');
const AXROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-axrom.nes');
const MMC2_PATH = join(ROOT, 'tests', 'roms', 'polycore-mmc2.nes');

const BLUE = 0x12;
const WHITE = 0x30;
const RED = 0x16;
const GREEN = 0x2a;

function loadRom(path, title) {
  const bytes = new Uint8Array(readFileSync(path));
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  const cartridge = loader.load(bytes, { title });
  const sys = new Nes(cartridge, { sampleRate: 44100 });
  return { sys, cartridge, bytes };
}

function rgb(index) {
  return paletteRgb(NES_PALETTE_RGB, index);
}

test('MMC1 demo ROM image is valid iNES, matches the generator and uses mapper 1', () => {
  const { cartridge, bytes, sys } = loadRom(MMC1_PATH, 'PolyCore MMC1 Scroll Demo');
  assert.equal(bytes[0], 0x4e);
  assert.equal(bytes[1], 0x45);
  assert.equal(bytes[2], 0x53);
  assert.equal(bytes[3], 0x1a);
  assert.equal(bytes[4], 4, 'four 16 KiB PRG banks');
  assert.equal(bytes[5], 2, 'two 8 KiB CHR banks');
  assert.equal(bytes[6], 0x11, 'vertical mirroring, mapper 1 low nibble');
  assert.equal(bytes[7], 0x00, 'mapper 1 high nibble, iNES 1.0');
  assert.equal(cartridge.header.mapper, 1);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.mirroring, 'vertical');
  assert.equal(cartridge.prgRom.length, 65536);
  assert.equal(cartridge.chrRom.length, 16384);
  assert.equal(sys.mapper.name, 'MMC1');
  assert.equal(bytes.length, 16 + 65536 + 16384);
  assert.equal(bytesEqual(buildMmc1Rom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('MMC1 demo: boot, scrolling, sprites, OAM DMA and runtime register setup', () => {
  const { sys } = loadRom(MMC1_PATH, 'PolyCore MMC1 Scroll Demo');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'MMC1');
  assert.equal(sys.mapper.control, 0x0e, 'vertical mirroring, PRG mode 3, 8 KiB CHR');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.ppu.ctrl, 0x80);
  assert.equal(sys.ppu.mask, 0x1e);
  assert.equal(sys.ram[0x03], 0xa0, 'initial PRG bank 0 signature read from $8000');

  const frame = sys.ram[0x01];
  const scroll = sys.ram[0x00];
  assert.ok(frame >= 5, `frame counter advanced (${frame})`);
  assert.equal(scroll, frame, 'scroll advances one pixel per NMI');
  assert.equal(sys.ram[0x0207], (frame * 2) & 0xff, 'sprite 1 X follows the frame counter');
  assert.deepEqual(Array.from(sys.ppu.oam.subarray(0, 8)), [79, 3, 0, 100, 119, 3, 1, sys.ram[0x0207]]);
  assert.equal(sys.ppu.oam[8], 0xf0, 'remaining OAM entries hide sprites');

  sys.runFrame();
  assert.equal(sys.ram[0x00], (scroll + 1) & 0xff, 'scroll increments each frame');
  assert.equal(sys.ram[0x01], (frame + 1) & 0xff, 'NMI frame counter increments');

  const fb = sys.ppu.framebuffer;
  // Static sprite 0: ball row 0 is opaque at X+3/X+4, colour 1 of sprite palette 0 = $16.
  assert.deepEqual(pixelAt(fb, 103, 80), rgb(RED), 'sprite 0 pixel');
  // Moving sprite 1: the framebuffer shows the previous frame, so the OAM X
  // currently stored is two pixels ahead of the one that was rendered.
  const shownX = (sys.ppu.oam[7] - 2 + 3) & 0xff;
  assert.equal(shownX <= 252, true);
  assert.deepEqual(pixelAt(fb, shownX, 120), rgb(GREEN), 'sprite 1 pixel (palette 1 colour 1)');
  assert.deepEqual(pixelAt(fb, shownX - 1, 120), rgb(BLUE), 'background next to sprite 1');

  // Background scrolling: the frame in the framebuffer was rendered with the
  // scroll value written two NMIs ago (RAM scroll - 2).
  const displayedScroll = (sys.ram[0x00] - 2) & 0xff;
  assert.ok(displayedScroll > 2 && displayedScroll < 100, `scroll ${displayedScroll}`);
  const boundary = 256 - displayedScroll;
  // NT0 (tile 1 = colour 3 = $12) on the left, NT1 (tile 2 = colour 1 = $30) on the right.
  assert.deepEqual(pixelAt(fb, boundary - 1, 50), rgb(BLUE), 'last NT0 pixel before wrap');
  assert.deepEqual(pixelAt(fb, boundary, 50), rgb(WHITE), 'first NT1 pixel after wrap');
  assert.deepEqual(pixelAt(fb, 0, 50), rgb(BLUE));
  assert.deepEqual(pixelAt(fb, 255, 50), rgb(WHITE));
});

test('MMC1 demo: PRG bank register switches $8000 to bank 1 at frame 30', () => {
  const { sys, cartridge } = loadRom(MMC1_PATH, 'PolyCore MMC1 Scroll Demo');
  for (let i = 0; i < 29; i++) sys.runFrame();
  assert.equal(sys.ram[0x04], 0, 'bank 1 not read yet');
  assert.equal(sys.mapper.prgBank, 0);
  assert.equal(sys.bus.read8(0x8000), 0xa0, 'bank 0 visible at $8000');

  for (let i = 0; i < 6; i++) sys.runFrame(); // crosses frame 30
  assert.equal(sys.mapper.prgBank, 1);
  assert.equal(sys.ram[0x03], 0xa0);
  assert.equal(sys.ram[0x04], 0xa1, 'bank 1 signature read at $8000 after switching');
  assert.equal(sys.bus.read8(0x8000), 0xa1);
  // $C000-$FFFF stays fixed to the last 16 KiB bank (PRG mode 3) so code keeps running.
  assert.equal(sys.mapper.prgBankHigh(), 3);
  const resetOpcode = cartridge.prgRom[0xc000];
  assert.equal(sys.bus.read8(0xc000), resetOpcode, 'fixed high bank still maps bank 3');
});

test('MMC1 demo: CHR bank register switches to the second 8 KiB bank at frame 60', () => {
  const { sys } = loadRom(MMC1_PATH, 'PolyCore MMC1 Scroll Demo');
  for (let i = 0; i < 40; i++) sys.runFrame();
  assert.equal(sys.mapper.chrBank0, 0, 'still using CHR bank 0');
  assert.equal(sys.ram[0x04], 0xa1, 'PRG switch already happened');

  for (let i = 40; i < 63; i++) sys.runFrame();
  assert.equal(sys.ram[0x01] >= 60, true);
  assert.equal(sys.mapper.chrBank0, 2, 'CHR bank register 0 = 2 selects the second 8 KiB bank');
  assert.equal(sys.ram[0x03], 0xa0);
  assert.equal(sys.ram[0x04], 0xa1);

  const displayedScroll = (sys.ram[0x00] - 2) & 0xff;
  assert.ok(displayedScroll > 2 && displayedScroll < 100, `scroll ${displayedScroll}`);
  const boundary = 256 - displayedScroll;
  const fb = sys.ppu.framebuffer;
  // Bank 1 tiles: tile 1 = colour 2 ($16), tile 2 = colour 3 ($12).
  assert.deepEqual(pixelAt(fb, boundary - 1, 50), rgb(RED), 'NT0 now uses alternate CHR bank');
  assert.deepEqual(pixelAt(fb, boundary, 50), rgb(BLUE), 'NT1 now uses alternate CHR bank');
  assert.deepEqual(pixelAt(fb, 103, 80), rgb(RED), 'sprite tile still present in CHR bank 1');
});

test('MMC3 demo ROM image is valid iNES, matches the generator and uses mapper 4', () => {
  const { cartridge, bytes, sys } = loadRom(MMC3_PATH, 'PolyCore MMC3 Demo');
  assert.equal(bytes[4], 2, 'two 16 KiB PRG banks = 32 KiB');
  assert.equal(bytes[5], 2, 'two 8 KiB CHR banks = 16 KiB');
  assert.equal(bytes[6], 0x41, 'vertical mirroring, mapper 4 low nibble');
  assert.equal(bytes[7], 0x00, 'mapper 4 high nibble, iNES 1.0');
  assert.equal(cartridge.header.mapper, 4);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.mirroring, 'vertical');
  assert.equal(cartridge.prgRom.length, 32768);
  assert.equal(cartridge.chrRom.length, 16384);
  assert.equal(sys.mapper.name, 'MMC3');
  assert.equal(bytes.length, 16 + 32768 + 16384);
  assert.equal(bytesEqual(buildMmc3Rom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('MMC3 demo: boot setup, CHR banking, scrolling and sprites', () => {
  const { sys } = loadRom(MMC3_PATH, 'PolyCore MMC3 Demo');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'MMC3');
  assert.equal(sys.ppu.ctrl, 0x90, 'NMI on, sprites $0000, background $1000');
  assert.equal(sys.ppu.mask, 0x1e);
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.deepEqual(Array.from(sys.mapper.bankRegs.subarray(0, 6)), [4, 6, 0, 1, 2, 3]);
  assert.equal(sys.mapper.bankRegs[2], 0, 'NMI leaves R2 at bank 0 at the frame boundary');
  assert.equal(sys.ram[0x03], 0xa0, 'initial PRG bank 0 signature read from $8000');
  assert.equal(sys.ram[0x04], 0);

  const frame = sys.ram[0x01];
  const scroll = sys.ram[0x00];
  assert.ok(frame >= 5, `frame counter advanced (${frame})`);
  assert.equal(scroll, frame, 'scroll advances one pixel per NMI');
  assert.equal(sys.ram[0x0207], (frame * 2) & 0xff);
  assert.deepEqual(Array.from(sys.ppu.oam.subarray(0, 8)), [79, 1, 0, 100, 119, 1, 1, sys.ram[0x0207]]);
  assert.equal(sys.ppu.oam[8], 0xf0);

  const fb = sys.ppu.framebuffer;
  assert.deepEqual(pixelAt(fb, 103, 80), rgb(RED), 'sprite 0 uses sprite pattern table $0000');
  const shownX = (sys.ppu.oam[7] - 2 + 3) & 0xff;
  assert.equal(shownX <= 252, true);
  assert.deepEqual(pixelAt(fb, shownX, 120), rgb(GREEN), 'sprite 1 pixel');
  assert.deepEqual(pixelAt(fb, shownX - 1, 120), rgb(BLUE), 'background next to sprite 1');

  // Checkerboard nametables + horizontal scrolling: compute the expected
  // colour from tile column/row parity for a range of pixels.
  const displayedScroll = (sys.ram[0x00] - 2) & 0xff;
  const expectedColor = (x, y, lowerHalf) => {
    const worldX = displayedScroll + x;
    const col = (worldX >> 3) & 31;
    const row = y >> 3;
    const tile = ((row + col) & 1) ? 2 : 1;
    if (!lowerHalf) return tile === 1 ? BLUE : WHITE;
    return tile === 1 ? RED : BLUE;
  };
  for (const x of [0, 7, 8, 9, 13, 100, 199, 255]) {
    assert.deepEqual(pixelAt(fb, x, 10), rgb(expectedColor(x, 10, false)), `upper region x=${x}`);
    assert.deepEqual(pixelAt(fb, x, 100), rgb(expectedColor(x, 100, true)), `lower region x=${x}`);
  }
});

test('MMC3 demo: one scanline IRQ per frame produces a mid-frame CHR bank split', () => {
  const { sys } = loadRom(MMC3_PATH, 'PolyCore MMC3 Demo');
  for (let i = 0; i < 8; i++) sys.runFrame();
  const irqBefore = sys.ram[0x02];
  for (let i = 0; i < 3; i++) sys.runFrame();
  assert.equal((sys.ram[0x02] - irqBefore) & 0xff, 3, 'exactly one MMC3 IRQ per frame');

  const displayedScroll = (sys.ram[0x00] - 2) & 0xff;
  const fb = sys.ppu.framebuffer;
  const upperColor = (x, y) => {
    const col = ((displayedScroll + x) >> 3) & 31;
    const row = y >> 3;
    return ((row + col) & 1) ? WHITE : BLUE;
  };
  const lowerColor = (x, y) => {
    const col = ((displayedScroll + x) >> 3) & 31;
    const row = y >> 3;
    return ((row + col) & 1) ? BLUE : RED;
  };

  // Scan a vertical column at x=200: lines before the split use CHR bank 0
  // (blue/white), lines after it use CHR bank 2 (red/blue).
  let firstLower = -1;
  for (let y = 0; y < 100; y++) {
    const px = pixelAt(fb, 200, y);
    if (y < 15) {
      assert.deepEqual(px, rgb(upperColor(200, y)), `line ${y} upper`);
    } else if (y >= 25) {
      assert.deepEqual(px, rgb(lowerColor(200, y)), `line ${y} lower`);
    }
    if (firstLower === -1 && px[0] !== rgb(upperColor(200, y))[0]) firstLower = y;
  }
  assert.ok(firstLower >= 16 && firstLower <= 24, `IRQ split around scanline 20 (got ${firstLower})`);
});

test('MMC3 demo: PRG bank R6 switches $8000 to bank 1 at frame 30', () => {
  const { sys } = loadRom(MMC3_PATH, 'PolyCore MMC3 Demo');
  for (let i = 0; i < 29; i++) sys.runFrame();
  assert.equal(sys.mapper.bankRegs[6], 0);
  assert.equal(sys.bus.read8(0x8000), 0xa0);

  for (let i = 0; i < 6; i++) sys.runFrame();
  assert.equal(sys.mapper.bankRegs[6], 1);
  assert.equal(sys.ram[0x03], 0xa0);
  assert.equal(sys.ram[0x04], 0xb1, 'bank 1 signature read at $8000 after switching');
  assert.equal(sys.bus.read8(0x8000), 0xb1);
  // Code keeps running from the last 8 KiB bank fixed at $E000-$FFFF.
  assert.equal(sys.mapper.prgBankFor(0xe000), 3);
  const nmiOpcode = sys.bus.read8(0xe000);
  assert.equal(typeof nmiOpcode, 'number');
});

test('APU timing ROM image is valid iNES NROM with blank CHR and matches the generator', () => {
  const { cartridge, bytes, sys } = loadRom(APU_TIMING_PATH, 'PolyCore APU Timing');
  assert.equal(bytes[0], 0x4e);
  assert.equal(bytes[1], 0x45);
  assert.equal(bytes[2], 0x53);
  assert.equal(bytes[3], 0x1a);
  assert.equal(bytes[4], 1, 'one 16 KiB PRG bank');
  assert.equal(bytes[5], 1, 'one 8 KiB CHR bank');
  assert.equal(bytes[6], 0x00, 'horizontal mirroring, mapper 0');
  assert.equal(bytes[7], 0x00, 'iNES 1.0');
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.mirroring, 'horizontal');
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(sys.mapper.name, 'NROM');
  assert.equal(bytes.length, 16 + 16384 + 8192);
  assert.equal(bytesEqual(buildApuTimingRom(), bytes), true, 'checked-in ROM is up to date with the generator');
  assert.equal(cartridge.chrRom.every((byte) => byte === 0), true, 'CHR is blank (no PPU output needed)');
  // DMC sample data at CPU $D000 = PRG offset $1000: 16 zeros then 17 $FF bytes.
  const sample = cartridge.prgRom.subarray(0x1000, 0x1021);
  assert.equal(sample.subarray(0, 16).every((byte) => byte === 0), true, 'first 16 DMC bytes are zero');
  assert.equal(sample.subarray(16).every((byte) => byte === 0xff), true, 'remaining 17 DMC bytes are $FF');
});

test('APU timing ROM: frame/DMC IRQs, $4015 status, DMC DMA, length/sweep and volume ramp run together', () => {
  const { sys } = loadRom(APU_TIMING_PATH, 'PolyCore APU Timing');
  for (let i = 0; i < 4; i++) sys.runFrame();

  // Zero-page counters from the ROM's IRQ handler (see scripts/make-test-rom.js).
  assert.equal(sys.ram[0x05], 1, 'initDone marker set before CLI');
  assert.ok(sys.ram[0x00] >= 2, `frame IRQs counted (${sys.ram[0x00]})`);
  assert.equal(sys.ram[0x01], 1, 'DMC sample-end IRQ counted exactly once');
  assert.ok(sys.ram[0x02] >= 3, `total IRQs counted (${sys.ram[0x02]})`);
  assert.equal(sys.ram[0x06] & 0xc0, 0xc0, '$4015 reads saw both frame IRQ ($40) and DMC IRQ ($80)');
  assert.equal(sys.ram[0x06] & 0x0f, 0x0f, '$4015 also reported all four length channels active');
  assert.ok(sys.ram[0x07] >= 2, `pulse volume ramp wrapped ${sys.ram[0x07]} times`);

  // DMC read 33 bytes at rate $F from $D000 and stopped after the sample-end IRQ.
  assert.equal(sys.apu.dmc.currentAddress, 0xd021, 'address advanced past the 33-byte sample');
  assert.equal(sys.apu.dmc.bytesRemaining, 0);
  assert.equal(sys.apu.dmc.enabled, false, 'IRQ handler disabled DMC via $4015');
  assert.equal(sys.apu.dmc.irqFlag, false);
  assert.ok(
    sys.apu.dmc.dmaStallCyclesTotal >= 130 && sys.apu.dmc.dmaStallCyclesTotal <= 33 * 4,
    `DMC DMA stalls charged on real bus phases (${sys.apu.dmc.dmaStallCyclesTotal})`,
  );
  assert.equal(sys.apu.frameIrq, false, 'handler read acknowledged the frame IRQ');

  // Length counters: pulse 1 runs without halt and counts down; halted channels keep 254.
  assert.ok(sys.apu.pulse1.length.value < 254 && sys.apu.pulse1.length.value > 200);
  assert.equal(sys.apu.pulse2.length.value, 254, 'pulse 2 halt keeps its length counter loaded');
  assert.equal(sys.apu.triangle.length.value, 254, 'triangle halt keeps its length counter loaded');
  assert.equal(sys.apu.noise.length.value, 254, 'noise halt keeps its length counter loaded');
  // Sweep: pulse 1 adds (period grows), pulse 2 negates (period shrinks).
  assert.ok(sys.apu.pulse1.period > 0x100, `pulse 1 sweep add period ${sys.apu.pulse1.period}`);
  assert.ok(sys.apu.pulse2.period < 0x180, `pulse 2 sweep negate period ${sys.apu.pulse2.period}`);

  // Mixer output contains a non-trivial amplitude ramp from the ROM's pulse writes.
  const samples = sys.apu.drainSamples();
  assert.ok(samples.length > 2000, `audio samples produced (${samples.length})`);
  const max = Math.max(...samples);
  const min = Math.min(...samples);
  // The RC high-pass starts charged to the idle triangle baseline, so the
  // AC-coupled amplitude is lower than a zero-charged startup transient.
  assert.ok(max > 0.1, `ample filtered mixer output through the full Round 12 chain (max ${max})`);
  assert.ok(max - min > 0.2, `amplitude varies over time (min ${min}, max ${max})`);
  assert.ok(new Set(samples.map((s) => Math.round(s * 200))).size > 10, 'many distinct amplitude levels');
});

test('scroll-Y demo ROM image is valid iNES NROM with horizontal mirroring and matches the generator', () => {
  const { cartridge, bytes, sys } = loadRom(SCROLL_Y_PATH, 'PolyCore Scroll Y Demo');
  assert.equal(bytes[0], 0x4e);
  assert.equal(bytes[1], 0x45);
  assert.equal(bytes[2], 0x53);
  assert.equal(bytes[3], 0x1a);
  assert.equal(bytes[4], 1, 'one 16 KiB PRG bank');
  assert.equal(bytes[5], 1, 'one 8 KiB CHR bank');
  assert.equal(bytes[6], 0x00, 'horizontal mirroring, mapper 0');
  assert.equal(bytes[7], 0x00, 'iNES 1.0');
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.mirroring, 'horizontal');
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(sys.mapper.name, 'NROM');
  assert.equal(bytes.length, 16 + 16384 + 8192);
  assert.equal(bytesEqual(buildScrollYRom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('scroll-Y demo: every frame crosses the 240-line boundary into NT2 row 0 without attribute rows', () => {
  const { sys } = loadRom(SCROLL_Y_PATH, 'PolyCore Scroll Y Demo');
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.equal(sys.ppu.ctrl, 0x80, 'setup enabled NMI');
  assert.equal(sys.ppu.mask, 0x0a, 'setup enabled background');

  const blue = rgb(BLUE);
  const white = rgb(WHITE);
  const decodeScrollY = (t) => (((t >> 5) & 0x1f) << 3) | ((t >> 12) & 7);

  let saw239 = false;
  let sawWrap = false;
  const seen = [];
  for (let frame = 0; frame < 16; frame++) {
    const shownY = decodeScrollY(sys.ppu.t);
    assert.ok(shownY >= 0 && shownY < 240, `valid Y scroll (${shownY})`);
    sys.runFrame();
    const fb = sys.ppu.framebuffer;
    const firstWhite = shownY === 0 ? 240 : 240 - shownY;
    for (let y = 0; y < 240; y++) {
      const expected = y < firstWhite ? blue : white;
      assert.deepEqual(
        pixelAt(fb, 16, y),
        expected,
        `scroll ${shownY}, line ${y}: expected ${y < firstWhite ? 'NT0' : 'NT2 row 0'}`,
      );
    }
    seen.push(shownY);
    if (shownY === 239) saw239 = true;
    if (saw239 && shownY === 0) sawWrap = true;
  }
  assert.ok(saw239, `scroll reached 239 (seen: ${seen.join(',')})`);
  assert.ok(sawWrap, `scroll wrapped 239 -> 0 (seen: ${seen.join(',')})`);

  // The ROM keeps its scroll variable in 0..239 after every NMI.
  for (let i = 0; i < 12; i++) {
    sys.runFrame();
    assert.ok(sys.ram[0x00] >= 0 && sys.ram[0x00] < 240, `scrollY in range (${sys.ram[0x00]})`);
  }
});

test('MMC5 ROM image is NES 2.0 mapper 5 submapper 1, matches the generator and has PRG/PRG-RAM', () => {
  const { cartridge, bytes, sys } = loadRom(MMC5_PATH, 'PolyCore MMC5');
  assert.equal(bytes[0], 0x4e);
  assert.equal(bytes[1], 0x45);
  assert.equal(bytes[2], 0x53);
  assert.equal(bytes[3], 0x1a);
  assert.equal(bytes[4], 4, 'four 16 KiB PRG banks (64 KiB)');
  assert.equal(bytes[5], 2, 'two 8 KiB CHR banks (16 KiB)');
  assert.equal(bytes[6], 0x50, 'horizontal mirroring, mapper 5 low nibble');
  assert.equal(bytes[7], 0x08, 'NES 2.0 identifier, mapper high nibble 0');
  assert.equal(bytes[8], 0x10, 'mapper bits 8-11 = 0, submapper 1 (MMC5A)');
  assert.equal(bytes[10], 10, '64 KiB volatile PRG-RAM');
  assert.equal(cartridge.header.mapper, 5);
  assert.equal(cartridge.header.format, 'NES 2.0');
  assert.equal(cartridge.header.submapper, 1);
  assert.equal(cartridge.header.prgRamSize, 65536);
  assert.equal(cartridge.prgRom.length, 65536);
  assert.equal(cartridge.chrRom.length, 16384);
  assert.equal(cartridge.prgRam.length, 65536);
  assert.equal(sys.mapper.name, 'MMC5');
  assert.equal(sys.mapper.variant, 'MMC5A');
  assert.equal(sys.mapper.isMmc5a, true);
  assert.equal(bytes.length, 16 + 65536 + 16384);
  assert.equal(bytesEqual(buildMmc5Rom(), bytes), true, 'checked-in ROM is up to date with the generator');
  for (let bank = 0; bank <= 6; bank++) {
    assert.equal(cartridge.prgRom[bank * 0x2000], 0xb0 + bank, `PRG bank ${bank} signature`);
  }
  assert.equal(cartridge.prgRom[0xe000], 0x78, 'bank 7 starts with the reset code (SEI)');
});

test('MMC5 ROM: PRG/CHR/ExRAM/multiplier/IRQ/PCM self-tests and split/extended-attribute screen', () => {
  const { cartridge, sys } = loadRom(MMC5_PATH, 'PolyCore MMC5');
  for (let i = 0; i < 6; i++) sys.runFrame();
  const mapper = sys.mapper;

  // Self-test markers written to zero-page RAM by the ROM.
  assert.equal(sys.ram[0x00], 0x0f, 'PRG modes 0-3 signatures matched (bits 0-3)');
  assert.equal(sys.ram[0x01], 1, 'PRG-RAM bank switch, wrap and write-protect tests passed');
  assert.equal(sys.ram[0x0a], 1, 'PRG-RAM mapped into the $8000 window works');
  assert.equal(sys.ram[0x02], 1, '8x8 multiplier 173*211=$8E97 passed');
  assert.equal(sys.ram[0x03], 1, 'ExRAM CPU mode 2 read/write and mode 3 read-only passed');
  assert.equal(sys.ram[0x08], 3, '$5015 stored enable bits 0-1');
  assert.equal(sys.ram[0x09], 0, '$5015 cleared back to 0');
  assert.equal(sys.ram[0x07], 0x81, '$5010 returned PCM IRQ pending + MMC5A revision bit');
  assert.equal(mapper.audioLevel, 0x80, 'PCM DAC level restored to $80 and routed to the APU mixer');
  assert.equal(mapper.soundEnable, 0, '$5015 final state');

  // Scanline IRQ once per frame at $5203=80; handler acknowledges $5204.
  assert.ok(sys.ram[0x04] >= 3, `scanline IRQs counted (${sys.ram[0x04]})`);
  assert.equal(sys.ram[0x05], 0xc0, '$5204 read saw pending ($80) and in-frame ($40)');
  assert.equal(sys.ram[0x06], 0x01, '$5010 read cleared PCM IRQ and reported revision bit only');
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqPending, false, 'IRQ handler acknowledged pending flag');

  // Final mapper state: mode 3 with ROM banks 0/2/3 in $8000-$DFFF and bank 7 at $E000.
  assert.equal(mapper.prgMode, 3);
  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xa000), 2);
  assert.equal(mapper.prgBankFor(0xc000), 3);
  assert.equal(mapper.prgBankFor(0xe000), 7);
  assert.equal(mapper.prgMode, 3);
  assert.deepEqual(Array.from(mapper.ntMap), [0, 0, 0, 0]);
  assert.equal(mapper.exramMode, 1, 'extended attribute mode active');
  assert.equal(mapper.splitEnabled, true);
  assert.equal(mapper.splitRight, true);
  assert.equal(mapper.splitThreshold, 16);
  assert.equal(mapper.splitScroll, 0);
  assert.equal(mapper.splitBank, 3);
  assert.equal(mapper.highChr, 0);
  assert.equal(mapper.exram[16], 1, 'split nametable region contains tile 1');
  assert.equal(mapper.exram[0x3c0], 0, 'split attribute table zeroed to palette 0');
  // PRG-RAM contents persisted in the cartridge buffer.
  assert.equal(cartridge.prgRam[5 * 0x2000], 0x5a, 'PRG-RAM bank 5 $6000');
  assert.equal(cartridge.prgRam[5 * 0x2000 + 0x1fff], 0xa5, 'PRG-RAM bank 5 $7FFF');
  assert.equal(cartridge.prgRam[6 * 0x2000], 0, 'PRG-RAM bank 6 is separate');
  assert.equal(cartridge.prgRam[2 * 0x2000], 0x69, 'PRG-RAM bank 2 written through $8000 window');

  // Framebuffer: left half extended attributes from ExRAM (palette = row & 3,
  // CHR 4 KiB bank = col & 3); right half vertical split using CHR bank 3 tile 1.
  const fb = sys.ppu.framebuffer;
  assert.deepEqual(pixelAt(fb, 4, 4), rgb(WHITE), 'row 0 col 0: palette 0, bank 0 colour 1');
  assert.deepEqual(pixelAt(fb, 12, 4), rgb(RED), 'row 0 col 1: palette 0, bank 1 colour 2');
  assert.deepEqual(pixelAt(fb, 20, 4), rgb(BLUE), 'row 0 col 2: palette 0, bank 2 colour 3');
  assert.deepEqual(pixelAt(fb, 4, 12), rgb(GREEN), 'row 1 col 0: palette 1, bank 0 colour 1');
  assert.deepEqual(pixelAt(fb, 4, 20), rgb(0x21), 'row 2 col 0: palette 2, bank 0 colour 1');
  assert.deepEqual(pixelAt(fb, 4, 28), rgb(RED), 'row 3 col 0: palette 3, bank 0 colour 1');
  assert.deepEqual(pixelAt(fb, 132, 4), rgb(BLUE), 'right split col 16 row 0: bank 3 tile 1 palette 0 colour 3');
  assert.deepEqual(pixelAt(fb, 132, 12), rgb(BLUE), 'right split col 16 row 1');
  assert.deepEqual(pixelAt(fb, 132, 20), rgb(BLUE), 'right split col 16 row 2');
  assert.deepEqual(pixelAt(fb, 252, 28), rgb(BLUE), 'right split last tile col 31');
  assert.deepEqual(pixelAt(fb, 127, 4), rgb(BLUE), 'left col 15 row 0: bank 3 colour 3');
});

test('MMC5A ROM image is NES 2.0 mapper 5 submapper 1, matches the generator and has PRG/CHR', () => {
  const { cartridge, bytes, sys } = loadRom(MMC5A_PATH, 'PolyCore MMC5A');
  assert.equal(bytes[4], 2, 'two 16 KiB PRG banks (32 KiB)');
  assert.equal(bytes[5], 1, 'one 8 KiB CHR bank');
  assert.equal(bytes[6], 0x50, 'horizontal mirroring, mapper 5 low nibble');
  assert.equal(bytes[7], 0x08, 'NES 2.0 identifier, mapper high nibble 0');
  assert.equal(bytes[8], 0x10, 'mapper bits 8-11 = 0, submapper 1 (MMC5A)');
  assert.equal(bytes[10], 10, '64 KiB volatile PRG-RAM');
  assert.equal(cartridge.header.mapper, 5);
  assert.equal(cartridge.header.format, 'NES 2.0');
  assert.equal(cartridge.header.submapper, 1);
  assert.equal(cartridge.prgRom.length, 32768);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(cartridge.prgRam.length, 65536);
  assert.equal(sys.mapper.name, 'MMC5');
  assert.equal(sys.mapper.variant, 'MMC5A');
  assert.equal(bytes.length, 16 + 32768 + 8192);
  assert.equal(bytesEqual(buildMmc5aRom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('MMC5A ROM: pulse status, $5207/$5208 ports, $5800/$5BFF open bus and $5209/$520A timer IRQ', () => {
  const { sys } = loadRom(MMC5A_PATH, 'PolyCore MMC5A');
  for (let i = 0; i < 4; i++) sys.runFrame();
  const mapper = sys.mapper;
  assert.equal(sys.ram[0x00], 3, '$5015 status after loading both pulse lengths');
  assert.equal(sys.ram[0x01], 0, '$5015 status after disabling both pulses');
  assert.equal(sys.ram[0x02], 1, 'both CL3/SL3 outputs high readback via $5208');
  assert.equal(sys.ram[0x03], 1, 'CL3 high and SL3 low readback via $5208');
  assert.equal(sys.ram[0x04], 1, 'function-mode pins normally driven high');
  assert.equal(sys.ram[0x05], 0x58, '$5800 read returns open bus (last fetched address high byte)');
  assert.equal(sys.ram[0x06], 0x5b, '$5BFF read returns open bus');
  assert.equal(sys.ram[0x07], 1, 'MMC5A 16-bit timer fired exactly one IRQ');
  assert.equal(sys.ram[0x08], 0x80, '$5209 read reported and acknowledged the timer IRQ flag');
  assert.equal(sys.ram[0x09], 0, '$5204 bit 7 does not report the timer IRQ');
  assert.equal(mapper.irqLine, false, 'handler acknowledged the timer IRQ');

  // Both pulses were reloaded and left running with halt set.
  assert.equal(mapper.pulse1.enabled, true);
  assert.equal(mapper.pulse2.enabled, true);
  assert.ok(mapper.pulse1.length > 0, `pulse 1 length ${mapper.pulse1.length}`);
  assert.ok(mapper.pulse2.length > 0, `pulse 2 length ${mapper.pulse2.length}`);
  assert.equal(mapper.pulse1.lengthHalt, true);
  assert.equal(mapper.pulse2.lengthHalt, true);
  assert.equal(mapper.pulse1.period, 0);
  assert.equal(mapper.pulse2.period, 0);
  assert.equal(mapper.pulse1.envelope.constant, true);
  assert.equal(mapper.pulse1.envelope.volume, 15);
  assert.equal(mapper.pulse1.duty, 0);
  assert.equal(mapper.pulse2.duty, 2);
  assert.equal(mapper.cpuRead(0x5015), 0x03, '$5015 still reports both active length counters');

  // Advance the mapper pulse phase until pulse 1 is on its high duty step and
  // check that Apu.mix() includes both MMC5 pulses through externalAudio.
  let steps = 0;
  while (mapper.audioMix.pulse1 === 0 && steps++ < 8) mapper.advanceCpuCycles(2);
  assert.equal(mapper.audioMix.pulse1, 15, 'pulse 1 constant volume high step');
  assert.ok(mapper.audioMix.pulse2 === 0 || mapper.audioMix.pulse2 === 15);
  assert.deepEqual(sys.apu.externalAudio(), mapper.audioMix);
  assert.equal(
    sys.apu.mix(),
    mixChannels(0, 0, sys.apu.triangle.output, 0, 0, mapper.audioMix.pcm, mapper.audioMix.pulse1, mapper.audioMix.pulse2),
    'APU mixer includes MMC5 PCM and both pulse channels',
  );
});

test('mapper 6 ROM image is iNES mapper 6, matches the generator and has PRG/CHR', () => {
  const { cartridge, bytes, sys } = loadRom(MAPPER6_PATH, 'PolyCore Mapper 6');
  assert.equal(bytes[4], 2, 'two 16 KiB PRG banks (32 KiB)');
  assert.equal(bytes[5], 2, 'two 8 KiB CHR banks (16 KiB)');
  assert.equal(bytes[6], 0x61, 'vertical mirroring, mapper 6 low nibble');
  assert.equal(bytes[7], 0x00, 'mapper 6 high nibble, iNES 1.0');
  assert.equal(cartridge.header.mapper, 6);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.prgRom.length, 32768);
  assert.equal(cartridge.chrRom.length, 16384);
  assert.equal(sys.mapper.name, 'MMC3 clone');
  assert.equal(bytes.length, 16 + 32768 + 16384);
  assert.equal(cartridge.prgRom[0x2000], 0xa1, 'bank 1 signature');
  assert.equal(cartridge.prgRom[0x4000], 0xa2, 'bank 2 signature');
  assert.equal(bytesEqual(buildMapper6Rom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('mapper 6 ROM: MMC3-clone PRG/CHR banking, mirroring and scanline IRQ self-tests', () => {
  const { sys } = loadRom(MAPPER6_PATH, 'PolyCore Mapper 6');
  for (let i = 0; i < 3; i++) sys.runFrame();
  const mapper = sys.mapper;
  assert.equal(sys.ram[0x00], 1, 'PRG R6=1 and R7=2 signatures at $8000/$A000 matched');
  assert.equal(sys.ram[0x01], 1, 'CHR R2=3 read through PPU $2007 matched bank marker');
  assert.equal(sys.ram[0x04], 0x43, 'CHR bank 3 marker byte read at PPU $1000');
  assert.ok(sys.ram[0x02] >= 1, `scanline IRQs counted (${sys.ram[0x02]})`);
  assert.equal(sys.ram[0x03], 1, 'IRQ handler ran and disabled the counter');
  assert.equal(mapper.bankRegs[6], 1, 'R6 = bank 1');
  assert.equal(mapper.bankRegs[7], 2, 'R7 = bank 2');
  assert.equal(mapper.bankRegs[2], 3, 'R2 = CHR bank 3');
  assert.equal(mapper.prgBankFor(0x8000), 1);
  assert.equal(mapper.prgBankFor(0xa000), 2);
  assert.equal(mapper.prgBankFor(0xc000), 2, 'second-last bank fixed at $C000');
  assert.equal(mapper.prgBankFor(0xe000), 3, 'last bank fixed at $E000');
  assert.equal(mapper.chrBankFor(0x1000), 3);
  assert.equal(mapper.irqEnabled, false, '$E000 disabled the IRQ in the handler');
  assert.equal(mapper.irqLine, false, 'IRQ acknowledged');
  assert.equal(mapper.mirroring, 'horizontal', '$A000=1 selected horizontal mirroring');
  assert.equal(sys.ppu.mirroring, 'horizontal');
  assert.equal(sys.bus.read8(0x8000), 0xa1);
  assert.equal(sys.bus.read8(0xa000), 0xa2);
});

test('AxROM ROM image is iNES mapper 7 with CHR RAM, matches the generator', () => {
  const { cartridge, bytes, sys } = loadRom(AXROM_PATH, 'PolyCore AxROM');
  assert.equal(bytes[4], 4, 'four 16 KiB PRG banks (64 KiB, two 32 KiB banks)');
  assert.equal(bytes[5], 0, 'zero CHR-ROM banks -> 8 KiB CHR RAM');
  assert.equal(bytes[6], 0x70, 'mapper 7 low nibble, iNES 1.0');
  assert.equal(bytes[7], 0x00, 'mapper 7 high nibble');
  assert.equal(cartridge.header.mapper, 7);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.hasChrRam, true);
  assert.equal(cartridge.prgRom.length, 65536);
  assert.equal(cartridge.chrRom.length, 0);
  assert.equal(cartridge.chrRam.length, 8192);
  assert.equal(sys.mapper.name, 'AxROM');
  assert.equal(bytes.length, 16 + 65536);
  assert.equal(cartridge.prgRom[0x0000], 0xa0, 'bank 0 signature');
  assert.equal(cartridge.prgRom[0x8000], 0xa1, 'bank 1 signature');
  assert.equal(bytesEqual(buildAxromRom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('AxROM ROM: 32 KiB PRG switch, single-screen page select and CHR-RAM self-tests', () => {
  const { cartridge, sys } = loadRom(AXROM_PATH, 'PolyCore AxROM');
  for (let i = 0; i < 2; i++) sys.runFrame();
  const mapper = sys.mapper;
  assert.equal(sys.ram[0x00], 1, 'bank 0 signature $A0 and bank 1 signature $A1 matched');
  assert.equal(sys.ram[0x01], 1, 'CHR-RAM write/read through PPU $2007 matched $5A');
  assert.equal(sys.ram[0x02], 1, 'upper single-screen page write completed');
  assert.equal(sys.ram[0x03], 0xa0, 'reset bank 0 signature at $8000');
  assert.equal(sys.ram[0x04], 0xa1, 'switched bank 1 signature at $8000');
  assert.equal(sys.ram[0x05], 0x5a, 'CHR-RAM readback value');
  assert.equal(cartridge.chrRam[0x0000], 0x5a, 'CHR-RAM is mapped at PPU $0000');
  assert.equal(mapper.ppuRead(0x0000), 0x5a);
  assert.equal(mapper.prgBank, 1, 'final write 0x11 selects bank 1');
  assert.equal(mapper.nametablePage, 1, 'final write 0x11 selects upper nametable page');
  assert.equal(mapper.mirroring, 'single-high');
  assert.equal(sys.ppu.mirroring, 'single-high');
  assert.equal(sys.bus.read8(0x8000), 0xa1, 'bank 1 visible at $8000');
});

test('MMC2 ROM image is iNES mapper 9, matches the generator and has PRG/CHR', () => {
  const { cartridge, bytes, sys } = loadRom(MMC2_PATH, 'PolyCore MMC2');
  assert.equal(bytes[4], 4, 'four 16 KiB PRG banks (64 KiB)');
  assert.equal(bytes[5], 4, 'four 8 KiB CHR banks (32 KiB)');
  assert.equal(bytes[6], 0x90, 'mapper 9 low nibble, iNES 1.0');
  assert.equal(bytes[7], 0x00, 'mapper 9 high nibble');
  assert.equal(cartridge.header.mapper, 9);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.prgRom.length, 65536);
  assert.equal(cartridge.chrRom.length, 32768);
  assert.equal(sys.mapper.name, 'MMC2');
  assert.equal(bytes.length, 16 + 65536 + 32768);
  assert.equal(cartridge.prgRom[0x0000], 0xa0, 'bank 0 signature');
  assert.equal(cartridge.prgRom[0x2000], 0xa1, 'bank 1 signature');
  assert.equal(cartridge.prgRom[0x4000], 0xa2, 'bank 2 signature');
  assert.equal(cartridge.prgRom[0xa000], 0xa5, 'bank 5 fixed at $A000');
  assert.equal(cartridge.prgRom[0xc000], 0xa6, 'bank 6 fixed at $C000');
  assert.equal(bytesEqual(buildMmc2Rom(), bytes), true, 'checked-in ROM is up to date with the generator');
});

test('MMC2 ROM: $A000 PRG switch, fixed banks, CHR latch triggers and $F000 mirroring', () => {
  const { sys } = loadRom(MMC2_PATH, 'PolyCore MMC2');
  for (let i = 0; i < 2; i++) sys.runFrame();
  const mapper = sys.mapper;
  assert.equal(sys.ram[0x00], 0xa5, 'fixed PRG bank 5 signature at $A000');
  assert.equal(sys.ram[0x01], 0xa6, 'fixed PRG bank 6 signature at $C000');
  assert.equal(sys.ram[0x02], 0xa1, '$A000=1 maps PRG bank 1 at $8000');
  assert.equal(sys.ram[0x03], 0xa2, '$A000=2 maps PRG bank 2 at $8000');
  assert.equal(sys.ram[0x04], 0xa0, '$A000=0 maps PRG bank 0 at $8000');
  assert.equal(sys.ram[0x05], 0x44, 'PPU read $0FD8 switched left latch to $FD bank 4');
  assert.equal(sys.ram[0x06], 0x45, 'PPU read $0FE8 switched left latch to $FE bank 5');
  assert.equal(sys.ram[0x07], 0x46, 'PPU read $1FD8 switched right latch to $FD bank 6');
  assert.equal(sys.ram[0x08], 0x47, 'PPU read $1FE8 switched right latch to $FE bank 7');
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xa000), 5);
  assert.equal(mapper.prgBankFor(0xc000), 6);
  assert.equal(mapper.prgBankFor(0xe000), 7);
  assert.deepEqual(Array.from(mapper.leftBanks), [4, 5]);
  assert.deepEqual(Array.from(mapper.rightBanks), [6, 7]);
  assert.equal(mapper.leftLatch, 1, 'left latch left on $FE');
  assert.equal(mapper.rightLatch, 1, 'right latch left on $FE');
  assert.equal(mapper.chrBankFor(0x0000), 5);
  assert.equal(mapper.chrBankFor(0x1000), 7);
  assert.equal(mapper.mirroring, 'horizontal', '$F000=1 selected horizontal mirroring');
  assert.equal(sys.ppu.mirroring, 'horizontal');
  assert.equal(sys.bus.read8(0x8000), 0xa0);
  assert.equal(sys.bus.read8(0xa000), 0xa5);
  assert.equal(sys.bus.read8(0xc000), 0xa6);
});
