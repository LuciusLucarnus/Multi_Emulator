import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Apu,
  APU_FRAME_COUNTER_IRQ_INHIBIT_BIT,
  APU_FRAME_COUNTER_MODE5_BIT,
  APU_FRAME_COUNTER_RESET_DELAY_EVEN_CYCLES,
  APU_FRAME_COUNTER_RESET_DELAY_ODD_CYCLES,
  APU_FRAME_IRQ_POST_OFFSET_CYCLES,
  APU_FRAME_IRQ_PRE_OFFSET_CYCLES,
  APU_LENGTH_HALT_BIT,
  APU_STATUS_DMC_ACTIVE_BIT,
  APU_STATUS_DMC_IRQ_BIT,
  APU_STATUS_FRAME_IRQ_BIT,
  APU_STATUS_NOISE_BIT,
  APU_STATUS_PULSE1_BIT,
  APU_STATUS_PULSE2_BIT,
  APU_STATUS_TRIANGLE_BIT,
  APU_TRIANGLE_LENGTH_CONTROL_BIT,
  DMC_DMA_HALT_GET_CYCLES,
  DMC_DMA_HALT_PUT_CYCLES,
  DMC_DMA_LOAD_DELAY_ON_GET_CYCLES,
  DMC_DMA_LOAD_DELAY_ON_PUT_CYCLES,
  NES_PALETTE_RGB,
  Nes,
  NesCartridge,
  SWEEP_MAX_TARGET,
  SWEEP_MIN_PERIOD,
  SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS,
  SweepUnit,
  parseInes,
} from '../../systems/nes/index.js';
import {
  createPpuFixture,
  paletteRgb,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';
import {
  BENCH_RUNS_PER_ROM,
  DEFAULT_REGRESSION_THRESHOLD_PERCENT,
  DEFAULT_BENCH_REFERENCE,
  formatBenchReport,
  loadBenchReference,
  runBenchmark,
} from '../../scripts/bench.js';
import {
  ROUND53_ROM_FILES,
  buildRound53Sprite0Rom,
  buildRound53Sprite8x16Rom,
  writeRound53Roms,
} from '../../scripts/round53-roms.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;
const GREEN = 0x2a;

function stepCycles(apu, cycles) {
  for (let i = 0; i < cycles; i++) apu.step(1);
}

function loadRomBytes(bytes, options = {}) {
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, options), cartridge };
}

function runFrames(sys, count) {
  for (let i = 0; i < count; i++) sys.runFrame();
}

/* ------------------------------------------------------------------ */
/* APU-Timing (Runde 53)                                               */
/* ------------------------------------------------------------------ */

test('Round 53 APU: named timing constants and 4/5-step frame counter source behaviour', () => {
  assert.equal(APU_FRAME_COUNTER_MODE5_BIT, 0x80);
  assert.equal(APU_FRAME_COUNTER_IRQ_INHIBIT_BIT, 0x40);
  assert.equal(APU_FRAME_COUNTER_RESET_DELAY_EVEN_CYCLES, 3);
  assert.equal(APU_FRAME_COUNTER_RESET_DELAY_ODD_CYCLES, 4);
  assert.equal(APU_FRAME_IRQ_PRE_OFFSET_CYCLES, -1);
  assert.equal(APU_FRAME_IRQ_POST_OFFSET_CYCLES, 1);
  assert.equal(APU_LENGTH_HALT_BIT, 0x20);
  assert.equal(APU_TRIANGLE_LENGTH_CONTROL_BIT, 0x80);
  assert.equal(APU_STATUS_PULSE1_BIT, 0x01);
  assert.equal(APU_STATUS_PULSE2_BIT, 0x02);
  assert.equal(APU_STATUS_TRIANGLE_BIT, 0x04);
  assert.equal(APU_STATUS_NOISE_BIT, 0x08);
  assert.equal(APU_STATUS_DMC_ACTIVE_BIT, 0x10);
  assert.equal(APU_STATUS_FRAME_IRQ_BIT, 0x40);
  assert.equal(APU_STATUS_DMC_IRQ_BIT, 0x80);
  assert.equal(DMC_DMA_HALT_GET_CYCLES, 3);
  assert.equal(DMC_DMA_HALT_PUT_CYCLES, 4);
  assert.equal(DMC_DMA_LOAD_DELAY_ON_GET_CYCLES, 4);
  assert.equal(DMC_DMA_LOAD_DELAY_ON_PUT_CYCLES, 3);

  // Mode bit: 4-step raises the frame IRQ at 29829 with the readable window
  // starting one cycle earlier; 5-step has no frame IRQ at all.
  const four = new Apu();
  stepCycles(four, 29827);
  assert.equal(four.frameIrq, false);
  stepCycles(four, 1);
  assert.equal(four.frameIrq, true, 'pre cycle 29828 sets the readable flag');
  assert.equal(four.readStatus() & APU_STATUS_FRAME_IRQ_BIT, APU_STATUS_FRAME_IRQ_BIT);
  assert.equal(four.frameIrq, false, '$4015 read clears only the frame IRQ flag');

  const five = new Apu();
  five.writeReg(0x4017, APU_FRAME_COUNTER_MODE5_BIT);
  five.readStatus();
  stepCycles(five, 40000);
  assert.equal(five.frameIrq, false, '5-step mode never raises a frame IRQ');
  assert.equal(five.irqLine, false);

  // Reset delay: even write cycle -> 3 CPU cycles, odd -> 4 CPU cycles.
  const even = new Apu();
  even.writeReg(0x4017, 0x40);
  assert.equal(even.framePendingFireAt, 3);
  const odd = new Apu();
  odd.step(1);
  odd.writeReg(0x4017, 0x40);
  assert.equal(odd.framePendingFireAt, 5, 'write at cycle 1 fires at cycle 5 (delay 4)');

  // Inhibit clears a latched frame IRQ immediately and the post cycle keeps it low.
  const inhibited = new Apu();
  stepCycles(inhibited, 29828);
  assert.equal(inhibited.frameIrq, true);
  inhibited.writeReg(0x4017, APU_FRAME_COUNTER_IRQ_INHIBIT_BIT);
  assert.equal(inhibited.frameIrq, false);
  stepCycles(inhibited, 3);
  assert.equal(inhibited.frameIrq, false, 'inhibit suppresses the full 4-step window');
});

test('Round 53 APU: length-counter halt bits and $4015 read side effects', () => {
  const apu = new Apu();
  apu.readMemory = () => 0xff;
  apu.writeReg(0x4015, 0x1f);
  // Load the shortest length ($18 -> 2) on all four channels, then halt them.
  apu.writeReg(0x4003, 0x18);
  apu.writeReg(0x4007, 0x18);
  apu.writeReg(0x400b, 0x18);
  apu.writeReg(0x400f, 0x18);
  assert.equal(apu.pulse1.length.value, 2);
  assert.equal(apu.pulse2.length.value, 2);
  assert.equal(apu.triangle.length.value, 2);
  assert.equal(apu.noise.length.value, 2);
  apu.readStatus();
  stepCycles(apu, 14913);
  assert.equal(apu.pulse1.length.value, 1, 'half frame decrements an unhalted length');
  assert.equal(apu.pulse2.length.value, 1);
  assert.equal(apu.triangle.length.value, 1);
  assert.equal(apu.noise.length.value, 1);

  // Bit 5 halts pulse 1/2/noise; triangle control bit 7 halts its length too.
  apu.writeReg(0x4000, APU_LENGTH_HALT_BIT | 0x1f);
  apu.writeReg(0x4004, APU_LENGTH_HALT_BIT | 0x1f);
  apu.writeReg(0x4008, APU_TRIANGLE_LENGTH_CONTROL_BIT);
  apu.writeReg(0x400c, APU_LENGTH_HALT_BIT | 0x1f);
  stepCycles(apu, 29830);
  assert.equal(apu.pulse1.length.value, 1, 'halt freezes pulse 1 length');
  assert.equal(apu.pulse2.length.value, 1, 'halt freezes pulse 2 length');
  assert.equal(apu.triangle.length.value, 1, 'triangle control freezes length');
  assert.equal(apu.noise.length.value, 1, 'halt freezes noise length');

  // $4015 status bits: length counters and DMC active; reading clears only
  // the frame IRQ flag, while a $4015 write clears the DMC IRQ flag.
  const statusApu = new Apu();
  statusApu.readMemory = () => 0x00;
  statusApu.writeReg(0x4015, 0x1f);
  statusApu.writeReg(0x4003, 0x18);
  statusApu.writeReg(0x4007, 0x18);
  statusApu.writeReg(0x400f, 0x18);
  statusApu.writeReg(0x4013, 0x00); // one DMC byte
  statusApu.writeReg(0x4015, 0x1f); // keep all length counters enabled plus DMC
  const status = statusApu.readStatus();
  assert.equal(status & APU_STATUS_PULSE1_BIT, APU_STATUS_PULSE1_BIT);
  assert.equal(status & APU_STATUS_PULSE2_BIT, APU_STATUS_PULSE2_BIT);
  assert.equal(status & APU_STATUS_TRIANGLE_BIT, 0);
  assert.equal(status & APU_STATUS_NOISE_BIT, APU_STATUS_NOISE_BIT);
  assert.equal(status & APU_STATUS_DMC_ACTIVE_BIT, APU_STATUS_DMC_ACTIVE_BIT);
  statusApu.dmc.irqFlag = true;
  statusApu.frameIrq = true;
  const read = statusApu.readStatus();
  assert.equal(read & APU_STATUS_DMC_IRQ_BIT, APU_STATUS_DMC_IRQ_BIT);
  assert.equal(read & APU_STATUS_FRAME_IRQ_BIT, APU_STATUS_FRAME_IRQ_BIT);
  assert.equal(statusApu.dmc.irqFlag, true, '$4015 read keeps the DMC IRQ flag');
  assert.equal(statusApu.frameIrq, false, '$4015 read clears the frame IRQ flag');
  statusApu.writeReg(0x4015, 0x1f);
  assert.equal(statusApu.dmc.irqFlag, false, '$4015 write clears the DMC IRQ flag');
});

test('Round 53 APU: DMC DMA halt cycles are 3 on get and 4 on put anchors', () => {
  const getApu = new Apu();
  getApu.readMemory = () => 0xaa;
  getApu.writeReg(0x4010, 0x0f);
  getApu.writeReg(0x4012, 0x00);
  getApu.writeReg(0x4013, 0x00);
  // Write at cycle 0 (get/even anchor): load delay 4, halt on cycle 4 (even = get).
  getApu.writeReg(0x4015, 0x10);
  assert.equal(getApu.dmc.dmaReadyAt, DMC_DMA_LOAD_DELAY_ON_GET_CYCLES);
  getApu.step(4);
  assert.equal(getApu.dmc.dmaActive, true);
  assert.equal(getApu.dmc.lastDmaCycles, DMC_DMA_HALT_GET_CYCLES);
  assert.equal(getApu.dmc.dmaFetchAt, 4 + DMC_DMA_HALT_GET_CYCLES - 1);
  getApu.step(DMC_DMA_HALT_GET_CYCLES - 1);
  assert.equal(getApu.dmc.bufferValid, true);

  // Write at cycle 1 (put/odd anchor): the load delay is 3 CPU cycles, so a
  // write at cycle 1 schedules its halt attempt at cycle 4.
  const putApu = new Apu();
  putApu.readMemory = () => 0x55;
  putApu.setBusPhaseSource((cycle) => ((cycle & 1) === 0 ? 'write' : 'read'));
  putApu.writeReg(0x4010, 0x0f);
  putApu.writeReg(0x4012, 0x00);
  putApu.writeReg(0x4013, 0x00);
  putApu.step(1);
  putApu.writeReg(0x4015, 0x10);
  assert.equal(putApu.currentCpuCycle(), 1);
  assert.equal(putApu.dmc.dmaReadyAt, 1 + DMC_DMA_LOAD_DELAY_ON_PUT_CYCLES);
  // Force a halt attempt on cycle 0 (reported as a write/put cycle): the halt
  // retries on the next read cycle (1) and pays the 4-cycle alignment path.
  const putCycles = putApu.dmc.startDma(0);
  assert.equal(putCycles, DMC_DMA_HALT_PUT_CYCLES);
  assert.equal(putApu.dmc.lastDmaCycles, DMC_DMA_HALT_PUT_CYCLES);
  assert.equal(putApu.dmc.dmaHaltAt, 1);
});

/* ------------------------------------------------------------------ */
/* Sweep und Negate                                                    */
/* ------------------------------------------------------------------ */

test('Round 53 sweep: pulse 1 one\'s complement, pulse 2 two\'s complement and overflow muting', () => {
  assert.equal(SWEEP_MIN_PERIOD, 8);
  assert.equal(SWEEP_MAX_TARGET, 0x7ff);
  assert.equal(SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS, 1);

  const pulse1 = new SweepUnit(true);
  const pulse2 = new SweepUnit(false);
  pulse1.write(0x89); // enabled, period 0, negate, shift 1
  pulse2.write(0x89);
  // Pulse 1 subtracts change + 1; pulse 2 subtracts change only.
  assert.equal(pulse1.target(0x0400), 0x0400 - 0x0200 - 1);
  assert.equal(pulse2.target(0x0400), 0x0400 - 0x0200);
  assert.equal(pulse1.target(0x0010), 0x0010 - 0x0008 - 1);
  assert.equal(pulse2.target(0x0010), 0x0010 - 0x0008);
  assert.equal(pulse1.target(0x0001), 0, 'pulse 1 negate clamps at zero');
  assert.equal(pulse2.target(0x0000), 0, 'pulse 2 never goes negative');
  assert.equal(pulse1.isMuting(0x0400), false, 'negate never overflows upward');
  assert.equal(pulse2.isMuting(0x0400), false);

  // Overflow target boundary: $555 >> 1 = $2AA, add target = $7FF (ok);
  // $556 >> 1 = $2AB, add target = $801 > $7FF (mutes).
  const add = new SweepUnit(true);
  add.write(0x81); // enabled, period 0, add, shift 1
  assert.equal(add.target(0x0555), 0x07ff);
  assert.equal(add.isMuting(0x0555), false, 'target exactly $7FF is not muted');
  assert.equal(add.target(0x0556), 0x0801);
  assert.equal(add.isMuting(0x0556), true, 'target above $7FF mutes');
  assert.equal(add.isMuting(0x0007), true, 'period below 8 always mutes');
  assert.equal(add.isMuting(0x0008), false, 'period 8 with in-range target is audible');

  // Disabled sweep still mutes on an overflowing add target; switching to
  // negate removes that upward overflow mute.
  const disabledAdd = new SweepUnit(true);
  disabledAdd.write(0x01); // sweep disabled, add, shift 1
  assert.equal(disabledAdd.isMuting(0x0600), true);
  disabledAdd.write(0x09); // negate
  assert.equal(disabledAdd.isMuting(0x0600), false);
  // Shift 0 still doubles the target: $400 + $400 = $800 mutes.
  const shift0 = new SweepUnit(false);
  shift0.write(0x80); // enabled, shift 0, add
  assert.equal(shift0.target(0x03ff), 0x07fe);
  assert.equal(shift0.isMuting(0x03ff), false);
  assert.equal(shift0.target(0x0400), 0x0800);
  assert.equal(shift0.isMuting(0x0400), true);

  // Integration: muted overflow output is silent, negate unmutes, and pulse 1
  // and pulse 2 update to different periods on the same half-frame clock.
  const apu = new Apu();
  apu.writeReg(0x4017, 0x40);
  apu.writeReg(0x4015, 0x03);
  apu.writeReg(0x4000, 0xbf); // pulse 1: halt, constant 15, duty 2
  apu.writeReg(0x4004, 0xbf); // pulse 2
  apu.writeReg(0x4002, 0x00);
  apu.writeReg(0x4003, 0x06); // pulse 1 period $600 -> add target $900
  apu.writeReg(0x4006, 0x00);
  apu.writeReg(0x4007, 0x06); // pulse 2 period $600
  apu.writeReg(0x4001, 0x81); // add shift 1 -> overflow -> muted
  apu.writeReg(0x4005, 0x81);
  assert.equal(apu.pulse1.muted, true, 'pulse 1 muted on add overflow');
  assert.equal(apu.pulse2.muted, true, 'pulse 2 muted on add overflow');
  assert.equal(apu.pulse1.output, 0);
  assert.equal(apu.pulse2.output, 0);

  apu.writeReg(0x4001, 0x89); // negate -> pulse 1 target $600-$300-1 = $2FF
  apu.writeReg(0x4005, 0x89); // negate -> pulse 2 target $600-$300 = $300
  assert.equal(apu.pulse1.muted, false);
  assert.equal(apu.pulse2.muted, false);
  apu.pulse1.sweep.divider = 0;
  apu.pulse2.sweep.divider = 0;
  apu.pulse1.sweep.reload = false;
  apu.pulse2.sweep.reload = false;
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.period, 0x02ff, 'pulse 1 sweep applies the one\'s complement target');
  assert.equal(apu.pulse2.period, 0x0300, 'pulse 2 sweep applies the two\'s complement target');
  assert.equal(apu.pulse1.period, apu.pulse2.period - 1, 'pulse-1 sweep special case pins one period lower');

  // Muted overflow channel forces its mixer contribution to zero even with duty high.
  apu.writeReg(0x4001, 0x81);
  apu.writeReg(0x4002, 0x00);
  apu.writeReg(0x4003, 0x06);
  assert.equal(apu.pulse1.muted, true);
  assert.equal(apu.pulse1.output, 0);
});

/* ------------------------------------------------------------------ */
/* PPU-Randfälle                                                       */
/* ------------------------------------------------------------------ */

function makeSolidBgSpriteScene({ spriteTile = 3, spriteX = 20, spriteAttr = 0 } = {}) {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0x00)); // opaque BG colour 1
  writeChrTile(chr, 2, new Array(8).fill(0x00), new Array(8).fill(0x00)); // transparent sprite tile
  writeChrTile(chr, 3, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque sprite colour 3
  writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
  writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.oam.fill(0xff);
  ppu.oam.set([9, spriteTile, spriteAttr, spriteX], 0);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x1e); // background + sprites, left columns visible
  ppu.stepDots(341 * 262);
  ppu.stepDots(10 * 341); // line 10: sprite 0 (Y=9) is active
  return ppu;
}

test('Round 53 PPU sprite-0 hit: transparent pixel, x=255 and latch until pre-render', () => {
  // Transparent sprite 0 over opaque background never sets the hit flag.
  let ppu = makeSolidBgSpriteScene({ spriteTile: 2, spriteX: 20 });
  ppu.stepDots(341);
  assert.equal(ppu.status & 0x40, 0, 'transparent sprite 0 pixel does not hit');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, WHITE), 'background shows through');

  // Opaque sprite 0 hits over opaque background; the flag stays set through
  // the rest of the visible frame and VBlank until pre-render dot 1.
  ppu = makeSolidBgSpriteScene({ spriteTile: 3, spriteX: 20 });
  assert.equal(ppu.status & 0x40, 0);
  ppu.stepDots(21);
  assert.equal(ppu.status & 0x40, 0, 'no hit before x=20');
  ppu.stepDots(1);
  assert.equal(ppu.status & 0x40, 0x40, 'opaque sprite 0 hits at x=20');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, BLUE));

  const preRenderDot1 = 261 * 341 + 1;
  const remaining = preRenderDot1 - (ppu.scanline * 341 + ppu.dot);
  ppu.stepDots(remaining);
  assert.equal(ppu.scanline, 261);
  assert.equal(ppu.dot, 1);
  assert.equal(ppu.status & 0x40, 0x40, 'hit remains latched through end of frame and VBlank');
  ppu.stepDots(1); // process pre-render dot 1
  assert.equal(ppu.status & 0x40, 0, 'pre-render dot 1 clears the hit flag');

  // x=255: opaque sprite pixel is drawn but chip clipping never allows a hit.
  ppu = makeSolidBgSpriteScene({ spriteTile: 3, spriteX: 255 });
  ppu.stepDots(257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 255, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'sprite at x=255 is drawn');
  assert.equal(ppu.status & 0x40, 0, 'x=255 never sets sprite 0 hit');
  ppu.stepDots(341);
  assert.equal(ppu.status & 0x40, 0);

  // Reading $2002 reports the hit but does not clear it (NESdev: only
  // pre-render dot 1 clears sprite 0 hit), so it stays latched to frame end.
  ppu = makeSolidBgSpriteScene({ spriteTile: 3, spriteX: 20 });
  ppu.stepDots(22);
  assert.equal(ppu.status & 0x40, 0x40);
  const status = ppu.readReg(2);
  assert.equal(status & 0x40, 0x40, 'status read reports the hit');
  assert.equal(ppu.status & 0x40, 0x40, 'status read does not clear the hit');
  ppu.stepDots(261 * 341 + 1 - (ppu.scanline * 341 + ppu.dot));
  assert.equal(ppu.status & 0x40, 0x40, 'still latched until pre-render dot 1');
  ppu.stepDots(1);
  assert.equal(ppu.status & 0x40, 0, 'pre-render dot 1 clears the hit');
});

test('Round 53 PPU palette mirror: sprite palette 0 reads $3F00 and backdrop uses the same byte', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 2, new Array(8).fill(0x00), new Array(8).fill(0x00)); // transparent sprite tile
  ppu.paletteWrite(0x3f10, 0x16); // write through sprite palette entry 0
  assert.equal(ppu.paletteRead(0x3f00), 0x16, '$3F10 write mirrors to $3F00');
  assert.equal(ppu.paletteRead(0x3f10), 0x16, '$3F10 reads itself');
  ppu.paletteWrite(0x3f00, 0x2a); // write backdrop
  assert.equal(ppu.paletteRead(0x3f10), 0x2a, '$3F10 read mirrors $3F00');

  // CPU palette read through $2007 at $3F10 returns the mirrored $3F00 byte.
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x10);
  assert.equal(ppu.readReg(7) & 0x3f, 0x2a, '$2007 read of $3F10 returns $3F00');
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x00);
  assert.equal(ppu.readReg(7) & 0x3f, 0x2a, '$2007 read of $3F00 returns the same byte');

  // Rendering with a transparent sprite pixel uses the mirrored backdrop.
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  ppu.oam.fill(0xff);
  ppu.oam.set([9, 2, 0, 20], 0); // transparent sprite 0
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x14); // sprites only, background off
  ppu.stepDots(341 * 262);
  ppu.stepDots(10 * 341 + 30);
  assert.deepEqual(
    pixelAt(ppu.framebuffer, 20, 10),
    paletteRgb(NES_PALETTE_RGB, GREEN),
    'sprite palette entry 0 shows the $3F00/$3F10 backdrop',
  );
});

test('Round 53 PPU ROMs in build/roms: sprite-0 rules, 8x16 vertical flip and palette mirror', () => {
  assert.deepEqual(ROUND53_ROM_FILES, ['polycore-r53-sprite0.nes', 'polycore-r53-8x16.nes']);
  assert.equal(BUILD_ROM_DIR.startsWith(join(ROOT, 'build')), true);
  const written = writeRound53Roms();
  assert.equal(written.length, 2);
  for (const file of ROUND53_ROM_FILES) {
    assert.equal(existsSync(join(BUILD_ROM_DIR, file)), true, `${file} is generated only in build/roms`);
    assert.equal(existsSync(join(ROM_DIR, file)), false, `${file} is not added to the 116-ROM tests/roms catalog`);
  }

  const sprite0Bytes = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, 'polycore-r53-sprite0.nes')));
  assert.equal(Buffer.compare(Buffer.from(sprite0Bytes), Buffer.from(buildRound53Sprite0Rom())), 0);
  const sprite0 = loadRomBytes(sprite0Bytes).sys;
  runFrames(sprite0, 7);
  assert.equal(sprite0.ram[0x030f], 0xa5, 'sprite-0 ROM pass marker');
  assert.equal(sprite0.ram[0x0300] & 0x40, 0, 'frame 0 transparent sprite does not hit');
  assert.equal(sprite0.ram[0x0301] & 0x40, 0x40, 'frame 1 opaque sprite hits and latches into VBlank');
  assert.equal(sprite0.ram[0x0302] & 0x40, 0, 'frame 2 sprite at X=255 does not hit');

  const sprite8x16Bytes = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, 'polycore-r53-8x16.nes')));
  assert.equal(Buffer.compare(Buffer.from(sprite8x16Bytes), Buffer.from(buildRound53Sprite8x16Rom())), 0);
  const scene = loadRomBytes(sprite8x16Bytes).sys;
  runFrames(scene, 5);
  assert.equal(scene.ram[0x0300], 0x2a, '$3F10 write is read back through $3F00');
  assert.equal(scene.ram[0x0301], 0x2a, '$3F10 read returns the mirrored $3F00 byte');
  assert.deepEqual(
    pixelAt(scene.ppu.framebuffer, 0, 41),
    paletteRgb(NES_PALETTE_RGB, GREEN),
    'backdrop uses the $3F00/$3F10 mirrored colour',
  );
  assert.deepEqual(
    pixelAt(scene.ppu.framebuffer, 40, 41),
    paletteRgb(NES_PALETTE_RGB, BLUE),
    'top row of flipped 8x16 pair is tile $11 row 7 (colour 2)',
  );
  assert.deepEqual(
    pixelAt(scene.ppu.framebuffer, 40, 56),
    paletteRgb(NES_PALETTE_RGB, RED),
    'bottom row of flipped 8x16 pair is tile $10 row 0 (colour 1)',
  );
});

/* ------------------------------------------------------------------ */
/* Benchmark: zwei Läufe, besseren werten, 5 % Toleranz                */
/* ------------------------------------------------------------------ */

test('Round 53 bench: two runs per ROM, best run kept, reference checked at 5 %', () => {
  assert.equal(BENCH_RUNS_PER_ROM, 2);
  assert.equal(DEFAULT_REGRESSION_THRESHOLD_PERCENT, 5);
  const reference = loadBenchReference(DEFAULT_BENCH_REFERENCE);
  assert.equal(reference.thresholdPercent, 5);
  assert.match(reference.source, /Runde 53/);
  assert.equal(Object.keys(reference.roms).length, 89, 'the 89 referenced NES ROMs stay referenced');

  const dir = mkdtempSync(join(tmpdir(), 'polycore-bench53-'));
  try {
    copyFileSync(join(ROM_DIR, 'polycore-mapper87.nes'), join(dir, 'a-m87.nes'));
    const report = runBenchmark({ frames: 1, roms: dir });
    assert.equal(report.runsPerRom, 2);
    assert.equal(report.totalFrames, 1, 'totalFrames counts the kept run per ROM');
    assert.equal(report.totalRuns, 2, 'both runs were executed');
    assert.equal(report.roms.length, 1);
    const rom = report.roms[0];
    assert.equal(rom.runCount, 2);
    assert.equal(rom.runs.length, 2);
    assert.equal(rom.bestRun >= 1 && rom.bestRun <= 2, true);
    const bestFps = Math.max(...rom.runs.map((entry) => entry.fps));
    assert.ok(Math.abs(rom.fps - bestFps) < 1e-9, 'reported FPS is the better of the two runs');
    assert.equal(rom.ms, Math.min(...rom.runs.map((entry) => entry.ms)));
    const text = formatBenchReport(report);
    assert.match(text, /Best of 2 runs per ROM/);

    // A 5 % threshold rejects a ROM only when its best run is more than 5 % slower.
    const comparison = {
      referenceSource: 'synthetic',
      thresholdPercent: 5,
      passed: 0,
      checked: 1,
      failed: 1,
      unreferenced: [],
      regressions: [{ file: 'a-m87.nes', fps: 94.9, allowedFps: 95, referenceFps: 100, percentSlower: 5.1 }],
    };
    const failedText = formatBenchReport({ ...report, regression: comparison });
    assert.match(failedText, /REGRESSION: ROM\(s\) slower than the allowed reference threshold/);
    assert.match(failedText, /a-m87\.nes: 94\.9 FPS < 95\.0 FPS allowed \(reference 100\.0 FPS, 5\.1% slower\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
