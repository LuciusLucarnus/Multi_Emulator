import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper19,
  NAMCO163_RAM_SIZE,
  NAMCO163_SAMPLE_PERIOD,
} from '../../systems/nes/Mapper19.js';
import { makeInesRom } from '../helpers/fixtures.js';

function makeCartridge({ prgBanks = 8, chrBanks = 32, chrRam = false, mirroring = 'vertical' } = {}) {
  const prg = new Uint8Array(prgBanks * 8192);
  for (let bank = 0; bank < prgBanks; bank++) {
    for (let i = 0; i < 8192; i++) prg[bank * 8192 + i] = (bank * 13 + (i & 0xff)) & 0xff;
  }
  const chr = new Uint8Array(chrRam ? 0 : chrBanks * 1024);
  if (!chrRam) {
    for (let bank = 0; bank < chrBanks; bank++) chr.fill((0x20 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  const rom = makeInesRom({ prg, chr, mapper: 19, mirroring });
  return { cartridge: new NesCartridge(parseInes(rom)), prg, chr };
}

function prgMarker(prg, bank, offset = 0) {
  return prg[(bank * 8192 + offset) % prg.length];
}

function makeMapper(options = {}) {
  const { cartridge, prg } = makeCartridge(options);
  return { mapper: new Mapper19(cartridge), cartridge, prg };
}

function writeSound(mapper, address, value) {
  mapper.cpuWrite(0xf800, address & 0x7f);
  mapper.cpuWrite(0x4800, value & 0xff);
}

test('Namco 163: PRG/CHR bank registers, CIRAM and nametable mapping', () => {
  const { mapper, prg } = makeMapper();
  assert.equal(mapper.name, 'Namco 163');

  // Power-on PRG windows: switchable registers 0, fixed last bank at $E000.
  assert.equal(mapper.cpuRead(0x8000), prgMarker(prg, 0, 0));
  assert.equal(mapper.cpuRead(0xe000), prgMarker(prg, 7, 0));

  // $E000 bits 0-5 select $8000; bits 6/7 are sound disable / pin 22.
  mapper.cpuWrite(0xe000, 0x15); // bank 0x15 mod 8 = 5, sound enabled
  mapper.cpuWrite(0xe800, 0x2a); // bank 0x2a mod 8 = 2
  mapper.cpuWrite(0xf000, 0x3f); // bank 0x3f mod 8 = 7
  assert.equal(mapper.cpuRead(0x8000), prgMarker(prg, 5, 0));
  assert.equal(mapper.cpuRead(0x8123), prgMarker(prg, 5, 0x123));
  assert.equal(mapper.cpuRead(0xa000), prgMarker(prg, 2, 0));
  assert.equal(mapper.cpuRead(0xc000), prgMarker(prg, 7, 0));
  assert.equal(mapper.cpuRead(0xe000), prgMarker(prg, 7, 0));
  assert.equal(mapper.soundDisabled, false);
  mapper.cpuWrite(0xe000, 0x40 | 0x04); // bank 4, sound disabled
  assert.equal(mapper.cpuRead(0x8000), prgMarker(prg, 4, 0));
  assert.equal(mapper.soundDisabled, true);
  assert.equal(mapper.pin22Direction, 0);
  mapper.cpuWrite(0xe000, 0x80 | 0x03); // pin 22 direction set, sound enabled
  assert.equal(mapper.pin22Direction, 1);
  assert.equal(mapper.soundDisabled, false);

  // $5800 read bit 7 is the pin-22 level (input) or 0 (output), never the
  // write-only IRQ enable bit. Pin 22 is tied to GND on commercial boards.
  mapper.pin22Input = 1;
  mapper.cpuWrite(0xe000, 0x03); // input direction
  assert.equal(mapper.cpuRead(0x5800) & 0x80, 0x80, 'pin 22 input high readable');
  mapper.cpuWrite(0xe000, 0x80 | 0x03); // output direction
  assert.equal(mapper.cpuRead(0x5800) & 0x80, 0x00, 'output direction reads 0');
  mapper.pin22Input = 0;

  // Pattern table: eight 1 KiB CHR banks at $8000-$B800.
  mapper.cpuWrite(0x8000, 5);
  mapper.cpuWrite(0x8800, 6);
  mapper.cpuWrite(0x9000, 7);
  mapper.cpuWrite(0x9800, 8);
  mapper.cpuWrite(0xa000, 9);
  mapper.cpuWrite(0xa800, 10);
  mapper.cpuWrite(0xb000, 11);
  mapper.cpuWrite(0xb800, 12);
  for (let slot = 0; slot < 8; slot++) {
    assert.equal(mapper.ppuRead(slot * 0x400 + 0x55), (0x20 + 5 + slot) & 0xff, `pattern slot ${slot}`);
  }

  // Values >= $E0 select the internal CIRAM pages (even A, odd B).
  mapper.cpuWrite(0x8000, 0xe0);
  mapper.cpuWrite(0x8800, 0xe1);
  mapper.ppuWrite(0x0010, 0x5a);
  mapper.ppuWrite(0x0410, 0xa5);
  assert.equal(mapper.ppuRead(0x0010), 0x5a, 'CIRAM page A via CHR page $E0');
  assert.equal(mapper.ppuRead(0x0410), 0xa5, 'CIRAM page B via CHR page $E1');
  assert.notEqual(mapper.ppuRead(0x0410), 0x5a);

  // $E800 bit 6/7 disables CIRAM mapping for $0000-$0FFF / $1000-$1FFF.
  mapper.cpuWrite(0xa000, 0xe1); // pattern slot 4 in the high half
  mapper.ppuWrite(0x1010, 0xa5);
  assert.equal(mapper.ppuRead(0x1010), 0xa5, 'high CIRAM page active before disable');
  mapper.cpuWrite(0xe800, 0x40); // low CIRAM disabled
  assert.equal(mapper.ppuRead(0x0010), (0x20 + (0xe0 % 32)) & 0xff, 'CIRAM-disabled low half maps CHR ROM');
  assert.equal(mapper.ppuRead(0x0410), (0x20 + (0xe1 % 32)) & 0xff, 'slot 1 is in the disabled low half too');
  assert.equal(mapper.ppuRead(0x1010), 0xa5, 'high CIRAM page still active');
  mapper.cpuWrite(0xe800, 0x80); // high CIRAM disabled, low re-enabled
  assert.equal(mapper.ppuRead(0x1010), (0x20 + (0xe1 % 32)) & 0xff, 'CIRAM-disabled high half maps CHR ROM');
  assert.equal(mapper.ppuRead(0x0410), 0xa5, 'low CIRAM page re-enabled');
  mapper.cpuWrite(0xe800, 0x00);

  // Nametable registers $C000-$D800: default vertical CIRAM pairing from header.
  mapper.ppuWriteNametable(0x2000, 0x12);
  mapper.ppuWriteNametable(0x2400, 0x34);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x12);
  assert.equal(mapper.ppuReadNametable(0x2800), 0x12, 'page 2 mirrors page 0 vertically');
  assert.equal(mapper.ppuReadNametable(0x2400), 0x34);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x34, 'page 3 mirrors page 1 vertically');

  // Point page 0 at CHR bank 2 and page 3 at CIRAM B ($E1).
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xd800, 0xe1);
  assert.equal(mapper.ppuReadNametable(0x2000), (0x20 + 2) & 0xff, 'nametable source from CHR page');
  assert.equal(mapper.ppuReadNametable(0x2040), (0x20 + 2) & 0xff);
  mapper.ppuWriteNametable(0x2000, 0x77);
  assert.equal(mapper.ppuReadNametable(0x2000), (0x20 + 2) & 0xff, 'CHR-ROM nametable writes ignored');
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x34, 'page 3 now reads CIRAM B');
  mapper.ppuWriteNametable(0x2c00, 0x88);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x88);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x88, 'page 1 and page 3 share CIRAM B');
});

test('Namco 163: CHR-RAM boards map pattern/nametable pages to CHR RAM and CIRAM', () => {
  const { mapper } = makeMapper({ chrRam: true, mirroring: 'horizontal' });
  // Default horizontal pairing: pages 0/1 -> A, pages 2/3 -> B.
  mapper.ppuWriteNametable(0x2000, 0x21);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x21);
  assert.equal(mapper.ppuReadNametable(0x2800), 0x00);

  // Pattern banks 0..DF select banks in CHR RAM (8 KiB = 8 banks).
  mapper.cpuWrite(0x8000, 3);
  mapper.ppuWrite(0x0042, 0xde);
  assert.equal(mapper.cartridge.chrRam[3 * 1024 + 0x42], 0xde);
  assert.equal(mapper.ppuRead(0x0042), 0xde);
  assert.equal(mapper.ppuRead(0x0043), 0x00);

  // Bank $E0 uses CIRAM while enabled, and CHR RAM once CIRAM is disabled.
  mapper.cpuWrite(0xa000, 0xe0); // pattern slot 4 (high half)
  mapper.ppuWrite(0x1010, 0xbe);
  assert.equal(mapper.ppuRead(0x1010), 0xbe);
  mapper.cpuWrite(0xe800, 0x80); // disable high-half CIRAM
  assert.equal(mapper.ppuRead(0x1010), 0x00, 'falls back to CHR RAM bank 0 before write');
  mapper.ppuWrite(0x1010, 0xef);
  assert.equal(mapper.ppuRead(0x1010), 0xef);
  assert.equal(mapper.cartridge.chrRam[0x10], 0xef);
});

test('Namco 163: 15-bit CPU-cycle IRQ counter, enable, acknowledge and save state', () => {
  const { mapper } = makeMapper();
  assert.equal(mapper.irqLine, false);

  mapper.cpuWrite(0x5000, 0xfd);
  mapper.cpuWrite(0x5800, 0xff); // high=$7F, enabled => counter $7FFD
  assert.equal(mapper.cpuRead(0x5000), 0xfd);
  assert.equal(mapper.cpuRead(0x5800), 0x7f, 'bit7 reads pin22 (GND), not enable');
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.cpuRead(0x5000), 0xfe);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.cpuRead(0x5000), 0xff);
  assert.equal(mapper.cpuRead(0x5800), 0x7f, 'high bits 0x7f; bit7 reads pin22 (GND 0)');
  assert.equal(mapper.irqLine, true);
  // Counter stops at $7FFF.
  mapper.advanceCpuCycles(100);
  assert.equal(mapper.cpuRead(0x5000), 0xff);
  assert.equal(mapper.cpuRead(0x5800), 0x7f);
  assert.equal(mapper.irqLine, true);

  // Writing either counter byte acknowledges the pending IRQ.
  mapper.cpuWrite(0x5000, 0x00);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x5000), 0x00);
  assert.equal(mapper.cpuRead(0x5800), 0x7f, 'counter high stays $7F; bit7 pin22=0');

  // Disabling stops counting; re-enabling with a high byte resumes.
  mapper.cpuWrite(0x5800, 0x00);
  mapper.advanceCpuCycles(1000);
  assert.equal(mapper.cpuRead(0x5000), 0x00);
  mapper.cpuWrite(0x5800, 0x81); // high=1, enabled => counter = $0100
  assert.equal(mapper.cpuRead(0x5800), 0x01);
  mapper.advanceCpuCycles(0x7eff); // $0100 + $7eff = $7fff
  assert.equal(mapper.irqLine, true);
  assert.equal(mapper.cpuRead(0x5000), 0xff);
  assert.equal(mapper.cpuRead(0x5800), 0x7f);

  // Pending IRQ clears on a $5800 write even if it leaves enable set.
  mapper.cpuWrite(0x5800, 0x80);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x5800), 0x00);
  assert.equal(mapper.cpuRead(0x5000), 0xff);

  // Save state preserves counter, enable and pending line.
  mapper.cpuWrite(0x5000, 0x10);
  mapper.cpuWrite(0x5800, 0x82); // counter $0210
  mapper.advanceCpuCycles(5); // $0215
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.irqCounter, 0x0215);
  assert.equal(state.irqEnable, true);
  const fresh = makeMapper().mapper;
  fresh.loadState(state);
  assert.equal(fresh.cpuRead(0x5000), 0x15);
  assert.equal(fresh.cpuRead(0x5800), 0x02);
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(0x7dea); // $0215 + $7dea = $7fff
  assert.equal(fresh.irqLine, true);
});

test('Namco 163: internal sound RAM port, auto-increment and shared PRG-RAM write protect', () => {
  const { mapper } = makeMapper();
  assert.equal(mapper.soundRam.length, NAMCO163_RAM_SIZE);
  assert.equal(NAMCO163_RAM_SIZE, 0x80);

  // Address port without auto-increment.
  mapper.cpuWrite(0xf800, 0x05);
  mapper.cpuWrite(0x4800, 0xab);
  assert.equal(mapper.soundRam[5], 0xab);
  assert.equal(mapper.cpuRead(0x4800), 0xab);
  assert.equal(mapper.cpuRead(0x4fff), 0xab, '$4800-$4FFF mirrors the data port');

  // Auto-increment wraps $7F -> $00 on both writes and reads.
  mapper.cpuWrite(0xf800, 0x80 | 0x7f);
  mapper.cpuWrite(0x4800, 0x11);
  mapper.cpuWrite(0x4800, 0x22);
  assert.equal(mapper.soundRam[0x7f], 0x11);
  assert.equal(mapper.soundRam[0x00], 0x22);
  assert.equal(mapper.soundAddress, 0x01);
  mapper.cpuWrite(0xf800, 0x80 | 0x00);
  assert.equal(mapper.cpuRead(0x4800), 0x22);
  assert.equal(mapper.cpuRead(0x4800), 0x00);
  assert.equal(mapper.soundAddress, 0x02);

  // PRG RAM is write-protected by default ($F800 resets with upper nibble 0).
  mapper.cpuWrite(0x6000, 0xaa);
  assert.equal(mapper.readPrgRam(0), 0x00);
  // Bit 7 (auto-increment) also makes the upper nibble != $4, so writes stay off.
  mapper.cpuWrite(0x6800, 0xbb);
  assert.equal(mapper.readPrgRam(0x800), 0x00);

  // $40 enables all four 2 KiB windows.
  mapper.cpuWrite(0xf800, 0x40);
  mapper.cpuWrite(0x6000, 0xaa);
  mapper.cpuWrite(0x6800, 0xbb);
  mapper.cpuWrite(0x7000, 0xcc);
  mapper.cpuWrite(0x7800, 0xdd);
  assert.equal(mapper.readPrgRam(0), 0xaa);
  assert.equal(mapper.readPrgRam(0x800), 0xbb);
  assert.equal(mapper.readPrgRam(0x1000), 0xcc);
  assert.equal(mapper.readPrgRam(0x1800), 0xdd);

  // $41 protects window 0 only; writes to window 1 still work.
  mapper.cpuWrite(0xf800, 0x41);
  mapper.cpuWrite(0x6000, 0x11);
  mapper.cpuWrite(0x6800, 0x22);
  assert.equal(mapper.readPrgRam(0), 0xaa, 'protected window unchanged');
  assert.equal(mapper.readPrgRam(0x800), 0x22, 'window 1 writable');

  // $4E enables window 0 only (bits 1-3 protect the other windows).
  mapper.cpuWrite(0xf800, 0x4e);
  mapper.cpuWrite(0x6000, 0x33);
  mapper.cpuWrite(0x6800, 0x44);
  assert.equal(mapper.readPrgRam(0), 0x33);
  assert.equal(mapper.readPrgRam(0x800), 0x22);

  // Upper nibble other than $4 makes all PRG RAM read-only, reads still work.
  mapper.cpuWrite(0xf800, 0x50);
  mapper.cpuWrite(0x6000, 0x99);
  assert.equal(mapper.readPrgRam(0), 0x33);

  // Save state includes internal sound RAM, CIRAM, write protect and port state.
  mapper.cpuWrite(0xf800, 0x80 | 0x10);
  mapper.cpuWrite(0x4800, 0x77);
  mapper.cpuWrite(0xc000, 0xe0);
  mapper.ppuWriteNametable(0x2000, 0x42);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.deepEqual(state.soundRam.slice(0, 4), [0x22, 0x00, 0x00, 0x00]);
  assert.equal(state.soundRam[0x10], 0x77);
  assert.equal(state.soundRam[0x7f], 0x11);
  assert.equal(state.prgRamWriteProtect, 0x90);
  assert.equal(state.soundAutoIncrement, true);
  assert.equal(state.ciram[0], 0x42);
  const fresh = makeMapper().mapper;
  fresh.loadState(state);
  assert.equal(fresh.soundRam[0x10], 0x77);
  assert.equal(fresh.soundAddress, 0x11, 'restored address after auto-increment write');
  assert.equal(fresh.ppuReadNametable(0x2000), 0x42);
  assert.equal(fresh.prgRamWritable(0), false);
  assert.equal(fresh.soundAutoIncrement, true);
});

test('Namco 163: wavetable channels, waveform packing, update cadence, enable mask and audioMix', () => {
  const { mapper } = makeMapper();
  assert.equal(NAMCO163_SAMPLE_PERIOD, 15);

  // 4-sample waveform at sound RAM 0: samples [0, 15, 8, 1], low nibble first.
  writeSound(mapper, 0x00, 0xf0);
  writeSound(mapper, 0x01, 0x18);

  // Channel 7 (registers $78-$7F): length 4, 18-bit frequency $010000.
  writeSound(mapper, 0x78, 0x00); // frequency low
  writeSound(mapper, 0x79, 0x00); // phase low
  writeSound(mapper, 0x7a, 0x00); // frequency mid
  writeSound(mapper, 0x7b, 0x00); // phase mid
  writeSound(mapper, 0x7c, 0xfc | 0x01); // length=4, freq bits 16-17 = 1
  writeSound(mapper, 0x7d, 0x00); // phase high
  writeSound(mapper, 0x7e, 0x00); // wave address 0
  writeSound(mapper, 0x7f, 0x0f); // C=0 (only ch8), volume 15
  assert.equal(mapper.enabledChannelCount(), 1);
  assert.equal(mapper.getWaveLength(7), 4);
  assert.equal(mapper.getFrequency(7), 0x010000);
  assert.equal(mapper.getVolume(7), 15);

  mapper.advanceCpuCycles(14);
  assert.equal(mapper.getPhase(7), 0, 'no channel update before 15 CPU cycles');
  mapper.advanceCpuCycles(1);
  // phase = 0x10000 -> sample position 1 -> waveform sample 15.
  assert.equal(mapper.getPhase(7), 0x10000);
  assert.equal(mapper.soundRam[0x79], 0x00);
  assert.equal(mapper.soundRam[0x7b], 0x00);
  assert.equal(mapper.soundRam[0x7d], 0x01);
  let mix = mapper.audioMix;
  assert.equal(mix.namco.length, 8);
  assert.equal(mix.namcoEnabled, 1);
  assert.equal(mix.namco[7], 15);
  assert.equal(mix.namcoRaw[7], 105);
  assert.equal(mix.namcoMix, 105 / 15);
  assert.equal(mix.namcoSerial, 105 / 15, 'held serial output matches last channel update');
  for (let ch = 0; ch < 7; ch++) {
    assert.equal(mix.namco[ch], 0, 'disabled channels are zero');
    assert.equal(mix.namcoRaw[ch], 0);
  }

  const expectedSamples = [0, 15, 8, 1];
  const expectedPhaseHigh = [0, 1, 2, 3];
  for (let step = 1; step <= 4; step++) {
    if (step > 1) mapper.advanceCpuCycles(15);
    const phaseHigh = expectedPhaseHigh[step % 4];
    const sample = expectedSamples[phaseHigh];
    const raw = (sample - 8) * 15;
    assert.equal(mapper.getPhase(7), phaseHigh << 16);
    assert.equal(mapper.soundRam[0x7d], phaseHigh);
    mix = mapper.audioMix;
    assert.equal(mix.namcoRaw[7], raw);
    assert.ok(mix.namco[7] >= 0 && mix.namco[7] <= 15);
    assert.ok(Math.abs(mix.namco[7] - Math.max(0, Math.min(15, 8 + raw / 15))) < 1e-12);
  }
  assert.equal(mapper.getPhase(7), 0, 'phase wraps modulo length<<16 back to 0');

  // Volume 0 produces the silent center 8; volume 7 scales the same sample.
  writeSound(mapper, 0x7f, 0x07); // C=0, volume 7
  mapper.advanceCpuCycles(15); // phase 0x10000, sample 15
  mix = mapper.audioMix;
  assert.equal(mix.namcoRaw[7], (15 - 8) * 7);
  assert.ok(Math.abs(mix.namco[7] - (8 + 49 / 15)) < 1e-12);
  writeSound(mapper, 0x7f, 0x00); // volume 0: held output updates on next channel slice
  mix = mapper.audioMix;
  assert.equal(mix.namcoRaw[7], 49, 'volume write does not retroactively change the held output');
  mapper.advanceCpuCycles(15); // phase 0x20000, sample 8 -> (8-8)*0 = 0
  mix = mapper.audioMix;
  assert.equal(mix.namcoRaw[7], 0);
  assert.equal(mix.namco[7], 8, 'silent center 8 at volume 0');

  // Wave address offset applies in 4-bit sample units.
  writeSound(mapper, 0x7e, 0x02); // offset 2 samples
  writeSound(mapper, 0x7f, 0x0f);
  mapper.advanceCpuCycles(15); // phase 0x30000, sample position 3+2=5 -> byte 2 = 0
  assert.equal(mapper.soundRam[0x7e], 0x02);
  assert.equal(mapper.audioMix.namcoRaw[7], -120, 'offset selects sample 0 from byte 2');
  mapper.cpuWrite(0xf800, 0x7e);
  assert.equal(mapper.cpuRead(0x4800), 0x02);

  // All eight channels enabled via $7F bits 4-6 = 7; each updates every 120 cycles.
  const all = makeMapper().mapper;
  writeSound(all, 0x00, 0xf0);
  writeSound(all, 0x01, 0x18);
  for (let ch = 0; ch < 8; ch++) {
    const base = 0x40 + ch * 8;
    writeSound(all, base + 0, 0x00);
    writeSound(all, base + 1, 0x00);
    writeSound(all, base + 2, 0x00);
    writeSound(all, base + 3, 0x00);
    writeSound(all, base + 4, 0xfd); // length 4, frequency high bit 1
    writeSound(all, base + 5, 0x00);
    writeSound(all, base + 6, 0x00);
    writeSound(all, base + 7, 0x0f);
  }
  writeSound(all, 0x7f, 0x7f); // C=7, volume 15
  assert.equal(all.enabledChannelCount(), 8);
  all.advanceCpuCycles(15);
  assert.equal(all.getPhase(7), 0x10000, 'channel 8 updates first');
  assert.equal(all.getPhase(6), 0, 'channel 7 waits for the next slice');
  assert.equal(all.audioMix.namcoRaw[7], 105);
  assert.equal(all.audioMix.namcoRaw[6], 0);
  all.advanceCpuCycles(105); // total 120: all eight channels updated once
  for (let ch = 0; ch < 8; ch++) {
    assert.equal(all.getPhase(ch), 0x10000, `channel ${ch + 1} phase`);
    assert.equal(all.audioMix.namcoRaw[ch], 105, `channel ${ch + 1} raw output`);
    assert.equal(all.audioMix.namco[ch], 15);
  }
  all.advanceCpuCycles(120);
  for (let ch = 0; ch < 8; ch++) assert.equal(all.audioMix.namcoRaw[ch], 0, 'second sample is center 8');

  // Fewer channels: C=1 enables channels 8 and 7 only.
  const subset = makeMapper().mapper;
  writeSound(subset, 0x00, 0xf0);
  writeSound(subset, 0x01, 0x18);
  for (let ch = 0; ch < 8; ch++) {
    const base = 0x40 + ch * 8;
    writeSound(subset, base + 4, 0xfd);
    writeSound(subset, base + 5, 0x00);
    writeSound(subset, base + 7, 0x0f);
  }
  writeSound(subset, 0x7f, 0x1f); // C=1, vol15
  assert.equal(subset.enabledChannelCount(), 2);
  subset.advanceCpuCycles(30); // ch8 then ch7
  assert.equal(subset.getPhase(7), 0x10000);
  assert.equal(subset.getPhase(6), 0x10000);
  assert.equal(subset.getPhase(5), 0, 'disabled channel not clocked');
  assert.deepEqual(subset.audioMix.namco.slice(0, 6), [0, 0, 0, 0, 0, 0]);
  assert.equal(subset.audioMix.namcoRaw[7], 105);
  assert.equal(subset.audioMix.namcoRaw[6], 105);
  subset.advanceCpuCycles(30);
  assert.equal(subset.getPhase(7), 0x20000);
  assert.equal(subset.getPhase(6), 0x20000);
  assert.equal(subset.getPhase(5), 0, 'still disabled');

  // $E000 bit 6 disables sound: no clocking and no output.
  subset.cpuWrite(0xe000, 0x40);
  const phaseBefore = subset.getPhase(7);
  subset.advanceCpuCycles(60);
  assert.equal(subset.getPhase(7), phaseBefore, 'phase frozen while sound disabled');
  assert.equal(subset.audioMix.namcoRaw[7], 0);
  assert.equal(subset.audioMix.namco[7], 0);
  assert.equal(subset.audioMix.namcoMix, 0);
  subset.cpuWrite(0xe000, 0x00);
  subset.advanceCpuCycles(15);
  assert.notEqual(subset.getPhase(7), phaseBefore, 'sound resumes when enabled');

  // Sound RAM writes/reads use $4800/$F800 and save state keeps audio phase.
  subset.cpuWrite(0xf800, 0x80 | 0x7c);
  assert.equal(subset.cpuRead(0x4800), 0xfd);
  assert.equal(subset.soundAddress, 0x7d);
});

test('Namco 163: save/load restores banks, CIRAM, IRQ, sound RAM, phase and outputs deterministically', () => {
  const { mapper, prg } = makeMapper();
  mapper.cpuWrite(0xe000, 0x02);
  mapper.cpuWrite(0xe800, 0x03);
  mapper.cpuWrite(0xf000, 0x04);
  mapper.cpuWrite(0x8000, 9);
  mapper.cpuWrite(0xc000, 0xe0);
  mapper.cpuWrite(0xf800, 0x40);
  mapper.cpuWrite(0x6000, 0x5c);
  mapper.ppuWriteNametable(0x2000, 0x99);
  writeSound(mapper, 0x00, 0xf0);
  writeSound(mapper, 0x01, 0x18);
  writeSound(mapper, 0x78, 0x00);
  writeSound(mapper, 0x7a, 0x00);
  writeSound(mapper, 0x7c, 0xfd);
  writeSound(mapper, 0x7e, 0x00);
  writeSound(mapper, 0x7f, 0x0f);
  mapper.cpuWrite(0x5000, 0xfa);
  mapper.cpuWrite(0x5800, 0xff); // counter starts $7FFA; fires after 5 cycles and stops at $7FFF
  mapper.advanceCpuCycles(20); // updates ch7 once at cycle 15; IRQ pending and stopped
  assert.equal(mapper.irqLine, true);
  assert.equal(mapper.getPhase(7), 0x10000);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));

  const fresh = makeMapper().mapper;
  fresh.cartridge.loadState(mapper.cartridge.saveState());
  fresh.loadState(state);
  assert.equal(fresh.cpuRead(0x8000), prgMarker(prg, 2, 0));
  assert.equal(fresh.ppuReadNametable(0x2000), 0x99);
  assert.equal(fresh.cpuRead(0x6000), 0x5c);
  assert.equal(fresh.irqLine, true);
  assert.equal(fresh.cpuRead(0x5000), 0xff);
  assert.equal(fresh.cpuRead(0x5800), 0x7f);
  assert.equal(fresh.getPhase(7), 0x10000);
  const mixA = JSON.parse(JSON.stringify(mapper.audioMix));
  const mixB = JSON.parse(JSON.stringify(fresh.audioMix));
  assert.deepEqual(mixB, mixA);

  // Continue both from the restored state; waveforms and IRQ stay in lockstep.
  mapper.advanceCpuCycles(15);
  fresh.advanceCpuCycles(15);
  assert.equal(fresh.getPhase(7), mapper.getPhase(7));
  assert.deepEqual(JSON.parse(JSON.stringify(fresh.audioMix)), JSON.parse(JSON.stringify(mapper.audioMix)));
  assert.equal(fresh.soundRam[0x7d], 0x02);
});
