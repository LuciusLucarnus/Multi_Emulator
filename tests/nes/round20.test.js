import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Nes,
  Mapper18,
  Mapper18Adpcm,
  defaultSs88006AdpcmRom,
  Mapper22,
  Mapper69,
  Mapper85,
  VRC2A_CHR_SHIFT,
  VRC7_SELECT_DELAY_CYCLES,
  VRC7_DATA_DELAY_CYCLES,
  SS88006_ADPCM_CPU_CLOCK,
  SS88006_ADPCM_SAMPLE_RATE,
  SS88006_ADPCM_RESET_CYCLES,
  SS88006_ADPCM_START_INHIBIT_CYCLES,
  SS88006_ADPCM_SAMPLE_COUNT,
  SS88006_ADPCM_SAMPLE_BYTES,
  SS88006_ADPCM_STATE_TABLE,
  SS88006_ADPCM_STEP_TABLE,
  Sunsoft5bAudio,
  mixChannels,
  mixExpansionAudio,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  buildMapper22Rom,
  buildMapper22ChrRom,
  buildVrc2bRom,
  buildVrc2cRom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function patternPrg(banks8k, base = 0x40) {
  const prg = new Uint8Array(banks8k * 8192);
  for (let bank = 0; bank < banks8k; bank++) {
    prg.fill((base + bank) & 0xff, bank * 8192, (bank + 1) * 8192);
  }
  return prg;
}

function markerChr(banks1k, base = 0x80) {
  const chr = new Uint8Array(banks1k * 1024);
  for (let bank = 0; bank < banks1k; bank++) {
    chr.fill((base + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 20 Mapper 22 (VRC2a): own bank logic, swapped wiring, shifted CHR, no latch/IRQ', () => {
  assert.ok(supportedMappers().includes(22));
  assert.equal(VRC2A_CHR_SHIFT, 1);
  const cartridge = new NesCartridge(parseInes(makeInesRom({
    mapper: 22,
    prg: patternPrg(32),
    chr: markerChr(128),
    mirroring: 'vertical',
  })));
  const mapper = new Mapper22(cartridge);
  assert.equal(mapper.id, 22);
  assert.equal(mapper.name, 'VRC2a');
  assert.equal(mapper.variant, 'VRC2a');
  assert.equal(mapper.isVrc2, true);
  assert.equal(mapper.isVrc4, false);
  assert.equal(mapper.chrShift, 1);
  assert.equal(mapper.hasVrc2Latch, false);
  assert.equal(mapper.vrc2Ram, false);
  assert.equal(mapper.prgBanks, 32);
  assert.equal(mapper.chrBanks, 128);

  // PRG: 5-bit regs, last two 8 KiB banks fixed; no VRC4 swap mode.
  assert.equal(mapper.cpuRead(0xc000), 0x5e, 'second-to-last bank fixed at $C000');
  assert.equal(mapper.cpuRead(0xe000), 0x5f, 'last bank fixed at $E000');
  mapper.cpuWrite(0x8000, 0x02);
  mapper.cpuWrite(0xa000, 0x05);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.cpuRead(0xa000), 0x45);
  mapper.cpuWrite(0x8000, 0x12);
  assert.equal(mapper.cpuRead(0x8000), 0x52, '5-bit bank number');
  mapper.cpuWrite(0x8000, 0x1f);
  assert.equal(mapper.cpuRead(0x8000), 0x5f, 'wraps modulo 32 banks');
  mapper.cpuWrite(0x9002, 0x02); // bit 0 clear -> vertical, bit 1 ignored
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.prgSwap, false, 'no VRC4 PRG swap mode');
  mapper.cpuWrite(0x9002, 0x03);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0xc000), 0x5e, '$C000 stays fixed in second-to-last bank');

  // VRC2a wiring A0/A1 swapped: $B000 low0, $B002 high0, $B001 low1, $B003 high1.
  const swappedAddr = (window, high) => {
    const base = 0xb000 + Math.floor(window / 2) * 0x1000;
    return base + (high ? 2 : 0) + (window & 1);
  };
  const rawBanks = [0x03, 0x05, 0x07, 0x09, 0x43, 0x83, 0xab, 0xff];
  for (let window = 0; window < 8; window++) {
    const raw = rawBanks[window];
    mapper.cpuWrite(swappedAddr(window, false), raw & 0x0f);
    mapper.cpuWrite(swappedAddr(window, true), (raw >> 4) & 0x0f);
  }
  const effective = [1, 2, 3, 4, 0x21, 0x41, 0x55, 0x7f];
  for (let window = 0; window < 8; window++) {
    assert.equal(
      mapper.ppuRead(window * 0x400),
      (0x80 + effective[window]) & 0xff,
      `window ${window} uses floor(raw/2) (bit 0 dropped)`,
    );
    assert.equal(mapper.ppuRead(window * 0x400 + 0x3ff), (0x80 + effective[window]) & 0xff);
  }
  // Direct check that the swapped address map, not the VRC2b map, is used.
  mapper.cpuWrite(0xb000, 0x06); // window 0 low nibble
  mapper.cpuWrite(0xb002, 0x00); // window 0 high nibble
  mapper.cpuWrite(0xb001, 0x09); // window 1 low nibble
  mapper.cpuWrite(0xb003, 0x00); // window 1 high nibble
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  assert.equal(mapper.ppuRead(0x0400), 0x84);

  // No Microwire latch on PCB 351618: D0 reads low, upper bits open bus.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 0x01);
  assert.equal(mapper.cpuRead(0x6000), 0xaa, 'D0 tied low, upper bits open bus');
  assert.equal(mapper.cpuRead(0x7000), 0xab, '$7000-$7FFF open bus');
  assert.equal(mapper.vrc2Latch, 0);

  // No IRQ device: $F000-$F003 writes are ignored.
  mapper.cpuWrite(0xf000, 0xfc);
  mapper.cpuWrite(0xf002, 0x06);
  mapper.advanceCpuCycles(500);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqLine, false);

  // Save state keeps shifted banking, latch state and mirroring.
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.chrShift, 1);
  assert.equal(state.vrc2Latch, 0);
  const restored = new Mapper22(cartridge);
  restored.openBus = () => 0xab;
  restored.loadState(state);
  assert.equal(restored.mirroring, 'horizontal');
  for (let window = 0; window < 8; window++) {
    assert.equal(restored.ppuRead(window * 0x400), mapper.ppuRead(window * 0x400));
  }
  assert.equal(restored.cpuRead(0x8000), mapper.cpuRead(0x8000));
  assert.equal(restored.cpuRead(0x6000), 0xaa);
  assert.equal(restored.chrShift, 1);

  // Capacity validation: VRC2a CHR is limited to 128 KiB.
  assert.throws(
    () => new Mapper22(new NesCartridge(parseInes(makeInesRom({
      mapper: 22,
      prg: patternPrg(16),
      chr: markerChr(256),
    })))),
    /at most 128 KiB CHR ROM/,
  );
});

test('Round 20 VRC2 variant test ROMs: mapper 22, VRC2b (23.3) and VRC2c (25.3)', () => {
  const cases = [
    {
      file: 'polycore-mapper22.nes',
      format: 'iNES',
      mapperId: 22,
      submapper: 0,
      name: 'VRC2a',
      prgSize: 262144,
      chrSize: 131072,
      builder: buildMapper22Rom,
      chrBuilder: buildMapper22ChrRom,
      markers: [0x5e, 1, 1, 1, 1, 0xff],
    },
    {
      file: 'polycore-vrc2b.nes',
      format: 'NES 2.0',
      mapperId: 23,
      submapper: 3,
      name: 'VRC2b',
      prgSize: 262144,
      chrSize: 65536,
      builder: buildVrc2bRom,
      markers: [0x5e, 1, 1, 1, 1, 0xbf],
    },
    {
      file: 'polycore-vrc2c.nes',
      format: 'NES 2.0',
      mapperId: 25,
      submapper: 3,
      name: 'VRC2c',
      prgSize: 262144,
      chrSize: 65536,
      builder: buildVrc2cRom,
      markers: [0x5e, 1, 1, 1, 1, 0xbf],
    },
  ];
  for (const entry of cases) {
    const { sys, cartridge, bytes } = loadRom(entry.file);
    assert.equal(cartridge.header.format, entry.format, `${entry.file} format`);
    assert.equal(cartridge.header.mapper, entry.mapperId, `${entry.file} mapper`);
    assert.equal(cartridge.submapper, entry.submapper, `${entry.file} submapper`);
    assert.equal(cartridge.prgRom.length, entry.prgSize, `${entry.file} PRG`);
    assert.equal(cartridge.chrRom.length, entry.chrSize, `${entry.file} CHR`);
    assert.equal(cartridge.mirroring, 'vertical');
    assert.equal(bytesEqual(entry.builder(), bytes), true, `${entry.file} matches generator`);
    if (entry.chrBuilder) {
      assert.equal(bytesEqual(entry.chrBuilder(), cartridge.chrRom), true, `${entry.file} CHR matches generator`);
    }
    for (let i = 0; i < 8; i++) sys.runFrame();
    assert.equal(sys.mapper.name, entry.name);
    assert.equal(sys.mapper.variant, entry.name);
    assert.equal(sys.mapper.isVrc2, true);
    assert.equal(sys.mapper.isVrc4, false);
    assert.deepEqual(Array.from(sys.ram.subarray(0, 6)), entry.markers, `${entry.file} markers`);
    if (entry.mapperId === 22) {
      assert.equal(sys.mapper.chrShift, 1);
      assert.equal(sys.mapper.hasVrc2Latch, false);
    } else if (entry.mapperId === 23) {
      assert.equal(sys.mapper.hasVrc2Latch, true);
      assert.equal(sys.mapper.vrc2Ram, false);
    } else {
      assert.equal(sys.mapper.vrc2Ram, true);
      assert.equal(cartridge.prgRam.length, 8192, 'NES 2.0 header allocates 8 KiB PRG RAM');
      assert.equal(cartridge.prgRam[0], 0x5a);
      assert.equal(cartridge.prgRam[0x1fff], 0xa5);
    }

    const state = JSON.parse(JSON.stringify(sys.serializeState()));
    const restored = loadRom(entry.file).sys;
    restored.deserializeState(state);
    assert.deepEqual(Array.from(restored.ram.subarray(0, 6)), entry.markers, `${entry.file} restored markers`);
    assert.equal(restored.mapper.name, entry.name);
    assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
    assert.equal(restored.mapper.ppuRead(0x0000), sys.mapper.ppuRead(0x0000));
    assert.equal(restored.mapper.cpuRead(0x8000), sys.mapper.cpuRead(0x8000));
  }
});

test('Round 20 VRC7 write delays: 6/42-cycle quiet windows, deterministic rejections and save state', () => {
  assert.equal(VRC7_SELECT_DELAY_CYCLES, 6);
  assert.equal(VRC7_DATA_DELAY_CYCLES, 42);
  const cartridge = new NesCartridge(parseInes(makeInesRom({
    mapper: 85,
    prg: patternPrg(16),
    chr: markerChr(64),
  })));
  const mapper = new Mapper85(cartridge);
  assert.equal(mapper.audioBusyCycles, 0);
  assert.equal(mapper.audioRejectedWrites, 0);

  // Select accepted, immediate data write rejected (still inside 6 cycles).
  mapper.cpuWrite(0x9010, 0x30);
  assert.equal(mapper.audio.registerSelect, 0x30);
  assert.equal(mapper.audioBusyCycles, 6);
  mapper.cpuWrite(0x9030, 0x0a);
  assert.equal(mapper.audioRejectedWrites, 1);
  assert.equal(mapper.audio.channels[0].regInstrumentVolume, 0, 'early data write ignored');
  mapper.advanceCpuCycles(5);
  assert.equal(mapper.audioBusyCycles, 1);
  mapper.cpuWrite(0x9030, 0x0a);
  assert.equal(mapper.audioRejectedWrites, 2);
  assert.equal(mapper.audio.channels[0].regInstrumentVolume, 0);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.audioBusyCycles, 0);
  mapper.cpuWrite(0x9030, 0x0a);
  assert.equal(mapper.audio.channels[0].regInstrumentVolume, 0x0a);
  assert.equal(mapper.audioRejectedWrites, 2);
  assert.equal(mapper.audioBusyCycles, 42, 'data write starts the 42-cycle window');

  // Next select needs the full 42 cycles after data.
  mapper.cpuWrite(0x9010, 0x10);
  assert.equal(mapper.audioRejectedWrites, 3, 'select rejected immediately after data write');
  assert.equal(mapper.audio.registerSelect, 0x30);
  mapper.advanceCpuCycles(41);
  assert.equal(mapper.audioBusyCycles, 1);
  mapper.cpuWrite(0x9010, 0x10);
  assert.equal(mapper.audioRejectedWrites, 4);
  mapper.advanceCpuCycles(1);
  mapper.cpuWrite(0x9010, 0x10);
  assert.equal(mapper.audio.registerSelect, 0x10);
  assert.equal(mapper.audioRejectedWrites, 4);
  assert.equal(mapper.audioBusyCycles, 6);

  // CPU write-cycle provider: an STA write lands on the last cycle of the
  // instruction (3 cycles ahead of the current APU boundary), so the window
  // must be measured from the actual write cycle.
  const m2 = new Mapper85(cartridge);
  m2.cpuCycleProvider = () => m2.audioCpuCycles + 3;
  m2.cpuWrite(0x9010, 0x30); // simulated write at cycle 3
  assert.equal(m2.audioBusyCycles, 6 + 3);
  m2.advanceCpuCycles(4); // STA ends at cycle 4
  assert.equal(m2.audioBusyCycles, 5);
  m2.cpuWrite(0x9030, 0x01); // simulated write at cycle 7 (4 cycles after first write)
  assert.equal(m2.audioRejectedWrites, 1, '4 cycles after select is too early');
  m2.advanceCpuCycles(2); // one NOP -> cycle 6
  m2.cpuWrite(0x9030, 0x01); // simulated write at cycle 9 (6 cycles after first write)
  assert.equal(m2.audioRejectedWrites, 1, 'exactly 6 cycles after select is accepted');
  assert.equal(m2.audio.channels[0].regInstrumentVolume, 0x01);
  assert.equal(m2.audioBusyCycles, 42 + 3);

  // Save/load preserves the remaining quiet window and rejection counter.
  const state = JSON.parse(JSON.stringify(m2.saveState()));
  assert.equal(state.audioBusyCycles, 45);
  assert.equal(state.audioRejectedWrites, 1);
  const restored = new Mapper85(cartridge);
  restored.loadState(state);
  assert.equal(restored.audioBusyCycles, 45);
  assert.equal(restored.audioRejectedWrites, 1);
  restored.cpuWrite(0x9010, 0x10);
  assert.equal(restored.audioRejectedWrites, 2);
  assert.equal(restored.audio.registerSelect, 0x30);
  restored.advanceCpuCycles(45);
  assert.equal(restored.audioBusyCycles, 0);
  restored.cpuWrite(0x9010, 0x10);
  assert.equal(restored.audioRejectedWrites, 2);
  assert.equal(restored.audio.registerSelect, 0x10);

  // The VRC7 test ROM already waits 6/42 cycles and must not lose writes.
  const { sys } = loadRom('polycore-vrc7.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.audioRejectedWrites, 0);
  assert.equal(sys.mapper.audioBusyCycles, 0);
  assert.ok(sys.mapper.audioMix.vrc7Channels.some((value) => value !== 0));
});

test('Round 20 Mapper 18 ADPCM: uPD7756 timing, ADPCM decode, mixing and save state', () => {
  assert.equal(SS88006_ADPCM_CPU_CLOCK, 1789773);
  assert.equal(SS88006_ADPCM_SAMPLE_RATE, 6000);
  assert.equal(SS88006_ADPCM_RESET_CYCLES, 34);
  assert.equal(SS88006_ADPCM_START_INHIBIT_CYCLES, 23);
  assert.equal(SS88006_ADPCM_SAMPLE_COUNT, 64);
  assert.equal(SS88006_ADPCM_SAMPLE_BYTES, 512);
  assert.equal(SS88006_ADPCM_STATE_TABLE.length, 16);
  assert.equal(SS88006_ADPCM_STEP_TABLE.length, 16);
  assert.ok(SS88006_ADPCM_STEP_TABLE.every((row) => row.length === 16));
  assert.equal(SS88006_ADPCM_STEP_TABLE[0][7], 10);

  const defaultRom = defaultSs88006AdpcmRom();
  assert.equal(defaultRom.length, 32768);
  assert.equal(defaultSs88006AdpcmRom(), defaultRom, 'default sample set is cached');
  assert.ok(defaultRom.some((byte) => byte !== 0));
  assert.ok(defaultRom.some((byte) => byte !== defaultRom[0]));

  // High nibble first: byte 0x07 contributes 0 (high) then +10 (low).
  const rom = new Uint8Array(32768);
  rom[0] = 0x07;
  rom[1] = 0x77;
  for (let i = 7 * 512; i < 8 * 512; i++) rom[i] = 0x77; // slot 7 rises to full scale
  const adpcm = new Mapper18Adpcm(rom);
  assert.equal(adpcm.slotBytes, 512);
  assert.equal(adpcm.output, 0);
  assert.equal(adpcm.busy, false);
  adpcm.startPlayback(0);
  assert.equal(adpcm.playing, true);
  assert.equal(adpcm.busy, true);
  adpcm.advanceCpuCycles(299); // one nibble: high nibble 0 -> delta 0
  assert.equal(adpcm.dac, 0);
  assert.equal(adpcm.state, 0);
  assert.equal(adpcm.output, 0);
  adpcm.advanceCpuCycles(299); // second nibble: low nibble 7 -> +10, state 3
  assert.equal(adpcm.dac, 10);
  assert.equal(adpcm.state, 3);
  assert.equal(adpcm.output, 0);
  adpcm.advanceCpuCycles(598); // nibbles 3 and 4: +19 then +33 -> dac 62, state 9, output 1
  assert.equal(adpcm.dac, 62);
  assert.equal(adpcm.state, 9);
  assert.equal(adpcm.output, 1, '9-bit DAC >> 5 gives 0..15');
  assert.equal(adpcm.playing, true);

  // A full 512-byte slot is 1024 nibbles; playback ends when exhausted.
  const zeroRom = new Uint8Array(32768);
  const end = new Mapper18Adpcm(zeroRom);
  end.startPlayback(0);
  const slotCycles = (SS88006_ADPCM_SAMPLE_BYTES * 2 * SS88006_ADPCM_CPU_CLOCK) /
    SS88006_ADPCM_SAMPLE_RATE;
  end.advanceCpuCycles(Math.floor(slotCycles) - 1);
  assert.equal(end.playing, true);
  end.advanceCpuCycles(4);
  assert.equal(end.playing, false);
  assert.equal(end.busy, false);
  assert.equal(end.output, 0);

  // Mapper integration: replaceable ROM, $F003 start latch, busy ignore,
  // reset widths, 23-cycle start inhibit and audio path.
  const cart = new NesCartridge(parseInes(makeInesRom({
    mapper: 18,
    prg: patternPrg(16),
    chr: markerChr(64),
    mirroring: 'vertical',
  })));
  cart.adpcmRom = rom;
  const mapper = new Mapper18(cart);
  assert.equal(mapper.adpcm.rom, rom);
  assert.equal(mapper.adpcm.slotBytes, 512);
  assert.deepEqual(mapper.audioMix, { mapper18Adpcm: 0 });
  assert.equal(mapper.audioLevel, 0);

  // Without a reset, /START release latches sample bits 2-7 and starts slot 7.
  mapper.cpuWrite(0xf003, (7 << 2) | 0x02);
  assert.equal(mapper.adpcm.busy, false);
  mapper.cpuWrite(0xf003, (7 << 2));
  assert.equal(mapper.adpcm.busy, true);
  assert.equal(mapper.adpcm.latchedSample, 7);
  assert.equal(mapper.adpcm.position, 7 * 512);
  // While busy, another /START pulse is ignored.
  const posBefore = mapper.adpcm.position;
  mapper.cpuWrite(0xf003, (3 << 2) | 0x02);
  mapper.cpuWrite(0xf003, (9 << 2));
  assert.equal(mapper.adpcm.busy, true);
  assert.equal(mapper.adpcm.latchedSample, 7);
  assert.equal(mapper.adpcm.position, posBefore);
  mapper.advanceCpuCycles(12000);
  assert.ok(mapper.adpcm.output > 0, 'sample produces ADPCM output');
  assert.equal(mapper.audioMix.mapper18Adpcm, mapper.adpcm.output);
  assert.equal(mapper.audioLevel, mapper.adpcm.output);
  assert.ok(mixExpansionAudio({ mapper18Adpcm: 15 }) > 0);
  assert.ok(mixExpansionAudio({ mapper18Adpcm: 15 }) > mixExpansionAudio({ mapper18Adpcm: 7 }));

  // Short /RESET pulse (<34 cycles) is ignored; long pulse resets and then
  // ignores /START for 23 CPU cycles after release.
  mapper.cpuWrite(0xf003, 0x01);
  mapper.advanceCpuCycles(10);
  mapper.cpuWrite(0xf003, 0x00);
  assert.equal(mapper.adpcm.busy, true, 'short reset pulse is ignored');
  assert.equal(mapper.adpcm.startInhibitCycles, 0);
  mapper.cpuWrite(0xf003, 0x01);
  mapper.advanceCpuCycles(33);
  assert.equal(mapper.adpcm.resetApplied, false);
  assert.equal(mapper.adpcm.playing, true);
  mapper.advanceCpuCycles(1); // 34 cycles -> reset applies
  assert.equal(mapper.adpcm.resetApplied, true);
  assert.equal(mapper.adpcm.busy, false);
  assert.equal(mapper.adpcm.playing, false);
  assert.equal(mapper.adpcm.output, 0);
  assert.equal(mapper.audioMix.mapper18Adpcm, 0);
  mapper.cpuWrite(0xf003, 0x00); // release reset -> 23-cycle inhibit
  assert.equal(mapper.adpcm.startInhibitCycles, 23);
  mapper.cpuWrite(0xf003, (2 << 2) | 0x02);
  mapper.advanceCpuCycles(10);
  assert.equal(mapper.adpcm.startInhibitCycles, 13);
  mapper.cpuWrite(0xf003, (2 << 2)); // release start too early: ignored
  assert.equal(mapper.adpcm.busy, false);
  mapper.advanceCpuCycles(13);
  assert.equal(mapper.adpcm.startInhibitCycles, 0);
  mapper.cpuWrite(0xf003, (2 << 2) | 0x02);
  mapper.cpuWrite(0xf003, (5 << 2)); // release latches sample 5 now
  assert.equal(mapper.adpcm.busy, true);
  assert.equal(mapper.adpcm.latchedSample, 5);

  // Save/load mid-playback (and legacy states without ADPCM fields).
  mapper.advanceCpuCycles(7777);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.ok(state.adpcm && state.adpcm.playing);
  const restored = new Mapper18(cart);
  restored.loadState(state);
  assert.deepEqual(restored.audioMix, mapper.audioMix);
  assert.deepEqual(restored.adpcm.saveState(), mapper.adpcm.saveState());
  for (let i = 0; i < 6; i++) {
    mapper.advanceCpuCycles(4321);
    restored.advanceCpuCycles(4321);
  }
  assert.deepEqual(restored.adpcm.saveState(), mapper.adpcm.saveState());
  assert.deepEqual(restored.audioMix, mapper.audioMix);
  const legacyState = JSON.parse(JSON.stringify(mapper.saveState()));
  delete legacyState.adpcm;
  const legacy = new Mapper18(cart);
  legacy.loadState(legacyState);
  assert.equal(legacy.adpcm.busy, false);
  assert.equal(legacy.adpcm.output, 0);
  assert.deepEqual(legacy.audioMix, { mapper18Adpcm: 0 });

  // APU integration: mapper 18 ROM with the ADPCM channel mixed into APU mix.
  const { sys } = loadRom('polycore-mapper18.nes');
  for (let i = 0; i < 2; i++) sys.runFrame();
  sys.mapper.cpuWrite(0xf003, (7 << 2) | 0x02);
  sys.mapper.cpuWrite(0xf003, (7 << 2));
  sys.advanceTiming(30000);
  const adpcmLevel = sys.mapper.audioMix.mapper18Adpcm;
  assert.ok(adpcmLevel > 0, 'mapper 18 ROM produces ADPCM output');
  const expected = mixChannels(
    sys.apu.pulse1.output,
    sys.apu.pulse2.output,
    sys.apu.triangle.output,
    sys.apu.noise.output,
    sys.apu.dmc.output,
    0,
    0,
    0,
    sys.mapper.audioMix,
  );
  assert.equal(sys.apu.mix(), expected, 'APU mix includes mapper 18 ADPCM audio');
});

test('Round 20 APU/Timer fast path is bit-identical to the reference event loop', () => {
  for (const file of ['polycore-apu-timing.nes', 'polycore-vrc7.nes']) {
    // Construct the fast path headless from the start: the 7-cycle reset
    // advances the PPU by 21 dots during construction, so switching the flag
    // afterwards would leave reset-frame pixels in the framebuffer.
    const fast = new Nes(new NesCartridge(parseInes(
      new Uint8Array(readFileSync(join(ROM_DIR, file))),
    )), { headless: true });
    const slow = new Nes(new NesCartridge(parseInes(
      new Uint8Array(readFileSync(join(ROM_DIR, file))),
    )), { headless: true });
    fast.renderPixels = false;
    slow.apu.useStepFastPath = false;
    fast.apu.useStepFastPath = true;
    for (let i = 0; i < 6; i++) {
      fast.runFrame();
      slow.runFrame();
    }
    assert.equal(
      JSON.stringify(slow.serializeState()),
      JSON.stringify(fast.serializeState()),
      `${file}: identical state after 6 frames`,
    );
    assert.deepEqual(
      Array.from(slow.apu.sampleBuffer),
      Array.from(fast.apu.sampleBuffer),
      `${file}: identical audio sample buffer`,
    );
    assert.ok(fast.apu.clock.cycles > 0);
    for (let i = 0; i < 4; i++) {
      fast.runFrame();
      slow.runFrame();
    }
    assert.equal(
      JSON.stringify(slow.serializeState()),
      JSON.stringify(fast.serializeState()),
      `${file}: identical state after 10 frames`,
    );
  }
});
