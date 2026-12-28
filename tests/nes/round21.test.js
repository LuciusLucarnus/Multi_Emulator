import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Apu,
  Nes,
  Mapper19,
  NAMCO163_MIX_GAIN,
  NAMCO163_MIX_GAIN_DB,
  NES_PALETTE_RGB,
  mixChannels,
  mixExpansionAudio,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  buildNamco163EightChannelRom,
  buildNamco163ChrRom,
} from '../../scripts/make-test-rom.js';
import {
  assembleNesRom,
  bytesEqual,
  createPpuFixture,
  makeInesRom,
  paletteRgb,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function makeSystem(source, options = {}) {
  const { rom } = assembleNesRom(source);
  return new Nes(new NesCartridge(parseInes(rom)), options);
}

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, options), cartridge, bytes };
}

test('Round 21 CPU open bus: unmapped reads return the last byte driven onto the bus', () => {
  const source = [
    'reset:',
    '  SEI',
    '  LDX #$FF',
    '  TXS',
    '  LDA $4018', // high operand $40 is the last byte fetched before the read
    '  STA $00',
    '  LDA $4000', // write-only APU register -> open bus
    '  STA $01',
    '  LDA $4020', // cartridge expansion space without a device
    '  STA $02',
    '  LDA $5000', // high operand $50
    '  STA $03',
    '  LDA $401f', // test-mode mirrors
    '  STA $04',
    '  LDA $6000', // high operand $60, but PRG RAM is removed below
    '  STA $05',
    '  LDA #$01',
    '  STA $06',
    'loop: JMP loop',
  ].join('\n');
  const sys = makeSystem(source);
  sys.cartridge.prgRam = new Uint8Array(0);
  let guard = 0;
  while (sys.ram[0x06] === 0 && guard++ < 100) sys.step();
  assert.equal(sys.ram[0x06], 1, 'program finished');
  assert.deepEqual(
    Array.from(sys.ram.subarray(0, 6)),
    [0x40, 0x40, 0x40, 0x50, 0x40, 0x60],
    'known CPU open-bus cases ($4018, $4000, $4020, $5000, $401F, $6000 without RAM)',
  );

  // The open-bus latch keeps its last value across reads of open-bus ranges.
  const peeking = makeSystem('reset:\n  LDA $5000\nloop: JMP loop');
  peeking.bus.openBusValue = 0x80;
  assert.equal(peeking.peekRead(0x4018), 0x80);
  assert.equal(peeking.peekRead(0x401f), 0x80);
  assert.equal(peeking.peekRead(0x4000), 0x80);
  assert.equal(peeking.peekRead(0x4020), 0x80);
  assert.equal(peeking.bus.read8(0x4018), 0x80, 'bus read keeps the latch');
  assert.equal(peeking.bus.openBusValue, 0x80, 'reading $4018 does not change the latch');

  // Base mapper behavior: standalone mappers use their openBus callback, or 0.
  const cart = new NesCartridge(parseInes(makeInesRom({ mapper: 0 })));
  const bare = Object.create(Mapper19.prototype);
  bare.openBus = undefined;
  assert.equal(bare.openBusByte(), 0);
  bare.openBus = () => 0xa7;
  assert.equal(bare.openBusByte(), 0xa7);
  assert.equal(cart.mapperId, 0);
});

test('Round 21 sprite-0 hit: exact pixel, rendering gate and headless parity', () => {
  const scene = ({ headless = false, mask = 0x1e } = {}) => {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    ppu.headless = headless;
    writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque BG
    writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque sprite
    writeVramViaPpu(ppu, 0x3f00, [0x0f, 0x30, 0x16, 0x12]);
    writeVramViaPpu(ppu, 0x3f10, [0x0f, 0x16, 0x2a, 0x12]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
    for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
    ppu.oam.fill(0xff);
    // Sprite 0 at Y=9 appears on scanline 10, X=20, fully opaque.
    ppu.oam.set([9, 2, 0, 20], 0);
    ppu.writeReg(0, 0x00);
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, mask);
    ppu.stepDots(341 * 262);
    assert.equal(ppu.scanline, 0);
    assert.equal(ppu.dot, 0);
    ppu.stepDots(10 * 341); // start of scanline 10
    return ppu;
  };

  // Normal and headless hit on the exact overlapping pixel x=20 (dot 21).
  for (const headless of [false, true]) {
    const ppu = scene({ headless, mask: 0x1e });
    ppu.stepDots(21); // process dots 0..20 -> pixels x=0..19
    assert.equal(ppu.status & 0x40, 0, `headless=${headless}: no hit before x=20`);
    ppu.stepDots(1); // dot 21 -> pixel x=20
    assert.ok(ppu.status & 0x40, `headless=${headless}: hit on exact dot 21`);
    const x = 20;
    const y = 10;
    if (!headless) {
      assert.deepEqual(pixelAt(ppu.framebuffer, x, y), paletteRgb(NES_PALETTE_RGB, 0x12));
    }
  }

  // Rendering must be enabled on both layers; BG-only and sprite-only never hit.
  for (const mask of [0x00, 0x08, 0x10]) {
    for (const headless of [false, true]) {
      const ppu = scene({ headless, mask });
      ppu.stepDots(256);
      assert.equal(ppu.status & 0x40, 0, `mask=$${mask.toString(16)} headless=${headless}: no hit`);
    }
  }

  // Disabling rendering mid-scanline before the overlap prevents the hit.
  {
    const ppu = scene({ mask: 0x1e });
    ppu.stepDots(10);
    ppu.writeReg(1, 0x00); // takes effect after the 4-dot toggle delay
    ppu.stepDots(40);
    assert.equal(ppu.status & 0x40, 0, 'mid-frame rendering disable prevents sprite-0 hit');
  }

  // Disabling and re-enabling rendering mid-scanline takes effect after the
  // 4-dot toggle delay; re-enabling before x=20 still allows the exact hit.
  {
    const ppu = scene({ mask: 0x1e });
    ppu.writeReg(1, 0x00); // rendering off after dot 4
    ppu.stepDots(10); // dots 0..9 processed
    assert.equal(ppu.status & 0x40, 0);
    ppu.writeReg(1, 0x1e); // on after dot 14
    ppu.stepDots(11); // dots 10..20 -> x=9..19, no hit yet
    assert.equal(ppu.status & 0x40, 0);
    ppu.stepDots(1); // dot 21 -> x=20
    assert.ok(ppu.status & 0x40, 're-enabled rendering permits the hit at x=20');
  }

  // R56: only the first evaluated unit (secondary slot 0 with OAM index 0)
  // can trigger the hit. If slot 0 is another sprite and sprite 0 sits in
  // slot 1, the earlier opaque sprite still wins colour priority and no hit
  // is recorded; slot 0 index 0 does hit even when a later slot overlaps.
  for (const headless of [false, true]) {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.headless = headless;
    ppu.mask = 0x1e;
    ppu.bgShiftLow = 0xffff;
    ppu.bgShiftHigh = 0;
    ppu.atShiftLow = 0;
    ppu.atShiftHigh = 0;
    ppu.x = 0;
    ppu.lineSprites = [
      { index: 1, x: 20, attr: 0, low: 0xff, high: 0 },
      { index: 0, x: 20, attr: 0, low: 0xff, high: 0 },
    ];
    if (headless) {
      ppu.checkSprite0Hit(20);
      assert.equal(ppu.status & 0x40, 0, 'headless: slot 0 index 1 blocks the sprite-0 hit');
    } else {
      const color = ppu.evaluatePixel(20);
      assert.equal(color, 0x10 + 1, 'earlier sprite still wins colour priority');
      assert.equal(ppu.status & 0x40, 0, 'rendered: slot 0 index 1 blocks the sprite-0 hit');
    }
  }
  for (const headless of [false, true]) {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.headless = headless;
    ppu.mask = 0x1e;
    ppu.bgShiftLow = 0xffff;
    ppu.bgShiftHigh = 0;
    ppu.atShiftLow = 0;
    ppu.atShiftHigh = 0;
    ppu.x = 0;
    ppu.lineSprites = [
      { index: 0, x: 20, attr: 0, low: 0xff, high: 0 },
      { index: 5, x: 20, attr: 0, low: 0xff, high: 0 },
    ];
    if (headless) {
      ppu.checkSprite0Hit(20);
      assert.ok(ppu.status & 0x40, 'headless: slot 0 index 0 hits');
    } else {
      ppu.evaluatePixel(20);
      assert.ok(ppu.status & 0x40, 'rendered: slot 0 index 0 hits');
    }
  }
});

test('Round 21 DMC DMA: exact stolen cycles, fetch cycles and per-channel timer reference', () => {
  function makeReference() {
    const apu = new Apu({ sampleRate: 44100, rcFilter: false });
    const reads = [];
    apu.readMemory = (address) => {
      reads.push({ address, cycle: apu.clock.cycles });
      return 0x55;
    };
    apu.writeReg(0x4000, 0xbf); // pulse1: constant 15, duty 2, halt
    apu.writeReg(0x4001, 0x00);
    apu.writeReg(0x4002, 0x08);
    apu.writeReg(0x4003, 0x08);
    apu.writeReg(0x4008, 0xff); // triangle control/linear
    apu.writeReg(0x400a, 0x02);
    apu.writeReg(0x400b, 0x08);
    apu.writeReg(0x400c, 0x3f); // noise constant 15
    apu.writeReg(0x400e, 0x04);
    apu.writeReg(0x400f, 0x08);
    apu.writeReg(0x4010, 0x4f); // DMC loop, IRQ off, rate $F (54 cycles)
    apu.writeReg(0x4012, 0x00);
    apu.writeReg(0x4013, 0x01); // 17 bytes
    apu.writeReg(0x4015, 0x1f); // enable pulse1/2, triangle, noise, DMC
    return { apu, reads };
  }

  // Cycle-by-cycle reference: load DMA fetch at cycle 6 (3 stalls), first
  // buffer consumption at 54 schedules reload at put cycle 55 -> fetch at 58
  // (4 stalls).
  const reference = makeReference();
  for (let i = 0; i < 300; i++) reference.apu.step(1);
  const refReads = reference.reads.map((r) => r.cycle);
  assert.deepEqual(refReads, [6, 58], 'DMC load and reload fetch cycles');
  assert.equal(reference.apu.dmc.dmaStallCyclesTotal, 7, 'load 3 + reload 4 stolen cycles');
  assert.equal(reference.apu.takeCpuStallCycles(), 7);
  for (const channel of ['pulse1', 'triangle', 'noise']) {
    const timer = reference.apu[channel].timer;
    const period = timer.period;
    assert.equal(
      timer.expirations * period + timer.elapsed,
      300,
      `${channel} timer keeps exact phase over 300 cycles`,
    );
  }
  const dmcTimer = reference.apu.dmc.timer;
  assert.equal(dmcTimer.expirations * dmcTimer.period + dmcTimer.elapsed, 300);

  // Same 300 cycles driven in CPU-instruction chunks with DMC stalls consumed
  // separately must produce the identical channel phases, sample buffer and
  // fetch timeline.
  const chunked = makeReference();
  const schedule = [3, 4, 5, 2, 6, 4, 3, 7];
  let scheduleIndex = 0;
  while (chunked.apu.clock.cycles < 300) {
    const cycles = Math.min(schedule[scheduleIndex++ % schedule.length], 300 - chunked.apu.clock.cycles);
    chunked.apu.step(cycles);
    let stalls = chunked.apu.takeCpuStallCycles();
    while (stalls > 0) {
      for (let i = 0; i < stalls; i++) chunked.apu.step(1);
      const next = chunked.apu.takeCpuStallCycles();
      if (next === stalls) break;
      stalls = next;
    }
  }
  assert.deepEqual(chunked.reads.map((r) => r.cycle), refReads, 'same DMA fetch cycles');
  const refState = reference.apu.saveState();
  const chunkState = chunked.apu.saveState();
  refState.cpuStallCycles = 0;
  assert.deepEqual(chunkState, refState, 'per-channel timer and DMC state match cycle reference');
  assert.deepEqual(chunked.apu.sampleBuffer, reference.apu.sampleBuffer, 'sample output matches reference');

  // Real NES integration: DMC DMA steals cycles while CPU, PPU and all APU
  // channel timers stay on one cycle timeline.
  const source = [
    'reset:',
    '  SEI',
    '  LDA #$40',
    '  STA $4017',
    'loop:',
    '  NOP',
    '  JMP loop',
  ].join('\n');
  const sys = makeSystem(source);
  sys.apu.readMemory = (address) => sys.bus.read8(address);
  const fetchCycles = [];
  const origReadMemory = sys.apu.readMemory;
  sys.apu.readMemory = (address) => {
    if (sys.apu.clock.cycles > 0) fetchCycles.push(sys.apu.clock.cycles);
    return origReadMemory(address);
  };
  sys.apu.writeReg(0x4000, 0xbf);
  sys.apu.writeReg(0x4002, 0x08);
  sys.apu.writeReg(0x4003, 0x08);
  sys.apu.writeReg(0x4008, 0xff);
  sys.apu.writeReg(0x400a, 0x02);
  sys.apu.writeReg(0x400b, 0x08);
  sys.apu.writeReg(0x400c, 0x3f);
  sys.apu.writeReg(0x400e, 0x04);
  sys.apu.writeReg(0x400f, 0x08);
  sys.apu.writeReg(0x4010, 0x4f);
  sys.apu.writeReg(0x4012, 0x00);
  sys.apu.writeReg(0x4013, 0x01);
  sys.apu.writeReg(0x4015, 0x1f);
  // After the 7-cycle reset the timers carry their reset phase; capture the
  // phase at the configured clock (7) and require exact elapsed-cycle deltas.
  const baseClock = sys.apu.clock.cycles;
  const timerBase = {};
  for (const [channel, period] of [['pulse1', 18], ['triangle', 3], ['noise', 64], ['dmc', 54]]) {
    const timer = sys.apu[channel].timer;
    assert.equal(timer.period, period, `${channel} timer period`);
    timerBase[channel] = timer.expirations * timer.period + timer.elapsed;
  }
  let steps = 0;
  while (sys.apu.clock.cycles < 300 && steps++ < 200) {
    sys.step();
    assert.equal(sys.cpu.absoluteCycles, sys.apu.clock.cycles, 'CPU and APU timelines stay aligned');
    for (const [channel, period] of [['pulse1', 18], ['triangle', 3], ['noise', 64], ['dmc', 54]]) {
      const timer = sys.apu[channel].timer;
      assert.equal(timer.period, period, `${channel} timer period`);
      assert.equal(
        (timer.expirations * timer.period + timer.elapsed) - timerBase[channel],
        sys.apu.clock.cycles - baseClock,
        `${channel} timer exact while DMC DMA steals cycles`,
      );
    }
  }
  assert.ok(fetchCycles.length >= 2, 'DMC performed load and reload fetches');
  assert.deepEqual(fetchCycles.slice(0, 2), [12, 58], 'NES-integrated DMC fetch cycles (absolute after reset base 7)');
  assert.equal(sys.apu.dmc.dmaStallCyclesTotal, 7, 'NES integration reports 3 + 4 stolen cycles');
});

test('Round 21 Namco 163 NES 2.0 submappers: no-sound variants and mixing levels', () => {
  function makeMapper(submapper, nes2 = true) {
    const prg = new Uint8Array(8 * 8192);
    const chr = new Uint8Array(32 * 1024);
    const rom = makeInesRom({ prg, chr, mapper: 19, submapper, nes2, mirroring: 'vertical' });
    return new Mapper19(new NesCartridge(parseInes(rom)));
  }

  // Default iNES / submapper 0 keeps the exact legacy behavior and gain 1.
  const plain = makeMapper(0, false);
  assert.equal(plain.submapper, 0);
  assert.equal(plain.expansionSound, true);
  assert.equal(plain.mixGain, 1);
  assert.equal(plain.audioMix.namcoGain, 1);
  plain.cpuWrite(0xf800, 0x7f);
  plain.cpuWrite(0x4800, 0x0f);
  plain.cpuWrite(0xe000, 0x00);
  plain.advanceCpuCycles(15);
  assert.ok(plain.audioMix.namcoRaw[7] !== 0);
  assert.equal(plain.audioMix.namcoMix, plain.audioMix.namcoRaw[7] / 15);

  // Submappers 1 and 2 have no expansion sound: writes cannot start clocking
  // and audioMix stays silent, while internal sound RAM is still accessible.
  for (const submapper of [1, 2]) {
    const silent = makeMapper(submapper);
    assert.equal(silent.submapper, submapper);
    assert.equal(silent.expansionSound, false);
    assert.equal(silent.soundDisabled, true);
    silent.cpuWrite(0xf800, 0x80);
    silent.cpuWrite(0x4800, 0x12);
    silent.cpuWrite(0xf800, 0x7f);
    silent.cpuWrite(0x4800, 0x0f);
    silent.cpuWrite(0xe000, 0x00); // bit 6 clear cannot enable missing hardware
    assert.equal(silent.soundDisabled, true);
    const before = silent.getPhase(7);
    silent.advanceCpuCycles(120);
    assert.equal(silent.getPhase(7), before, 'phase frozen without expansion sound');
    assert.equal(silent.audioMix.namcoMix, 0);
    assert.equal(silent.audioMix.namcoRaw[7], 0);
    assert.equal(mixExpansionAudio(silent.audioMix), 0);
    silent.cpuWrite(0xf800, 0x00);
    assert.equal(silent.cpuRead(0x4800), 0x12, 'internal sound RAM still readable');
  }

  // Submappers 3/4/5 select louder mixing resistors: strictly increasing gain
  // matching the documented dB midpoints.
  assert.equal(NAMCO163_MIX_GAIN_DB[3], 12);
  assert.equal(NAMCO163_MIX_GAIN_DB[4], 16.5);
  assert.equal(NAMCO163_MIX_GAIN_DB[5], 18.75);
  const gains = [3, 4, 5].map((submapper) => {
    const mapper = makeMapper(submapper);
    assert.equal(mapper.expansionSound, true);
    assert.equal(mapper.mixGain, NAMCO163_MIX_GAIN[submapper]);
    assert.ok(mapper.mixGain > 1);
    assert.equal(mapper.audioMix.namcoGain, mapper.mixGain);
    mapper.cpuWrite(0xf800, 0x00);
    mapper.cpuWrite(0x4800, 0xff); // sample 15 at wave position 0
    mapper.cpuWrite(0xf800, 0x7f);
    mapper.cpuWrite(0x4800, 0x0f);
    mapper.cpuWrite(0xe000, 0x00);
    mapper.advanceCpuCycles(15);
    assert.ok(mapper.audioMix.namcoMix > 0);
    const base = mixExpansionAudio({ namcoMix: 2 });
    const gained = mixExpansionAudio({ namcoMix: 2, namcoGain: mapper.mixGain });
    assert.equal(gained, base * mapper.mixGain, `submapper ${submapper} linear mix gain`);
    return mapper.mixGain;
  });
  assert.ok(gains[0] < gains[1] && gains[1] < gains[2], 'mix levels rise from submapper 3 to 5');
  assert.ok(Math.abs(gains[0] - (NAMCO163_MIX_GAIN[3])) < 1e-12);
  // Legacy expansion objects without namcoGain keep their exact output.
  assert.equal(mixExpansionAudio({ namcoMix: 2, namcoGain: 1 }), mixExpansionAudio({ namcoMix: 2 }));
  assert.equal(mixExpansionAudio({ namcoMix: 2, namcoGain: 0 }), mixExpansionAudio({ namcoMix: 2 }));
});

test('Round 21 Namco 163 8-channel ROM: all channels active, NES 2.0 submapper 5 and save state', () => {
  assert.ok(supportedMappers().includes(19));
  const { sys, cartridge, bytes } = loadRom('polycore-namco163-8ch.nes');
  assert.equal(bytesEqual(buildNamco163EightChannelRom(), bytes), true, 'ROM matches generator');
  assert.equal(cartridge.format, 'NES 2.0');
  assert.equal(cartridge.mapperId, 19);
  assert.equal(cartridge.submapper, 5);
  assert.equal(cartridge.prgRom.length, 131072);
  assert.equal(cartridge.chrRom.length, 65536);
  assert.equal(bytesEqual(buildNamco163ChrRom(), cartridge.chrRom), true);
  assert.equal(cartridge.battery, false);
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Namco 163');
  assert.equal(sys.mapper.submapper, 5);
  assert.equal(sys.mapper.expansionSound, true);
  assert.equal(sys.mapper.mixGain, NAMCO163_MIX_GAIN[5]);
  assert.deepEqual(Array.from(sys.ram.subarray(0, 4)), [1, 1, 8, 1]);
  assert.equal(sys.mapper.enabledChannelCount(), 8);
  assert.equal(sys.mapper.soundDisabled, false);

  const active = new Set();
  for (let frame = 0; frame < 40; frame++) {
    sys.runFrame();
    const audio = sys.mapper.audioMix;
    audio.namcoRaw.forEach((value, channel) => {
      if (value !== 0) active.add(channel);
    });
  }
  assert.deepEqual([...active].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7], 'all 8 channels produce output');
  const audio = sys.mapper.audioMix;
  assert.equal(audio.namcoGain, NAMCO163_MIX_GAIN[5]);
  assert.equal(
    mixExpansionAudio(audio),
    mixExpansionAudio({ namcoMix: audio.namcoMix, namcoGain: audio.namcoGain }),
  );
  const expected = mixChannels(
    sys.apu.pulse1.output,
    sys.apu.pulse2.output,
    sys.apu.triangle.output,
    sys.apu.noise.output,
    sys.apu.dmc.output,
    0,
    0,
    0,
    audio,
  );
  assert.equal(sys.apu.mix(), expected, 'APU mix includes gained Namco 163 audio');

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  const restored = loadRom('polycore-namco163-8ch.nes').sys;
  restored.deserializeState(state);
  assert.equal(restored.mapper.audioMix.namcoGain, sys.mapper.audioMix.namcoGain);
  assert.equal(restored.apu.mix(), sys.apu.mix());
  assert.deepEqual(restored.mapper.audioMix, sys.mapper.audioMix);
});

test('Round 21 rewind: ring buffer restores identical state, framebuffer and future', () => {
  const { sys } = loadRom('polycore-demo.nes', { rewind: { capacity: 10 } });
  const initial = sys.serializeState();
  const info0 = sys.getRewindInfo();
  assert.equal(info0.enabled, true);
  assert.equal(info0.capacity, 10);
  assert.equal(info0.frames, 1);
  assert.equal(info0.canRewind, false);
  assert.equal(sys.canRewind, false);
  assert.equal(sys.rewindFrames(1), 0);

  for (let i = 0; i < 3; i++) sys.runFrame();
  const frame3 = sys.serializeState();
  const frame3Buffer = Buffer.from(sys.framebuffer);
  for (let i = 0; i < 3; i++) sys.runFrame();
  const frame6 = sys.serializeState();
  const frame6Buffer = Buffer.from(sys.framebuffer);
  const frame6Audio = sys.apu.saveState();
  assert.equal(sys.getRewindInfo().frames, 7);
  assert.equal(sys.canRewind, true);

  // Rewind three frames: complete state equals the captured frame-3 state.
  assert.equal(sys.rewindFrames(3), 3);
  const restored3 = sys.serializeState();
  assert.deepEqual(restored3, frame3, 'serialized state is identical after rewinding');
  assert.equal(Buffer.compare(Buffer.from(sys.framebuffer), frame3Buffer), 0, 'framebuffer restored');
  assert.deepEqual(sys.apu.saveState(), frame3.apu, 'APU state restored');
  assert.equal(sys.getRewindInfo().frames, 4);
  assert.equal(sys.canRewind, true);

  // Running forward from the rewind point reproduces the exact future.
  for (let i = 0; i < 3; i++) sys.runFrame();
  assert.deepEqual(sys.serializeState(), frame6, 'future state is deterministic after rewind');
  assert.equal(Buffer.compare(Buffer.from(sys.framebuffer), frame6Buffer), 0, 'future framebuffer identical');
  assert.deepEqual(sys.apu.saveState(), frame6Audio, 'future APU state identical');

  // Rewind to the oldest entry (initial state) and stop at the boundary.
  assert.equal(sys.rewindFrames(100), 6, 'initial + six captured frames are available');
  assert.deepEqual(sys.serializeState(), initial, 'initial state restored');
  assert.equal(sys.canRewind, false);
  assert.equal(sys.rewindFrames(1), 0);

  // Capacity limit: only the newest `capacity` snapshots remain.
  const limited = loadRom('polycore-demo.nes', { rewind: { capacity: 4 } });
  assert.equal(limited.sys.getRewindInfo().capacity, 4);
  for (let i = 0; i < 10; i++) limited.sys.runFrame();
  assert.equal(limited.sys.getRewindInfo().frames, 4);
  const newest = limited.sys.serializeState();
  assert.equal(limited.sys.rewindFrames(1), 1);
  assert.notDeepEqual(limited.sys.serializeState(), newest);
  assert.equal(limited.sys.captureRewindState(), true);
  assert.equal(limited.sys.getRewindInfo().frames, 4);
  assert.equal(limited.sys.rewindFrames(100), 3, 'oldest entry is capacity-1 frames back');
  assert.equal(limited.sys.canRewind, false);
});

test('Round 21 rewind: option defaults, disable, reset and external deserialize', () => {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-demo.nes')));
  const make = (options = {}) => new Nes(new NesCartridge(parseInes(bytes)), options);

  const defaultSys = make({ headless: true });
  const defaultInfo = defaultSys.getRewindInfo();
  assert.equal(defaultInfo.enabled, true);
  assert.equal(defaultInfo.capacity, Math.floor(defaultSys.fps * 5));
  assert.equal(defaultInfo.frames, 1);

  const secondsSys = make({ headless: true, rewindSeconds: 2 });
  assert.equal(secondsSys.getRewindInfo().capacity, Math.floor(secondsSys.fps * 2));
  secondsSys.enableRewind({ seconds: 1 });
  assert.equal(secondsSys.getRewindInfo().capacity, Math.floor(secondsSys.fps * 1));

  const disabled = make({ headless: true, rewind: false });
  assert.equal(disabled.getRewindInfo().enabled, false);
  assert.equal(disabled.rewindFrames(1), 0);
  assert.equal(disabled.captureRewindState(), false);
  disabled.runFrame();
  disabled.runFrame();
  assert.equal(disabled.canRewind, false);
  disabled.enableRewind({ capacity: 4 });
  assert.equal(disabled.canRewind, false);
  disabled.disableRewind();
  assert.equal(disabled.getRewindInfo().enabled, false);

  // Reset clears history and captures the fresh post-reset state.
  const sys = make({ headless: true, rewind: { capacity: 8 } });
  for (let i = 0; i < 3; i++) sys.runFrame();
  assert.equal(sys.rewindFrames(2), 2);
  sys.reset();
  assert.equal(sys.getRewindInfo().frames, 1);
  assert.equal(sys.canRewind, false);

  // External deserialize clears the old history and starts a new one at the
  // loaded state; frames run afterwards can rewind back to that state.
  for (let i = 0; i < 3; i++) sys.runFrame();
  const saved = sys.serializeState();
  sys.deserializeState(saved); // clears and captures loaded state
  assert.equal(sys.getRewindInfo().frames, 1);
  assert.equal(sys.canRewind, false);
  sys.runFrame();
  sys.runFrame();
  assert.equal(sys.getRewindInfo().frames, 3);
  assert.equal(sys.rewindFrames(2), 2);
  assert.deepEqual(sys.serializeState(), saved, 'rewind returns to externally loaded state');

  // Rendered path: audio samples generated after rewind match the original future.
  const renderedA = make({ rewind: { capacity: 8 } });
  const renderedB = make({ rewind: { capacity: 8 } });
  for (let i = 0; i < 3; i++) {
    renderedA.runFrame();
    renderedB.runFrame();
  }
  renderedA.apu.drainSamples();
  renderedB.apu.drainSamples();
  for (let i = 0; i < 2; i++) {
    renderedA.runFrame();
    renderedB.runFrame();
  }
  const samplesA = renderedA.apu.drainSamples();
  renderedB.apu.drainSamples();
  renderedA.rewindFrames(2);
  assert.equal(renderedA.rewindFrames(0), 0);
  for (let i = 0; i < 2; i++) renderedA.runFrame();
  const samplesB = renderedA.apu.drainSamples();
  assert.deepEqual(Array.from(samplesB), Array.from(samplesA), 'audio matches original future after rewind');
});
