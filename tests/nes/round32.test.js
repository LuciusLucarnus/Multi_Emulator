import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { Mapper4, createMapper } from '../../systems/nes/index.js';
import { hashNesState } from '../../systems/nes/index.js';
import { NTSC_TIMING, PAL_TIMING, DENDY_TIMING } from '../../systems/nes/Timing.js';
import {
  ROUND32_ROMS,
  buildMmc3RevARom,
  buildMmc3RevBRom,
  buildMmc3RevCRom,
  buildMmc3McAccRom,
  buildTimingNtscRom,
  buildTimingPalRom,
  buildTimingDendyRom,
} from '../../scripts/round32-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

function cartridgeFor({ mapper = 4, submapper = 0, nes2 = true, prg = new Uint8Array(65536), chr = new Uint8Array(16384), mirroring = 'vertical' } = {}) {
  return new NesCartridge(parseInes(makeInesRom({ mapper, submapper, nes2, prg, chr, mirroring })));
}

function mapperFor(options = {}) {
  return new Mapper4(cartridgeFor(options));
}

test('Round 32 test ROMs: builders match checked-in files, headers and markers', () => {
  assert.deepEqual(
    ROUND32_ROMS.map(([file]) => file),
    [
      'polycore-mmc3-rev-a.nes',
      'polycore-mmc3-rev-b.nes',
      'polycore-mmc3-rev-c.nes',
      'polycore-mmc3-mcacc.nes',
      'polycore-timing-ntsc.nes',
      'polycore-timing-pal.nes',
      'polycore-timing-dendy.nes',
    ],
  );
  for (const [file, build] of ROUND32_ROMS) {
    const expected = new Uint8Array(readFileSync(join(ROM_DIR, file)));
    assert.equal(bytesEqual(build(), expected), true, `${file}: builder matches checked-in ROM`);
  }
  assert.equal(bytesEqual(buildMmc3RevARom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc3-rev-a.nes')))), true);
  assert.equal(bytesEqual(buildMmc3RevBRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc3-rev-b.nes')))), true);
  assert.equal(bytesEqual(buildMmc3RevCRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc3-rev-c.nes')))), true);
  assert.equal(bytesEqual(buildMmc3McAccRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc3-mcacc.nes')))), true);
  assert.equal(bytesEqual(buildTimingNtscRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-timing-ntsc.nes')))), true);
  assert.equal(bytesEqual(buildTimingPalRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-timing-pal.nes')))), true);
  assert.equal(bytesEqual(buildTimingDendyRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-timing-dendy.nes')))), true);

  const mmc3Expectations = [
    ['polycore-mmc3-rev-a.nes', 4, 'A', 'nec', 'MMC3'],
    ['polycore-mmc3-rev-b.nes', 0, 'B', 'sharp', 'MMC3'],
    ['polycore-mmc3-rev-c.nes', 2, 'C', 'hardwired', 'MMC3'],
    ['polycore-mmc3-mcacc.nes', 3, 'MC-ACC', 'mc-acc', 'MMC3'],
  ];
  for (const [file, submapper, revision, variant, name] of mmc3Expectations) {
    const { cartridge, bytes, sys } = loadRom(file, { headless: true });
    assert.equal(cartridge.format, 'NES 2.0', `${file}: format`);
    assert.equal(cartridge.mapperId, 4, `${file}: mapper`);
    assert.equal(cartridge.submapper, submapper, `${file}: submapper`);
    assert.equal(cartridge.prgRom.length, 128 * 1024, `${file}: PRG size`);
    assert.equal(cartridge.chrRom.length, 64 * 1024, `${file}: CHR size`);
    assert.equal(bytes.length, 16 + 128 * 1024 + 64 * 1024, `${file}: file size`);
    assert.equal(sys.mapper.name, name, `${file}: mapper name`);
    assert.equal(sys.mapper.mmc3Revision, revision, `${file}: IRQ revision`);
    assert.equal(sys.mapper.irqRevision, revision, `${file}: irqRevision alias`);
    assert.equal(sys.mapper.mmc3Variant, variant, `${file}: variant`);
    for (let i = 0; i < 12; i++) sys.runFrame();
    assert.deepEqual(Array.from(sys.ram.subarray(0, 4)), [0x5e, 1, 1, 0xd0], `${file}: markers`);
    assert.ok(sys.ram[0x10] > 0, `${file}: IRQ handler ran`);
    assert.ok(Number.isFinite(sys.apu.pulse1.output), `${file}: pulse audio active`);
  }

  const timingExpectations = [
    ['polycore-timing-ntsc.nes', 0, 'ntsc', 'ntsc'],
    ['polycore-timing-pal.nes', 1, 'pal', 'pal'],
    ['polycore-timing-dendy.nes', 3, 'dendy', 'dendy'],
  ];
  for (const [file, tvCode, region, timing] of timingExpectations) {
    const { cartridge, bytes, sys } = loadRom(file, { headless: true });
    assert.equal(cartridge.format, 'NES 2.0', `${file}: format`);
    assert.equal(cartridge.mapperId, 0, `${file}: mapper`);
    assert.equal(bytes[12], tvCode, `${file}: byte 12`);
    assert.equal(cartridge.region, region, `${file}: parsed region`);
    assert.equal(sys.region, region, `${file}: core region`);
    assert.equal(sys.timing.name, timing, `${file}: timing profile`);
    assert.equal(cartridge.prgRom.length, 32 * 1024, `${file}: PRG size`);
    assert.equal(cartridge.chrRom.length, 8 * 1024, `${file}: CHR size`);
    assert.equal(bytes.length, 16 + 32 * 1024 + 8 * 1024, `${file}: file size`);
    for (let i = 0; i < 70; i++) sys.runFrame();
    assert.deepEqual(Array.from(sys.ram.subarray(0, 3)), [0x5e, 1, 0xd0], `${file}: markers`);
    assert.ok(sys.ram[0x10] >= 60, `${file}: NMI counter reached 60 frames`);
  }
});

test('NES 2.0 byte 12 timing: NTSC/PAL/Dendy rates, frame ROM measurements and unknown fallback', () => {
  const expectedFrameCycles = {
    ntsc: (NTSC_TIMING.dotsPerScanline * NTSC_TIMING.scanlinesPerFrame) / NTSC_TIMING.ppuDotsPerCpuCycle,
    pal: (PAL_TIMING.dotsPerScanline * PAL_TIMING.scanlinesPerFrame) / PAL_TIMING.ppuDotsPerCpuCycle,
    dendy: (DENDY_TIMING.dotsPerScanline * DENDY_TIMING.scanlinesPerFrame) / DENDY_TIMING.ppuDotsPerCpuCycle,
  };
  assert.ok(Math.abs(expectedFrameCycles.ntsc - 29780.6667) < 0.01);
  assert.ok(Math.abs(expectedFrameCycles.pal - 33247.5) < 0.01);
  assert.equal(expectedFrameCycles.dendy, 35464);
  assert.equal(NTSC_TIMING.vblankScanline, 241);
  assert.equal(PAL_TIMING.vblankScanline, 241);
  assert.equal(DENDY_TIMING.vblankScanline, 291);
  assert.equal(DENDY_TIMING.scanlinesPerFrame, 312);
  assert.equal(DENDY_TIMING.ppuDotsPerCpuCycle, 3);
  assert.equal(PAL_TIMING.ppuDotsPerCpuCycle, 3.2);
  assert.notEqual(DENDY_TIMING.cpuFrequency, PAL_TIMING.cpuFrequency);
  assert.ok(Math.abs(DENDY_TIMING.fps - 50.007) < 0.01);
  assert.ok(Math.abs(NTSC_TIMING.fps - 60.0988) < 0.01);
  assert.ok(Math.abs(PAL_TIMING.fps - 50.007) < 0.01);

  function snapshotDeltas(sys) {
    const snapshots = [];
    for (let frame = 0; frame < 32; frame++) {
      snapshots.push(sys.ram[0x30 + 2 * frame] | (sys.ram[0x31 + 2 * frame] << 8));
    }
    const deltas = [];
    for (let frame = 3; frame < 8; frame++) {
      deltas.push((snapshots[frame] - snapshots[frame - 1]) & 0xffff);
    }
    return { deltas, average: deltas.reduce((a, b) => a + b, 0) / deltas.length };
  }

  const measured = {};
  for (const [file, region, key] of [
    ['polycore-timing-ntsc.nes', 'ntsc', 'ntsc'],
    ['polycore-timing-pal.nes', 'pal', 'pal'],
    ['polycore-timing-dendy.nes', 'dendy', 'dendy'],
  ]) {
    const { sys } = loadRom(file, { headless: true });
    const startCycles = sys.cpu.cycles;
    const frames = 70;
    for (let i = 0; i < frames; i++) sys.runFrame();
    const averageFrameCycles = (sys.cpu.cycles - startCycles) / frames;
    assert.ok(
      Math.abs(averageFrameCycles - expectedFrameCycles[key]) < 12,
      `${file}: measured ${averageFrameCycles} CPU cycles/frame vs ${expectedFrameCycles[key]}`,
    );
    const { average } = snapshotDeltas(sys);
    measured[key] = { averageFrameCycles, delta: average };
  }
  // The ROM's loop counter delta is proportional to the CPU cycles per frame.
  assert.ok(measured.ntsc.delta < measured.pal.delta && measured.pal.delta < measured.dendy.delta);
  assert.ok(Math.abs(measured.pal.delta / measured.ntsc.delta - expectedFrameCycles.pal / expectedFrameCycles.ntsc) < 0.01);
  assert.ok(Math.abs(measured.dendy.delta / measured.ntsc.delta - expectedFrameCycles.dendy / expectedFrameCycles.ntsc) < 0.01);
  assert.ok(measured.ntsc.delta > 3000 && measured.ntsc.delta < 3450, 'NTSC loop delta');
  assert.ok(measured.pal.delta > 3500 && measured.pal.delta < 3800, 'PAL loop delta');
  assert.ok(measured.dendy.delta > 3750 && measured.dendy.delta < 4100, 'Dendy loop delta');

  // Dendy delays VBlank/NMI to scanline 291 (51 idle post-render lines).
  {
    const { sys } = loadRom('polycore-timing-dendy.nes', { headless: true });
    sys.runFrame();
    sys.runFrame();
    let guard = 0;
    while (sys.ppu.scanline >= 291) {
      sys.step();
      if (++guard > 100000) throw new Error('did not wrap to line 0');
    }
    let earlyVblank = false;
    while (sys.ppu.scanline < 291) {
      if ((sys.ppu.status & 0x80) !== 0) earlyVblank = true;
      sys.step();
      if (++guard > 200000) throw new Error('did not reach scanline 291');
    }
    assert.equal(earlyVblank, false, 'no Dendy VBlank flag before scanline 291');
    const before = sys.ram[0x10];
    guard = 0;
    while (sys.ram[0x10] === before) {
      sys.step();
      if (++guard > 200000) throw new Error('NMI did not run after line 291');
    }
    assert.ok(sys.ppu.scanline >= 291 && sys.ppu.scanline <= 293, `NMI at scanline ${sys.ppu.scanline}`);
  }

  // Unknown byte 12 values fall back to NTSC (reserved bits or "multi").
  {
    const original = new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-timing-ntsc.nes')));
    for (const tvCode of [2, 4, 0x7f, 0xff]) {
      const bytes = Uint8Array.from(original);
      bytes[12] = tvCode;
      const parsed = parseInes(bytes);
      const cart = new NesCartridge(parsed);
      const sys = new Nes(cart, { headless: true, rewind: false });
      if (tvCode === 2) assert.equal(parsed.region, 'multi');
      else assert.equal(parsed.region, 'ntsc');
      assert.equal(cart.region === 'pal' || cart.region === 'dendy' ? cart.region : 'ntsc', 'ntsc');
      assert.equal(sys.region, 'ntsc', `byte 12 = ${tvCode}: core falls back to NTSC`);
      assert.equal(sys.timing.name, 'ntsc', `byte 12 = ${tvCode}: NTSC timing profile`);
      const startCycles = sys.cpu.cycles;
      for (let i = 0; i < 10; i++) sys.runFrame();
      const averageFrameCycles = (sys.cpu.cycles - startCycles) / 10;
      assert.ok(
        Math.abs(averageFrameCycles - expectedFrameCycles.ntsc) < 12,
        `byte 12 = ${tvCode}: NTSC frame length ${averageFrameCycles}`,
      );
    }
  }
});

test('MMC3 revisions A/B/C/MC-ACC: NES 2.0 submapper selection and behaviour differences', () => {
  const expected = [
    { submapper: 4, revision: 'A', variant: 'nec', or: 0xf0 },
    { submapper: 0, revision: 'B', variant: 'sharp', or: 0x80 },
    { submapper: 2, revision: 'C', variant: 'hardwired', or: 0x80 },
    { submapper: 3, revision: 'MC-ACC', variant: 'mc-acc', or: 0x80 },
  ];
  const rise = (mapper) => {
    mapper.ppuRead(0x0000);
    mapper.ppuRead(0x1000);
  };

  for (const { submapper, revision, variant, or } of expected) {
    const mapper = createMapper(cartridgeFor({ nes2: true, submapper }));
    assert.ok(mapper instanceof Mapper4);
    assert.equal(mapper.mmc3Revision, revision, `submapper ${submapper} revision`);
    assert.equal(mapper.irqRevision, revision, `submapper ${submapper} alias`);
    assert.equal(mapper.mmc3Variant, variant, `submapper ${submapper} variant`);
    // $C001 immediately ORs the counter: $F0 on NEC MMC3A, $80 on Sharp/MC-ACC.
    mapper.cpuWrite(0xc001, 0);
    assert.equal(mapper.irqCounter, or, `submapper ${submapper} $C001 OR value`);
    assert.equal(mapper.irqReload, true, `submapper ${submapper} reload request`);
  }
  // MMC6 and fallback submitters keep the Sharp new-style revision B.
  assert.equal(createMapper(cartridgeFor({ nes2: true, submapper: 1 })).irqRevision, 'B');
  assert.equal(createMapper(cartridgeFor({ nes2: true, submapper: 5 })).irqRevision, 'B');
  assert.equal(createMapper(cartridgeFor({ nes2: true, submapper: 9 })).irqRevision, 'B');
  assert.equal(createMapper(cartridgeFor({ nes2: false, submapper: 0 })).irqRevision, 'B');

  // Old-style A fires only on a change to zero; new-style B/C re-fire on
  // automatic 0 -> 0 reloads with latch 0.
  for (const { submapper, revision } of expected.filter((entry) => entry.revision !== 'MC-ACC')) {
    const mapper = mapperFor({ nes2: true, submapper });
    mapper.cpuWrite(0xc000, 0);
    mapper.cpuWrite(0xc001, 0);
    mapper.cpuWrite(0xe001, 0);
    rise(mapper);
    assert.equal(mapper.irqLine, true, `${revision}: first reload to 0 fires`);
    mapper.cpuWrite(0xe000, 0);
    mapper.cpuWrite(0xe001, 0);
    rise(mapper); // automatic 0 -> 0 reload; also clears the reload lockout
    if (revision === 'A') {
      assert.equal(mapper.irqLine, false, 'A: automatic 0 -> 0 reload does not re-fire');
    } else {
      assert.equal(mapper.irqLine, true, `${revision}: automatic 0 -> 0 reload re-fires`);
    }
  }
  // MC-ACC is new-style (Sharp-like) on latch 0 through its prescaler.
  {
    const mc = mapperFor({ nes2: true, submapper: 3 });
    mc.cpuWrite(0xc000, 0);
    mc.cpuWrite(0xc001, 0);
    mc.cpuWrite(0xe001, 0);
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000);
    assert.equal(mc.irqLine, true, 'MC-ACC latch-0 IRQ after first prescaler pulse');
  }

  // Writing $C001 shortly before the counter reaches zero reloads instead of
  // firing on the following clock (all revisions).
  for (const { submapper, revision } of expected.filter((entry) => entry.revision !== 'MC-ACC')) {
    const mapper = mapperFor({ nes2: true, submapper });
    mapper.cpuWrite(0xc000, 3);
    mapper.cpuWrite(0xc001, 0);
    mapper.cpuWrite(0xe001, 0);
    rise(mapper); // reload to 3
    rise(mapper); // 3 -> 2
    rise(mapper); // 2 -> 1
    assert.equal(mapper.irqCounter, 1);
    assert.equal(mapper.irqLine, false);
    mapper.cpuWrite(0xc001, 0); // write just before the zero crossing
    rise(mapper);
    assert.equal(mapper.irqCounter, 3, `${revision}: reload instead of zero crossing`);
    assert.equal(mapper.irqLine, false, `${revision}: no IRQ when reload replaces zero crossing`);
  }

  // Reload-flag lockout after a consumed reload: A/B/C ignore a second $C001
  // reload request until the next clock; MC-ACC resets its prescaler instead.
  for (const { submapper, revision, or } of expected) {
    if (revision === 'MC-ACC') continue;
    const mapper = mapperFor({ nes2: true, submapper });
    mapper.cpuWrite(0xc000, 5);
    mapper.cpuWrite(0xc001, 0);
    mapper.cpuWrite(0xe001, 0);
    rise(mapper);
    assert.equal(mapper.irqCounter, 5, `${revision}: initial reload`);
    assert.equal(mapper.reloadLocked, true, `${revision}: reload consumed -> locked`);
    mapper.cpuWrite(0xc001, 0);
    assert.equal(mapper.irqCounter, 5 | or, `${revision}: OR still happens while locked`);
    assert.equal(mapper.irqReload, false, `${revision}: reload request ignored while locked`);
    rise(mapper);
    assert.equal(mapper.irqCounter, ((5 | or) - 1) & 0xff, `${revision}: next clock decrements`);
    assert.equal(mapper.reloadLocked, false, `${revision}: lockout clears after clock`);
    mapper.cpuWrite(0xc001, 0);
    assert.equal(mapper.irqReload, true, `${revision}: later $C001 accepted`);
    rise(mapper);
    assert.equal(mapper.irqCounter, 5, `${revision}: later reload works`);
  }
  {
    const mc = mapperFor({ nes2: true, submapper: 3 });
    mc.cpuWrite(0xc000, 5);
    mc.cpuWrite(0xc001, 0);
    mc.cpuWrite(0xe001, 0);
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000); // first falling edge reloads
    assert.equal(mc.irqCounter, 5);
    mc.cpuWrite(0xc001, 0);
    assert.equal(mc.mcAccPrescaler, 0, 'MC-ACC $C001 resets prescaler');
    assert.equal(mc.irqReload, true, 'MC-ACC has no reload lockout');
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000);
    assert.equal(mc.irqCounter, 5, 'MC-ACC reloads again on first falling edge after $C001');
  }

  // A12 filter: A/B/C require A12 low for three M2 falling edges; MC-ACC
  // uses falling edges through a divide-by-eight prescaler.
  for (const { submapper, revision } of expected.filter((entry) => entry.revision !== 'MC-ACC')) {
    const mapper = mapperFor({ nes2: true, submapper });
    mapper.cpuWrite(0xc000, 5);
    mapper.cpuWrite(0xc001, 0);
    mapper.cpuWrite(0xe001, 0);
    mapper.advanceCpuCycles(1); // m2Observed = true, A12 low for 1 cycle
    mapper.advanceCpuCycles(2); // 3 low M2 edges
    mapper.ppuRead(0x1000); // rising edge after filter -> reload 5
    assert.equal(mapper.irqCounter, 5, `${revision}: filtered rising edge clocks`);
    mapper.ppuRead(0x0000); // A12 low
    mapper.advanceCpuCycles(1); // only one low M2 edge
    mapper.ppuRead(0x1000); // short low pulse must not clock
    assert.equal(mapper.irqCounter, 5, `${revision}: short A12 low filtered out`);
    mapper.ppuRead(0x0000);
    mapper.advanceCpuCycles(3);
    mapper.ppuRead(0x1000);
    assert.equal(mapper.irqCounter, 4, `${revision}: three M2 lows allow clocking`);
  }
  // Legacy direct mapper calls without M2 observation keep immediate edges.
  {
    const legacy = mapperFor({ nes2: true, submapper: 0 });
    legacy.cpuWrite(0xc000, 2);
    legacy.cpuWrite(0xc001, 0);
    legacy.cpuWrite(0xe001, 0);
    legacy.ppuRead(0x0000);
    legacy.ppuRead(0x1000);
    assert.equal(legacy.m2Observed, false);
    assert.equal(legacy.irqCounter, 2, 'direct mapper unit calls clock immediately');
  }
  {
    const mc = mapperFor({ nes2: true, submapper: 3 });
    mc.cpuWrite(0xc000, 2);
    mc.cpuWrite(0xc001, 0);
    mc.cpuWrite(0xe001, 0);
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000); // falling edge 1 -> clocks reload 2
    assert.equal(mc.mcAccPrescaler, 1);
    assert.equal(mc.irqCounter, 2);
    for (let edge = 2; edge <= 7; edge++) {
      mc.ppuRead(0x1000);
      mc.ppuRead(0x0000);
      assert.equal(mc.mcAccPrescaler, edge);
      assert.equal(mc.irqCounter, 2, `MC-ACC falling edge ${edge} does not clock counter`);
    }
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000); // falling edge 8 resets prescaler, no counter clock
    assert.equal(mc.mcAccPrescaler, 0);
    assert.equal(mc.irqCounter, 2);
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000); // next first edge clocks counter 2 -> 1
    assert.equal(mc.mcAccPrescaler, 1);
    assert.equal(mc.irqCounter, 1);
  }
  // Revision C has hard-wired mirroring; A/B still honour $A000.
  {
    const c = mapperFor({ nes2: true, submapper: 2, mirroring: 'vertical' });
    c.cpuWrite(0xa000, 1);
    c.cpuWrite(0xa000, 8);
    assert.equal(c.mirroring, 'vertical', 'C: hard-wired mirroring ignores $A000');
    for (const submapper of [4, 0]) {
      const mapper = mapperFor({ nes2: true, submapper, mirroring: 'vertical' });
      mapper.cpuWrite(0xa000, 1);
      assert.equal(mapper.mirroring, 'horizontal', `submapper ${submapper} $A000 changes mirroring`);
      mapper.cpuWrite(0xa000, 0);
      assert.equal(mapper.mirroring, 'vertical');
    }
  }
  // New mapper state fields survive save/load.
  {
    const mapper = mapperFor({ nes2: true, submapper: 0 });
    mapper.cpuWrite(0xc000, 4);
    mapper.cpuWrite(0xc001, 0);
    mapper.cpuWrite(0xe001, 0);
    mapper.advanceCpuCycles(2);
    mapper.ppuRead(0x1000);
    const state = JSON.parse(JSON.stringify(mapper.saveState()));
    for (const field of ['reloadLocked', 'lastA12', 'a12LowCycles', 'm2Observed', 'mcAccPrescaler']) {
      assert.ok(Object.prototype.hasOwnProperty.call(state, field), `saveState includes ${field}`);
    }
    const clone = new Mapper4(cartridgeFor({ nes2: true, submapper: 0 }));
    clone.loadState(state);
    assert.deepEqual(clone.saveState(), state);
  }
});

function collectFrames(sys, frames) {
  const apu = sys.apu;
  let latest = null;
  apu.drainSamples = function drainSamplesCapture() {
    const out = Float32Array.from(this.sampleBuffer);
    this.sampleBuffer.length = 0;
    latest = out;
    return out;
  };
  const result = [];
  try {
    for (let frame = 0; frame < frames; frame++) {
      latest = null;
      sys.runFrame();
      assert.ok(latest, `frame ${frame}: drained samples`);
      result.push({ samples: latest, hash: hashNesState(sys.serializeState()) });
    }
  } finally {
    delete apu.drainSamples;
  }
  return result;
}

test('MMC3 IRQ revisions A/B/C/MC-ACC: 120-frame save-state round from a pending IRQ', () => {
  for (const [label, file] of [
    ['A', 'polycore-mmc3-rev-a.nes'],
    ['B', 'polycore-mmc3-rev-b.nes'],
    ['C', 'polycore-mmc3-rev-c.nes'],
    ['MC-ACC', 'polycore-mmc3-mcacc.nes'],
  ]) {
    const { sys, bytes } = loadRom(file, { headless: true });
    for (let i = 0; i < 2; i++) sys.runFrame();
    let guard = 0;
    while (!sys.mapper.irqPending) {
      sys.step();
      if (++guard > 200000) throw new Error(`${label}: pending IRQ save point not reached`);
    }
    assert.equal(sys.mapper.irqPending, true, `${label}: IRQ pending at save`);
    const info = {
      startFrameCount: sys.frameCount,
      irqCount: sys.ram[0x10],
      irqCounter: sys.mapper.irqCounter,
    };
    sys.apu.drainSamples();
    const state = JSON.parse(JSON.stringify(sys.serializeState()));
    assert.equal(state.version, 2);
    assert.equal(state.block.tag, 'NES2');
    const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
    restored.deserializeState(state);
    assert.equal(restored.mapper.irqPending, true, `${label}: pending IRQ restored`);
    assert.equal(hashNesState(restored.serializeState()), hashNesState(sys.serializeState()), `${label}: restored state hash matches`);

    const framesOriginal = collectFrames(sys, 120);
    const framesRestored = collectFrames(restored, 120);
    assert.equal(framesOriginal.length, 120);
    assert.equal(framesRestored.length, 120);
    let totalSamples = 0;
    let audibleSamples = 0;
    for (let frame = 0; frame < 120; frame++) {
      const a = framesOriginal[frame];
      const b = framesRestored[frame];
      assert.equal(a.hash, b.hash, `${label}: frame ${frame} state hash`);
      assert.equal(a.samples.length, b.samples.length, `${label}: frame ${frame} sample count`);
      for (let i = 0; i < a.samples.length; i++) {
        assert.ok(Object.is(a.samples[i], b.samples[i]), `${label}: frame ${frame} sample ${i}`);
        if (Math.abs(a.samples[i]) > 1e-7) audibleSamples += 1;
      }
      totalSamples += a.samples.length;
    }
    assert.ok(totalSamples > 80000, `${label}: 120 frames produced samples (${totalSamples})`);
    assert.ok(audibleSamples > 1000, `${label}: audio output is non-silent (${audibleSamples})`);
    assert.equal(sys.frameCount, info.startFrameCount + 120, `${label}: exactly 120 frames advanced`);
    assert.equal(restored.frameCount, sys.frameCount, `${label}: frame counters match`);
    assert.equal(hashNesState(restored.serializeState()), hashNesState(sys.serializeState()), `${label}: final state hash matches`);
    assert.equal(sys.ram[0x03], 0xd0, `${label}: ROM reached final marker after restore`);
    assert.ok(sys.ram[0x10] > info.irqCount, `${label}: IRQ handler advanced after restore (${info.irqCount} -> ${sys.ram[0x10]})`);
    assert.equal(sys.mapper.irqRevision, restored.mapper.irqRevision, `${label}: revision preserved`);
  }
});

test('Mapper 247 remains a documented "nicht bestimmbar" fallback, not an approximate board claim', () => {
  const { sys, cartridge } = loadRom('polycore-mapper247-banking.nes', { headless: true });
  assert.equal(cartridge.mapperId, 247);
  assert.equal(sys.mapper.name, 'Multicart (undocumented 247)');
  assert.equal(sys.mapper.name.toLowerCase().includes('approximate'), false);
  assert.equal(sys.mapper.busConflicts, false);
  assert.equal('irqLine' in sys.mapper, true);
  assert.equal(sys.mapper.irqLine, false);
  assert.equal(sys.mapper.saveState().version, 1);
  assert.equal(typeof sys.mapper.saveState().irq, 'undefined');

  // Deterministic fallback register semantics: low nibble = 32 KiB PRG bank,
  // high nibble = 8 KiB CHR bank, modulo available banks; PRG RAM persists.
  const prg = new Uint8Array(4 * 32768).fill(0xff);
  for (let bank = 0; bank < 4; bank++) prg[bank * 32768] = 0x40 + bank;
  const chr = new Uint8Array(4 * 8192).fill(0xff);
  for (let bank = 0; bank < 4; bank++) chr[bank * 8192] = 0x80 + bank;
  const cart = new NesCartridge(parseInes(makeInesRom({ mapper: 247, prg, chr, mirroring: 'vertical' })));
  const mapper = createMapper(cart);
  assert.equal(mapper.name, 'Multicart (undocumented 247)');
  mapper.cpuWrite(0x8000, 0x31);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  mapper.cpuWrite(0xffff, 0x40); // 4 and 4 both wrap modulo 4
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x80);
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  const saved = JSON.parse(JSON.stringify(mapper.saveState()));
  const clone = createMapper(cart);
  clone.loadState(saved);
  assert.deepEqual(clone.saveState(), saved);
});
