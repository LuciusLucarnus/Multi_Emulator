import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIXER_MAX_TND_INDEX,
  MIXER_PCM_UNITS,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  linearMixChannels,
  mixChannels,
} from '../../systems/nes/Apu.js';
import {
  MAPPER34_MAX_CHR_SIZE,
  MAPPER34_MAX_PRG_SIZE,
  MAPPER34_NINA_CHR_BANK_SIZE,
  MAPPER34_PRG_BANK_SIZE,
  MAPPER79_CHR_BANK_SIZE,
  MAPPER79_MAX_CHR_SIZE,
  MAPPER79_MAX_PRG_SIZE,
  MAPPER79_PRG_BANK_SIZE,
  MAPPER79_REGISTER_MASK,
  MAPPER79_REGISTER_VALUE,
  Mapper34,
  Mapper79,
  Nes,
  NesCartridge,
  parseInes,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  buildBnromRom,
  buildNina03ChrRom,
  buildNina03Rom,
} from '../../scripts/make-test-rom.js';
import {
  formatCompatFolderSummary,
  runCompatFolder,
  summarizeCompatByFolder,
} from '../../scripts/compat.js';
import {
  checkRomState,
  formatStateCheckReport,
  listStateRomEntries,
  runStateCheckFolder,
  summarizeStateCheck,
} from '../../scripts/statecheck.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
const STATE_SCRIPT = join(ROOT, 'scripts', 'statecheck.js');

function readRom(file) {
  return new Uint8Array(readFileSync(join(ROM_DIR, file)));
}

function loadRom(file, options = {}) {
  const bytes = readRom(file);
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, options), cartridge, bytes };
}

function fakeCartridge(overrides = {}) {
  return {
    mapperId: 0,
    submapper: 0,
    mirroring: 'vertical',
    prgRom: new Uint8Array(32768),
    chrRom: new Uint8Array(8192),
    hasChrRam: false,
    chrRam: null,
    header: {},
    ...overrides,
  };
}

const pulseCurve = (n) => (n === 0 ? 0 : 95.52 / (8128 / n + 100));
const tndCurve = (n) => (n === 0 ? 0 : 163.67 / (24329 / n + 100));

test('Round 24 mixer: pulse channels follow the nonlinear NES curve with equal weights', () => {
  assert.equal(mixChannels(0, 0, 0, 0, 0), 0);
  assert.equal(MIXER_PULSE_TABLE.length, 61);
  const values = [];
  for (let level = 1; level <= 15; level++) {
    const pulse1 = mixChannels(level, 0, 0, 0, 0);
    const pulse2 = mixChannels(0, level, 0, 0, 0);
    assert.ok(Math.abs(pulse1 - pulseCurve(level)) < 1e-12, `pulse level ${level} matches curve`);
    assert.ok(Math.abs(pulse1 - MIXER_PULSE_TABLE[level]) < 1e-12, `pulse level ${level} uses the LUT`);
    assert.equal(pulse1, pulse2, 'pulse 1 and pulse 2 have the same weight');
    values.push(pulse1);
  }
  for (let i = 1; i < values.length; i++) {
    assert.ok(values[i] > values[i - 1], 'pulse curve is strictly increasing');
    if (i > 1) {
      assert.ok(
        values[i] - values[i - 1] < values[i - 1] - values[i - 2],
        'pulse curve is concave: each step adds less than the previous one',
      );
    }
  }
  assert.ok(Math.abs(mixChannels(15, 15, 0, 0, 0) - pulseCurve(30)) < 1e-12);
  assert.ok(Math.abs(mixChannels(7, 8, 0, 0, 0) - pulseCurve(15)) < 1e-12);
  // Before (linear approximation) vs after (hardware-measured curve).
  assert.ok(Math.abs(linearMixChannels(15, 15, 0, 0, 0) - 0.2256) < 1e-12);
  assert.ok(Math.abs(mixChannels(15, 15, 0, 0, 0) - 0.257513) < 1e-6);
  assert.ok(mixChannels(15, 15, 0, 0, 0) > linearMixChannels(15, 15, 0, 0, 0));
  // The APU pulse sum is capped at 30; MMC5 pulses invert the same 0..30 range.
  assert.equal(mixChannels(15, 15, 0, 0, 0), MIXER_PULSE_TABLE[30]);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 15, 15), -MIXER_PULSE_TABLE[30]);
  assert.equal(mixChannels(15, 15, 0, 0, 0, 0, 15, 15), 0);
});

test('Round 24 mixer: triangle channel uses the 3x TND weight', () => {
  let previous = 0;
  for (let level = 1; level <= 15; level++) {
    const out = mixChannels(0, 0, level, 0, 0);
    assert.ok(Math.abs(out - tndCurve(3 * level)) < 1e-12, `triangle ${level} uses 3x weight`);
    assert.ok(Math.abs(out - MIXER_TND_TABLE[3 * level]) < 1e-12, `triangle ${level} TND table`);
    assert.ok(out > previous, 'triangle curve is strictly increasing');
    previous = out;
  }
  assert.ok(Math.abs(mixChannels(0, 0, 15, 0, 0) - 0.255477) < 1e-6);
  assert.ok(Math.abs(linearMixChannels(0, 0, 15, 0, 0) - 0.12765) < 1e-12);
  assert.ok(
    mixChannels(0, 0, 15, 0, 0) > 2 * linearMixChannels(0, 0, 15, 0, 0) - 0.001,
    'nonlinear triangle is louder than the linear approximation',
  );
  assert.equal(mixChannels(0, 0, 31, 0, 0), mixChannels(0, 0, 15, 0, 0), 'triangle is clamped to 0..15');
});

test('Round 24 mixer: noise channel uses the 2x TND weight', () => {
  let previous = 0;
  for (let level = 1; level <= 15; level++) {
    const out = mixChannels(0, 0, 0, level, 0);
    assert.ok(Math.abs(out - tndCurve(2 * level)) < 1e-12, `noise ${level} uses 2x weight`);
    assert.ok(out > previous, 'noise curve is strictly increasing');
    previous = out;
  }
  assert.ok(Math.abs(mixChannels(0, 0, 0, 15, 0) - 0.179666) < 1e-6);
  assert.ok(Math.abs(linearMixChannels(0, 0, 0, 15, 0) - 0.0741) < 1e-12);
  assert.ok(
    mixChannels(0, 0, 15, 0, 0) > mixChannels(0, 0, 0, 15, 0),
    'triangle 15 is louder than noise 15',
  );
  assert.equal(mixChannels(0, 0, 0, 31, 0), mixChannels(0, 0, 0, 15, 0), 'noise is clamped to 0..15');
});

test('Round 24 mixer: DMC uses its 7-bit level directly in the TND sum', () => {
  let previous = 0;
  for (let level = 1; level <= 127; level++) {
    const out = mixChannels(0, 0, 0, 0, level);
    assert.ok(Math.abs(out - tndCurve(level)) < 1e-12, `DMC ${level} uses 1x weight`);
    assert.ok(out > previous, 'DMC curve is strictly increasing');
    previous = out;
  }
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 64) - 0.340879) < 1e-6);
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 127) - 0.561346) < 1e-6);
  assert.ok(Math.abs(linearMixChannels(0, 0, 0, 0, 127) - 0.42545) < 1e-12);
  assert.ok(mixChannels(0, 0, 0, 0, 127) > linearMixChannels(0, 0, 0, 0, 127));
  assert.equal(mixChannels(0, 0, 0, 0, 200), mixChannels(0, 0, 0, 0, 127), 'DMC is clamped to 0..127');
});

test('Round 24 mixer: all four channels combine through pulse + TND with stable volume ratios', () => {
  const all = mixChannels(15, 15, 15, 15, 127);
  const expected = pulseCurve(30) + tndCurve(3 * 15 + 2 * 15 + 127);
  assert.ok(Math.abs(all - expected) < 1e-12, 'pulse bank + TND bank');
  assert.ok(Math.abs(all - 0.999980) < 1e-5);
  assert.ok(all < 1.0 && all > 0.99, 'full four-channel mix stays just below 1.0');
  assert.ok(Math.abs(all - (MIXER_PULSE_TABLE[30] + MIXER_TND_TABLE[202])) < 1e-12);

  const separate =
    mixChannels(15, 15, 0, 0, 0) +
    mixChannels(0, 0, 15, 0, 0) +
    mixChannels(0, 0, 0, 15, 0) +
    mixChannels(0, 0, 0, 0, 127);
  assert.ok(all < separate, 'nonlinear mixing compresses simultaneous channels');
  assert.ok(Math.abs(separate - 1.254002) < 1e-5);

  assert.ok(mixChannels(0, 0, 0, 0, 127) > mixChannels(15, 15, 0, 0, 0), 'DMC max > both pulses max');
  assert.ok(
    Math.abs(mixChannels(15, 15, 0, 0, 0) - mixChannels(0, 0, 15, 0, 0)) < 0.003,
    'both pulses max and triangle max have nearly the same level',
  );
  assert.ok(mixChannels(0, 0, 15, 0, 0) > mixChannels(0, 0, 0, 15, 0), 'triangle 15 > noise 15');
  assert.ok(mixChannels(0, 0, 0, 15, 0) > mixChannels(15, 0, 0, 0, 0), 'noise 15 > single pulse 15');

  assert.ok(Math.abs(linearMixChannels(15, 15, 15, 15, 127) - 0.8528) < 1e-12);
  assert.ok(all > linearMixChannels(15, 15, 15, 15, 127));
  // Typical mid-level row from the README before/after table (P8, T8, N8, D64).
  assert.ok(Math.abs(mixChannels(8, 0, 8, 8, 64) - 0.575720) < 1e-5);
  assert.ok(Math.abs(linearMixChannels(8, 0, 8, 8, 64) - 0.382160) < 1e-12);
  assert.equal(MIXER_MAX_TND_INDEX, 202);
  assert.equal(MIXER_PCM_UNITS, 254);
});

test('Round 24 Mapper 34 (BNROM/NINA-001): board selection, bus conflicts, NINA registers and test ROM', () => {
  assert.ok(supportedMappers().includes(34));
  assert.equal(MAPPER34_PRG_BANK_SIZE, 32768);
  assert.equal(MAPPER34_NINA_CHR_BANK_SIZE, 4096);
  assert.equal(MAPPER34_MAX_PRG_SIZE, 128 * 1024);
  assert.equal(MAPPER34_MAX_CHR_SIZE, 64 * 1024);

  // BNROM: NES 2.0 submapper 2, four 32 KiB PRG banks, CHR RAM.
  const bnromPrg = new Uint8Array(4 * 32768).fill(0xff);
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 32768;
    bnromPrg[base] = 0x40 + bank;
    bnromPrg[base + 0x100] = 0x11;
    bnromPrg[base + 0x101] = 0x22;
    bnromPrg[base + 0x102] = 0x33;
    bnromPrg[base + 0x103] = 0x44;
  }
  const bnromCart = new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: bnromPrg,
    chr: new Uint8Array(0),
    nes2: true,
    submapper: 2,
    mirroring: 'vertical',
  })));
  const bnrom = new Mapper34(bnromCart);
  assert.equal(bnrom.id, 34);
  assert.equal(bnrom.name, 'BNROM/NINA-001');
  assert.equal(bnrom.board, 'bnrom');
  assert.equal(bnrom.prgBanks, 4);
  assert.equal(bnrom.mirroring, 'vertical');
  assert.equal(bnrom.cpuRead(0x8000), 0x40);

  // AND bus conflicts: $03 & PRG byte $40 at $8000 stays bank 0.
  bnrom.cpuWrite(0x8000, 0x03);
  assert.equal(bnrom.prgBank, 0);
  assert.equal(bnrom.cpuRead(0x8000), 0x40);
  // Bus-conflict-safe table write: $02 & ROM byte $22 at $8101 = $02 -> bank 2.
  bnrom.cpuWrite(0x8101, 0x02);
  assert.equal(bnrom.prgBank, 2);
  assert.equal(bnrom.cpuRead(0x8000), 0x42);
  // $FF & ROM byte $33 = $33, low two bits -> bank 3.
  bnrom.cpuWrite(0x8102, 0xff);
  assert.equal(bnrom.prgBank, 3);
  assert.equal(bnrom.cpuRead(0x8000), 0x43);
  // $FF & ROM byte $44 = $44, low two bits -> bank 0.
  bnrom.cpuWrite(0x8103, 0xff);
  assert.equal(bnrom.prgBank, 0);
  assert.equal(bnrom.cpuRead(0x8000), 0x40);

  // No PRG RAM on BNROM; unbanked 8 KiB CHR RAM.
  bnrom.openBus = () => 0xab;
  bnrom.cpuWrite(0x6000, 0x5a);
  assert.equal(bnrom.cpuRead(0x6000), 0xab);
  bnrom.ppuWrite(0x0123, 0x5a);
  bnrom.ppuWrite(0x1fff, 0xa5);
  assert.equal(bnrom.ppuRead(0x0123), 0x5a);
  assert.equal(bnrom.ppuRead(0x1fff), 0xa5);

  // Save state round trip.
  bnrom.cpuWrite(0x8101, 0x02);
  const bnromState = JSON.parse(JSON.stringify(bnrom.saveState()));
  assert.equal(bnromState.board, 'bnrom');
  const bnromRestored = new Mapper34(bnromCart);
  bnromRestored.loadState(bnromState);
  assert.equal(bnromRestored.prgBank, 2);
  assert.equal(bnromRestored.cpuRead(0x8000), 0x42);
  assert.equal(bnromRestored.ppuRead(0x0123), 0x5a);
  assert.equal(bnromRestored.mirroring, 'vertical');

  // BNROM with fixed 8 KiB CHR ROM.
  const bnromRomChr = new Uint8Array(8192).fill(0x77);
  const bnromChrMapper = new Mapper34(new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: bnromPrg.slice(0, 32768),
    chr: bnromRomChr,
    nes2: true,
    submapper: 2,
    mirroring: 'horizontal',
  }))));
  assert.equal(bnromChrMapper.board, 'bnrom');
  assert.equal(bnromChrMapper.mirroring, 'horizontal');
  assert.equal(bnromChrMapper.ppuRead(0x0000), 0x77);
  assert.equal(bnromChrMapper.ppuRead(0x1fff), 0x77);
  bnromChrMapper.ppuWrite(0x0000, 0x11);
  assert.equal(bnromChrMapper.ppuRead(0x0000), 0x77, 'CHR ROM ignores writes');

  // NINA-001: NES 2.0 submapper 1, 4 x 32 KiB PRG, 16 x 4 KiB CHR.
  const ninaPrg = new Uint8Array(4 * 32768).fill(0xff);
  for (let bank = 0; bank < 4; bank++) ninaPrg[bank * 32768] = 0x60 + bank;
  const ninaChr = new Uint8Array(16 * 4096);
  for (let bank = 0; bank < 16; bank++) {
    ninaChr.fill(0x80 + bank, bank * 4096, (bank + 1) * 4096);
  }
  const ninaCart = new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: ninaPrg,
    chr: ninaChr,
    nes2: true,
    submapper: 1,
    mirroring: 'horizontal',
  })));
  const nina = new Mapper34(ninaCart);
  assert.equal(nina.board, 'nina001');
  assert.equal(nina.chrBanks, 16);
  assert.equal(nina.mirroring, 'horizontal');
  assert.equal(nina.cpuRead(0x8000), 0x60);
  assert.equal(nina.ppuRead(0x0000), 0x80);
  assert.equal(nina.ppuRead(0x1000), 0x80);

  // Registers $7FFD-$7FFF sit on top of PRG RAM.
  nina.cpuWrite(0x7ffd, 0x02);
  assert.equal(nina.prgBank, 2);
  assert.equal(nina.cpuRead(0x7ffd), 0x02, 'register write is visible in PRG RAM');
  assert.equal(nina.cpuRead(0x8000), 0x62);
  nina.cpuWrite(0x6000, 0x5a);
  assert.equal(nina.cpuRead(0x6000), 0x5a);
  assert.equal(nina.cpuRead(0x7ffc), 0x00);
  nina.cpuWrite(0x7ffe, 0x0b);
  nina.cpuWrite(0x7fff, 0x03);
  assert.equal(nina.chrBank0, 0x0b);
  assert.equal(nina.chrBank1, 0x03);
  assert.equal(nina.cpuRead(0x7ffe), 0x0b);
  assert.equal(nina.cpuRead(0x7fff), 0x03);
  assert.equal(nina.ppuRead(0x0000), 0x8b);
  assert.equal(nina.ppuRead(0x0fff), 0x8b);
  assert.equal(nina.ppuRead(0x1000), 0x83);
  assert.equal(nina.ppuRead(0x1fff), 0x83);
  // 4-bit CHR registers; no bus conflicts; writes to $8000-$FFFF are ignored.
  nina.cpuWrite(0x7ffe, 0x1f);
  assert.equal(nina.chrBank0, 0x0f);
  assert.equal(nina.ppuRead(0x0000), 0x8f);
  nina.openBus = () => 0xee;
  nina.cpuWrite(0x8000, 0x00);
  assert.equal(nina.prgBank, 2, 'writes to $8000-$FFFF are ignored on NINA-001');
  assert.equal(nina.cpuRead(0x4020), 0xee);

  // Save state round trip.
  const ninaState = JSON.parse(JSON.stringify(nina.saveState()));
  assert.equal(ninaState.board, 'nina001');
  const ninaRestored = new Mapper34(ninaCart);
  ninaRestored.loadState(ninaState);
  assert.equal(ninaRestored.prgBank, 2);
  assert.equal(ninaRestored.chrBank0, 0x0f);
  assert.equal(ninaRestored.chrBank1, 0x03);
  assert.equal(ninaRestored.ppuRead(0x0000), 0x8f);
  assert.equal(ninaRestored.ppuRead(0x1000), 0x83);
  assert.equal(ninaRestored.cpuRead(0x6000), 0x5a);

  // iNES heuristic without submapper: CHR ROM > 8 KiB -> NINA-001, CHR RAM
  // or CHR ROM <= 8 KiB -> BNROM.
  const heuristicNina = new Mapper34(new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: ninaPrg.slice(0, 65536),
    chr: ninaChr.slice(0, 16384),
  }))));
  assert.equal(heuristicNina.board, 'nina001');
  const heuristicBnrom = new Mapper34(new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: bnromPrg.slice(0, 65536),
    chr: new Uint8Array(0),
  }))));
  assert.equal(heuristicBnrom.board, 'bnrom');
  const heuristicChr8k = new Mapper34(new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: bnromPrg.slice(0, 65536),
    chr: new Uint8Array(8192).fill(0x33),
  }))));
  assert.equal(heuristicChr8k.board, 'bnrom');
  assert.equal(heuristicChr8k.ppuRead(0x1234), 0x33);

  // NINA-001 with CHR RAM via submapper 1: two 4 KiB windows over 8 KiB RAM.
  const ninaRamCart = new NesCartridge(parseInes(makeInesRom({
    mapper: 34,
    prg: ninaPrg,
    chr: new Uint8Array(0),
    nes2: true,
    submapper: 1,
  })));
  const ninaRam = new Mapper34(ninaRamCart);
  assert.equal(ninaRam.board, 'nina001');
  ninaRam.cpuWrite(0x7ffe, 0x01);
  ninaRam.cpuWrite(0x7fff, 0x00);
  ninaRam.ppuWrite(0x0010, 0x42);
  assert.equal(ninaRamCart.chrRam[0x1010], 0x42);
  assert.equal(ninaRam.ppuRead(0x0010), 0x42);
  assert.equal(ninaRam.ppuRead(0x1010), 0x00);

  // Validation errors.
  assert.throws(
    () => new Mapper34(fakeCartridge({
      mapperId: 34,
      submapper: 2,
      prgRom: new Uint8Array(32768 + 1),
    })),
    /BNROM\/NINA-001 needs PRG ROM in 32 KiB banks/,
  );
  assert.throws(
    () => new Mapper34(fakeCartridge({
      mapperId: 34,
      submapper: 2,
      prgRom: new Uint8Array(5 * 32768),
    })),
    /BNROM\/NINA-001 supports at most 128 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper34(fakeCartridge({
      mapperId: 34,
      submapper: 2,
      chrRom: new Uint8Array(16384),
    })),
    /BNROM needs 8 KiB of CHR ROM\/RAM/,
  );
  assert.throws(
    () => new Mapper34(fakeCartridge({
      mapperId: 34,
      submapper: 1,
      chrRom: new Uint8Array(4096 + 1),
    })),
    /NINA-001 needs CHR ROM in 4 KiB banks or CHR RAM/,
  );
  assert.throws(
    () => new Mapper34(fakeCartridge({
      mapperId: 34,
      submapper: 1,
      chrRom: new Uint8Array(17 * 4096),
    })),
    /NINA-001 supports at most 64 KiB CHR ROM/,
  );

  // Own test ROM: NES 2.0 mapper 34 submapper 2, generator match, markers.
  const rom = loadRom('polycore-bnrom.nes', { headless: true, rewind: false });
  assert.equal(rom.cartridge.header.format, 'NES 2.0');
  assert.equal(rom.cartridge.header.mapper, 34);
  assert.equal(rom.cartridge.submapper, 2);
  assert.equal(rom.cartridge.prgRom.length, 131072);
  assert.equal(rom.cartridge.hasChrRam, true);
  assert.equal(rom.cartridge.mirroring, 'vertical');
  assert.equal(bytesEqual(buildBnromRom(), rom.bytes), true, 'BNROM ROM matches generator');
  for (let i = 0; i < 8; i++) rom.sys.runFrame();
  assert.equal(rom.sys.mapper.name, 'BNROM/NINA-001');
  assert.equal(rom.sys.mapper.id, 34);
  assert.equal(rom.sys.mapper.board, 'bnrom');
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 4)), [0x5e, 1, 1, 1]);
  assert.equal(rom.sys.mapper.prgBank, 0);
  assert.equal(rom.cartridge.chrRam[0], 0x5a);
  assert.equal(rom.cartridge.chrRam[0x1fff], 0xa5);
  const serialized = JSON.parse(JSON.stringify(rom.sys.serializeState()));
  const restoredRom = loadRom('polycore-bnrom.nes', { headless: true, rewind: false }).sys;
  restoredRom.deserializeState(serialized);
  assert.deepEqual(Array.from(restoredRom.ram.subarray(0, 4)), [0x5e, 1, 1, 1]);
  assert.equal(restoredRom.mapper.cpuRead(0x8000), rom.sys.mapper.cpuRead(0x8000));
});

test('Round 24 Mapper 79 (NINA-03/06): register decode, compatibility latch with bus conflicts and test ROM', () => {
  assert.ok(supportedMappers().includes(79));
  assert.equal(MAPPER79_PRG_BANK_SIZE, 32768);
  assert.equal(MAPPER79_CHR_BANK_SIZE, 8192);
  assert.equal(MAPPER79_MAX_PRG_SIZE, 64 * 1024);
  assert.equal(MAPPER79_MAX_CHR_SIZE, 64 * 1024);
  assert.equal(MAPPER79_REGISTER_MASK, 0xe100);
  assert.equal(MAPPER79_REGISTER_VALUE, 0x4100);

  const prg = new Uint8Array(2 * 32768).fill(0xff);
  for (let bank = 0; bank < 2; bank++) {
    const base = bank * 32768;
    prg[base] = 0x50 + bank;
    prg[base + 0x100] = 0x0b;
    prg[base + 0x101] = 0x06;
    prg[base + 0x102] = 0xff;
  }
  const chr = new Uint8Array(8 * 8192);
  for (let bank = 0; bank < 8; bank++) chr.fill(0x80 + bank, bank * 8192, (bank + 1) * 8192);
  const cartridge = new NesCartridge(parseInes(makeInesRom({
    mapper: 79,
    prg,
    chr,
    mirroring: 'vertical',
  })));
  const mapper = new Mapper79(cartridge);
  assert.equal(mapper.id, 79);
  assert.equal(mapper.name, 'NINA-03/06');
  assert.equal(mapper.prgBanks, 2);
  assert.equal(mapper.chrBanks, 8);
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.cpuRead(0x8000), 0x50);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // Valid register windows: $4100-$41FF, $4300-$43FF, ..., $5F00-$5FFF.
  for (const address of [0x4100, 0x41ff, 0x4300, 0x45aa, 0x47ff, 0x5d12, 0x5f00, 0x5fff]) {
    mapper.cpuWrite(address, 0x0b); // PRG bank 1, CHR bank 3
    assert.equal(mapper.prgBank, 1, `$${address.toString(16)} selects PRG bank 1`);
    assert.equal(mapper.chrBank, 3, `$${address.toString(16)} selects CHR bank 3`);
    assert.equal(mapper.cpuRead(0x8000), 0x51);
    assert.equal(mapper.ppuRead(0x0000), 0x83);
    mapper.cpuWrite(address, 0x05); // PRG bank 0, CHR bank 5
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrBank, 5);
    assert.equal(mapper.ppuRead(0x1fff), 0x85);
  }

  // Hardware register has no bus conflicts, ignores upper bits and has no readback.
  mapper.openBus = () => 0xee;
  mapper.cpuWrite(0x5f00, 0xfb); // ....PCCC = 1011: PRG 1, CHR 3; upper bits ignored
  assert.equal(mapper.bankSelect, 0x0b);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x5f00), 0xee, 'register addresses read open bus');
  mapper.cpuWrite(0x5f00, 0x00);

  // Invalid addresses must not change the latch.
  for (const address of [0x4000, 0x4200, 0x4400, 0x5e00, 0x6000, 0x7fff]) {
    mapper.cpuWrite(address, 0x09);
  }
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // $8000-$FFFF compatibility latch (mapper 148/CNROM style) with AND conflicts.
  mapper.cpuWrite(0x8000, 0x0b); // ROM byte $50 -> $0b & $50 = 0, no change
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  mapper.cpuWrite(0x8100, 0x0b); // ROM byte $0b -> PRG 1, CHR 3
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x51);
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  mapper.cpuWrite(0x8100, 0x1f); // bank 1 ROM byte $0b: $1f & $0b = $0b, unchanged
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 3);
  mapper.cpuWrite(0x8000, 0x03); // bank 1 marker $51: $03 & $51 = $01 -> PRG 0, CHR 1
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x50);
  assert.equal(mapper.ppuRead(0x0000), 0x81);
  mapper.cpuWrite(0x8101, 0xff); // ROM byte $06: $ff & $06 = $06 -> PRG 0, CHR 6
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 6);
  assert.equal(mapper.ppuRead(0x0000), 0x86);
  mapper.cpuWrite(0x8102, 0x0b); // ROM byte $ff: $0b & $ff = $0b -> PRG 1, CHR 3
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x51);
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  // Official register resets full state.
  mapper.cpuWrite(0x4300, 0x00);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // No PRG RAM; writes to $4100-$5FFF/ROM do not touch RAM.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0xab);

  // CHR RAM is accepted and banked in 8 KiB windows (8 KiB = one bank).
  const ramCart = new NesCartridge(parseInes(makeInesRom({
    mapper: 79,
    prg: prg.slice(0, 32768),
    chr: new Uint8Array(0),
  })));
  assert.equal(ramCart.hasChrRam, true);
  const ramMapper = new Mapper79(ramCart);
  ramMapper.cpuWrite(0x5f00, 0x05);
  ramMapper.ppuWrite(0x0123, 0x5a);
  assert.equal(ramCart.chrRam[0x0123], 0x5a);
  assert.equal(ramMapper.ppuRead(0x0123), 0x5a);

  // Save state round trip and partial state without bankSelect.
  mapper.cpuWrite(0x5f00, 0x0f); // PRG 1, CHR 7
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.bankSelect, 0x0f);
  const fresh = new Mapper79(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 1);
  assert.equal(fresh.chrBank, 7);
  assert.equal(fresh.bankSelect, 0x0f);
  assert.equal(fresh.cpuRead(0x8000), 0x51);
  assert.equal(fresh.ppuRead(0x0000), 0x87);
  assert.equal(fresh.mirroring, 'vertical');
  const partial = new Mapper79(cartridge);
  partial.loadState({ prgBank: 1, chrBank: 2, mirroring: 'vertical' });
  assert.equal(partial.bankSelect, 0x0a);
  assert.equal(partial.prgBank, 1);
  assert.equal(partial.chrBank, 2);
  assert.equal(partial.ppuRead(0x0000), 0x82);

  // Validation errors.
  assert.throws(
    () => new Mapper79(fakeCartridge({ mapperId: 79, prgRom: new Uint8Array(32768 + 1) })),
    /NINA-03\/06 needs PRG ROM in 32 KiB banks/,
  );
  assert.throws(
    () => new Mapper79(fakeCartridge({ mapperId: 79, prgRom: new Uint8Array(3 * 32768) })),
    /NINA-03\/06 supports at most 64 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper79(fakeCartridge({ mapperId: 79, prgRom: new Uint8Array(32768), chrRom: new Uint8Array(8192 + 1) })),
    /NINA-03\/06 needs CHR ROM in 8 KiB banks or CHR RAM/,
  );
  assert.throws(
    () => new Mapper79(fakeCartridge({ mapperId: 79, prgRom: new Uint8Array(32768), chrRom: new Uint8Array(9 * 8192) })),
    /NINA-03\/06 supports at most 64 KiB CHR ROM/,
  );

  // Own test ROM: iNES mapper 79, 64 KiB PRG/CHR, generator match, markers.
  const rom = loadRom('polycore-nina03.nes', { headless: true, rewind: false });
  assert.equal(rom.cartridge.header.format, 'iNES');
  assert.equal(rom.cartridge.header.mapper, 79);
  assert.equal(rom.cartridge.prgRom.length, 65536);
  assert.equal(rom.cartridge.chrRom.length, 65536);
  assert.equal(rom.cartridge.mirroring, 'vertical');
  assert.equal(bytesEqual(buildNina03Rom(), rom.bytes), true, 'NINA-03/06 ROM matches generator');
  assert.equal(bytesEqual(buildNina03ChrRom(), rom.cartridge.chrRom), true, 'CHR matches generator');
  for (let i = 0; i < 8; i++) rom.sys.runFrame();
  assert.equal(rom.sys.mapper.name, 'NINA-03/06');
  assert.equal(rom.sys.mapper.id, 79);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0x86]);
  assert.equal(rom.sys.mapper.prgBank, 0);
  assert.equal(rom.sys.mapper.chrBank, 0);
  const serialized = JSON.parse(JSON.stringify(rom.sys.serializeState()));
  const restoredRom = loadRom('polycore-nina03.nes', { headless: true, rewind: false }).sys;
  restoredRom.deserializeState(serialized);
  assert.deepEqual(Array.from(restoredRom.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0x86]);
  assert.equal(restoredRom.mapper.cpuRead(0x8000), rom.sys.mapper.cpuRead(0x8000));
  assert.equal(restoredRom.mapper.ppuRead(0x0000), rom.sys.mapper.ppuRead(0x0000));
});

test('Round 24 state check: report, CLI, errors and all own test ROMs pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'polycore-statecheck-'));
  try {
    copyFileSync(join(ROM_DIR, 'polycore-demo.nes'), join(dir, 'demo.nes'));
    copyFileSync(join(ROM_DIR, 'polycore-bnrom.nes'), join(dir, 'bnrom.nes'));
    const results = runStateCheckFolder(dir, { frames: 3 });
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((result) => result.result), ['OK', 'OK']);
    for (const result of results) {
      assert.match(result.stateChecksum, /^[0-9a-f]{16}$/);
      assert.equal(result.stateChecksum, result.reloadedChecksum, 'loaded state matches saved state');
      assert.match(result.continuedChecksum, /^[0-9a-f]{16}$/);
      assert.deepEqual(result.errors, []);
    }
    assert.deepEqual(summarizeStateCheck(results), { total: 2, ok: 2, fail: 0 });
    const report = formatStateCheckReport(results);
    assert.match(report, /File\s*\|\s*Result\s*\|\s*State checksum/);
    assert.match(report, /demo\.nes\s*\|\s*OK\s*\|/);
    assert.match(report, /Summary: 2 ROM\(s\): 2 OK, 0 FAIL/);

    const run = (args) =>
      spawnSync(process.execPath, [STATE_SCRIPT, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30000,
      });
    const help = run(['--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /Usage:/);
    assert.match(help.stdout, /--frames/);
    const cli = run([dir, '--frames', '3']);
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /Save-state check:/);
    assert.match(cli.stdout, /demo\.nes\s*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /Summary: 2 ROM\(s\): 2 OK, 0 FAIL/);
    const jsonCli = run([dir, '--frames', '2', '--json']);
    assert.equal(jsonCli.status, 0, jsonCli.stderr || jsonCli.stdout);
    const rows = JSON.parse(jsonCli.stdout);
    assert.equal(rows.length, 2);
    assert.deepEqual(Object.keys(rows[0]).sort(), [
      'continuedChecksum',
      'elapsedMs',
      'errors',
      'file',
      'frames',
      'path',
      'reloadedChecksum',
      'replayChecksum',
      'result',
      'rewindChecksum',
      'stateChecksum',
    ]);
    assert.equal(rows[0].result, 'OK');

    // A corrupt ROM fails cleanly with exit code 1.
    const badDir = join(dir, 'bad');
    mkdirSync(badDir);
    writeFileSync(join(badDir, 'broken.nes'), Buffer.from('NOTNES!!not-a-rom', 'ascii'));
    const badResult = checkRomState(join(badDir, 'broken.nes'), { frames: 1 });
    assert.equal(badResult.result, 'FAIL');
    assert.ok(badResult.errors.length > 0);
    const badCli = run([badDir, '--frames', '1']);
    assert.equal(badCli.status, 1, badCli.stderr || badCli.stdout);
    assert.match(badCli.stdout, /Summary: 1 ROM\(s\): 0 OK, 1 FAIL/);

    // Usage errors.
    const missing = run([join(dir, 'missing')]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /ROM folder does not exist/i);
    const textDir = join(dir, 'text');
    mkdirSync(textDir);
    writeFileSync(join(textDir, 'notes.txt'), 'not a ROM');
    const noNes = run([textDir]);
    assert.equal(noNes.status, 2);
    assert.match(noNes.stderr, /no ROM files found/i);
    const badFrames = run([dir, '--frames', '0']);
    assert.equal(badFrames.status, 2);
    assert.match(badFrames.stderr, /--frames must be a positive integer/i);

    // Every checked-in NES test ROM passes the save/load/compare check.
    assert.equal(listStateRomEntries(ROM_DIR, { extensions: ['.nes'] }).length, 113);
    const allResults = runStateCheckFolder(ROM_DIR, { frames: 8, extensions: ['.nes'] });
    assert.equal(allResults.length, 113);
    for (const result of allResults) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
      assert.match(result.rewindChecksum, /^[0-9a-f]{16}$/);
      assert.match(result.replayChecksum, /^[0-9a-f]{16}$/);
    }
    assert.deepEqual(summarizeStateCheck(allResults), { total: 113, ok: 113, fail: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Round 24 compat folder summary reports slowest, fastest and total time per folder', async () => {
  const results = [
    { file: 'a-good.nes', folder: '.', mapper: '0 (NROM)', result: 'OK', errors: [], elapsedMs: 120.5 },
    { file: 'b-slow.nes', folder: '.', mapper: '69 (Sunsoft FME-7)', result: 'OK', errors: [], elapsedMs: 980.5 },
    { file: 'sub/c-mid.nes', folder: 'sub', mapper: '0 (NROM)', result: 'OK', errors: [], elapsedMs: 300 },
    { file: 'sub/d-fast.nes', folder: 'sub', mapper: '0 (NROM)', result: 'OK', errors: [], elapsedMs: 100 },
  ];
  const summaries = summarizeCompatByFolder(results);
  assert.equal(summaries.length, 2);
  assert.equal(summaries[0].folder, '.');
  assert.equal(summaries[0].total, 2);
  assert.equal(summaries[0].totalMs, 1101);
  assert.deepEqual(summaries[0].slowest, { file: 'b-slow.nes', ms: 980.5 });
  assert.deepEqual(summaries[0].fastest, { file: 'a-good.nes', ms: 120.5 });
  assert.equal(summaries[1].folder, 'sub');
  assert.equal(summaries[1].totalMs, 400);
  assert.deepEqual(summaries[1].slowest, { file: 'sub/c-mid.nes', ms: 300 });
  assert.deepEqual(summaries[1].fastest, { file: 'sub/d-fast.nes', ms: 100 });

  const text = formatCompatFolderSummary(results);
  assert.match(text, /^Folder summary:/);
  assert.match(
    text,
    /\.\s+2 ROM\(s\): 2 OK, 0 FAIL, 0 UNSUPPORTED; 1\.1 s total; slowest b-slow\.nes \(980\.5 ms\); fastest a-good\.nes \(120\.5 ms\)/,
  );
  assert.match(
    text,
    /sub\s+2 ROM\(s\): 2 OK, 0 FAIL, 0 UNSUPPORTED; 0\.4 s total; slowest sub\/c-mid\.nes \(300\.0 ms\); fastest sub\/d-fast\.nes \(100\.0 ms\)/,
  );
  // Results without timing keep the old summary format.
  const noTiming = formatCompatFolderSummary([
    { file: 'x.nes', folder: '.', result: 'OK', errors: [] },
  ]);
  assert.match(noTiming, /\.\s+1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED$/m);

  // A real quick run carries elapsedMs on every result and fills the summary.
  const dir = mkdtempSync(join(tmpdir(), 'polycore-compat-time-'));
  try {
    copyFileSync(join(ROM_DIR, 'polycore-demo.nes'), join(dir, 'demo.nes'));
    copyFileSync(join(ROM_DIR, 'polycore-nina03.nes'), join(dir, 'nina03.nes'));
    const real = await runCompatFolder(dir, { frames: 2, concurrency: 1 });
    assert.equal(real.length, 2);
    for (const result of real) {
      assert.equal(result.result, 'OK', result.errors.join('; '));
      assert.ok(Number.isFinite(result.elapsedMs) && result.elapsedMs > 0, `${result.file} elapsedMs`);
    }
    const realSummary = formatCompatFolderSummary(real);
    assert.match(realSummary, /2 ROM\(s\): 2 OK, 0 FAIL, 0 UNSUPPORTED; \d+\.\d s total/);
    assert.match(realSummary, /slowest (?:demo|nina03)\.nes \(\d+\.\d ms\); fastest (?:demo|nina03)\.nes \(\d+\.\d ms\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
