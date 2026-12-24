import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Apu,
  EMPHASIS_ATTENUATION,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  NES_PALETTE_RGB,
  NTSC_FRAME_SEQUENCER,
  PAL_FRAME_SEQUENCER,
  PAL_FRAME_SEQUENCER_4_STEP_PERIOD,
  PAL_FRAME_SEQUENCER_5_STEP_PERIOD,
  PAL_TIMING,
  DENDY_TIMING,
  Ppu,
  Nes,
  NesCartridge,
  UNROM512_FLASH_TIMING,
  frameSequencerForTiming,
  parseInes,
  timingForRegion,
} from '../../systems/nes/index.js';
import {
  assembleNesRom,
  createPpuFixture,
  makeInesRom,
  paletteRgb,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return new Nes(cartridge, options);
}

function expectedEmphasis(rgb, emphasis) {
  let [r, g, b] = rgb;
  if (emphasis & 1) {
    g *= EMPHASIS_ATTENUATION;
    b *= EMPHASIS_ATTENUATION;
  }
  if (emphasis & 2) {
    r *= EMPHASIS_ATTENUATION;
    b *= EMPHASIS_ATTENUATION;
  }
  if (emphasis & 4) {
    r *= EMPHASIS_ATTENUATION;
    g *= EMPHASIS_ATTENUATION;
  }
  return [Math.trunc(r), Math.trunc(g), Math.trunc(b)];
}

function recordFrameClocks(apu) {
  const events = [];
  const quarter = apu.clockQuarterFrame.bind(apu);
  const half = apu.clockHalfFrame.bind(apu);
  apu.clockQuarterFrame = () => {
    events.push(['Q', apu.clock.cycles]);
    quarter();
  };
  apu.clockHalfFrame = () => {
    events.push(['H', apu.clock.cycles]);
    half();
  };
  return events;
}

test('Round 22 UNROM 512 rewind: copy-on-write snapshots, restore and no 512 KiB array copy per frame', () => {
  const sys = loadRom('polycore-unrom512.nes', { headless: true, rewind: { frames: 4 } });
  const mapper = sys.mapper;
  assert.equal(mapper.name, 'UNROM 512');
  assert.equal(sys.getRewindInfo().fixedFrames, 4);
  assert.equal(mapper._flashSharedForRewind, true, 'initial rewind snapshot shares flash');

  // Internal rewind snapshots use compact typed arrays shared with the live
  // mapper while flash/CHR RAM are unchanged. Normal snapshots stay JSON-safe arrays.
  const snapA = sys.serializeState({ forRewind: true });
  const snapB = sys.serializeState({ forRewind: true });
  assert.ok(snapA.mapper.flash instanceof Uint8Array);
  assert.ok(snapA.mapper.chrRam instanceof Uint8Array);
  assert.ok(snapA.cartridge.prgRam instanceof Uint8Array);
  assert.equal(snapA.mapper.flash, snapB.mapper.flash, 'unchanged flash is shared across snapshots');
  assert.equal(snapA.mapper.chrRam, snapB.mapper.chrRam, 'unchanged CHR RAM is shared');
  const normal = sys.serializeState();
  assert.equal(Array.isArray(normal.mapper.flash), true);
  assert.equal(normal.mapper.flash.length, 512 * 1024);
  assert.equal(Array.isArray(normal.mapper.chrRam), true);

  // A flash program copies the live buffer first; older snapshots keep old bytes.
  const oldFlash = mapper.flash;
  const oldChrRam = mapper.chrRam;
  const oldByte = oldFlash[0x100];
  mapper.startFlashOperation({ type: 'program', address: 0x100, data: 0x42 }, UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  assert.notEqual(mapper.flash, oldFlash, 'flash detached before mutation');
  assert.equal(mapper.flash[0x100], oldByte & 0x42);
  assert.equal(snapA.mapper.flash[0x100], oldByte, 'old snapshot retains pre-program flash');
  assert.equal(snapB.mapper.flash[0x100], oldByte);
  assert.equal(mapper._flashSharedForRewind, false);

  // A CHR RAM write detaches CHR RAM; older snapshots keep the old contents.
  const oldChrByte = oldChrRam[0];
  mapper.ppuWrite(0x0000, 0x77);
  assert.notEqual(mapper.chrRam, oldChrRam, 'CHR RAM detached before mutation');
  assert.equal(mapper.chrRam[0], 0x77);
  assert.equal(snapA.mapper.chrRam[0], oldChrByte);
  assert.equal(mapper._chrRamSharedForRewind, false);

  // New snapshots share the post-mutation buffers.
  const snapC = sys.serializeState({ forRewind: true });
  const snapD = sys.serializeState({ forRewind: true });
  assert.equal(snapC.mapper.flash, snapD.mapper.flash);
  assert.equal(snapC.mapper.flash, mapper.flash);
  assert.equal(snapC.mapper.chrRam, mapper.chrRam);

  // Full rewind state equality still holds for UNROM 512.
  for (let i = 0; i < 2; i++) sys.runFrame();
  const saved = sys.serializeState();
  sys.runFrame();
  sys.runFrame();
  assert.equal(sys.rewindFrames(2), 2);
  assert.deepEqual(sys.serializeState(), saved, 'UNROM 512 rewind restores identical state');
  assert.equal(sys.mapper.flash[0x100], oldByte & 0x42);
  assert.equal(sys.mapper.chrRam[0], 0x77);

  // A full save-state roundtrip from a rewind snapshot also preserves typed arrays.
  const restored = loadRom('polycore-unrom512.nes', { headless: true, rewind: false });
  restored.deserializeState(sys.serializeState({ forRewind: true }));
  assert.equal(restored.mapper.flash[0x100], oldByte & 0x42);
  assert.equal(restored.mapper.chrRam[0], 0x77);
});

test('Round 22 PPU emphasis and greyscale: exact table, columns, forced blank and backdrop override', () => {
  const BLUE = 0x12;
  const blue = paletteRgb(NES_PALETTE_RGB, BLUE); // [66, 64, 255]
  const { ppu: fixture, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writeVramViaPpu(fixture, 0x3f00, [0x0f, 0x0f, 0x0f, BLUE]);
  fixture.writeReg(6, 0);
  fixture.writeReg(6, 0);
  for (let i = 0; i < 960; i++) fixture.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) fixture.ppuBusWrite(0x23c0 + i, 0);
  fixture.writeReg(0, 0);
  fixture.writeReg(5, 0);
  fixture.writeReg(5, 0);

  // All 8 emphasis combinations plus grayscale, through renderScanline.
  for (let emphasis = 0; emphasis < 8; emphasis++) {
    for (const grey of [0, 1]) {
      fixture.writeReg(1, 0x0a | grey | (emphasis << 5));
      fixture.renderScanline(0);
      const mask = grey ? 0x30 : 0x3f;
      const colorIndex = BLUE & mask;
      const rgb = paletteRgb(NES_PALETTE_RGB, colorIndex);
      assert.deepEqual(
        pixelAt(fixture.framebuffer, 0, 0),
        [...expectedEmphasis(rgb, emphasis), 255],
        `emphasis=${emphasis} grey=${grey}`,
      );
    }
  }

  // Column $1D is affected; $0E/$0F/$1E/$1F stay unchanged under emphasis.
  fixture.writeReg(1, 0xea); // all three emphasis bits, BG on
  assert.deepEqual(fixture.applyEmphasis(200, 150, 100, 0x0e), [200, 150, 100], '$0E unaffected');
  assert.deepEqual(fixture.applyEmphasis(200, 150, 100, 0x0f), [200, 150, 100], '$0F unaffected');
  assert.deepEqual(fixture.applyEmphasis(200, 150, 100, 0x1e), [200, 150, 100], '$1E unaffected');
  assert.deepEqual(fixture.applyEmphasis(200, 150, 100, 0x1f), [200, 150, 100], '$1F unaffected');
  assert.deepEqual(fixture.applyEmphasis(200, 150, 100, 0x1d), expectedEmphasis([200, 150, 100], 7), '$1D affected');
  assert.deepEqual(fixture.applyEmphasis(200, 150, 100, 0x0d), expectedEmphasis([200, 150, 100], 7), '$0D affected');

  // Greyscale is an AND $30 on palette reads and output while palette RAM keeps its value.
  fixture.paletteWrite(0x3f01, 0x35);
  fixture.writeReg(1, 0x01);
  assert.equal(fixture.paletteRead(0x3f01), 0x30, 'greyscale palette read');
  assert.equal(fixture.palette[1], 0x35, 'palette RAM keeps raw value');
  fixture.writeReg(1, 0x00);
  assert.equal(fixture.paletteRead(0x3f01), 0x35);

  // Forced blank (rendering disabled): backdrop output still gets greyscale and
  // emphasis attenuation in the full dot pipeline, not only renderScanline().
  for (const mask of [0x00, 0x20, 0x40, 0x80, 0x60, 0xe0, 0x01, 0x21, 0x61, 0xe1]) {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.palette[0] = BLUE;
    ppu.writeReg(1, mask); // bits 3/4 clear: rendering off
    ppu.stepDots(4); // dots 0..3 emit pixels x=0..2
    const grey = mask & 0x01;
    const emphasis = (mask >> 5) & 7;
    const rgb = paletteRgb(NES_PALETTE_RGB, grey ? BLUE & 0x30 : BLUE);
    const expected = [...expectedEmphasis(rgb, emphasis), 255];
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected, `forced blank mask $${mask.toString(16)}`);
    ppu.renderScanline(0);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected, `renderScanline forced blank $${mask.toString(16)}`);
  }

  // Backdrop override: with rendering off and v pointing into $3F00-$3FFF, that
  // palette entry is drawn and still receives greyscale + emphasis.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.palette[0] = 0x0f;
    ppu.paletteWrite(0x3f03, BLUE);
    ppu.v = 0x3f03;
    ppu.writeReg(1, 0x41); // grey + green emphasis, rendering off
    ppu.stepDots(4);
    const rgb = paletteRgb(NES_PALETTE_RGB, BLUE & 0x30);
    // Green emphasis darkens red and blue by 0.84.
    const expected = [...expectedEmphasis(rgb, 2), 255];
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected, 'backdrop override attenuated');
    ppu.renderScanline(0);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected, 'renderScanline backdrop override');
  }

  // Headless renderPixels path produces the same attenuated output.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.headless = true;
    ppu.renderPixels = true;
    ppu.palette[0] = BLUE;
    ppu.writeReg(1, 0x21); // grey + red emphasis, rendering off
    ppu.stepDots(4);
    const rgb = paletteRgb(NES_PALETTE_RGB, BLUE & 0x30);
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), [...expectedEmphasis(rgb, 1), 255]);
  }

  // PAL and Dendy swap PPUMASK bits 5 and 6 (red <-> green emphasis).
  for (const timing of [PAL_TIMING, DENDY_TIMING]) {
    const palPpu = new Ppu({ mapper: fixture.mapper, mirroring: 'vertical', timing });
    palPpu.palette[0] = BLUE;
    palPpu.writeReg(1, 0x20); // NTSC red emphasis = PAL/Dendy green emphasis
    palPpu.stepDots(4);
    const rgb = paletteRgb(NES_PALETTE_RGB, BLUE);
    assert.deepEqual(pixelAt(palPpu.framebuffer, 0, 0), [...expectedEmphasis(rgb, 2), 255]);
    palPpu.writeReg(1, 0x40);
    palPpu.renderScanline(0);
    assert.deepEqual(pixelAt(palPpu.framebuffer, 0, 0), [...expectedEmphasis(rgb, 1), 255]);
  }
});

test('Round 22 APU frame counter: NTSC 4/5-step mid-frame switches, immediate clocks and IRQ windows', () => {
  // Switch 4-step -> 5-step mid-frame at cycle 10000 (even write -> reset at 10003).
  const to5 = new Apu({ sampleRate: 44100, rcFilter: false });
  const events5 = recordFrameClocks(to5);
  const irq5 = [];
  to5.step(10000);
  to5.writeReg(0x4017, 0x80);
  assert.equal(to5.frameMode5, false, 'mode bit applies after the reset delay');
  assert.equal(to5.framePendingFireAt, 10003);
  to5.step(2);
  assert.equal(to5.frameMode5, false, 'still old mode before the delayed reset');
  to5.step(1);
  assert.equal(to5.frameMode5, true, '5-step mode active at reset cycle 10003');
  assert.deepEqual(events5.filter((e) => e[1] >= 10000), [
    ['Q', 10003],
    ['H', 10003],
  ], '5-step write clocks quarter+half at the delayed reset, not immediately');
  for (let i = 0; i < 2 * PAL_FRAME_SEQUENCER_5_STEP_PERIOD + 10; i++) {
    to5.step(1);
    if (to5.frameIrq) irq5.push(to5.clock.cycles);
    to5.readStatus();
  }
  assert.deepEqual(irq5, [], '5-step mode never sets the frame IRQ flag');
  assert.equal(to5.frameTimer.period, FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.deepEqual(
    events5.filter((e) => e[1] > 10003).slice(0, 7).map((e) => [e[0], e[1]]),
    [
      ['Q', 17459],
      ['Q', 24915],
      ['H', 24915],
      ['Q', 32373],
      ['Q', 47283],
      ['H', 47283],
      ['Q', 54741],
    ],
    '5-step clocks follow the reset point with the 37282-cycle period',
  );

  // Switch 5-step -> 4-step mid-frame at cycle 10000.
  const to4 = new Apu({ sampleRate: 44100, rcFilter: false });
  const events4 = recordFrameClocks(to4);
  const irq4 = [];
  to4.writeReg(0x4017, 0x80);
  assert.equal(to4.framePendingFireAt, 3);
  to4.step(10000);
  assert.equal(to4.frameMode5, true);
  to4.writeReg(0x4017, 0x00);
  assert.equal(to4.framePendingFireAt, 10003);
  to4.step(2);
  assert.equal(to4.frameMode5, true, 'still 5-step until the delayed reset');
  to4.step(1);
  assert.equal(to4.frameMode5, false, '4-step mode active at cycle 10003');
  assert.equal(events4.filter((e) => e[1] === 10003).length, 0, '4-step write does not clock immediately');
  for (let i = 0; i < 2 * FRAME_SEQUENCER_4_STEP_PERIOD + 10; i++) {
    to4.step(1);
    if (to4.frameIrq) irq4.push(to4.clock.cycles);
    to4.readStatus();
  }
  assert.equal(to4.frameTimer.period, FRAME_SEQUENCER_4_STEP_PERIOD);
  assert.deepEqual(
    events4.filter((e) => e[1] >= 10000).slice(0, 8),
    [
      ['Q', 17459],
      ['Q', 24915],
      ['H', 24915],
      ['Q', 32373],
      ['Q', 39831],
      ['H', 39831],
      ['Q', 47289],
      ['Q', 54745],
    ],
    '4-step clocks restart at the reset point',
  );
  assert.deepEqual(irq4, [39830, 39831, 39832, 69660, 69661, 69662], 'IRQ triples at +29827..+29829 from reset, repeating every 29830 cycles');

  // A second $4017 write during the 3/4-cycle delay replaces the pending reset.
  const pending = new Apu({ sampleRate: 44100, rcFilter: false });
  const pendingEvents = recordFrameClocks(pending);
  pending.step(5000);
  pending.writeReg(0x4017, 0x80); // even cycle 5000 -> fire at 5003
  assert.equal(pending.framePendingFireAt, 5003);
  pending.step(1); // cycle 5001 (odd)
  pending.writeReg(0x4017, 0x00); // replaces pending write -> fire at 5005
  assert.equal(pending.framePendingFireAt, 5005);
  assert.equal(pending.framePendingValue, 0x00);
  pending.step(2); // cycle 5003: old pending target, must not reset
  assert.equal(pending.frameResetAt, 1, 'superseded pending reset did not fire');
  pending.step(2); // cycle 5005: new pending reset fires
  assert.equal(pending.frameResetAt, 5005);
  assert.equal(pending.frameMode5, false);
  pending.step(7456);
  assert.deepEqual(pendingEvents.filter((e) => e[1] > 5000), [
    ['Q', 12461],
  ], 'final $4017 value wins and restarts the 4-step schedule');

  // Inhibit bit clears a pending frame IRQ immediately and suppresses the next window.
  const inhibited = new Apu({ sampleRate: 44100, rcFilter: false });
  inhibited.writeReg(0x4017, 0x40);
  inhibited.step(29830);
  assert.equal(inhibited.frameIrq, true, 'inhibited flag readable on pre cycle');
  assert.equal(inhibited.irqLine, false, 'no CPU IRQ while inhibited');
  inhibited.step(2);
  assert.equal(inhibited.frameIrq, false, 'post cycle clears the readable flag');
});

test('Round 22 APU frame counter: PAL 4/5-step periods and IRQ timing', () => {
  assert.equal(PAL_FRAME_SEQUENCER_4_STEP_PERIOD, 33254);
  assert.equal(PAL_FRAME_SEQUENCER_5_STEP_PERIOD, 41566);
  assert.equal(frameSequencerForTiming(PAL_TIMING), PAL_FRAME_SEQUENCER);
  assert.equal(frameSequencerForTiming(timingForRegion('ntsc')), NTSC_FRAME_SEQUENCER);

  const apu4 = new Apu({ timing: PAL_TIMING, sampleRate: 44100, rcFilter: false });
  const events4 = recordFrameClocks(apu4);
  const irq4 = [];
  apu4.writeReg(0x4017, 0x00); // reset at cycle 3
  apu4.step(3);
  assert.equal(apu4.frameTimer.period, 33254);
  for (let i = 0; i < 2 * 33254 + 10; i++) {
    apu4.step(1);
    if (apu4.frameIrq) irq4.push(apu4.clock.cycles);
    apu4.readStatus();
  }
  assert.deepEqual(events4.slice(0, 8), [
    ['Q', 8315],
    ['Q', 16629],
    ['H', 16629],
    ['Q', 24941],
    ['Q', 33255],
    ['H', 33255],
    ['Q', 41569],
    ['Q', 49883],
  ]);
  assert.deepEqual(irq4, [33254, 33255, 33256, 66508, 66509, 66510], 'PAL 4-step IRQ window every 33254 cycles');

  const apu5 = new Apu({ timing: PAL_TIMING, sampleRate: 44100, rcFilter: false });
  const events5 = recordFrameClocks(apu5);
  apu5.writeReg(0x4017, 0x80); // reset at 3 + immediate quarter/half
  apu5.step(3);
  assert.deepEqual(events5, [['Q', 3], ['H', 3]]);
  assert.equal(apu5.frameTimer.period, 41566);
  for (let i = 0; i < 2 * 41566 + 10; i++) apu5.step(1);
  const qhPairs = [];
  for (let i = 0; i < events5.length - 1; i++) {
    if (events5[i][0] === 'Q' && events5[i + 1][0] === 'H' && events5[i][1] === events5[i + 1][1]) {
      qhPairs.push(events5[i][1]);
    }
  }
  assert.deepEqual(qhPairs.slice(0, 5), [3, 16629, 41567, 58195, 83133]);
  assert.equal(qhPairs[3] - qhPairs[1], 41566, 'PAL 5-step period is 41566 cycles');
  assert.equal(apu5.frameIrq, false);
});

test('Round 22 PAL timing: 312 lines, 50.007 Hz, frame length, CPU clock and sample rate', () => {
  const pal = timingForRegion('pal');
  assert.equal(pal.name, 'pal');
  assert.equal(pal.scanlinesPerFrame, 312);
  assert.equal(pal.dotsPerScanline, 341);
  assert.equal(pal.ppuDotsPerCpuCycle, 3.2);
  assert.equal(pal.cpuFrequency, 1662607);
  const frameCpuCycles = (341 * 312) / 3.2;
  assert.ok(Math.abs(frameCpuCycles - 33247.5) < 1e-9);
  assert.ok(Math.abs(pal.fps - 50.006978) < 1e-5);
  assert.ok(Math.abs(pal.fps - 50.007) < 0.001);
  assert.equal(pal.fps, pal.cpuFrequency / frameCpuCycles);

  // Direct PPU frame length: 106392 dots per PAL frame, no odd-frame skip.
  {
    const { ppu } = createPpuFixture();
    ppu.timing = pal;
    ppu.reset();
    ppu.stepDots(341 * 312);
    assert.equal(ppu.frame, 1);
    assert.equal(ppu.scanline, 0);
    assert.equal(ppu.dot, 0);
    ppu.stepDots(341 * 312);
    assert.equal(ppu.frame, 2);
  }

  const { rom } = assembleNesRom('reset:\n  SEI\nloop:\n  JMP loop', { region: 'pal' });
  const sys = new Nes(new NesCartridge(parseInes(rom)), { rewind: false, headless: true });
  assert.equal(sys.region, 'pal');
  assert.equal(sys.timing, pal);
  assert.equal(sys.ppu.timing, pal);
  assert.equal(sys.apu.timing, pal);
  assert.equal(sys.apu.clock.frequency, 1662607, 'PAL CPU clock');
  assert.ok(Math.abs(sys.fps - 50.007) < 0.001);
  assert.equal(sys.apu.frameTimer.period, 33254, 'PAL APU frame counter period');

  let samples = 0;
  const push = sys.apu.pushSample.bind(sys.apu);
  sys.apu.pushSample = () => {
    samples += 1;
    push();
  };
  const frames = 100;
  const cpuStart = sys.cpu.cycles;
  for (let i = 0; i < frames; i++) sys.runFrame();
  const elapsedCycles = sys.cpu.cycles - cpuStart;
  const expectedCycles = frames * frameCpuCycles;
  assert.equal(sys.ppu.frame, frames);
  assert.ok(
    Math.abs(elapsedCycles - expectedCycles) <= 8,
    `100 PAL frames took ${elapsedCycles} cycles, expected ~${expectedCycles}`,
  );
  assert.equal(sys.apu.clock.cycles, sys.cpu.absoluteCycles, 'CPU and APU stay on the same PAL cycle timeline');
  const expectedSamples = (frames / pal.fps) * 44100;
  assert.ok(
    Math.abs(samples - expectedSamples) <= 2,
    `PAL sample generation ${samples}, expected ~${expectedSamples.toFixed(1)}`,
  );

  // Two consecutive runFrame calls each last ~33247.5 CPU cycles.
  for (let i = 0; i < 2; i++) {
    const before = sys.cpu.cycles;
    sys.runFrame();
    const delta = sys.cpu.cycles - before;
    assert.ok(delta > 33240 && delta < 33256, `PAL frame length ${delta}`);
  }
});

test('Round 22 rewind fixed frame length and memory sharing', () => {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-demo.nes')));
  const cart = () => new NesCartridge(parseInes(bytes));
  const make = (options) => new Nes(cart(), options);

  const fixed = make({ headless: true, rewind: { frames: 5, capacity: 9, seconds: 2 } });
  assert.equal(fixed.getRewindInfo().capacity, 5, 'frames has precedence over capacity/seconds');
  assert.equal(fixed.getRewindInfo().fixedFrames, 5);
  for (let i = 0; i < 8; i++) fixed.runFrame();
  assert.equal(fixed.getRewindInfo().frames, 5);
  assert.equal(fixed.rewindFrames(100), 4, 'fixed frame buffer provides frames-1 rewind steps');
  assert.equal(fixed.canRewind, false);

  // Top-level option, enableRewind({frames}) and clamping to at least one frame.
  const top = make({ headless: true, rewindFrames: 3 });
  assert.equal(top.getRewindInfo().capacity, 3);
  assert.equal(top.getRewindInfo().fixedFrames, 3);
  top.enableRewind({ frames: 2 });
  assert.equal(top.getRewindInfo().capacity, 2);
  assert.equal(top.getRewindInfo().fixedFrames, 2);
  top.enableRewind({ frames: 0 });
  assert.equal(top.getRewindInfo().capacity, 1);
  assert.equal(top.getRewindInfo().fixedFrames, 1);
  top.enableRewind({ seconds: 1 });
  assert.equal(top.getRewindInfo().fixedFrames, null);
  assert.equal(top.getRewindInfo().capacity, Math.floor(top.fps * 1));

  // Fixed frames are independent of fps/region: NTSC and PAL both get 5 entries,
  // while seconds-based lengths differ (60 vs 50).
  const ntsc = make({ headless: true, rewind: { frames: 5 } });
  const { rom: palRom } = assembleNesRom('reset:\n  SEI\nloop:\n  JMP loop', { region: 'pal' });
  const pal = new Nes(new NesCartridge(parseInes(palRom)), { headless: true, rewind: { frames: 5 } });
  assert.equal(ntsc.getRewindInfo().capacity, 5);
  assert.equal(pal.getRewindInfo().capacity, 5);
  pal.enableRewind({ seconds: 1 });
  ntsc.enableRewind({ seconds: 1 });
  assert.equal(Math.floor(pal.fps), 50);
  assert.equal(pal.getRewindInfo().capacity, 50);
  assert.equal(ntsc.getRewindInfo().capacity, 60);
  assert.equal(pal.getRewindInfo().fixedFrames, null);

  // Fixed frame count still restores exact state and future.
  const sys = make({ headless: true, rewind: { frames: 4 } });
  for (let i = 0; i < 2; i++) sys.runFrame();
  const frame2 = sys.serializeState();
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.rewindFrames(2), 2);
  assert.deepEqual(sys.serializeState(), frame2, 'fixed-frame rewind restores identical state');
  sys.runFrame();
  sys.runFrame();
  assert.equal(sys.rewindFrames(2), 2, 'history capture continues after rewind');
  assert.deepEqual(sys.serializeState(), frame2);
});
