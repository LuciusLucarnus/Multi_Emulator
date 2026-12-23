import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper10,
  Mapper11,
  Mapper66,
  Mapper71,
  createMapper,
  isMapperSupported,
  supportedMappers,
} from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

/** PRG with a distinct marker byte at the start of each unit. */
function patternPrg(size, unit = 0x2000) {
  const prg = new Uint8Array(size);
  for (let i = 0; i < size; i++) prg[i] = ((Math.floor(i / unit) * 13 + 7 + (i & 0xff)) & 0xff);
  return prg;
}

/** CHR where every 4 KiB bank is filled with one marker byte ($30 + bank). */
function markerChr(kib) {
  const chr = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < kib / 4; bank++) {
    chr.fill((0x30 + bank) & 0xff, bank * 4096, (bank + 1) * 4096);
  }
  return chr;
}

/** CHR where every 8 KiB bank is filled with one marker byte ($30 + bank). */
function markerChr8(kib) {
  const chr = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < kib / 8; bank++) {
    chr.fill((0x30 + bank) & 0xff, bank * 8192, (bank + 1) * 8192);
  }
  return chr;
}

test('mappers 10, 11, 66 and 71 are registered and exported; mapper 8 stays unsupported', () => {
  assert.deepEqual(supportedMappers(), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]);
  for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]) assert.equal(isMapperSupported(id), true);
  assert.equal(isMapperSupported(8), false);
  assert.equal(isMapperSupported(12), false);

  const cart10 = cartridgeFor({ mapper: 10, prg: patternPrg(0x20000, 0x4000), chr: markerChr(64) });
  assert.ok(createMapper(cart10) instanceof Mapper10);
  assert.equal(createMapper(cart10).name, 'MMC4');
  const cart11 = cartridgeFor({ mapper: 11, prg: patternPrg(0x20000, 0x8000), chr: markerChr8(128) });
  assert.ok(createMapper(cart11) instanceof Mapper11);
  assert.equal(createMapper(cart11).name, 'Color Dreams');
  const cart66 = cartridgeFor({ mapper: 66, prg: patternPrg(0x20000, 0x8000), chr: markerChr8(32) });
  assert.ok(createMapper(cart66) instanceof Mapper66);
  assert.equal(createMapper(cart66).name, 'GxROM');
  const cart71 = cartridgeFor({ mapper: 71, prg: patternPrg(0x20000, 0x4000), chr: new Uint8Array(0) });
  assert.ok(createMapper(cart71) instanceof Mapper71);
  assert.equal(createMapper(cart71).name, 'Camerica');
});

// --- Mapper 10 (MMC4) ------------------------------------------------------

test('MMC4 (mapper 10): 16 KiB PRG banking, fixed last bank, PRG RAM and $F000 mirroring', () => {
  const prg = patternPrg(0x20000, 0x4000); // eight 16 KiB banks
  const chr = markerChr(64); // sixteen 4 KiB banks
  const cartridge = cartridgeFor({ mapper: 10, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper10(cartridge);
  const mirrorChanges = [];
  mapper.onMirroring = (m) => mirrorChanges.push(m);

  // Reset: PRG bank 0 at $8000, last bank 7 fixed at $C000.
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xbfff), 0);
  assert.equal(mapper.prgBankFor(0xc000), 7);
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[0x3fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[7 * 0x4000]);
  assert.equal(mapper.cpuRead(0xffff), prg[7 * 0x4000 + 0x3fff]);

  // $A000 bits 0-3; values wrap modulo 8 banks.
  mapper.cpuWrite(0xa000, 0x03);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.prgBankFor(0x8000), 3);
  assert.equal(mapper.cpuRead(0x8000), prg[3 * 0x4000]);
  assert.equal(mapper.cpuRead(0xffff), prg[7 * 0x4000 + 0x3fff], 'last bank stays fixed');
  mapper.cpuWrite(0xafff, 0x0d);
  assert.equal(mapper.prgBank, 5, '13 wraps to bank 5');
  mapper.cpuWrite(0xa000, 0xff);
  assert.equal(mapper.prgBank, 7, '15 wraps to bank 7');
  mapper.cpuWrite(0xa000, 0x10);
  assert.equal(mapper.prgBank, 0, 'bit 4 ignored');

  // 8 KiB PRG RAM at $6000-$7FFF.
  mapper.cpuWrite(0x6000, 0x42);
  mapper.cpuWrite(0x7fff, 0x99);
  assert.equal(mapper.cpuRead(0x6000), 0x42);
  assert.equal(mapper.cpuRead(0x7fff), 0x99);

  // $B000-$E000 select 4 KiB banks; latches reset to $FE (index 1).
  mapper.cpuWrite(0xb000, 0x04);
  mapper.cpuWrite(0xc000, 0x05);
  mapper.cpuWrite(0xd000, 0x06);
  mapper.cpuWrite(0xe000, 0x07);
  assert.equal(mapper.leftLatch, 1);
  assert.equal(mapper.rightLatch, 1);
  assert.equal(mapper.chrBankFor(0x0000), 5);
  assert.equal(mapper.chrBankFor(0x1000), 7);
  assert.equal(mapper.ppuRead(0x0000), 0x35);
  assert.equal(mapper.ppuRead(0x1000), 0x37);

  // Bank registers are 5 bits and wrap modulo 16 CHR banks.
  mapper.cpuWrite(0xb000, 0xff);
  assert.equal(mapper.leftBanks[0], 0x1f);
  mapper.leftLatch = 0;
  assert.equal(mapper.chrBankFor(0x0000), 0x1f % 16);
  mapper.leftLatch = 1;

  // Mirroring register $F000 bit 0.
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xf000, 0x01);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa000, 0x02);
  assert.equal(mapper.mirroring, 'horizontal', 'other registers do not change mirroring');
  mapper.cpuWrite(0xf000, 0x00);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(mirrorChanges, ['horizontal', 'vertical']);
});

test('MMC4 (mapper 10): PPU latch trigger ranges, old-bank read and save state', () => {
  const prg = patternPrg(0x20000, 0x4000);
  const chr = markerChr(64);
  const cartridge = cartridgeFor({ mapper: 10, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper10(cartridge);
  mapper.cpuWrite(0xb000, 0x04);
  mapper.cpuWrite(0xc000, 0x05);
  mapper.cpuWrite(0xd000, 0x06);
  mapper.cpuWrite(0xe000, 0x07);

  // Left latch starts at $FE (bank 5). Addresses outside the MMC4 tile ranges do not trigger.
  mapper.ppuRead(0x0fd7);
  mapper.ppuRead(0x0fe0);
  mapper.ppuRead(0x0fe7);
  assert.equal(mapper.leftLatch, 1, 'addresses outside $0FD8-$0FDF/$0FE8-$0FEF do not trigger');
  // $0FD8-$0FDF selects $FD; the triggering read still uses the old bank 5.
  assert.equal(mapper.ppuRead(0x0fdc), 0x35, 'trigger read returns old $FE bank');
  assert.equal(mapper.leftLatch, 0);
  assert.equal(mapper.ppuRead(0x0000), 0x34, 'subsequent reads use $FD bank 4');
  // The whole $0FE8-$0FEF range selects $FE again.
  mapper.ppuRead(0x0fe8);
  assert.equal(mapper.leftLatch, 1);
  mapper.ppuRead(0x0fe8);
  mapper.ppuRead(0x0fdf);
  assert.equal(mapper.leftLatch, 0);
  mapper.ppuRead(0x0fef);
  assert.equal(mapper.leftLatch, 1);

  // Right latch: reset at $FE (bank 7); $1FD8-$1FDF selects $FD, $1FE8-$1FEF selects $FE.
  mapper.ppuRead(0x1fd7);
  mapper.ppuRead(0x1fe0);
  mapper.ppuRead(0x1fe7);
  assert.equal(mapper.rightLatch, 1, 'addresses outside $1FD8-$1FDF/$1FE8-$1FEF do not trigger');
  assert.equal(mapper.ppuRead(0x1fdc), 0x37, 'trigger read returns old $FE bank');
  assert.equal(mapper.rightLatch, 0);
  assert.equal(mapper.ppuRead(0x1000), 0x36, 'subsequent reads use $FD bank 6');
  mapper.ppuRead(0x1fe8);
  assert.equal(mapper.rightLatch, 1);
  mapper.ppuRead(0x1fdf);
  assert.equal(mapper.rightLatch, 0);
  mapper.ppuRead(0x1fef);
  assert.equal(mapper.rightLatch, 1);

  // Save state round-trip, including PPU mirroring callback.
  mapper.cpuWrite(0xa000, 0x02);
  mapper.cpuWrite(0xb000, 0x08);
  mapper.cpuWrite(0xc000, 0x09);
  mapper.cpuWrite(0xd000, 0x0a);
  mapper.cpuWrite(0xe000, 0x0b);
  mapper.ppuRead(0x0fdf); // left = $FD
  mapper.ppuRead(0x1fef); // right = $FE
  mapper.cpuWrite(0xf000, 0x01); // horizontal
  const state = mapper.saveState();
  assert.equal(JSON.parse(JSON.stringify(state)).prgBank, 2);

  const fresh = new Mapper10(cartridge);
  const restored = [];
  fresh.onMirroring = (m) => restored.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 2);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.deepEqual(restored, ['horizontal']);
  assert.deepEqual(Array.from(fresh.leftBanks), [8, 9]);
  assert.deepEqual(Array.from(fresh.rightBanks), [0x0a, 0x0b]);
  assert.equal(fresh.leftLatch, 0);
  assert.equal(fresh.rightLatch, 1);
  assert.equal(fresh.cpuRead(0x8000), prg[2 * 0x4000]);
  assert.equal(fresh.ppuRead(0x0000), 0x38, 'left $FD bank 8');
  assert.equal(fresh.ppuRead(0x1000), 0x3b, 'right $FE bank 11');
});

test('MMC4 (mapper 10): CHR RAM mapping, latch trigger on read and validation errors', () => {
  const cartridge = cartridgeFor({ mapper: 10, prg: patternPrg(0x8000, 0x4000), chr: new Uint8Array(0) });
  assert.equal(cartridge.hasChrRam, true);
  const mapper = new Mapper10(cartridge);
  assert.equal(mapper.chrBanks, 2, '8 KiB CHR RAM = two 4 KiB banks');
  mapper.cpuWrite(0xb000, 1);
  mapper.cpuWrite(0xc000, 0);
  mapper.cpuWrite(0xd000, 1);
  mapper.cpuWrite(0xe000, 0);
  mapper.ppuWrite(0x0123, 0x5a);
  assert.equal(cartridge.chrRam[0x0123], 0x5a, 'left reset latch selects bank 0');
  mapper.ppuRead(0x0fd8); // left latch -> $FD (bank 1)
  mapper.ppuWrite(0x0123, 0x77);
  assert.equal(cartridge.chrRam[0x1123], 0x77, 'writes follow the latched bank');
  mapper.ppuWrite(0x1123, 0x66); // right latch reset $FE -> bank 0
  assert.equal(cartridge.chrRam[0x0123], 0x66);
  assert.equal(mapper.ppuRead(0x1123), 0x66);
  assert.equal(mapper.ppuRead(0x0123), 0x77, 'left table still reads bank 1');

  const badPrgCart = cartridgeFor({ mapper: 10, prg: patternPrg(0x8000, 0x4000), chr: markerChr(16) });
  badPrgCart.prgRom = new Uint8Array(8192);
  assert.throws(() => new Mapper10(badPrgCart), /16 KiB/);
  const badChrCart = cartridgeFor({ mapper: 10, prg: patternPrg(0x8000, 0x4000), chr: markerChr(16) });
  badChrCart.chrRom = new Uint8Array(2048);
  badChrCart.hasChrRam = false;
  assert.throws(() => new Mapper10(badChrCart), /4 KiB/);
});

// --- Mapper 11 (Color Dreams) ---------------------------------------------

test('Color Dreams (mapper 11): 32 KiB PRG / 8 KiB CHR banking, AND bus conflicts, mirroring and save state', () => {
  const prg = patternPrg(0x20000, 0x8000); // four 32 KiB banks
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 0x8000;
    prg[base + 0x1000] = 0x21; // CPU $9000
    prg[base + 0x1001] = 0xf3; // CPU $9001
    prg[base + 0x1002] = 0x32; // CPU $9002
    prg[base + 0x1003] = 0x10; // CPU $9003
  }
  const chr = markerChr8(128); // sixteen 8 KiB banks
  const cartridge = cartridgeFor({ mapper: 11, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper11(cartridge);
  const mirrorChanges = [];
  mapper.onMirroring = (m) => mirrorChanges.push(m);

  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.ppuRead(0x0000), 0x30);

  // Conflict-safe table writes: value AND ROM byte gives bits 0-1 PRG, 4-7 CHR.
  mapper.cpuWrite(0x9000, 0x21);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 2);
  assert.equal(mapper.cpuRead(0x8000), prg[1 * 0x8000]);
  assert.equal(mapper.cpuRead(0xffff), prg[1 * 0x8000 + 0x7fff]);
  assert.equal(mapper.ppuRead(0x0000), 0x32);
  assert.equal(mapper.ppuRead(0x1fff), 0x32);

  mapper.cpuWrite(0x9001, 0xf3);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.chrBank, 15);
  assert.equal(mapper.cpuRead(0x8000), prg[3 * 0x8000]);
  assert.equal(mapper.ppuRead(0x1234), 0x3f);
  mapper.cpuWrite(0x9002, 0x32);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.chrBank, 3);
  mapper.cpuWrite(0x9003, 0x10);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 1);

  // Mirroring is fixed from the header; latch writes do not change it.
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.ppuRead(0x2010), mapper.ppuRead(0x2410), 'vertical header ignored as mapper has no mirror register');
  assert.deepEqual(mirrorChanges, []);

  // No PRG RAM on Color Dreams boards.
  mapper.cpuWrite(0x6000, 0x42);
  assert.equal(mapper.cpuRead(0x6000), 0);

  // Save state round-trip.
  mapper.cpuWrite(0x9002, 0x32);
  const state = mapper.saveState();
  const fresh = new Mapper11(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 2);
  assert.equal(fresh.chrBank, 3);
  assert.equal(fresh.mirroring, 'vertical');
  assert.equal(fresh.cpuRead(0x8000), prg[2 * 0x8000]);
  assert.equal(fresh.ppuRead(0x0000), 0x33);

  // Wrap modulo available banks for smaller ROMs.
  const smallPrg = patternPrg(0x10000, 0x8000);
  smallPrg[0x1000] = 0xf3;
  smallPrg[0x8000 + 0x1000] = 0xf3;
  const small = new Mapper11(
    cartridgeFor({ mapper: 11, prg: smallPrg, chr: markerChr(16), mirroring: 'horizontal' }),
  );
  small.cpuWrite(0x9000, 0xf3);
  assert.equal(small.prgBank, 1, 'PRG bank 3 wraps to 1 of 2 banks');
  assert.equal(small.chrBank, 1, 'CHR bank 15 wraps to 1 of 2 banks');
  assert.equal(small.mirroring, 'horizontal');
});

test('Color Dreams (mapper 11): AND bus conflicts, CHR RAM and validation', () => {
  const prg = new Uint8Array(0x20000);
  prg.fill(0xff);
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 0x8000;
    prg[base + 0x100] = 0x21; // CPU $8100
    prg[base + 0x200] = 0xf0; // CPU $8200
  }
  const chr = markerChr8(128);

  const mapper = new Mapper11(cartridgeFor({ mapper: 11, prg, chr }));
  mapper.cpuWrite(0x8100, 0x3f);
  assert.equal(0x3f & 0x21, 0x21);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 2);
  mapper.cpuWrite(0x8000, 0x00);
  assert.equal(mapper.prgBank, 0);
  mapper.cpuWrite(0x8200, 0x33);
  assert.equal(0x33 & 0xf0, 0x30);
  assert.equal(mapper.prgBank, 0, '0x33 & 0xf0 = 0x30 -> PRG bits 0');
  assert.equal(mapper.chrBank, 3, '0x30 bits 4-7 = 3 -> CHR bank 3');

  // CHR RAM fallback.
  const ramPrg = new Uint8Array(0x10000);
  ramPrg.fill(0xff);
  const ramCart = cartridgeFor({ mapper: 11, prg: ramPrg, chr: new Uint8Array(0) });
  assert.equal(ramCart.hasChrRam, true);
  const ramMapper = new Mapper11(ramCart);
  ramMapper.cpuWrite(0x8000, 0x10);
  assert.equal(ramMapper.chrBank, 0, 'single 8 KiB CHR RAM bank wraps');
  ramMapper.ppuWrite(0x0100, 0x5a);
  assert.equal(ramMapper.ppuRead(0x0100), 0x5a);
  assert.equal(ramCart.chrRam[0x0100], 0x5a, 'single 8 KiB bank wraps');

  const badPrgCart = cartridgeFor({ mapper: 11, prg: patternPrg(0x10000, 0x8000), chr });
  badPrgCart.prgRom = new Uint8Array(16384);
  assert.throws(() => new Mapper11(badPrgCart), /32 KiB/);
  const badChrCart = cartridgeFor({ mapper: 11, prg: patternPrg(0x10000, 0x8000), chr });
  badChrCart.chrRom = new Uint8Array(4096);
  badChrCart.hasChrRam = false;
  assert.throws(() => new Mapper11(badChrCart), /8 KiB/);
});

// --- Mapper 66 (GxROM) -----------------------------------------------------

test('GxROM (mapper 66): 32 KiB PRG / 8 KiB CHR latch, fixed mirroring, AND conflicts and save state', () => {
  const prg = patternPrg(0x20000, 0x8000); // four 32 KiB banks
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 0x8000;
    prg[base + 0x1000] = 0x23; // CPU $9000
    prg[base + 0x1001] = 0x10; // CPU $9001
    prg[base + 0x1002] = 0xcc; // CPU $9002
    prg[base + 0x1003] = 0x32; // CPU $9003
  }
  const chr = markerChr8(32); // four 8 KiB banks
  const cartridge = cartridgeFor({ mapper: 66, prg, chr, mirroring: 'horizontal' });
  const mapper = new Mapper66(cartridge);
  const mirrorChanges = [];
  mapper.onMirroring = (m) => mirrorChanges.push(m);

  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.ppuRead(0x0000), 0x30);

  // Bits 4-5 = PRG bank, bits 0-1 = CHR bank; latch writes mirror through $8000-$FFFF.
  mapper.cpuWrite(0x9000, 0x23);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x8000), prg[2 * 0x8000]);
  assert.equal(mapper.cpuRead(0xffff), prg[2 * 0x8000 + 0x7fff]);
  assert.equal(mapper.ppuRead(0x0000), 0x33);
  assert.equal(mapper.ppuRead(0x1fff), 0x33);

  mapper.cpuWrite(0x9001, 0x10);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.cpuRead(0x8000), prg[1 * 0x8000]);

  // Bits 6-7 and 2-3 are ignored.
  mapper.cpuWrite(0x9002, 0xcc);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);

  // Fixed mirroring from header, no PRG RAM.
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(mirrorChanges, []);
  mapper.cpuWrite(0x6000, 0x12);
  assert.equal(mapper.cpuRead(0x6000), 0);

  // Wrap for smaller carts.
  const smallPrg = patternPrg(0x10000, 0x8000);
  smallPrg[0x1000] = 0x33;
  smallPrg[0x8000 + 0x1000] = 0x33;
  const small = new Mapper66(
    cartridgeFor({ mapper: 66, prg: smallPrg, chr: markerChr(16), mirroring: 'vertical' }),
  );
  small.cpuWrite(0x9000, 0x33);
  assert.equal(small.prgBank, 1, 'PRG bank 3 wraps to 1 of 2');
  assert.equal(small.chrBank, 1, 'CHR bank 3 wraps to 1 of 2');
  assert.equal(small.mirroring, 'vertical');

  // AND-type bus conflicts: written value AND mapped ROM byte.
  const conflictPrg = new Uint8Array(0x20000);
  conflictPrg.fill(0xff);
  for (let bank = 0; bank < 4; bank++) conflictPrg[bank * 0x8000 + 0x100] = 0x23;
  const conflict = new Mapper66(cartridgeFor({ mapper: 66, prg: conflictPrg, chr }));
  conflict.cpuWrite(0x8100, 0x33);
  assert.equal(conflict.prgBank, 2);
  assert.equal(conflict.chrBank, 3);
  conflict.cpuWrite(0x8100, 0x10);
  assert.equal(conflict.prgBank, 0, '0x10 & 0x23 = 0');
  assert.equal(conflict.chrBank, 0);

  // Save state round-trip.
  mapper.cpuWrite(0x9003, 0x32);
  const state = mapper.saveState();
  const fresh = new Mapper66(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 3);
  assert.equal(fresh.chrBank, 2);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.cpuRead(0x8000), prg[3 * 0x8000]);
  assert.equal(fresh.ppuRead(0x0000), 0x32);

  // CHR RAM fallback.
  const ramPrg = new Uint8Array(0x10000);
  ramPrg.fill(0xff);
  const ramCart = cartridgeFor({ mapper: 66, prg: ramPrg, chr: new Uint8Array(0) });
  const ramMapper = new Mapper66(ramCart);
  ramMapper.cpuWrite(0x8000, 0x01);
  ramMapper.ppuWrite(0x0200, 0x77);
  assert.equal(ramMapper.ppuRead(0x0200), 0x77);
  assert.equal(ramCart.chrRam[0x0200], 0x77);

  const badPrgCart = cartridgeFor({ mapper: 66, prg: patternPrg(0x10000, 0x8000), chr });
  badPrgCart.prgRom = new Uint8Array(16384);
  assert.throws(() => new Mapper66(badPrgCart), /32 KiB/);
  const badChrCart = cartridgeFor({ mapper: 66, prg: patternPrg(0x10000, 0x8000), chr });
  badChrCart.chrRom = new Uint8Array(4096);
  badChrCart.hasChrRam = false;
  assert.throws(() => new Mapper66(badChrCart), /8 KiB/);
});

// --- Mapper 71 (Camerica) --------------------------------------------------

test('Camerica (mapper 71): 16 KiB bank switch at $C000, fixed last bank, CHR RAM and save state', () => {
  const prg = patternPrg(0x20000, 0x4000); // eight 16 KiB banks
  const cartridge = cartridgeFor({ mapper: 71, prg, chr: new Uint8Array(0), mirroring: 'vertical' });
  assert.equal(cartridge.hasChrRam, true);
  const mapper = new Mapper71(cartridge);
  const mirrorChanges = [];
  mapper.onMirroring = (m) => mirrorChanges.push(m);

  assert.equal(mapper.mirrorLatch, null);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xc000), 7);
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[0x3fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[7 * 0x4000]);
  assert.equal(mapper.cpuRead(0xffff), prg[7 * 0x4000 + 0x3fff]);

  // Bank select lives at $C000-$FFFF; writes at $8000-$BFFF never change the bank.
  mapper.cpuWrite(0x8000, 0x05);
  assert.equal(mapper.prgBank, 0);
  mapper.cpuWrite(0xbfff, 0x05);
  assert.equal(mapper.prgBank, 0);
  mapper.cpuWrite(0xc000, 0x03);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.cpuRead(0x8000), prg[3 * 0x4000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[3 * 0x4000 + 0x3fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[7 * 0x4000], 'last bank fixed');
  mapper.cpuWrite(0xffff, 0x0a);
  assert.equal(mapper.prgBank, 2, '10 wraps to bank 2 of 8');
  mapper.cpuWrite(0xc000, 0x10);
  assert.equal(mapper.prgBank, 0, 'only bits 0-3 select the bank');

  // Header mirroring applies until the optional Fire Hawk latch at $9000-$9FFF is written.
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0x9000, 0x10);
  assert.equal(mapper.mirrorLatch, 1);
  assert.equal(mapper.mirroring, 'single-high');
  mapper.cpuWrite(0x9fff, 0x01);
  assert.equal(mapper.mirrorLatch, 0);
  assert.equal(mapper.mirroring, 'single');
  assert.deepEqual(mirrorChanges, ['single-high', 'single']);

  // No PRG RAM, fixed 8 KiB CHR RAM.
  mapper.cpuWrite(0x6000, 0x55);
  assert.equal(mapper.cpuRead(0x6000), 0);
  mapper.ppuWrite(0x0123, 0x5a);
  mapper.ppuWrite(0x1123, 0x6b);
  assert.equal(mapper.ppuRead(0x0123), 0x5a);
  assert.equal(mapper.ppuRead(0x1123), 0x6b);
  assert.equal(cartridge.chrRam[0x0123], 0x5a);
  assert.equal(cartridge.chrRam[0x1123], 0x6b);

  // Save state round-trip.
  mapper.cpuWrite(0xc000, 0x06);
  mapper.cpuWrite(0x9000, 0x10);
  const state = mapper.saveState();
  const fresh = new Mapper71(cartridge);
  const restored = [];
  fresh.onMirroring = (m) => restored.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 6);
  assert.equal(fresh.mirrorLatch, 1);
  assert.equal(fresh.mirroring, 'single-high');
  assert.deepEqual(restored, ['single-high']);
  assert.equal(fresh.cpuRead(0x8000), prg[6 * 0x4000]);
  assert.equal(fresh.cpuRead(0xc000), prg[7 * 0x4000]);

  // CHR ROM fallback when a cartridge supplies it.
  const chrRom = new Uint8Array(8192);
  chrRom.fill(0x3c);
  const romMapper = new Mapper71(cartridgeFor({ mapper: 71, prg, chr: chrRom }));
  assert.equal(romMapper.ppuRead(0x0000), 0x3c);
  romMapper.ppuWrite(0x0000, 0x11);
  assert.equal(romMapper.ppuRead(0x0000), 0x3c, 'CHR ROM is read-only');

  const badPrgCart = cartridgeFor({ mapper: 71, prg: patternPrg(0x10000, 0x4000), chr: new Uint8Array(0) });
  badPrgCart.prgRom = new Uint8Array(8192);
  assert.throws(() => new Mapper71(badPrgCart), /16 KiB/);
});

test('Camerica (mapper 71): $9000-$9FFF mirroring latch, ignored ranges and save state', () => {
  const prg = patternPrg(0x20000, 0x4000);
  const cartridge = cartridgeFor({ mapper: 71, prg, chr: new Uint8Array(0), mirroring: 'horizontal' });
  const mapper = new Mapper71(cartridge);
  const mirrorChanges = [];
  mapper.onMirroring = (m) => mirrorChanges.push(m);

  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0x9000, 0x10);
  assert.equal(mapper.mirroring, 'single-high');
  mapper.cpuWrite(0x9fff, 0x00);
  assert.equal(mapper.mirroring, 'single');
  mapper.cpuWrite(0x8fff, 0x10);
  mapper.cpuWrite(0xa000, 0x10);
  mapper.cpuWrite(0xbfff, 0x10);
  assert.equal(mapper.mirroring, 'single', 'writes outside $9000-$9FFF do not touch mirroring');
  assert.deepEqual(mirrorChanges, ['single-high', 'single']);

  mapper.cpuWrite(0xc123, 0x0f);
  assert.equal(mapper.prgBank, 7);
  mapper.cpuWrite(0x9000, 0x10);
  mapper.cpuWrite(0xc000, 0x02);
  const state = mapper.saveState();
  const fresh = new Mapper71(cartridge);
  const restored = [];
  fresh.onMirroring = (m) => restored.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 2);
  assert.equal(fresh.mirrorLatch, 1);
  assert.equal(fresh.mirroring, 'single-high');
  assert.deepEqual(restored, ['single-high']);
  assert.equal(fresh.cpuRead(0x8000), prg[2 * 0x4000]);
});
