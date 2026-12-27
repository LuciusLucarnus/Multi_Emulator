import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  FRAME_SEQUENCER_4_STEP,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  NES_PALETTE_RGB,
  NesCartridge,
  Ppu,
  SWEEP_MAX_TARGET,
  SWEEP_MIN_PERIOD,
  SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS,
  SweepUnit,
  createMapper,
  mapperSupportInfo,
  mapperSupportTable,
  parseInes,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  createPpuFixture,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';
import {
  buildRound54MapperRom,
  implementedMapperIds,
  round54MapperRomFile,
  writeRound54MapperRoms,
} from '../../scripts/round54-mapper-roms.js';

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;
const GREEN = 0x2a;

function stepCycles(apu, cycles) {
  for (let i = 0; i < cycles; i++) apu.step(1);
}

function paletteRgba(index) {
  return [
    NES_PALETTE_RGB[index * 3],
    NES_PALETTE_RGB[index * 3 + 1],
    NES_PALETTE_RGB[index * 3 + 2],
    255,
  ];
}

/* ------------------------------------------------------------------ */
/* PPU sprite-0 hit line/dot fields                                    */
/* ------------------------------------------------------------------ */

function makeSpriteScene({ sprites, mask = 0x1e, headless = false } = {}) {
  const chr = new Uint8Array(0x2000);
  const mapper = {
    ppuRead: (address) => chr[address & 0x1fff],
    ppuWrite: (address, value) => { chr[address & 0x1fff] = value & 0xff; },
  };
  const ppu = new Ppu({ mapper, mirroring: 'vertical', headless });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0x00)); // opaque BG colour 1
  writeChrTile(chr, 2, new Array(8).fill(0x00), new Array(8).fill(0x00)); // transparent sprite
  writeChrTile(chr, 3, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque sprite colour 3
  writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
  writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.oam.fill(0xff);
  for (const [index, tile, attr, x] of sprites) {
    ppu.oam.set([9, tile, attr, x], index * 4);
  }
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, mask);
  // Advance to scanline 10, dot 0 (sprite Y=9 becomes active on line 10).
  ppu.stepDots(341 * 262);
  ppu.stepDots(10 * 341);
  assert.equal(ppu.scanline, 10);
  assert.equal(ppu.dot, 0);
  return ppu;
}

test('Round 54 PPU: sprite0HitLine/sprite0HitDot record the first hit and clear at pre-render', () => {
  const ppu = makeSpriteScene({ sprites: [[0, 3, 0, 20]] });
  assert.equal(ppu.sprite0HitLine, null);
  assert.equal(ppu.sprite0HitDot, null);
  ppu.stepDots(21);
  assert.equal(ppu.status & 0x40, 0);
  ppu.stepDots(1); // processes dot 21 -> pixel x=20
  assert.equal(ppu.status & 0x40, 0x40);
  assert.equal(ppu.sprite0HitLine, 10);
  assert.equal(ppu.sprite0HitDot, 20);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgba(BLUE));
  // A second hit later on the same line does not move the first-hit fields.
  ppu.stepDots(20);
  assert.equal(ppu.sprite0HitLine, 10);
  assert.equal(ppu.sprite0HitDot, 20);

  // Save state carries both fields; legacy states default to null.
  const saved = ppu.saveState();
  assert.equal(saved.sprite0HitLine, 10);
  assert.equal(saved.sprite0HitDot, 20);
  const { ppu: restored } = createPpuFixture();
  restored.loadState(saved);
  assert.equal(restored.sprite0HitLine, 10);
  assert.equal(restored.sprite0HitDot, 20);
  const legacy = { ...saved };
  delete legacy.sprite0HitLine;
  delete legacy.sprite0HitDot;
  restored.loadState(legacy);
  assert.equal(restored.sprite0HitLine, null);
  assert.equal(restored.sprite0HitDot, null);

  // Pre-render dot 1 clears the hit flag and both fields together.
  const preRenderDot1 = 261 * 341 + 1;
  ppu.stepDots(preRenderDot1 - (ppu.scanline * 341 + ppu.dot));
  assert.equal(ppu.status & 0x40, 0x40);
  assert.equal(ppu.sprite0HitLine, 10);
  ppu.stepDots(1);
  assert.equal(ppu.status & 0x40, 0);
  assert.equal(ppu.sprite0HitLine, null);
  assert.equal(ppu.sprite0HitDot, null);

  ppu.reset();
  assert.equal(ppu.sprite0HitLine, null);
  assert.equal(ppu.sprite0HitDot, null);
});

test('Round 54 PPU: sprite-0 left-8-pixel mask, sprite X<8 and sprite-0/sprite-1 overlap', () => {
  // Both left masks must be set for a hit in x=0..7; each single mask blocks it.
  for (const mask of [0x18, 0x1a, 0x1c]) {
    const ppu = makeSpriteScene({ sprites: [[0, 3, 0, 0]], mask });
    ppu.stepDots(30);
    assert.equal(ppu.status & 0x40, 0, `mask $${mask.toString(16)} blocks left-column hit`);
    assert.equal(ppu.sprite0HitLine, null);
    // Left-column pixel follows the individual layer masks: both off ->
    // backdrop, only sprite masked -> background, only background masked ->
    // sprite over backdrop (still no hit because background pixel is 0).
    const expected = mask === 0x18 ? BLACK : mask === 0x1a ? WHITE : BLUE;
    assert.deepEqual(pixelAt(ppu.framebuffer, 2, 10), paletteRgba(expected));
  }
  const bothLeft = makeSpriteScene({ sprites: [[0, 3, 0, 0]], mask: 0x1e });
  bothLeft.stepDots(2); // dots 0 and 1; dot 1 renders pixel x=0
  assert.equal(bothLeft.status & 0x40, 0x40);
  assert.equal(bothLeft.sprite0HitLine, 10);
  assert.equal(bothLeft.sprite0HitDot, 0);

  // A sprite starting at X=4 is clipped in x=4..7 but hits at x=8 when the
  // left-column masks are off.
  const crossing = makeSpriteScene({ sprites: [[0, 3, 0, 4]], mask: 0x18 });
  crossing.stepDots(9); // through dot 8 -> pixel x=7: still masked
  assert.equal(crossing.status & 0x40, 0);
  crossing.stepDots(1); // dot 9 -> pixel x=8
  assert.equal(crossing.status & 0x40, 0x40);
  assert.equal(crossing.sprite0HitLine, 10);
  assert.equal(crossing.sprite0HitDot, 8);

  // Sprite 0 and sprite 1 on the same line: only sprite 0 can trigger the hit.
  const transparent0 = makeSpriteScene({ sprites: [[0, 2, 0, 20], [1, 3, 0, 20]] });
  transparent0.stepDots(40);
  assert.equal(transparent0.status & 0x40, 0, 'sprite 1 alone never triggers sprite-0 hit');
  assert.equal(transparent0.sprite0HitLine, null);
  assert.deepEqual(pixelAt(transparent0.framebuffer, 20, 10), paletteRgba(BLUE), 'sprite 1 is still drawn');

  const offset0 = makeSpriteScene({ sprites: [[0, 3, 0, 30], [1, 3, 0, 20]] });
  offset0.stepDots(24);
  assert.equal(offset0.status & 0x40, 0, 'sprite 1 overlap at x=20 is not a sprite-0 hit');
  offset0.stepDots(8); // through dot 31 -> pixel x=30
  assert.equal(offset0.status & 0x40, 0x40);
  assert.equal(offset0.sprite0HitLine, 10);
  assert.equal(offset0.sprite0HitDot, 30);
});

test('Round 54 PPU: PPUMASK change mid-line gates sprite-0 hit and headless matches normal', () => {
  // Sprites enabled before the line starts, disabled mid-line (4-dot delay)
  // before sprite X=20 -> no hit.
  const offMid = makeSpriteScene({ sprites: [[0, 3, 0, 20]] });
  offMid.stepDots(10);
  offMid.writeReg(1, 0x0a); // background + left BG on, sprites off
  offMid.stepDots(30);
  assert.equal(offMid.status & 0x40, 0, 'mid-line sprite disable blocks the hit');
  assert.equal(offMid.sprite0HitLine, null);

  // Sprites disabled before the line, enabled mid-line (4-dot delay) before
  // sprite X=20 -> hit at x=20.
  const onMid = makeSpriteScene({ sprites: [[0, 3, 0, 20]], mask: 0x0a });
  onMid.stepDots(10);
  onMid.writeReg(1, 0x1e);
  onMid.stepDots(12); // through dot 21 -> pixel x=20
  assert.equal(onMid.status & 0x40, 0x40, 'mid-line sprite enable allows the hit');
  assert.equal(onMid.sprite0HitLine, 10);
  assert.equal(onMid.sprite0HitDot, 20);

  // Headless checkSprite0Hit path records the same line/dot as normal output.
  const normal = makeSpriteScene({ sprites: [[0, 3, 0, 20]] });
  const headless = makeSpriteScene({ sprites: [[0, 3, 0, 20]], headless: true });
  normal.stepDots(22);
  headless.stepDots(22);
  assert.equal(headless.status & 0x40, 0x40);
  assert.equal(headless.sprite0HitLine, normal.sprite0HitLine);
  assert.equal(headless.sprite0HitDot, normal.sprite0HitDot);
});

test('Round 54 PPU: renderScanline helper records sprite-0 hit line/dot', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0x00));
  writeChrTile(chr, 3, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.oam.fill(0xff);
  ppu.oam.set([9, 3, 0, 12], 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x1e);
  ppu.renderScanline(10);
  assert.equal(ppu.status & 0x40, 0x40);
  assert.equal(ppu.sprite0HitLine, 10);
  assert.equal(ppu.sprite0HitDot, 12);
});

/* ------------------------------------------------------------------ */
/* APU frame counter, sweep and DMC buffer                            */
/* ------------------------------------------------------------------ */

test('Round 54 APU: frame counter 4/5-step schedules and IRQ only in 4-step mode', () => {
  assert.deepEqual([...FRAME_SEQUENCER_4_STEP], [7457, 14913, 22371, 29829]);
  assert.deepEqual([...FRAME_SEQUENCER_5_STEP], [7457, 14913, 22371, 37281]);
  assert.equal(FRAME_SEQUENCER_4_STEP_PERIOD, 29830);
  assert.equal(FRAME_SEQUENCER_5_STEP_PERIOD, 37282);

  // Mode 0 (4-step, IRQ enabled): length counter halves at 14913 and 29829.
  const four = new Apu();
  four.readMemory = () => 0xff;
  four.writeReg(0x4015, 0x01);
  four.writeReg(0x4000, 0x3f); // halt length
  four.writeReg(0x4003, 0x18); // length = 2
  four.writeReg(0x4000, 0x1f); // unhalt
  assert.equal(four.pulse1.length.value, 2);
  stepCycles(four, 14913);
  assert.equal(four.pulse1.length.value, 1, 'four-step half-frame at 14913');
  assert.equal(four.frameIrq, false);
  stepCycles(four, 29828 - 14913);
  assert.equal(four.frameIrq, true, 'pre-IRQ cycle 29828');
  four.readStatus();
  stepCycles(four, 2);
  assert.equal(four.pulse1.length.value, 0, 'four-step half-frame at 29829');
  assert.equal(four.frameIrq, true, 'post cycle 29830 re-raises the flag');

  // Mode 1 (5-step): events at 7457/14913/22371/37281, no IRQ and no
  // pre/post IRQ window around 29829.
  const five = new Apu();
  five.readMemory = () => 0xff;
  five.writeReg(0x4017, 0x80);
  five.writeReg(0x4015, 0x01);
  five.writeReg(0x4000, 0x3f);
  five.writeReg(0x4003, 0x18);
  five.writeReg(0x4000, 0x1f);
  // Reset delay 3 cycles, then first event 7457 cycles after reset.
  stepCycles(five, 3 + 37281 - 1);
  assert.equal(five.frameIrq, false, 'no IRQ before final 5-step event');
  stepCycles(five, 1);
  assert.equal(five.pulse1.length.value, 0, '5-step half-frame at 37281');
  assert.equal(five.frameIrq, false, '5-step mode never raises the frame IRQ');
  assert.equal(five.irqLine, false);

  // Inhibit (bit 6) in 4-step and mode5+inhibit (0xC0): no IRQ line.
  for (const value of [0x40, 0xc0]) {
    const apu = new Apu();
    apu.readMemory = () => 0xff;
    apu.writeReg(0x4017, value);
    stepCycles(apu, 40000);
    assert.equal(apu.frameIrq, false, `$${value.toString(16)} inhibit suppresses the flag`);
    assert.equal(apu.irqLine, false, `$${value.toString(16)} keeps the IRQ line low`);
  }
});

test('Round 54 APU: sweep target, one/two\'s-complement negate and muting', () => {
  assert.equal(SWEEP_MIN_PERIOD, 8);
  assert.equal(SWEEP_MAX_TARGET, 0x7ff);
  assert.equal(SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS, 1);

  const s1 = new SweepUnit(true);
  const s2 = new SweepUnit(false);
  for (const s of [s1, s2]) {
    s.enabled = true;
    s.period = 0;
    s.negate = true;
    s.shift = 1;
  }
  assert.equal(s1.target(0x400), 0x400 - 0x200 - 1, 'pulse 1 negate subtracts change + 1');
  assert.equal(s2.target(0x400), 0x400 - 0x200, 'pulse 2 negate subtracts change only');
  s1.negate = false;
  assert.equal(s1.target(0x400), 0x600, 'add mode adds change');

  // Period < 8 always mutes; target above $7FF mutes.
  s1.negate = false;
  s1.shift = 1;
  assert.equal(s1.isMuting(7), true);
  assert.equal(s1.isMuting(8), false);
  assert.equal(s1.isMuting(0x400), false);
  assert.equal(s1.isMuting(0x556), true, 'target $801 exceeds $7FF and mutes');

  // Pulse channel: sweep reaches target on a half frame, then the new target
  // overflows and mutes the channel output.
  const apu = new Apu();
  apu.writeReg(0x4000, 0xbf); // duty 2, halt length
  apu.writeReg(0x4001, 0x81); // sweep enabled, period 0, add, shift 1
  apu.writeReg(0x4002, 0x00);
  apu.writeReg(0x4003, 0x05); // period $500, length load
  apu.writeReg(0x4015, 0x01);
  assert.equal(apu.pulse1.period, 0x500);
  assert.equal(apu.pulse1.muted, false, 'target $780 is within $7FF');
  apu.clockHalfFrame(); // divider 0 + reload -> target $780
  assert.equal(apu.pulse1.period, 0x780);
  // Once the period reaches $780, its next target ($F00) exceeds $7FF, so
  // the channel mutes immediately and the next sweep clock keeps $780.
  assert.equal(apu.pulse1.muted, true);
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.period, 0x780, 'muted sweep does not update the period');
  assert.equal(apu.pulse1.muted, true);
  assert.equal(apu.pulse1.output, 0, 'muted pulse channel outputs silence');
});

test('Round 54 APU: DMC buffer hold cycles and 8-bit output-unit duration', () => {
  // Rate index 15 = 54 CPU cycles per output-unit timer clock, 8 bits per
  // converted sample (NESdev "APU DMC": timer clocks the output unit, one
  // bit per clock; buffer holds the next byte until the shifter empties).
  const apu = new Apu();
  apu.readMemory = () => 0x55;
  apu.writeReg(0x4010, 0x0f); // rate index 15, no loop, no IRQ
  apu.writeReg(0x4011, 0x00);
  apu.writeReg(0x4012, 0x00); // sample address $C000
  apu.writeReg(0x4013, 0x00); // 1 byte
  assert.equal(apu.dmc.timer.period, 54);
  apu.writeReg(0x4015, 0x10); // enable -> load DMA
  let guard = 0;
  while (!apu.dmc.bufferValid && guard++ < 1000) apu.step(1);
  assert.equal(apu.dmc.bufferValid, true, 'DMA fills the 1-byte buffer');
  const loadedAt = apu.clock.cycles;
  const fetchAt = apu.dmc.lastFetchCycle;
  assert.ok(loadedAt - fetchAt <= 4, `load DMA completes within a few cycles (${loadedAt - fetchAt})`);
  // The buffer stays valid until the next output-unit timer clock (within one
  // 54-cycle period), then the byte moves into the 8-bit shift register.
  guard = 0;
  while (apu.dmc.bufferValid && guard++ < 200) apu.step(1);
  const consumedAt = apu.clock.cycles;
  const held = consumedAt - loadedAt;
  assert.ok(held >= 1 && held <= 54, `buffer held ${held} cycles (<= one 54-cycle timer period)`);
  // The timer clock that moves the buffer byte into the shifter also shifts
  // out bit 0 in the same step (LSB first), so 7 bits remain after 0x55 >> 1.
  assert.equal(apu.dmc.shiftRegister, 0x55 >> 1);
  assert.equal(apu.dmc.bitsRemaining, 7, 'loaded byte enters the 8-bit shifter');
  // 8 bits are clocked out over 8 timer periods (432 CPU cycles); the byte
  // ends with bytesRemaining = 0 and buffer empty for a 1-byte sample.
  stepCycles(apu, 6 * 54);
  assert.equal(apu.dmc.bitsRemaining, 1, 'shifter still active before the 8th timer clock');
  stepCycles(apu, 54);
  assert.equal(apu.dmc.bitsRemaining, 0, '8 bits consumed in 8 timer periods');
  assert.equal(apu.dmc.bufferValid, false, 'no buffer reload for a 1-byte sample');
  assert.equal(apu.dmc.bytesRemaining, 0);
});

/* ------------------------------------------------------------------ */
/* Mapper hardening                                                    */
/* ------------------------------------------------------------------ */

test('Round 54 mapper: all 72 implemented mappers have a short test ROM and support round-trip', () => {
  const ids = implementedMapperIds();
  assert.equal(ids.length, 72);
  assert.equal(supportedMappers().length, 73, '72 implemented + mapper 247 fallback');
  assert.equal(mapperSupportInfo(247).kind, 'fallback');
  assert.equal(mapperSupportTable().length, 256);
  const written = writeRound54MapperRoms();
  assert.equal(written.length, 72);
  for (const id of ids) {
    const rom = buildRound54MapperRom(id);
    const parsed = parseInes(rom);
    assert.equal(rom.length, 16 + parsed.prgRomSize + parsed.chrRomSize, `mapper ${id} ROM size`);
    assert.equal(parsed.mapper, id, `mapper ${id} survives iNES header parsing`);
    const cartridge = new NesCartridge(parsed);
    assert.equal(cartridge.mapperId, id);
    const mapper = createMapper(cartridge);
    assert.equal(mapper.id, id, `mapper ${id} instance reports the requested id`);
    const info = mapperSupportInfo(id);
    assert.equal(info.supported, true);
    assert.equal(info.kind, 'implemented');
    assert.equal(info.name, mapper.constructor.name, `support table name matches mapper ${id}`);
    assert.equal(typeof mapper.cpuRead(0x8000), 'number');
    assert.equal(typeof mapper.ppuRead(0x0000), 'number');
    mapper.reset();
    const state = mapper.saveState();
    mapper.loadState(state);
    assert.ok(written.some((w) => w.id === id && w.file.endsWith(round54MapperRomFile(id))));
  }
});

test('Round 54 mapper: header fuzzing keeps mapperSupport honest (sizes, trainer, NES 2.0)', () => {
  const ids = implementedMapperIds();
  for (const id of ids) {
    const base = buildRound54MapperRom(id);
    const baseParsed = parseInes(base);
    const prgSize = baseParsed.prgRomSize;
    const chrSize = baseParsed.chrRomSize;
    const headerBase = base.subarray(0, 16);
    // NES 2.0 header with the same mapper, submapper 5 and explicit sizes.
    const nes2 = new Uint8Array(base);
    nes2[4] = prgSize / 16384; nes2[5] = chrSize / 8192;
    nes2[6] = ((id & 0x0f) << 4) | 0x01;
    nes2[7] = (id & 0xf0) | 0x08; // NES 2.0 identifier
    nes2[8] = ((id >> 8) & 0x0f) | (5 << 4); // high mapper bits + submapper 5
    nes2[9] = 0;
    nes2[10] = 0; nes2[11] = 0; nes2[12] = 0;
    const parsed2 = parseInes(nes2);
    assert.equal(parsed2.format, 'NES 2.0');
    assert.equal(parsed2.mapper, id, `NES 2.0 mapper ${id}`);
    assert.equal(parsed2.submapper, 5, `NES 2.0 submapper ${id}`);
    const cart2 = new NesCartridge(parsed2);
    assert.equal(cart2.mapperId, id);
    assert.equal(cart2.submapper, 5);
    assert.equal(createMapper(cart2).id, id);

    // Trainer flag: 512 bytes are skipped before PRG and loaded at $7000.
    const trainer = new Uint8Array(16 + 512 + prgSize + chrSize);
    trainer.set(headerBase, 0);
    trainer[6] |= 0x04;
    trainer.fill(0xa5, 16, 16 + 512);
    trainer.set(base.subarray(16), 16 + 512);
    const parsedT = parseInes(trainer);
    assert.equal(parsedT.trainer, true);
    assert.equal(parsedT.mapper, id, `trainer ROM keeps mapper ${id}`);
    assert.equal(parsedT.trainerData.length, 512);
    const cartT = new NesCartridge(parsedT);
    assert.equal(cartT.mapperId, id);
    assert.equal(cartT.trainerLoaded, true);
    assert.equal(cartT.prgRam[0x1000], 0xa5);
    assert.equal(createMapper(cartT).id, id);

    // Wrong / missing PRG or CHR sizes must fail loudly or degrade cleanly.
    const noPrg = new Uint8Array(base);
    noPrg[4] = 0;
    assert.throws(() => parseInes(noPrg), /no PRG ROM/i, `mapper ${id} zero PRG rejected`);
    const truncated = base.slice(0, 16 + 0x1000);
    assert.throws(() => parseInes(truncated), /truncated/i, `mapper ${id} truncated ROM rejected`);
    const noChr = new Uint8Array(16 + prgSize);
    noChr.set(headerBase, 0);
    noChr[5] = 0;
    noChr.set(base.subarray(16, 16 + prgSize), 16);
    const parsedC = parseInes(noChr);
    assert.equal(parsedC.chrRomSize, 0);
    const cartC = new NesCartridge(parsedC);
    assert.equal(cartC.hasChrRam, true, `mapper ${id} zero CHR becomes CHR RAM`);
    try {
      assert.equal(createMapper(cartC).id, id);
    } catch (error) {
      // Mappers that require CHR ROM must reject CHR RAM with a clear error,
      // never instantiate and silently report a wrong configuration.
      assert.match(error.message, /CHR/i, `mapper ${id} rejects CHR RAM clearly`);
    }

    // Mapper ID above 8 bits in iNES 1.0 is impossible; NES 2.0 high bits
    // must select the extended id, never silently alias a supported mapper.
    const aliased = new Uint8Array(nes2);
    aliased[8] = (aliased[8] & 0xf0) | 0x01; // mapper bit 8 = 1 -> id + 256
    const parsedAlias = parseInes(aliased);
    assert.equal(parsedAlias.mapper, id + 256);
    assert.equal(mapperSupportInfo(parsedAlias.mapper).kind, 'unsupported');
    assert.throws(() => createMapper(new NesCartridge(parsedAlias)), /not supported/i);
  }
  assert.equal(mapperSupportInfo(8).kind, 'unsupported');
  assert.throws(() => mapperSupportInfo(-1), /Invalid NES mapper ID/);
  assert.throws(() => mapperSupportInfo(4096), /Invalid NES mapper ID/);
});
