import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { makeInesRom } from '../helpers/fixtures.js';
import {
  Mapper85,
  VRC7_DATA_DELAY_CYCLES,
  VRC7_SELECT_DELAY_CYCLES,
  VRC7_BUILTIN_PATCH_COUNT,
  VRC7_CHANNEL_COUNT,
  VRC7_CUSTOM_PATCH_REGISTERS,
  VRC7_MULTIPLIER_TABLE,
  VRC7_OPERATOR_COUNT,
  VRC7_PATCH_COUNT,
  VRC7_PATCH_ROM,
  VRC7_SAMPLE_RATE,
  decodeVrc7Patch,
} from '../../systems/nes/Mapper85.js';

function patternPrg(kib = 128) {
  const prg = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < prg.length / 8192; bank++) {
    prg.fill((0x20 + bank) & 0xff, bank * 8192, (bank + 1) * 8192);
  }
  return prg;
}

function markerChr(kib = 64) {
  const chr = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < chr.length / 1024; bank++) {
    chr.fill((0x40 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

function makeCartridge(options = {}) {
  const rom = makeInesRom({
    mapper: 85,
    prg: patternPrg(128),
    chr: markerChr(64),
    mirroring: 'vertical',
    ...options,
  });
  return new NesCartridge(parseInes(rom));
}

function audioWrite(mapper, reg, value) {
  mapper.cpuWrite(0x9010, reg);
  mapper.advanceCpuCycles(VRC7_SELECT_DELAY_CYCLES);
  mapper.cpuWrite(0x9030, value);
  mapper.advanceCpuCycles(VRC7_DATA_DELAY_CYCLES);
}

function configureCustomPatch(mapper) {
  // Modulator/carrier: sustain + multiplier x1, max modulator level,
  // sine waveforms, feedback 0, fast attack, slow decay, quick release.
  const patch = [0x21, 0x21, 0x00, 0x00, 0xf0, 0xf0, 0x00, 0x0f];
  for (let i = 0; i < patch.length; i++) audioWrite(mapper, i, patch[i]);
}

function configureChannel(mapper, ch, { low, highOctave = 4, trigger = true, instrument = 0, volume = 0 } = {}) {
  audioWrite(mapper, 0x10 + ch, low);
  audioWrite(mapper, 0x20 + ch, ((highOctave & 7) << 1) | 0x01 | (trigger ? 0x10 : 0));
  audioWrite(mapper, 0x30 + ch, ((instrument & 0x0f) << 4) | (volume & 0x0f));
}

test('Round 14 VRC7 hardware shape: six 2-op FM channels, 15 built-in patches, custom 8-byte patch and constants', () => {
  // The real VRC7 (YM2413/OPLL derivative) has six 2-operator FM channels
  // (12 operators), 15 hardwired patches plus instrument 0 custom patch, and
  // eight custom patch registers ($00-$07). The task wording ('eight
  // channels, six operator sets') does not match the silicon; this mapper
  // follows NESdev.
  assert.equal(VRC7_CHANNEL_COUNT, 6);
  assert.equal(VRC7_OPERATOR_COUNT, 12);
  assert.equal(VRC7_PATCH_COUNT, 16);
  assert.equal(VRC7_BUILTIN_PATCH_COUNT, 15);
  assert.equal(VRC7_CUSTOM_PATCH_REGISTERS, 8);
  assert.equal(VRC7_SAMPLE_RATE, 49716);
  assert.equal(VRC7_PATCH_ROM.length, 16);
  assert.deepEqual(Array.from(VRC7_PATCH_ROM[1]), [0x03, 0x21, 0x05, 0x06, 0xe8, 0x81, 0x42, 0x27]);
  assert.deepEqual(Array.from(VRC7_PATCH_ROM[0x0f]), [0x21, 0x72, 0x0d, 0x00, 0xc1, 0xd5, 0x56, 0x06]);
  assert.deepEqual(VRC7_MULTIPLIER_TABLE.slice(0, 4), [0.5, 1, 2, 3]);
  assert.equal(VRC7_MULTIPLIER_TABLE[15], 15);
  const decoded = decodeVrc7Patch([0x03, 0x21, 0x05, 0x06, 0xe8, 0x81, 0x42, 0x27]);
  assert.equal(decoded.modulator.multiplier, 3);
  assert.equal(decoded.carrier.multiplier, 1);
  assert.equal(decoded.modulator.outputLevel, 5);
  assert.equal(decoded.carrier.feedback, 6);
  assert.equal(decoded.carrier.waveform, 0);
  assert.equal(decoded.carrier.sustain, true);
  assert.equal(decoded.modulator.attackRate, 0x0e);
  assert.equal(decoded.carrier.decayRate, 0x01);

  // Constructor validation.
  const cartridge = makeCartridge();
  const mapper = new Mapper85(cartridge);
  assert.equal(mapper.name, 'VRC7');
  assert.equal(mapper.variant, 'VRC7');
  assert.equal(mapper.prgBanks, 16);
  assert.equal(mapper.chrBanks, 64);
  assert.equal(mapper.audioMix.vrc7Channels.length, 6);
  assert.equal(mapper.irqLine, false);

  const misalignedPrg = makeCartridge();
  misalignedPrg.prgRom = new Uint8Array(8192 + 512);
  assert.throws(() => new Mapper85(misalignedPrg), /8 KiB banks/);
  const smallPrg = makeCartridge();
  smallPrg.prgRom = new Uint8Array(8192);
  assert.throws(() => new Mapper85(smallPrg), /at least 32 KiB/);
  const bigPrg = makeCartridge();
  bigPrg.prgRom = new Uint8Array(0x80000 + 8192);
  assert.throws(() => new Mapper85(bigPrg), /at most 512 KiB PRG ROM/);
  const misalignedChr = makeCartridge();
  misalignedChr.hasChrRam = false;
  misalignedChr.chrRom = new Uint8Array(1024 + 512);
  assert.throws(() => new Mapper85(misalignedChr), /CHR ROM in 1 KiB banks/);
  const bigChr = makeCartridge();
  bigChr.hasChrRam = false;
  bigChr.chrRom = new Uint8Array(0x40000 + 1024);
  assert.throws(() => new Mapper85(bigChr), /at most 256 KiB CHR ROM/);
});

test('Round 14 VRC7: PRG/CHR banking on A3/A4 wirings, mirroring, PRG RAM protection and variants', () => {
  const mapper = new Mapper85(makeCartridge());
  assert.equal(mapper.mirroring, 'vertical');

  // PRG 8 KiB windows: $8000/$A000/$C000 switchable, $E000 fixed last.
  assert.equal(mapper.cpuRead(0x8000), 0x20);
  assert.equal(mapper.cpuRead(0xa000), 0x20);
  assert.equal(mapper.cpuRead(0xc000), 0x20);
  assert.equal(mapper.cpuRead(0xe000), 0x2f, 'last 8 KiB bank fixed at $E000');
  mapper.cpuWrite(0x8000, 0x03);
  mapper.cpuWrite(0x8010, 0x05); // VRC7a A4 register select
  mapper.cpuWrite(0x9000, 0x07);
  assert.equal(mapper.cpuRead(0x8000), 0x23);
  assert.equal(mapper.cpuRead(0xa000), 0x25);
  assert.equal(mapper.cpuRead(0xc000), 0x27);
  assert.equal(mapper.cpuRead(0xe000), 0x2f);
  mapper.cpuWrite(0x8008, 0x04); // VRC7b A3 select for PRG 1
  assert.equal(mapper.cpuRead(0xa000), 0x24);
  mapper.cpuWrite(0x9000, 0x3f);
  assert.equal(mapper.cpuRead(0xc000), 0x2f, '6-bit bank wraps modulo 16 banks');
  mapper.cpuWrite(0x8000, 0x0f);
  assert.equal(mapper.cpuRead(0x8000), 0x2f);

  // CHR 1 KiB windows, mixing A3/A4 writes and checking every window.
  const chrWrites = [
    [0xa000, 1],
    [0xa010, 2],
    [0xb000, 3],
    [0xb008, 4],
    [0xc000, 5],
    [0xc010, 6],
    [0xd000, 7],
    [0xd010, 8],
  ];
  for (const [address, bank] of chrWrites) mapper.cpuWrite(address, bank);
  for (let window = 0; window < 8; window++) {
    assert.equal(mapper.ppuRead(window * 0x400), (0x40 + window + 1) & 0xff, `CHR window ${window}`);
  }
  assert.equal(mapper.ppuRead(0x1fff), (0x40 + 8) & 0xff);
  mapper.cpuWrite(0xa000, 0xff);
  assert.equal(mapper.ppuRead(0x0000), (0x40 + 63) & 0xff, 'CHR bank wraps modulo 64');

  // Mirroring control $E000 bits 0-1.
  mapper.cpuWrite(0xe000, 0x01);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xe000, 0x02);
  assert.equal(mapper.mirroring, 'single');
  mapper.cpuWrite(0xe000, 0x03);
  assert.equal(mapper.mirroring, 'single-high');
  mapper.cpuWrite(0xe000, 0x00);
  assert.equal(mapper.mirroring, 'vertical');

  // PRG RAM protection: $E000 bit 7 off -> open bus/no writes; on -> 8 KiB.
  let openBus = 0x5a;
  mapper.openBus = () => openBus;
  mapper.cpuWrite(0x6000, 0x77);
  assert.equal(mapper.cpuRead(0x6000), 0x5a, 'protected PRG RAM reads open bus');
  assert.equal(mapper.cartridge.prgRam[0], 0);
  mapper.cpuWrite(0xe000, 0x80);
  assert.equal(mapper.cpuRead(0x6000), 0x00, 'enabled PRG RAM starts zeroed');
  mapper.cpuWrite(0x6000, 0x77);
  assert.equal(mapper.cpuRead(0x6000), 0x77);
  mapper.cpuWrite(0x7fff, 0x99);
  assert.equal(mapper.cpuRead(0x7fff), 0x99);
  mapper.cpuWrite(0x6000, 0x33);
  assert.equal(mapper.cpuRead(0x6000), 0x33, 'PRG RAM is fixed at $6000-$7FFF');
  openBus = 0xaa;
  mapper.cpuWrite(0xe000, 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0xaa, 're-protected RAM returns to open bus');

  // CHR RAM boards still bank and permit writes through the mapped window.
  const ramMapper = new Mapper85(makeCartridge({ chr: new Uint8Array(0), nes2: true, chrRamShift: 8 }));
  assert.equal(ramMapper.chrBanks, Math.max(1, Math.floor(ramMapper.cartridge.chrRam.length / 1024)));
  ramMapper.cpuWrite(0xc000, 0);
  ramMapper.cpuWrite(0xc010, 1);
  ramMapper.ppuWrite(0x1000, 0xab);
  assert.equal(ramMapper.ppuRead(0x1000), 0xab, 'CHR RAM window 0 writes/reads mapped bank 0');
  ramMapper.ppuWrite(0x1400, 0xcd);
  assert.equal(ramMapper.ppuRead(0x1400), 0xcd, 'CHR RAM window 1 writes/reads mapped bank 1');
  assert.equal(ramMapper.ppuRead(0x1000), 0xab, 'CHR RAM windows stay independent');

  // Board variants from NES 2.0 submapper.
  const vrc7b = new Mapper85(makeCartridge({ nes2: true, submapper: 1 }));
  assert.equal(vrc7b.variant, 'VRC7b');
  assert.equal(vrc7b.audioSupported, false, 'VRC7b has no audio resonator');
  const vrc7a = new Mapper85(makeCartridge({ nes2: true, submapper: 2 }));
  assert.equal(vrc7a.variant, 'VRC7a');
  assert.equal(vrc7a.audioSupported, true);
});

test('Round 14 VRC7: VRC7b latches audio writes but has no resonator clock', () => {
  const mapper = new Mapper85(makeCartridge({ nes2: true, submapper: 1 }));
  configureCustomPatch(mapper);
  for (let ch = 0; ch < 6; ch++) {
    configureChannel(mapper, ch, { low: ch * 32, highOctave: 4, instrument: 0, volume: 0 });
  }
  mapper.advanceCpuCycles(5000);
  // VRC7b has the A5 sound registers wired, so writes latch as on VRC7a...
  assert.deepEqual(Array.from(mapper.audio.patchBytes), [0x21, 0x21, 0x00, 0x00, 0xf0, 0xf0, 0x00, 0x0f]);
  for (let ch = 0; ch < 6; ch++) {
    assert.equal(mapper.audio.channels[ch].trigger, true);
    assert.equal(mapper.audio.channels[ch].regFreqLow, ch * 32);
  }
  assert.equal(mapper.audio.channels[0].regInstrumentVolume, 0);
  // ...but without the ceramic resonator the OPLL never clocks and stays silent.
  assert.equal(mapper.audio.sampleAccumulator, 0);
  assert.deepEqual(mapper.audioMix.vrc7Channels, [0, 0, 0, 0, 0, 0]);
  assert.equal(mapper.audioMix.vrc7Mix, 0);
  assert.equal(mapper.audioMix.vrc7Level, 0);
  assert.equal(mapper.audioLevel, 0);
  assert.equal(mapper.audioRejectedWrites, 0);
  // $E000 bit 6 clears the latched registers on VRC7b too.
  mapper.cpuWrite(0xe000, 0x41);
  assert.deepEqual(Array.from(mapper.audio.patchBytes), [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(mapper.audio.channels[0].trigger, false);
});

test('Round 14 VRC7: VRC IRQ latch/control/ack in cycle and scanline modes plus save state', () => {
  const mapper = new Mapper85(makeCartridge());
  // Cycle mode: latch $FC, control M=1 E=1 A=0, four cycles wrap to pending.
  mapper.cpuWrite(0xe008, 0xfc);
  mapper.cpuWrite(0xf000, 0x06);
  assert.equal(mapper.irqCounter, 0xfc);
  assert.equal(mapper.irqPrescaler, 341);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xfd);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.irqCounter, 0xff);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xfc, 'wrap reloads latch');
  assert.equal(mapper.irqLine, true);
  // Acknowledge with A=0 disables further IRQs and clears pending.
  mapper.cpuWrite(0xf008, 0x00);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnable, false);
  mapper.advanceCpuCycles(10);
  assert.equal(mapper.irqCounter, 0xfc, 'disabled counter does not clock');
  // A4-selected acknowledge mirror ($F010) works too.
  mapper.cpuWrite(0xe010, 0xff);
  mapper.cpuWrite(0xf010, 0x00);
  assert.equal(mapper.irqLatch, 0xff);

  // Scanline mode: prescaler starts at 341 (114/114/113 cadence).
  const scan = new Mapper85(makeCartridge());
  scan.cpuWrite(0xe008, 0x00);
  scan.cpuWrite(0xf000, 0x02); // M=0, E=1, A=0
  scan.cpuWrite(0xf000, 0x02); // reset prescaler/counter
  scan.advanceCpuCycles(113);
  assert.equal(scan.irqCounter, 0, 'no counter clock before 114 CPU cycles');
  scan.advanceCpuCycles(1);
  assert.equal(scan.irqCounter, 1, 'first clock at 114 CPU cycles');
  scan.advanceCpuCycles(113);
  assert.equal(scan.irqCounter, 1, 'second clock not before 228 CPU cycles');
  scan.advanceCpuCycles(1);
  assert.equal(scan.irqCounter, 2, 'second clock at 228 CPU cycles');
  scan.advanceCpuCycles(112);
  assert.equal(scan.irqCounter, 2, 'third clock not before 341 CPU cycles');
  scan.advanceCpuCycles(1);
  assert.equal(scan.irqCounter, 3, 'third clock after 113 more cycles (114/114/113 cadence)');
  assert.equal(scan.irqLine, false);
  // Control write with E set reloads counter, resets prescaler, clears pending.
  scan.cpuWrite(0xf000, 0x02);
  assert.equal(scan.irqCounter, 0);
  assert.equal(scan.irqPrescaler, 341);
  // A=1 acknowledge behavior: ack copies A into E.
  const ack = new Mapper85(makeCartridge());
  ack.cpuWrite(0xe008, 0xfd);
  ack.cpuWrite(0xf000, 0x07); // M=1 E=1 A=1
  ack.advanceCpuCycles(3);
  assert.equal(ack.irqLine, true);
  ack.cpuWrite(0xf008, 0x00);
  assert.equal(ack.irqLine, false);
  assert.equal(ack.irqEnable, true, 'A=1 keeps IRQ enabled after acknowledge');
  ack.advanceCpuCycles(256);
  assert.equal(ack.irqLine, true, 'repeats after another wrap');

  // Save/load keeps IRQ state and banks/mirroring.
  const saved = new Mapper85(makeCartridge());
  saved.cpuWrite(0x8000, 2);
  saved.cpuWrite(0xa008, 5);
  saved.cpuWrite(0xe000, 0x81);
  saved.cpuWrite(0x6000, 0x42);
  saved.cpuWrite(0xe008, 0xf0);
  saved.cpuWrite(0xf000, 0x06);
  saved.advanceCpuCycles(2);
  const state = JSON.parse(JSON.stringify(saved.saveState()));
  const restored = new Mapper85(makeCartridge());
  restored.openBus = () => 0;
  restored.cartridge.prgRam.set(saved.cartridge.prgRam);
  restored.loadState(state);
  assert.equal(restored.mirroring, 'horizontal');
  assert.equal(restored.cpuRead(0x8000), 0x22);
  assert.equal(restored.ppuRead(0x0400), 0x45, 'CHR window 1 uses restored bank 5');
  assert.equal(restored.cpuRead(0x6000), 0x42);
  assert.equal(restored.irqLatch, 0xf0);
  assert.equal(restored.irqCounter, saved.irqCounter);
  assert.equal(restored.irqPrescaler, saved.irqPrescaler);
  assert.equal(restored.irqEnable, true);
  saved.advanceCpuCycles(300);
  restored.advanceCpuCycles(300);
  assert.equal(restored.irqCounter, saved.irqCounter);
  assert.equal(restored.irqLine, saved.irqLine);
});

test('Round 14 VRC7 audio: custom patch registers, six FM channels, built-in instruments, key-off and test register', () => {
  const mapper = new Mapper85(makeCartridge());
  assert.equal(mapper.audioMix.vrc7Channels.length, 6);
  assert.equal(mapper.audioMix.vrc7Mix, 0);
  configureCustomPatch(mapper);
  assert.deepEqual(Array.from(mapper.audio.patchBytes), [0x21, 0x21, 0x00, 0x00, 0xf0, 0xf0, 0x00, 0x0f]);

  // Configure all six channels with the custom patch and distinct frequencies.
  for (let ch = 0; ch < 6; ch++) {
    configureChannel(mapper, ch, { low: ch * 32, highOctave: 4, instrument: 0, volume: 0 });
  }
  const peaks = new Array(6).fill(0);
  for (let step = 0; step < 60; step++) {
    mapper.advanceCpuCycles(500);
    const mix = mapper.audioMix;
    for (let ch = 0; ch < 6; ch++) {
      peaks[ch] = Math.max(peaks[ch], Math.abs(mix.vrc7Channels[ch]));
    }
  }
  for (let ch = 0; ch < 6; ch++) {
    assert.ok(peaks[ch] > 0.01, `FM channel ${ch} produces output (${peaks[ch]})`);
    assert.ok(peaks[ch] <= 15.000001);
  }
  const mix = mapper.audioMix;
  const sum = mix.vrc7Channels.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(mix.vrc7Mix - sum / 6) < 1e-12, 'vrc7Mix is the signed channel mean');
  assert.ok(mix.vrc7ActiveChannels >= 1);
  assert.ok(mix.vrc7Level > 0);
  assert.equal(mapper.audioLevel, mapper.audioMix.vrc7Mix);
  assert.ok(Number.isFinite(mapper.audio.sampleAccumulator));
  assert.ok(mapper.audio.sampleAccumulator >= 0 && mapper.audio.sampleAccumulator < 36);

  // Custom patch bytes change the waveform deterministically, and carrier
  // feedback/noise-like FFF changes subsequent output.
  const before = [];
  for (let i = 0; i < 10; i++) {
    mapper.advanceCpuCycles(36);
    before.push(mapper.audioMix.vrc7Channels[0]);
  }
  // Key-off channel 0: carrier enters release and reaches silent eventually.
  audioWrite(mapper, 0x20, (4 << 1) | 0x01); // trigger bit cleared, same octave/fnum
  assert.equal(mapper.audio.channels[0].trigger, false);
  assert.equal(mapper.audio.channels[0].envelope.car.stage, 'release');
  mapper.advanceCpuCycles(20000); // > 177 ticks release at rate 15
  assert.equal(mapper.audio.channels[0].envelope.car.stage, 'off');
  assert.equal(mapper.audioMix.vrc7Channels[0], 0, 'released channel is silent');
  configureChannel(mapper, 0, { low: 0, highOctave: 4, instrument: 0, volume: 0 });
  mapper.advanceCpuCycles(5000);
  assert.ok(Math.abs(mapper.audioMix.vrc7Channels[0]) > 0.005 || mapper.audio.channels[0].envelope.car.level > 0.5);

  // Built-in instrument 1 (Buzzy Bell) is playable on channel 1 with its own
  // hardwired patch and produces deterministic output over time.
  const builtin = new Mapper85(makeCartridge());
  configureChannel(builtin, 1, { low: 0, highOctave: 4, instrument: 1, volume: 0 });
  let builtinPeak = 0;
  for (let step = 0; step < 80; step++) {
    builtin.advanceCpuCycles(500);
    builtinPeak = Math.max(builtinPeak, Math.abs(builtin.audioMix.vrc7Channels[1]));
  }
  assert.ok(builtinPeak > 0.005, `built-in patch produces output (${builtinPeak})`);
  assert.equal(builtin.audio.channels[1].currentPatch().carrier.multiplier, 1);
  assert.equal(builtin.audio.channels[1].instrument, 1);

  // Patch custom instrument 0 registers $00-$07 are independent from the ROM.
  const custom = new Mapper85(makeCartridge());
  audioWrite(custom, 0x00, 0x21);
  audioWrite(custom, 0x01, 0x21);
  audioWrite(custom, 0x02, 0x00);
  audioWrite(custom, 0x03, 0x07); // feedback 7
  audioWrite(custom, 0x04, 0xf0);
  audioWrite(custom, 0x05, 0xf0);
  audioWrite(custom, 0x06, 0x00);
  audioWrite(custom, 0x07, 0x00);
  assert.equal(custom.audio.patchBytes[3], 0x07);
  configureChannel(custom, 0, { low: 64, highOctave: 4, instrument: 0, volume: 0 });
  custom.advanceCpuCycles(10000);
  assert.ok(Number.isFinite(custom.audioMix.vrc7Mix));
  assert.ok(custom.audioMix.vrc7Level > 0);

  // Test register $0F bit 2 holds/resets phases -> constant DC output (the
  // real VRC7 debug latch; the analog AC coupling is outside this core);
  // clearing resumes oscillation. Without feedback the held phase maps to a
  // fixed sample value.
  audioWrite(custom, 0x03, 0x00);
  audioWrite(custom, 0x0f, 0x04);
  custom.advanceCpuCycles(100);
  const heldMix = custom.audioMix.vrc7Mix;
  const heldChannels = [...custom.audioMix.vrc7Channels];
  for (let step = 0; step < 60; step++) custom.advanceCpuCycles(500);
  assert.equal(custom.audioMix.vrc7Mix, heldMix, 'phase-hold test bit freezes FM output');
  assert.deepEqual(custom.audioMix.vrc7Channels, heldChannels);
  audioWrite(custom, 0x0f, 0x00);
  let resumed = 0;
  for (let step = 0; step < 40; step++) {
    custom.advanceCpuCycles(500);
    resumed = Math.max(resumed, Math.abs(custom.audioMix.vrc7Channels[0]));
  }
  assert.ok(resumed > 0.005, 'clearing test register resumes audio');

  // Address $9010 selects, $9030 writes; values written to ignored indices do
  // not disturb patches/channels.
  audioWrite(mapper, 0x0e, 0xff); // rhythm/test-ish index ignored
  audioWrite(mapper, 0x3f, 0xff); // out of channel range ignored
  assert.equal(mapper.audio.patchBytes[0], 0x21);
});

test('Round 14 VRC7 audio reset ($E000 bit 6), mute gating and deterministic save/load', () => {
  const mapper = new Mapper85(makeCartridge());
  configureCustomPatch(mapper);
  configureChannel(mapper, 0, { low: 0, highOctave: 4, instrument: 0, volume: 3 });
  mapper.advanceCpuCycles(7000);
  assert.ok(mapper.audioMix.vrc7Level > 0, 'audio active before reset');

  // Save complete state mid-note for deterministic restore test.
  mapper.cpuWrite(0x8000, 0x03);
  mapper.cpuWrite(0xa000, 0x07);
  mapper.cpuWrite(0xe000, 0x81); // WRAM on, horizontal mirroring, audio on
  mapper.advanceCpuCycles(1234);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  const restored = new Mapper85(makeCartridge());
  restored.openBus = () => 0;
  restored.loadState(state);
  assert.equal(restored.cpuRead(0x8000), 0x23);
  assert.equal(restored.ppuRead(0x0000), (0x40 + 7) & 0xff);
  assert.equal(restored.mirroring, 'horizontal');
  mapper.advanceCpuCycles(1600);
  restored.advanceCpuCycles(1600);
  assert.deepEqual(restored.audioMix.vrc7Channels, mapper.audioMix.vrc7Channels);
  assert.equal(restored.audioMix.vrc7Mix, mapper.audioMix.vrc7Mix);
  assert.equal(restored.audioMix.vrc7Level, mapper.audioMix.vrc7Level);
  const state2 = JSON.parse(JSON.stringify(restored.saveState()));
  assert.equal(state2.controlFlags, 0x81);
  assert.equal(state2.mirroring, 'horizontal');

  // Writing $E000 bit 6 resets audio registers and silences; $9010/$9030 are
  // ignored while bit 6 remains set.
  mapper.cpuWrite(0xe000, 0xc1); // WRAM on, audio reset bit 6, horizontal
  assert.equal(mapper.audioMuted, true);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.audioMix.vrc7Mix, 0);
  assert.equal(mapper.audioMix.vrc7Level, 0);
  assert.deepEqual(Array.from(mapper.audio.patchBytes), new Array(8).fill(0));
  assert.equal(mapper.audio.registerSelect, 0);
  mapper.cpuWrite(0x9010, 0x30);
  mapper.advanceCpuCycles(VRC7_SELECT_DELAY_CYCLES);
  mapper.cpuWrite(0x9030, 0xff);
  mapper.advanceCpuCycles(VRC7_DATA_DELAY_CYCLES);
  assert.equal(mapper.audio.registerSelect, 0, '$9010 ignored while reset bit is set');
  assert.equal(mapper.audio.channels[0].regInstrumentVolume, 0, '$9030 ignored while reset bit is set');
  // Clear bit 6: unmuted, registers stay cleared until rewritten, audio works.
  mapper.cpuWrite(0xe000, 0x81);
  assert.equal(mapper.audioMuted, false);
  configureCustomPatch(mapper);
  configureChannel(mapper, 0, { low: 0, highOctave: 4, instrument: 0, volume: 0 });
  let peak = 0;
  for (let i = 0; i < 40; i++) {
    mapper.advanceCpuCycles(500);
    peak = Math.max(peak, Math.abs(mapper.audioMix.vrc7Channels[0]));
  }
  assert.ok(peak > 0.005, 'audio works again after clearing $E000 bit 6');
  assert.equal(mapper.mirroring, 'horizontal', 'bit 6 does not affect mirroring bits');
});
