import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Nes } from '../../systems/nes/Nes.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { parseInes } from '../../systems/nes/InesParser.js';
import { createMapper, isMapperSupported, supportedMappers } from '../../systems/nes/index.js';
import { Mapper115 } from '../../systems/nes/Mapper115.js';
import { Mapper248 } from '../../systems/nes/Mapper248.js';
import { Mapper90 } from '../../systems/nes/Mapper90.js';
import { Mapper255 } from '../../systems/nes/Mapper255.js';
import {
  ROUND29_ROMS,
  buildMapper115Rom,
  buildMapper90bRom,
  buildMapper255RamRom,
} from '../../scripts/round29-roms.js';
import { buildMapper248Rom } from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function cartFor(mapper, prg, chr, options = {}) {
  return new NesCartridge(parseInes(makeInesRom({ mapper, prg, chr, ...options })));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('Round 29 mapper registry covers 73 IDs including 115 and keeps 248 registered', () => {
  const ids = supportedMappers();
  assert.equal(ids.length, 73);
  assert.ok(ids.includes(115));
  assert.ok(ids.includes(248));
  assert.equal(isMapperSupported(115), true);
  assert.equal(createMapper(cartFor(115, new Uint8Array(0x80000), new Uint8Array(0x80000))).name, 'Kasheng SFC');
  assert.equal(createMapper(cartFor(248, new Uint8Array(0x80000), new Uint8Array(0x80000))).name, 'Kasheng SFC (mapper 248 alias)');
});

test('Mapper 115: MMC3/NROM modes, PRG/CHR A18, register mirrors, Sharp IRQ and save state', () => {
  const prg = new Uint8Array(64 * 8192);
  for (let bank = 0; bank < 64; bank++) {
    prg.fill(0xff, bank * 8192, (bank + 1) * 8192);
    prg[bank * 8192 + 0x400] = bank;
  }
  const chr = new Uint8Array(512 * 1024);
  for (let bank = 0; bank < 512; bank++) {
    chr.fill(0xff, bank * 1024, (bank + 1) * 1024);
    chr[bank * 1024] = bank & 0xff;
    chr[bank * 1024 + 1] = (bank >> 8) & 1;
  }
  const cartridge = cartFor(115, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper115(cartridge);
  mapper.openBus = () => 0xee;
  assert.ok(mapper instanceof Mapper115);
  assert.equal(mapper.name, 'Kasheng SFC');

  // Power-on: MMC3 mode, R6/R7 = 0, fixed banks 30/31.
  assert.equal(mapper.cpuRead(0x8400), 0);
  assert.equal(mapper.cpuRead(0xa400), 0);
  assert.equal(mapper.cpuRead(0xc400), 30);
  assert.equal(mapper.cpuRead(0xe400), 31);

  // MMC3 mode with PRG A18 selects banks 33 and 62/63.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  mapper.cpuWrite(0x8000, 7);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.cpuRead(0x8400), 1);
  assert.equal(mapper.cpuRead(0xa400), 2);
  mapper.cpuWrite(0x6000, 0x20);
  assert.equal(mapper.cpuRead(0x8400), 33);
  assert.equal(mapper.cpuRead(0xc400), 62);
  assert.equal(mapper.cpuRead(0xe400), 63);
  // P bit swaps R6 and the fixed second-to-last bank inside the selected half.
  mapper.cpuWrite(0x8000, 0x40 | 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8400), 62, 'P=1: $8000 uses the fixed second-to-last bank');
  assert.equal(mapper.cpuRead(0xc400), 33, 'P=1: $C000 uses R6');
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  mapper.cpuWrite(0x6000, 0x00);
  assert.equal(mapper.cpuRead(0x8400), 1);
  assert.equal(mapper.cpuRead(0xc400), 30);

  // NROM-128: p selects the 16 KiB bank inside the 256 KiB half.
  mapper.cpuWrite(0x6000, 0x82); // PPP=1, p=0 -> 16 KiB bank 2 -> 8 KiB banks 4/5
  assert.equal(mapper.cpuRead(0x8400), 4);
  assert.equal(mapper.cpuRead(0xc400), 4);
  mapper.cpuWrite(0x6000, 0xa3); // A18=1, PPP=1, p=1 -> 16 KiB bank 18? (0x10 | 2 | 1 = 19)
  assert.equal(mapper.cpuRead(0x8400), 38);
  assert.equal(mapper.cpuRead(0xc400), 38);
  // NROM-256: CPU A14 selects the 16 KiB half; A18 shifts into the second half.
  mapper.cpuWrite(0x6000, 0x90); // M=1, N=1, PPP=0
  assert.equal(mapper.cpuRead(0x8400), 0);
  assert.equal(mapper.cpuRead(0xc400), 2);
  mapper.cpuWrite(0x6000, 0xb0); // A18=1
  assert.equal(mapper.cpuRead(0x8400), 32);
  assert.equal(mapper.cpuRead(0xc400), 34);
  mapper.cpuWrite(0x6000, 0x00);

  // CHR A18 via $6001; 1 KiB MMC3 CHR mode uses R2 at $0000-$03FF.
  mapper.cpuWrite(0x8000, 0x82);
  mapper.cpuWrite(0x8001, 5);
  mapper.cpuWrite(0x6001, 0);
  assert.equal(mapper.ppuRead(0x0000), 5);
  assert.equal(mapper.ppuRead(0x0001), 0);
  mapper.cpuWrite(0x6001, 1);
  assert.equal(mapper.ppuRead(0x0000), 5);
  assert.equal(mapper.ppuRead(0x0001), 1);
  assert.equal(mapper.ppuRead(0x0400), 0);
  assert.equal(mapper.ppuRead(0x0401), 1);
  // CHR A18 only uses bit 0 of $6001.
  mapper.cpuWrite(0x6001, 0xfe);
  assert.equal(mapper.chrOuter, 0);

  // $6000-$7FFF is entirely register mirrors (mask $E003); no PRG RAM.
  mapper.cpuWrite(0x6100, 0x5a);
  assert.equal(mapper.cpuRead(0x6100), 0xee);
  assert.equal(mapper.cpuRead(0x6000), 0xee);
  mapper.cpuWrite(0x6ab8, 0x20); // A1-A0 = 0 -> $6000 register
  assert.equal(mapper.prgModeReg, 0x20);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x6ff9, 0x01); // A1-A0 = 1 -> $6001 register
  assert.equal(mapper.chrOuter, 1);
  assert.equal(mapper.cpuRead(0x6002), 0x00);
  mapper.solderPads = 5;
  assert.equal(mapper.cpuRead(0x6002), 5);
  assert.equal(mapper.cpuRead(0x6ffe), 5, '$6002 mirrors across $6000-$7FFF');

  // Sharp IRQ behavior: latch 0 raises an IRQ on every A12 rise.
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xc001, 0x00);
  mapper.cpuWrite(0xe001, 0x00);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqLine, true, 'first A12 rise with latch 0 triggers');
  mapper.cpuWrite(0xe000, 0x00);
  mapper.cpuWrite(0xe001, 0x00);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqLine, true, 'second scanline triggers again');

  // Save state carries the outer registers alongside the MMC3 state.
  mapper.cpuWrite(0x6000, 0x20);
  mapper.cpuWrite(0x6001, 1);
  const state = clone(mapper.saveState());
  assert.equal(state.prgMode115, 0x20);
  assert.equal(state.chrOuter115, 1);
  const restored = new Mapper115(cartridge);
  restored.loadState(state);
  assert.equal(restored.prgModeReg, 0x20);
  assert.equal(restored.chrOuter, 1);
  assert.equal(restored.cpuRead(0x8400), 33);
  assert.equal(restored.ppuRead(0x0001), 1);
  restored.loadState({});
  assert.equal(restored.prgModeReg, 0);
  assert.equal(restored.chrOuter, 0);

  assert.throws(
    () => new Mapper115(cartFor(115, new Uint8Array(16384), new Uint8Array(8192))),
    /needs at least 32 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper115(cartFor(115, new Uint8Array(0x100000), new Uint8Array(8192))),
    /supports at most 512 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper115(cartFor(115, new Uint8Array(32768), new Uint8Array(65 * 8192))),
    /supports at most 512 KiB CHR ROM/,
  );
});

test('Mapper 90: $D003 outer PRG/CHR, 256/512 KiB CHR, MMC4 latches, mode 3 and IRQ details', () => {
  const prg = new Uint8Array(128 * 8192);
  for (let bank = 0; bank < 128; bank++) {
    prg.fill(0xff, bank * 8192, (bank + 1) * 8192);
    prg[bank * 8192] = bank;
  }
  const chr = new Uint8Array(512 * 1024);
  for (let bank = 0; bank < 512; bank++) {
    chr.fill(0xff, bank * 1024, (bank + 1) * 1024);
    chr[bank * 1024] = bank & 0xff;
    chr[bank * 1024 + 1] = (bank >> 8) & 1;
  }
  const cartridge = cartFor(90, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper90(cartridge);
  assert.equal(mapper.name, 'J.Y. Company ASIC');

  // $D003 PP bits (2-1) select 512 KiB PRG outer banks.
  mapper.cpuWrite(0xd000, 0x00); // PRG mode 0 fixed last 32 KiB, CHR 8K
  assert.equal(mapper.cpuRead(0x8000), 60);
  assert.equal(mapper.cpuRead(0xe000), 63);
  mapper.cpuWrite(0xd003, 0x02);
  assert.equal(mapper.cpuRead(0x8000), 124);
  assert.equal(mapper.cpuRead(0xe000), 127);
  mapper.cpuWrite(0xd003, 0x00);
  assert.equal(mapper.cpuRead(0xe000), 63);

  // 8 KiB PRG mode 3 reverses bits 0-6 of the bank register (6-bit result).
  mapper.cpuWrite(0xd000, 0x07); // mode 3 + switchable last
  for (const [reg, value] of [[0, 0x04], [1, 0x10], [2, 0x08], [3, 0x02]]) {
    mapper.cpuWrite(0x8000 + reg, value);
  }
  assert.equal(mapper.cpuRead(0x8000), 16, '0x04 -> bit 2 reversed to bit 4');
  assert.equal(mapper.cpuRead(0xa000), 4, '0x10 -> bit 4 reversed to bit 2');
  assert.equal(mapper.cpuRead(0xc000), 8, 'bit 3 stays bit 3');
  assert.equal(mapper.cpuRead(0xe000), 32, '0x02 -> bit 1 reversed to bit 5');
  mapper.cpuWrite(0xd000, 0x03); // mode 3 fixed upper bank
  assert.equal(mapper.cpuRead(0xe000), 63);
  mapper.cpuWrite(0xd000, 0x87); // mode 3 + PRG ROM at $6000
  assert.equal(mapper.cpuRead(0x6000), 32);
  mapper.cpuWrite(0xd000, 0x02);

  // PRG mode 0/1 masks and $6000 PRG bank formula.
  mapper.cpuWrite(0xd000, 0x04); // 32 KiB, switchable last
  mapper.cpuWrite(0x8003, 0x12); // low 4 bits -> 32 KiB bank 8 -> 8 KiB banks 8..11
  assert.equal(mapper.cpuRead(0x8000), 8);
  assert.equal(mapper.cpuRead(0xe000), 11);
  mapper.cpuWrite(0xd000, 0x00);
  assert.equal(mapper.cpuRead(0x8000), 60);
  assert.equal(mapper.cpuRead(0xe000), 63);
  mapper.cpuWrite(0xd000, 0x05); // 16 KiB switchable upper
  mapper.cpuWrite(0x8001, 2);
  mapper.cpuWrite(0x8003, 0x11); // low 5 bits -> 16 KiB bank 34 -> 8 KiB banks 34/35
  assert.equal(mapper.cpuRead(0x8000), 4);
  assert.equal(mapper.cpuRead(0xa000), 5);
  assert.equal(mapper.cpuRead(0xc000), 34);
  assert.equal(mapper.cpuRead(0xe000), 35);
  mapper.cpuWrite(0xd000, 0x01);
  assert.equal(mapper.cpuRead(0xc000), 62);
  assert.equal(mapper.cpuRead(0xe000), 63);
  mapper.cpuWrite(0xd000, 0x81); // PRG ROM at $6000, 16 KiB mode
  assert.equal(mapper.cpuRead(0x6000), 35);
  mapper.cpuWrite(0x8003, 0xff); // registers are masked to 7 bits
  assert.equal(mapper.prgRegs[3], 0x7f);

  // CHR 256 KiB mode: C + cc select outer 256 KiB blocks, $A000 is ignored.
  mapper.cpuWrite(0xd000, 0x02); // CHR 8 KiB
  mapper.cpuWrite(0xd003, 0x01); // C=1, L=0
  mapper.cpuWrite(0x9000, 3);
  mapper.cpuWrite(0xa000, 5); // must be ignored
  assert.equal(mapper.ppuRead(0x0000), 0x18, '(3 & 0x1f) << 3 = 24');
  assert.equal(mapper.ppuRead(0x0001), 1, 'outer block 1 makes 1 KiB bank 280');
  mapper.cpuWrite(0xd003, 0x19); // cc=3, C=1 -> block 7
  assert.equal(mapper.outerChrBlock, 7);
  mapper.cpuWrite(0xd003, 0x00);

  // CHR 512 KiB mode: chrLow | chrHigh << 8 masked to 9 bits, C ignored.
  mapper.cpuWrite(0xd003, 0x20);
  mapper.cpuWrite(0x9000, 3);
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.ppuRead(0x0000), 3);
  assert.equal(mapper.ppuRead(0x0001), 1);
  mapper.cpuWrite(0xd003, 0x21); // C ignored in 512 KiB mode
  assert.equal(mapper.ppuRead(0x0000), 3);
  assert.equal(mapper.ppuRead(0x0001), 1);
  mapper.cpuWrite(0xd003, 0x00);

  // 4 KiB CHR mode without MMC4 latches uses pairs 0 and 4; low bits mask.
  mapper.cpuWrite(0xd000, 0x0a);
  mapper.cpuWrite(0x9000, 0x42); // masked to 6 bits -> 2 -> bank 8
  mapper.cpuWrite(0x9004, 4); // pair 4 -> bank 16
  assert.equal(mapper.ppuRead(0x0000), 8);
  assert.equal(mapper.ppuRead(0x1000), 16);

  // 4 KiB CHR mode with MMC4 latches ($D003 bit 7).
  mapper.cpuWrite(0xd003, 0x80);
  mapper.cpuWrite(0x9000, 0);
  mapper.cpuWrite(0x9002, 2);
  mapper.cpuWrite(0x9004, 4);
  mapper.cpuWrite(0x9006, 6);
  for (let i = 0; i < 8; i++) mapper.cpuWrite(0xa000 + i, 0);
  assert.deepEqual(mapper.chrLatch, [0, 1], 'power-on latches: low 0, upper 1');
  assert.equal(mapper.ppuRead(0x0000), 0, 'lower half pair 0');
  assert.equal(mapper.ppuRead(0x1000), 24, 'upper half pair 6');
  mapper.ppuRead(0x0fe8); // trigger lower latch -> 1 (pair 2, bank 8)
  assert.equal(mapper.chrLatch[0], 1);
  mapper.ppuRead(0x1fd8); // trigger upper latch -> 0 (pair 4, bank 16)
  assert.equal(mapper.chrLatch[1], 0);
  assert.equal(mapper.ppuRead(0x0000), 8);
  assert.equal(mapper.ppuRead(0x1000), 16);
  mapper.ppuRead(0x0fd8); // back to pair 0
  mapper.ppuRead(0x1fe8); // back to pair 6
  assert.equal(mapper.ppuRead(0x0000), 0);
  assert.equal(mapper.ppuRead(0x1000), 24);

  // IRQ: decrementing prescaler underflows at 0 and clocks the counter.
  mapper.cpuWrite(0xc002, 0);
  mapper.cpuWrite(0xc006, 0);
  mapper.cpuWrite(0xc004, 2);
  mapper.cpuWrite(0xc005, 1);
  mapper.cpuWrite(0xc001, 0x84); // down, mask 7, CPU M2 source
  mapper.cpuWrite(0xc003, 1);
  mapper.advanceCpuCycles(10);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, false, 'no IRQ before the second clock');
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xff);
  assert.equal(mapper.irqLine, true, 'counter 0 wraps to 0xff and raises IRQ');
  // $C003 bit 0 = 1 enables only and must keep a pending IRQ.
  mapper.cpuWrite(0xc003, 1);
  assert.equal(mapper.irqPending, true);
  mapper.cpuWrite(0xc002, 0);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqPrescaler, 0);
  // $C000 bit 0 = 1 also keeps pending; bit 0 = 0 clears and resets.
  mapper.irqPending = true;
  mapper.cpuWrite(0xc000, 1);
  assert.equal(mapper.irqPending, true);
  mapper.cpuWrite(0xc000, 0);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.irqEnabled, false);
  // $C004/$C005 load XORed prescaler/counter values.
  mapper.cpuWrite(0xc006, 0x55);
  mapper.cpuWrite(0xc004, 0x00);
  mapper.cpuWrite(0xc005, 0xaa);
  assert.equal(mapper.irqPrescaler, 0x55);
  assert.equal(mapper.irqCounter, 0xff);
  // Funky mode bit and $C007 are stored and survive save states.
  mapper.cpuWrite(0xc001, 0x0c);
  mapper.cpuWrite(0xc007, 0x5a);
  assert.equal(mapper.irqFunkyMode, true);
  assert.equal(mapper.irqFunkyModeReg, 0x5a);

  // IRQ source 3 clocks on CPU writes to $8000-$FFFF.
  mapper.cpuWrite(0xc006, 0);
  mapper.cpuWrite(0xc005, 0xff);
  mapper.cpuWrite(0xc004, 0);
  mapper.cpuWrite(0xc001, 0x4f); // up, mask 7, funky bit, CPU write source
  mapper.cpuWrite(0xc002, 0);
  mapper.cpuWrite(0xc003, 1);
  mapper.advanceCpuCycles(20);
  assert.equal(mapper.irqLine, false);
  for (let i = 0; i < 7; i++) mapper.cpuWrite(0x8000, 0);
  assert.equal(mapper.irqLine, false);
  mapper.cpuWrite(0x8000, 0);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true);

  // Save state round trip with all new fields.
  mapper.cpuWrite(0xd003, 0x80);
  const state = clone(mapper.saveState());
  assert.equal(state.outerChrBlock, 0);
  assert.equal(state.mmc4ChrMode, true);
  assert.equal(state.chrLatch.length, 2);
  assert.equal(state.irqFunkyModeReg, 0x5a);
  const restored = new Mapper90(cartridge);
  restored.loadState(state);
  assert.deepEqual(clone(restored.saveState()), state);
  assert.equal(restored.irqFunkyMode, true);
  assert.equal(restored.irqFunkyModeReg, 0x5a);
  restored.loadState({});
  assert.deepEqual(restored.chrLatch, [0, 1]);
  assert.equal(restored.outerChrBlock, 0);
  assert.equal(restored.outerChr512, false);
  assert.equal(restored.mmc4ChrMode, false);
  assert.equal(restored.irqFunkyMode, false);
  assert.equal(restored.irqFunkyModeReg, 0);
});

test('Mapper 255: 74\'670 4x4-bit RAM at $5800-$5803, mirrors and save state', () => {
  const prg = new Uint8Array(8 * 16384);
  for (let bank = 0; bank < 8; bank++) prg.fill(0x40 + bank, bank * 16384, (bank + 1) * 16384);
  const chr = new Uint8Array(4 * 8192);
  for (let bank = 0; bank < 4; bank++) chr.fill(0x80 + bank, bank * 8192, (bank + 1) * 8192);
  const cart = cartFor(255, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper255(cart);
  mapper.openBus = () => 0xa0;
  assert.equal(mapper.cpuRead(0x5800), 0xa0, 'upper nibble is CPU open bus');
  mapper.cpuWrite(0x5800, 0x1f);
  assert.equal(mapper.cpuRead(0x5800), 0xaf, 'low nibble stored');
  mapper.cpuWrite(0x5803, 0xf7);
  assert.equal(mapper.cpuRead(0x5803), 0xa7);
  assert.equal(mapper.cpuRead(0x5802), 0xa0);
  // $5804-$5FFF mirrors $5800-$5803 by A1-A0.
  mapper.cpuWrite(0x5805, 0x05);
  assert.equal(mapper.cpuRead(0x5801), 0xa5);
  mapper.cpuWrite(0x5ff7, 0x09);
  assert.equal(mapper.cpuRead(0x5803), 0xa9);
  assert.equal(mapper.cpuRead(0x5800), 0xaf);
  assert.equal(mapper.cpuRead(0x5fff), 0xa9, 'last mirror maps register 3');
  // Banking latch still ignores $5800 writes.
  assert.equal(mapper.latch, 0);
  mapper.cpuWrite(0x8081, 0xff);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.cpuRead(0xc000), 0x43);

  const state = clone(mapper.saveState());
  assert.deepEqual(state.ram670, [0x0f, 0x05, 0x00, 0x09]);
  const restored = new Mapper255(cart);
  restored.openBus = () => 0xa0;
  restored.loadState(state);
  assert.deepEqual(Array.from(restored.ram670), [0x0f, 0x05, 0x00, 0x09]);
  assert.equal(restored.cpuRead(0x5800), 0xaf);
  assert.equal(restored.cpuRead(0x5801), 0xa5);
  assert.equal(restored.latch, 0x8081);
  restored.loadState({});
  assert.deepEqual(Array.from(restored.ram670), [0, 0, 0, 0]);
});

const EXPECTED_MARKERS = {
  'polycore-mapper115.nes': [0x5e, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper248.nes': [0x5e, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper90b.nes': [0x5e, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper255-ram.nes': [0x5e, 1, 1, 1, 0xd0],
};

test('Round 29 test ROMs: builders match checked-in files, headers and self-test markers', () => {
  const builderByName = {
    'polycore-mapper115.nes': buildMapper115Rom,
    'polycore-mapper248.nes': buildMapper248Rom,
    'polycore-mapper90b.nes': buildMapper90bRom,
    'polycore-mapper255-ram.nes': buildMapper255RamRom,
  };
  assert.equal(ROUND29_ROMS.length, 3);
  for (const [name, build] of ROUND29_ROMS) {
    const path = join(ROM_DIR, name);
    assert.ok(existsSync(path), `${name} exists`);
    const bytes = new Uint8Array(readFileSync(path));
    assert.equal(bytesEqual(build(), bytes), true, `${name} matches its builder`);
  }
  const mapperById = { 115: 115, 248: 248, 90: 90, 255: 255 };
  for (const [name, expected] of Object.entries(EXPECTED_MARKERS)) {
    const bytes = new Uint8Array(readFileSync(join(ROM_DIR, name)));
    assert.equal(bytesEqual(builderByName[name](), bytes), true, `${name} builder`);
    const header = new NesCartridge(parseInes(bytes));
    const mapperId = name.includes('255') ? 255 : name.includes('90') ? 90 : name.includes('248') ? 248 : 115;
    assert.equal(header.header.format, 'iNES');
    assert.equal(header.header.mapper, mapperById[mapperId], `${name} mapper`);
    const sys = new Nes(header, { headless: true, rewind: false });
    let frames = 0;
    while (frames < 20 && sys.ram[expected.length - 1] !== 0xd0) {
      sys.runFrame();
      frames += 1;
    }
    assert.deepEqual(
      Array.from(sys.ram.subarray(0, expected.length)),
      expected,
      `${name} markers after ${frames} frame(s)`,
    );
  }
});
