import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import {
  Nes,
  NES_PALETTE_RGB,
  mixChannels,
  MIXER_PCM_UNITS,
  MIXER_MAX_TND_INDEX,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  hashNesState,
} from '../../systems/nes/index.js';
import {
  ROUND34_ROMS,
  ROUND34_ROM_FILES,
  ROUND34_SPLIT_CONFIGS,
  buildMmc5ArbitrationRom,
  buildMmc5SplitRom,
} from '../../scripts/round34-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

function makeMmc5Cart({ submapper = 0, prgSize = 32 * 1024, chrSize = 8 * 1024 } = {}) {
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper,
    prgRamShift: 0,
    prg: new Uint8Array(prgSize),
    chr: new Uint8Array(chrSize),
    mirroring: 'horizontal',
  });
  const cartridge = new NesCartridge(parseInes(rom));
  return { cartridge, mapper: new Mapper5(cartridge) };
}

function pixelAt(fb, x, y) {
  const offset = (y * 256 + x) * 4;
  return Array.from(fb.subarray(offset, offset + 3));
}

function paletteRgb(index) {
  return Array.from(NES_PALETTE_RGB.subarray(index * 3, index * 3 + 3));
}

function rgbMatches(fb, offset, rgbTable, byte) {
  const c = byte * 3;
  return fb[offset] === rgbTable[c] && fb[offset + 1] === rgbTable[c + 1] && fb[offset + 2] === rgbTable[c + 2];
}

/* --- 1. Overall build / headers / markers ------------------------------- */

test('Round 34 test ROMs: builders match files, NES 2.0 headers and markers', () => {
  assert.deepEqual(ROUND34_ROM_FILES, [
    'polycore-mmc5-exram-arbitration.nes',
    'polycore-mmc5-split.nes',
  ]);
  for (const [name, build] of ROUND34_ROMS) {
    const bytes = new Uint8Array(readFileSync(join(ROM_DIR, name)));
    assert.ok(bytesEqual(bytes, build()), `${name}: file matches builder`);
    const cartridge = parseInes(bytes);
    assert.equal(cartridge.format, 'NES 2.0', `${name}: NES 2.0`);
    assert.equal(cartridge.mapper, 5, `${name}: mapper 5`);
    assert.equal(cartridge.submapper, 0, `${name}: submapper 0`);
    assert.equal(sysHeaderPrgKiB(bytes), 32, `${name}: 32 KiB PRG`);
    assert.equal(sysHeaderChrKiB(bytes), name.includes('split') ? 64 : 8, `${name}: CHR size`);
  }

  const { sys: arb } = loadRom('polycore-mmc5-exram-arbitration.nes', { headless: true });
  for (let i = 0; i < 16; i++) arb.runFrame();
  assert.equal(arb.ram[0x00], 0x5e, 'arbitration ROM magic');
  assert.equal(arb.ram[0x01], 1, 'arbitration ROM pass marker');
  assert.equal(arb.ram[0x0f], 0xd0, 'arbitration ROM final marker');
  assert.ok(arb.ram[0x22] > 0 && arb.ram[0x23] > 0, 'both modes ran');

  const { sys: split } = loadRom('polycore-mmc5-split.nes', { headless: true, renderPixels: true });
  for (let i = 0; i < 4; i++) split.runFrame();
  assert.equal(split.ram[0x00], 0x5e, 'split ROM magic');
  assert.equal(split.ram[0x01], 1, 'split ROM pass marker');
  assert.equal(split.ram[0x0f], 0xd0, 'split ROM final marker');
});

function sysHeaderPrgKiB(bytes) {
  const low = bytes[4];
  const high = bytes[9] & 0x0f;
  return (low | (high << 8)) * 16;
}

function sysHeaderChrKiB(bytes) {
  const low = bytes[5];
  const high = (bytes[9] >> 4) & 0x0f;
  return (low | (high << 8)) * 8;
}

/* --- 2. MMC5 audio polarity / PWM-PCM mixing ---------------------------- */

test('Round 34 audio: inverted MMC5 pulses on the APU pulse curve and 2x linear PCM', () => {
  assert.equal(MIXER_PCM_UNITS, 254);
  assert.equal(MIXER_MAX_TND_INDEX, 202);
  const dmcFull = MIXER_TND_TABLE[127];

  // APU legacy path stays exactly the measured nonlinear curve.
  const legacy = mixChannels(15, 15, 15, 15, 127);
  assert.ok(Math.abs(legacy - (MIXER_PULSE_TABLE[30] + MIXER_TND_TABLE[202])) < 1e-12);
  assert.equal(mixChannels(15, 15, 15, 15, 127, 0, 0, 0), legacy);

  // Both MMC5 pulses use the same curve and weight as the APU pulse pair,
  // but subtract with inverted polarity (NESdev/MAME/MesenCE model).
  for (let sum = 1; sum <= 30; sum++) {
    const p1 = Math.min(15, sum);
    const p2 = Math.max(0, sum - 15);
    const out = mixChannels(0, 0, 0, 0, 0, 0, p1, p2);
    assert.ok(Math.abs(out + MIXER_PULSE_TABLE[sum]) < 1e-12, `MMC5 pulse sum ${sum}`);
  }
  assert.equal(mixChannels(15, 15, 0, 0, 0, 0, 15, 15), 0, 'APU and MMC5 pulse sums cancel');
  assert.ok(mixChannels(0, 0, 0, 0, 0, 0, 15, 15) < mixChannels(0, 0, 0, 0, 0, 0, 15, 0));

  // PCM is linear and inverted, full value 255 = 2x DMC full scale; 128 is
  // the hardware's high-bit range boundary (~one full DMC swing).
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 255) + 2 * dmcFull) < 1e-12);
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 128) + dmcFull) < 0.01, 'PCM 128 ~ full DMC');
  for (const pcm of [1, 64, 128, 200, 255]) {
    assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, pcm) + (pcm / 255) * 2 * dmcFull) < 1e-12);
  }
  let previous = 1;
  for (let pcm = 1; pcm <= 255; pcm++) {
    const value = mixChannels(0, 0, 0, 0, 0, pcm);
    assert.ok(value < previous, `PCM decreases at ${pcm}`);
    previous = value;
  }

  // Mapper audio hook feeds the same inverted channels into Apu.mix().
  const { cartridge } = makeMmc5Cart();
  const sys = new Nes(cartridge, { rewind: false });
  sys.bus.write8(0x5015, 1);
  sys.bus.write8(0x5000, 0x1f);
  sys.bus.write8(0x5002, 0x00);
  sys.bus.write8(0x5003, 0x08);
  sys.bus.write8(0x5011, 0x80);
  sys.advanceTiming(2);
  assert.equal(sys.mapper.audioMix.pulse1, 15);
  assert.equal(sys.mapper.audioMix.pcm, 0x80);
  assert.equal(
    sys.apu.mix(),
    mixChannels(0, 0, sys.apu.triangle.output, 0, 0, 0x80, 15, 0),
    'APU mix matches inverted MMC5 pulse + 2x PCM chain',
  );
  assert.ok(sys.apu.mix() < 0, 'MMC5-only output is negative in the modeled polarity');
});

/* --- 3. ExRAM arbitration model ----------------------------------------- */

test('Round 34 ExRAM arbitration: same-dot rule by mode, pruning and split attr index', () => {
  const { mapper } = makeMmc5Cart();
  mapper.ppu = { totalDots: 0, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
  mapper.cpuWrite(0x5105, 0x02); // nametable 0 source = ExRAM

  // Mode 0: CPU wins the same-dot conflict and the PPU reads the new value.
  mapper.cpuWrite(0x5104, 0);
  mapper.exram[0] = 0x11;
  let writeCycle = 5;
  mapper.cpuCycleProvider = () => writeCycle;
  mapper.ppu.totalDots = 3 * writeCycle + 2;
  mapper.cpuWrite(0x5c00, 0x22);
  assert.equal(mapper.exramPendingWrites.length, 1);
  assert.equal(mapper.exramPendingWrites[0].dot, mapper.ppu.totalDots);
  const ctx = { rendering: true, sprite: false, attribute: false, scanline: 0, tileColumn: 0 };
  assert.equal(mapper.ppuReadNametable(0x2000, ctx), 0x22, 'mode 0 PPU sees new CPU value');
  assert.equal(mapper.exram[0], 0x22);
  assert.deepEqual({ ...mapper.exramArbitration }, { cpuWins: 1, ppuWins: 0 });
  assert.equal(mapper.exramLastConflict.winner, 'cpu');
  assert.equal(mapper.exramLastConflict.address, 0);
  assert.equal(mapper.exramPendingWrites.length, 0);

  // Mode 2: PPU wins the same-dot conflict and the CPU write is reverted.
  mapper.cpuWrite(0x5104, 2);
  mapper.exram[0] = 0x11;
  writeCycle = 9;
  mapper.ppu.totalDots = 3 * writeCycle + 2;
  mapper.cpuWrite(0x5c00, 0x22);
  assert.equal(mapper.exram[0], 0x22, 'write is visible before the PPU read');
  assert.equal(mapper.ppuReadNametable(0x2000, ctx), 0x00, 'mode 2 mapped ExRAM nametable read returns 0');
  assert.equal(mapper.exram[0], 0x11, 'PPU win reverts CPU write');
  assert.deepEqual({ ...mapper.exramArbitration }, { cpuWins: 1, ppuWins: 1 });
  assert.equal(mapper.exramLastConflict.winner, 'ppu');
  assert.equal(mapper.exramLastConflict.mode, 2);
  assert.equal(mapper.exramPendingWrites.length, 0);

  // Mode 3 ignores CPU writes (no storage) and records no conflict.
  mapper.cpuWrite(0x5104, 3);
  mapper.exram[0] = 0x33;
  writeCycle = 12;
  mapper.ppu.totalDots = 3 * writeCycle + 2;
  mapper.cpuWrite(0x5c00, 0x44);
  assert.equal(mapper.exram[0], 0x33, 'mode 3 CPU writes are ignored');
  mapper.ppuReadNametable(0x2000, ctx);
  assert.deepEqual({ ...mapper.exramArbitration }, { cpuWins: 1, ppuWins: 1 });

  // Different dot: no conflict, pending write is pruned at the next dot.
  mapper.cpuWrite(0x5104, 0);
  mapper.exram[0] = 0x11;
  writeCycle = 20;
  mapper.ppu.totalDots = 3 * writeCycle + 2;
  mapper.cpuWrite(0x5c00, 0x22);
  assert.equal(mapper.exramPendingWrites.length, 1);
  mapper.ppu.totalDots += 1;
  assert.equal(mapper.ppuReadNametable(0x2000, ctx), 0x22, 'different-dot PPU read is not a conflict');
  assert.equal(mapper.exram[0], 0x22);
  assert.deepEqual({ ...mapper.exramArbitration }, { cpuWins: 1, ppuWins: 1 });
  mapper.pruneExramWrites(mapper.ppu.totalDots);
  assert.equal(mapper.exramPendingWrites.length, 0);

  // Mode 1: tile fetch uses the actual ExRAM index and CPU wins.
  mapper.cpuWrite(0x5105, 0x00);
  mapper.cpuWrite(0x5104, 1);
  mapper.exram[0] = 0x11;
  writeCycle = 24;
  mapper.ppu.totalDots = 3 * writeCycle + 2;
  mapper.cpuWrite(0x5c00, 0x22);
  mapper.ppuReadNametable(0x2000, ctx);
  assert.equal(mapper.exram[0], 0x22, 'mode 1 CPU win keeps write');
  assert.equal(mapper.exByte, 0x22, 'mode 1 PPU latches new tile byte');
  assert.deepEqual({ ...mapper.exramArbitration }, { cpuWins: 2, ppuWins: 1 });

  // Split attribute fetch arbitrates the shifted ExRAM attribute index.
  mapper.cpuWrite(0x5104, 0);
  mapper.cpuWrite(0x5200, 0xc0); // enabled, right, threshold 0
  mapper.cpuWrite(0x5201, 0);
  mapper.exram[0x3c0] = 0x00;
  writeCycle = 30;
  mapper.ppu.totalDots = 3 * writeCycle + 2;
  mapper.cpuWrite(0x5fc0, 0x55);
  const attrCtx = { rendering: true, sprite: false, attribute: true, scanline: 0, tileColumn: 0 };
  assert.equal(mapper.ppuReadNametable(0x23c0, attrCtx), 0x55, 'split attribute sees CPU-win value');
  assert.equal(mapper.exram[0x3c0], 0x55);
  assert.deepEqual({ ...mapper.exramArbitration }, { cpuWins: 3, ppuWins: 1 });
  assert.equal(mapper.exramLastConflict.address, 0x3c0);
});

test('Round 34 ExRAM arbitration ROM: both winning sides occur and the screen shows the result', () => {
  const { sys } = loadRom('polycore-mmc5-exram-arbitration.nes', { headless: true, renderPixels: true });
  let greenMode0 = false;
  let greenMode2 = false;
  let mode0Run = false;
  let sawMode2Delta = false;
  let lastMode2Delta = 0;
  for (let i = 0; i < 5; i++) sys.runFrame(); // skip partial boot frame
  mode0Run = sys.ram[0x22] > 0;
  for (let frame = 0; frame < 40 && !(greenMode0 && greenMode2 && sawMode2Delta); frame++) {
    const pendingState = sys.ram[0x11];
    const before = { ...sys.mapper.exramArbitration };
    sys.runFrame();
    const pixel = pixelAt(sys.ppu.framebuffer, 100, 100);
    if (pendingState === 0) {
      assert.equal(sys.ram[0x20], 0x55, 'mode 0 single writes persist');
      mode0Run = true;
    }
    if (pendingState === 1) {
      assert.equal(sys.ram[0x20], 0x55);
      assert.deepEqual(pixel, paletteRgb(0x2a), 'mode 0 display phase is green');
      greenMode0 = true;
    }
    if (pendingState === 2) {
      const delta = sys.mapper.exramArbitration.ppuWins - before.ppuWins;
      assert.equal(
        sys.ram[0x21],
        (256 - delta) & 0xff,
        `mode 2 increments: 512 writes - ${delta} reverted conflicts`,
      );
      lastMode2Delta = delta;
      if (delta > 0) sawMode2Delta = true;
    }
    if (pendingState === 3) {
      assert.notEqual(sys.ram[0x21], 0, 'mode 2 lost at least one increment');
      assert.deepEqual(pixel, paletteRgb(0x2a), 'mode 2 display phase is green');
      greenMode2 = true;
      assert.equal(sys.ram[0x0f], 0xd0);
    }
  }
  assert.ok(mode0Run, 'mode 0 phase ran');
  assert.ok(greenMode0, 'mode 0 result visible on screen');
  assert.ok(greenMode2, 'mode 2 result visible on screen');
  assert.ok(sawMode2Delta, 'mode 2 phase had same-dot PPU wins');
  assert.equal(sys.mapper.exramArbitration.cpuWins > 0, true, 'mode 0 phase had same-dot CPU wins');
  assert.equal(sys.mapper.exramArbitration.ppuWins > 0, true, 'mode 2 phase had same-dot PPU wins');
  assert.ok(lastMode2Delta > 0);
  assert.equal(sys.mapper.exramMode, 2, 'final ROM mode is 2');
  assert.equal(sys.ram[0x00], 0x5e);
  assert.equal(sys.ram[0x01], 1);
});

/* --- 4. Split-scroll fetch order measurements --------------------------- */

const SPLIT_PALETTE1_NES = [0x0f, 0x27, 0x2a, 0x12];

function expectedSplitNesByte(config, y) {
  const splitY = (config.scroll + y) % 240;
  const tileRow = Math.floor(splitY / 8);
  const exramTile = tileRow % 3;
  const chrBank1k = config.bank * 4;
  const colorIndex = 1 + ((chrBank1k + exramTile) % 3);
  return SPLIT_PALETTE1_NES[colorIndex];
}

/**
 * Measured values frozen by this test. Boundary = 8*T - (SCX & 7): coarse X
 * does not move it (config 7), fine X shifts it left by 0..7 pixels. Colours
 * are NES palette bytes from ExRAM tile rows ((scroll+y)%240)>>3 mod 3.
 */
const SPLIT_MEASUREMENTS = [
  { cfg: 0, scx: 0, threshold: 16, right: true, scroll: 0, bank: 1, boundary: 128, row0: 0x2a, row8: 0x12, row10: 0x12, row239: 0x27 },
  { cfg: 1, scx: 3, threshold: 8, right: true, scroll: 1, bank: 1, boundary: 61, row0: 0x2a, row8: 0x12, row10: 0x12, row239: 0x2a },
  { cfg: 2, scx: 0, threshold: 8, right: false, scroll: 2, bank: 1, boundary: 64, row0: 0x2a, row8: 0x12, row10: 0x12, row239: 0x2a },
  { cfg: 3, scx: 5, threshold: 16, right: false, scroll: 239, bank: 1, boundary: 123, row0: 0x27, row8: 0x2a, row10: 0x12, row239: 0x27 },
  { cfg: 4, scx: 7, threshold: 1, right: true, scroll: 0, bank: 1, boundary: 1, row0: 0x2a, row8: 0x12, row10: 0x12, row239: 0x27 },
  { cfg: 5, scx: 0, threshold: 31, right: false, scroll: 8, bank: 1, boundary: 248, row0: 0x12, row8: 0x27, row10: 0x27, row239: 0x2a },
  { cfg: 6, scx: 0, threshold: 0, right: true, scroll: 8, bank: 1, boundary: 0, row0: 0x12, row8: 0x27, row10: 0x27, row239: 0x2a },
  { cfg: 7, scx: 64, threshold: 16, right: true, scroll: 0, bank: 1, boundary: 128, row0: 0x2a, row8: 0x12, row10: 0x12, row239: 0x27 },
  { cfg: 8, scx: 0, threshold: 16, right: false, scroll: 239, bank: 1, boundary: 128, row0: 0x27, row8: 0x2a, row10: 0x12, row239: 0x27 },
  { cfg: 9, scx: 2, threshold: 8, right: true, scroll: 239, bank: 1, boundary: 62, row0: 0x27, row8: 0x2a, row10: 0x12, row239: 0x27 },
];

test('Round 34 split ROM: SCX/fine-X boundaries, left/right transition, prefetch and scroll wrap', () => {
  const { sys } = loadRom('polycore-mmc5-split.nes', { headless: true, renderPixels: true });
  for (let i = 0; i < 5; i++) sys.runFrame();
  const captured = new Map();
  for (let frame = 0; frame < 80 && captured.size < ROUND34_SPLIT_CONFIGS.length; frame++) {
    const pending = sys.ram[0x02];
    sys.runFrame();
    const after = sys.ram[0x02];
    if (pending !== after) continue; // capture only stable two-frame configs
    if (captured.has(pending)) continue;
    const measurement = SPLIT_MEASUREMENTS[pending];
    const cfg = ROUND34_SPLIT_CONFIGS[pending];
    assert.equal(cfg.scx, measurement.scx, `cfg ${pending} SCX table`);
    assert.equal(cfg.right, measurement.right, `cfg ${pending} side`);
    assert.equal(cfg.threshold, measurement.threshold, `cfg ${pending} threshold`);
    assert.equal(cfg.scroll, measurement.scroll, `cfg ${pending} split scroll`);
    assert.equal(cfg.bank, measurement.bank, `cfg ${pending} split bank`);
    assert.equal(sys.mapper.splitEnabled, true);
    assert.equal(sys.mapper.splitRight, measurement.right);
    assert.equal(sys.mapper.splitThreshold, measurement.threshold);
    assert.equal(sys.mapper.splitScroll, measurement.scroll);
    assert.equal(sys.mapper.splitBank, measurement.bank);

    const boundary = 8 * measurement.threshold - (measurement.scx & 7);
    assert.equal(boundary, measurement.boundary, `frozen boundary cfg ${pending}`);
    const fb = sys.ppu.framebuffer;
    let mismatches = 0;
    let firstMismatch = null;
    for (let y = 0; y < 240; y++) {
      const splitByte = expectedSplitNesByte(cfg, y);
      for (let x = 0; x < 256; x++) {
        const split = cfg.right ? x >= boundary : x < boundary;
        const expectedByte = split ? splitByte : 0x16;
        const offset = (y * 256 + x) * 4;
        if (!rgbMatches(fb, offset, NES_PALETTE_RGB, expectedByte)) {
          mismatches += 1;
          if (!firstMismatch) firstMismatch = { x, y, expectedByte, pixel: pixelAt(fb, x, y) };
        }
      }
    }
    assert.equal(mismatches, 0, `cfg ${pending} framebuffer mismatches: ${mismatches}, first ${JSON.stringify(firstMismatch)}`);

    // Measure the transition on scanline 10 and compare to the frozen value.
    const row10Split = paletteRgb(expectedSplitNesByte(cfg, 10));
    const row10Normal = paletteRgb(0x16);
    let found = -1;
    for (let x = 0; x < 256; x++) {
      const pixel = pixelAt(fb, x, 10);
      const isSplit = pixel.join(',') === row10Split.join(',');
      const isNormal = pixel.join(',') === row10Normal.join(',');
      if (cfg.right ? isSplit : isNormal) {
        found = x;
        break;
      }
    }
    assert.equal(found, measurement.boundary, `measured transition cfg ${pending}`);

    // Frozen row colour samples in the split region (x=255 right, x=0 left).
    const splitX = cfg.right ? 255 : 0;
    for (const y of [0, 8, 10, 239]) {
      const sample = pixelAt(fb, splitX, y);
      assert.deepEqual(sample, paletteRgb(measurement[`row${y}`]), `cfg ${pending} row ${y} colour`);
    }
    // Prefetch / wrap checks: scanline 0 tiles 0/1 are prefetched on the
    // pre-render line with scanline 0 context; scanline 239 is the last line.
    assert.deepEqual(pixelAt(fb, splitX, 0), paletteRgb(measurement.row0), `cfg ${pending} fetch row 0`);
    assert.deepEqual(pixelAt(fb, splitX, 239), paletteRgb(measurement.row239), `cfg ${pending} wrap row 239`);

    captured.set(pending, {
      boundary: found,
      row0: measurement.row0,
      row8: measurement.row8,
      row10: measurement.row10,
      row239: measurement.row239,
    });
  }
  assert.equal(captured.size, ROUND34_SPLIT_CONFIGS.length, 'all 10 split configurations measured');
  for (const measurement of SPLIT_MEASUREMENTS) {
    const result = captured.get(measurement.cfg);
    assert.ok(result);
    assert.equal(result.boundary, measurement.boundary);
    assert.equal(result.row0, measurement.row0);
    assert.equal(result.row8, measurement.row8);
    assert.equal(result.row10, measurement.row10);
    assert.equal(result.row239, measurement.row239);
  }
});

/* --- 5. MMC5A $5800-$5BFF known limit ----------------------------------- */

test('Round 34 MMC5A: $5800-$5BFF is memoryless open bus (known static-pin limit)', () => {
  const { mapper } = makeMmc5Cart({ submapper: 1 });
  mapper.openBus = () => 0x6c;
  mapper.cpuWrite(0x5207, 0x03); // CL3/SL3 peripheral function bits on
  for (let address = 0x5800; address < 0x5c00; address += 0x200) {
    mapper.cpuWrite(address, 0xa5);
    mapper.cpuWrite(address + 0x1ff, 0x5a);
    assert.equal(mapper.cpuRead(address), 0x6c, `$${address.toString(16)} reads open bus`);
    assert.equal(mapper.cpuRead(address + 0x1ff), 0x6c, `$${(address + 0x1ff).toString(16)} reads open bus`);
  }
  // No storage or register side effects were added by the writes.
  assert.equal(mapper.mmc5aPortControl, 0x03);
  assert.equal(mapper.mmc5aPortData, 0);
  assert.equal(mapper.exramMode, 3);
  assert.equal(mapper.irqLine, false);

  // Plain MMC5 also has no $5800-$5BFF storage.
  const plain = makeMmc5Cart({ submapper: 0 }).mapper;
  plain.openBus = () => 0x4d;
  plain.cpuWrite(0x5800, 0xaa);
  assert.equal(plain.cpuRead(0x5800), 0x4d);
  assert.equal(plain.cpuRead(0x5bff), 0x4d);
});

/* --- 6. Save-state v2 fields, v1 compatibility and 300 frames ----------- */

test('Round 34 save-state: mapper v2 fields round-trip and v1 NES2 blocks still load', () => {
  const { sys, bytes } = loadRom('polycore-mmc5-exram-arbitration.nes', { headless: true });
  for (let i = 0; i < 6; i++) sys.runFrame();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.version, 2);
  assert.equal(state.block.tag, 'NES2');
  assert.equal(state.block.payload.mapper.name, 'MMC5');
  assert.equal(state.block.payload.mapper.version, 3);
  assert.equal(state.block.payload.ppu.totalDots, sys.ppu.totalDots);
  for (const key of ['exramArbitration', 'exramPendingWrites', 'exramLastConflict']) {
    assert.ok(Object.prototype.hasOwnProperty.call(state.block.payload.mapper.state, key), `v2 mapper key ${key}`);
  }
  assert.deepEqual(state.block.payload.mapper.state.exramArbitration, sys.mapper.exramArbitration);

  // Construct a genuine v1 NES2 mapper block: old keys only, version 1, no
  // PPU totalDots. It must load with documented defaults.
  const payload = JSON.parse(JSON.stringify(state.block.payload));
  payload.mapper.version = 1;
  delete payload.mapper.state.exramArbitration;
  delete payload.mapper.state.exramPendingWrites;
  delete payload.mapper.state.exramLastConflict;
  delete payload.ppu.totalDots;
  const block = { ...state.block, payload };
  block.length = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  const v1State = { ...state, block };
  delete v1State.mapper.exramArbitration;
  delete v1State.mapper.exramPendingWrites;
  delete v1State.mapper.exramLastConflict;
  const restoredV1 = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restoredV1.deserializeState(v1State);
  assert.deepEqual(restoredV1.mapper.exramArbitration, { cpuWins: 0, ppuWins: 0 });
  assert.deepEqual(restoredV1.mapper.exramPendingWrites, []);
  assert.equal(restoredV1.mapper.exramLastConflict, null);
  assert.equal(restoredV1.ppu.totalDots, 0);
  assert.equal(restoredV1.ram[0x00], 0x5e, 'v1 block restored RAM state');

  // Pending write timestamp and counters survive an explicit v2 mapper
  // snapshot/load into a fresh Mapper5.
  const { mapper } = makeMmc5Cart();
  mapper.ppu = { totalDots: 100, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5105, 0x02);
  mapper.cpuCycleProvider = () => 40; // write dot 122 stays pending
  mapper.cpuWrite(0x5c00, 0x77);
  mapper.exramArbitration = { cpuWins: 3, ppuWins: 4 };
  mapper.exramLastConflict = { dot: 99, address: 0x3c0, mode: 2, winner: 'ppu' };
  const v2 = JSON.parse(JSON.stringify(mapper.saveStateV2()));
  assert.equal(v2.version, 3);
  assert.equal(v2.state.exramPendingWrites.length, 1);
  const { mapper: fresh } = makeMmc5Cart();
  fresh.ppu = { totalDots: 100, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
  fresh.loadStateV2(v2);
  assert.deepEqual(fresh.exramArbitration, { cpuWins: 3, ppuWins: 4 });
  assert.equal(fresh.exramPendingWrites.length, 1);
  assert.equal(fresh.exramPendingWrites[0].dot, 122);
  assert.equal(fresh.exramPendingWrites[0].address, 0);
  assert.deepEqual(fresh.exramLastConflict, mapper.exramLastConflict);
  // Version 1 block loads with defaults into the same fresh mapper.
  const v1Mapper = { name: 'MMC5', version: 1, state: { ...v2.state } };
  delete v1Mapper.state.exramArbitration;
  delete v1Mapper.state.exramPendingWrites;
  delete v1Mapper.state.exramLastConflict;
  const { mapper: legacy } = makeMmc5Cart();
  legacy.loadStateV2(v1Mapper);
  assert.deepEqual(legacy.exramArbitration, { cpuWins: 0, ppuWins: 0 });
  assert.deepEqual(legacy.exramPendingWrites, []);
  assert.equal(legacy.exramLastConflict, null);
});

test('Round 34 save-state: 300 frames exact with v2 arbitration and PPU dot fields', () => {
  const { sys, bytes } = loadRom('polycore-mmc5-exram-arbitration.nes', { headless: true });
  for (let i = 0; i < 5; i++) sys.runFrame();
  let guard = 0;
  while (!(sys.ppu.scanline === 20 && sys.ppu.dot >= 10 && sys.ppu.dot <= 100 && sys.mapper.inFrame)) {
    sys.step();
    if (++guard > 300000) throw new Error('save point not reached');
  }
  // Inject a future pending write so the v2 pending list is non-empty in the
  // snapshot; both original and restored must behave identically.
  sys.mapper.exramPendingWrites.push({
    dot: sys.ppu.totalDots + 2,
    address: 0x3c0,
    value: 0x55,
    previous: 0x00,
    mode: 0,
  });
  sys.apu.drainSamples();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.block.payload.mapper.version, 3);
  assert.equal(state.block.payload.ppu.totalDots, sys.ppu.totalDots);
  assert.equal(state.block.payload.mapper.state.exramPendingWrites.length, 1);
  assert.ok(state.block.payload.mapper.state.exramArbitration.cpuWins > 0);
  assert.ok(state.block.payload.mapper.state.exramArbitration.ppuWins > 0);

  const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restored.deserializeState(state);
  assert.equal(restored.ppu.totalDots, sys.ppu.totalDots);
  assert.equal(restored.mapper.exramPendingWrites.length, 1);
  assert.deepEqual(restored.mapper.exramArbitration, sys.mapper.exramArbitration);
  assert.equal(hashNesState(restored.serializeState()), hashNesState(sys.serializeState()));
  const startFrame = sys.frameCount;

  for (let frame = 0; frame < 300; frame++) {
    sys.runFrame();
    restored.runFrame();
    assert.equal(
      hashNesState(restored.serializeState()),
      hashNesState(sys.serializeState()),
      `state mismatch after frame ${frame}`,
    );
  }
  assert.equal(restored.frameCount, sys.frameCount, 'frame counters match after 300 frames');
  assert.equal(sys.frameCount, startFrame + 300, 'exactly 300 frames advanced');
  assert.equal(hashNesState(restored.serializeState()), hashNesState(sys.serializeState()));
  assert.ok(sys.mapper.exramArbitration.cpuWins > state.block.payload.mapper.state.exramArbitration.cpuWins);
  assert.ok(sys.mapper.exramArbitration.ppuWins > state.block.payload.mapper.state.exramArbitration.ppuWins);
  assert.equal(sys.ram[0x0f], 0xd0);
});
