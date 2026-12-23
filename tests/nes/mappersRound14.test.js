import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper10,
  Mapper11,
  Mapper66,
  Mapper71,
  createMapper,
  isMapperSupported,
  registerNesRomFormat,
  supportedMappers,
  Nes,
} from '../../systems/nes/index.js';
import { RomLoader } from '../../core/Cartridge.js';
import {
  buildCamericaRom,
  buildColorDreamsChrRom,
  buildColorDreamsRom,
  buildGxromChrRom,
  buildGxromRom,
  buildMmc4ChrRom,
  buildMmc4Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MMC4_PATH = join(ROOT, 'tests', 'roms', 'polycore-mmc4.nes');
const COLOR_DREAMS_PATH = join(ROOT, 'tests', 'roms', 'polycore-colordreams.nes');
const GXROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-gxrom.nes');
const CAMERICA_PATH = join(ROOT, 'tests', 'roms', 'polycore-camerica.nes');

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

function loadRom(path, title) {
  const bytes = new Uint8Array(readFileSync(path));
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  const cartridge = loader.load(bytes, { title });
  const sys = new Nes(cartridge, { sampleRate: 44100 });
  return { sys, cartridge, bytes };
}

test('round 14 mappers 10, 11, 66 and 71 are registered, exported and named', () => {
  assert.deepEqual(supportedMappers(), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]);
  for (const id of [10, 11, 66, 71]) assert.equal(isMapperSupported(id), true);
  assert.equal(isMapperSupported(8), false);

  const prg32 = new Uint8Array(65536);
  const chr16 = new Uint8Array(16384);
  const m10 = createMapper(cartridgeFor({ mapper: 10, prg: prg32, chr: chr16 }));
  assert.ok(m10 instanceof Mapper10);
  assert.equal(m10.name, 'MMC4');
  const m11 = createMapper(cartridgeFor({ mapper: 11, prg: prg32, chr: chr16 }));
  assert.ok(m11 instanceof Mapper11);
  assert.equal(m11.name, 'Color Dreams');
  const m66 = createMapper(cartridgeFor({ mapper: 66, prg: prg32, chr: chr16 }));
  assert.ok(m66 instanceof Mapper66);
  assert.equal(m66.name, 'GxROM');
  const m71 = createMapper(cartridgeFor({ mapper: 71, prg: prg32, chr: new Uint8Array(0) }));
  assert.ok(m71 instanceof Mapper71);
  assert.equal(m71.name, 'Camerica');
});

// --- Mapper 10 (MMC4) ------------------------------------------------------

test('MMC4 (mapper 10): 16 KiB PRG banks, full-range CHR latches, PRG RAM, mirroring and save state', () => {
  const prg = new Uint8Array(65536);
  for (let i = 0; i < prg.length; i++) prg[i] = (Math.floor(i / 0x4000) * 0x20 + (i & 0xff)) & 0xff;
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 8; bank++) chr.fill(0x40 + bank, bank * 0x1000, (bank + 1) * 0x1000);
  const cartridge = cartridgeFor({ mapper: 10, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper10(cartridge);

  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xc000), 3, 'last 16 KiB PRG bank is fixed at $C000');
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000]);
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.cpuRead(0x8000), prg[0x4000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[0x7fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000], 'fixed bank ignores $A000');
  mapper.cpuWrite(0xafff, 0x0f);
  assert.equal(mapper.prgBank, 3, 'only bits 0-3 on $A000-$AFFF are decoded');
  mapper.cpuWrite(0xa123, 0x02);
  assert.equal(mapper.prgBank, 2, '$A000 register mirrors through $AFFF');
  mapper.cpuWrite(0xa000, 0x00);

  // 8 KiB PRG RAM at $6000-$7FFF.
  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0x7fff, 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assert.equal(mapper.cpuRead(0x7fff), 0xa5);

  // CHR bank registers and MMC4 latch ranges.
  mapper.cpuWrite(0xb000, 1); // left $FD
  mapper.cpuWrite(0xc000, 2); // left $FE
  mapper.cpuWrite(0xd000, 3); // right $FD
  mapper.cpuWrite(0xe000, 4); // right $FE
  assert.equal(mapper.leftLatch, 1);
  assert.equal(mapper.rightLatch, 1);
  assert.equal(mapper.ppuRead(0x0000), 0x42, 'left reset latch uses $FE bank 2');
  assert.equal(mapper.ppuRead(0x1000), 0x44, 'right reset latch uses $FE bank 4');
  const triggerFd = mapper.ppuRead(0x0fd9);
  assert.equal(triggerFd, 0x42, 'trigger read at $0FD9 uses the old $FE bank');
  assert.equal(mapper.leftLatch, 0, 'MMC4 $0FD8-$0FDF switches left latch to $FD');
  assert.equal(mapper.ppuRead(0x0000), 0x41, 'left reads now use bank 1');
  mapper.ppuRead(0x0fdf);
  assert.equal(mapper.leftLatch, 0, '$0FDF keeps the latch at $FD');
  const triggerFe = mapper.ppuRead(0x0fef);
  assert.equal(triggerFe, 0x41, 'trigger read at $0FEF uses bank 1; $0FE8-$0FEF is a full range');
  assert.equal(mapper.leftLatch, 1);
  assert.equal(mapper.ppuRead(0x0fe8), 0x42, '$0FE8 range starts at $0FE8');
  assert.equal(mapper.leftLatch, 1);

  mapper.ppuRead(0x1fd9);
  assert.equal(mapper.rightLatch, 0, 'MMC4 $1FD8-$1FDF switches right latch to $FD');
  assert.equal(mapper.ppuRead(0x1000), 0x43);
  mapper.ppuRead(0x1fdf);
  assert.equal(mapper.rightLatch, 0);
  const rightFe = mapper.ppuRead(0x1fec);
  assert.equal(rightFe, 0x43, 'right trigger read uses old $FD bank');
  assert.equal(mapper.rightLatch, 1, '$1FE8-$1FEF switches right latch to $FE');
  assert.equal(mapper.ppuRead(0x1000), 0x44);
  mapper.ppuRead(0x1fe8);
  assert.equal(mapper.rightLatch, 1);

  // Mirroring register at $F000: bit 0 = 1 horizontal, 0 vertical.
  const changes = [];
  mapper.onMirroring = (m) => changes.push(m);
  mapper.cpuWrite(0xf000, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xffff, 0);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, ['horizontal', 'vertical']);

  // Save state roundtrip.
  mapper.cpuWrite(0xa000, 2);
  mapper.cpuWrite(0xb000, 5);
  mapper.cpuWrite(0xc000, 6);
  mapper.cpuWrite(0xd000, 7);
  mapper.cpuWrite(0xe000, 4);
  mapper.ppuRead(0x0fd8); // leftLatch = 0
  mapper.ppuRead(0x1fe8); // rightLatch = 1
  mapper.cpuWrite(0xf000, 1);
  const state = mapper.saveState();
  const fresh = new Mapper10(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 2);
  assert.deepEqual(Array.from(fresh.leftBanks), [5, 6]);
  assert.deepEqual(Array.from(fresh.rightBanks), [7, 4]);
  assert.equal(fresh.leftLatch, 0);
  assert.equal(fresh.rightLatch, 1);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.prgBankFor(0x8000), 2);
  assert.equal(fresh.cpuRead(0xc000), prg[0xc000]);

  // CHR RAM uses the same mapped windows; writes do not trigger latches.
  const ramCart = cartridgeFor({ mapper: 10, prg, chr: new Uint8Array(0), mirroring: 'vertical' });
  assert.equal(ramCart.hasChrRam, true);
  const ramMapper = new Mapper10(ramCart);
  ramMapper.cpuWrite(0xc000, 1); // $FE left bank 1; reset latch selects $FE
  ramMapper.ppuWrite(0x0010, 0xab);
  assert.equal(ramCart.chrRam[0x1000 + 0x10], 0xab);
  assert.equal(ramMapper.ppuRead(0x0010), 0xab);
  ramMapper.ppuRead(0x0fd9); // left latch 0 -> $FD bank 0
  assert.equal(ramMapper.leftLatch, 0);
  ramMapper.ppuWrite(0x0010, 0xcd);
  assert.equal(ramCart.chrRam[0x10], 0xcd);

  assert.throws(
    () => new Mapper10(cartridgeFor({ mapper: 10, prg: new Uint8Array(16384), chr })),
    /MMC4 needs at least 32 KiB PRG ROM in 16 KiB banks/,
  );
  const badChr = parseInes(makeInesRom({ mapper: 10, prg, chr: new Uint8Array(8192) }));
  badChr.chrRom = new Uint8Array(2048);
  badChr.chrRomSize = 2048;
  assert.throws(() => new Mapper10(new NesCartridge(badChr)), /MMC4 needs CHR ROM in 4 KiB banks or CHR RAM/);
});

// --- Mapper 11 (Color Dreams) ---------------------------------------------

test('Color Dreams (mapper 11): 32 KiB PRG / 8 KiB CHR banking with AND bus conflicts', () => {
  const prg = new Uint8Array(131072);
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 0x8000;
    prg[base + 1] = 0x30 + bank; // bank signature
    prg[base + 0x1000] = 0x00;
    prg[base + 0x1001] = 0x11;
    prg[base + 0x1002] = 0x22;
    prg[base + 0x1003] = 0x33;
  }
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 4; bank++) chr.fill(0x50 + bank, bank * 0x2000, (bank + 1) * 0x2000);
  const cartridge = cartridgeFor({ mapper: 11, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper11(cartridge);

  assert.equal(mapper.cpuRead(0x8001), 0x30);
  assert.equal(mapper.ppuRead(0x0000), 0x50);
  assert.equal(mapper.cpuRead(0x6000), 0, 'no PRG RAM on Color Dreams');

  // Table bytes equal the written values, so AND bus conflicts keep them.
  mapper.cpuWrite(0x9001, 0x11);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 1);
  assert.equal(mapper.cpuRead(0x8001), 0x31);
  assert.equal(mapper.ppuRead(0x0000), 0x51);
  assert.equal(mapper.ppuRead(0x1fff), 0x51);

  // Written $FF AND table byte $22 -> $22 (bank 2 / CHR bank 2).
  mapper.cpuWrite(0x9002, 0xff);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.chrBank, 2);
  assert.equal(mapper.cpuRead(0x8001), 0x32);
  assert.equal(mapper.ppuRead(0x0000), 0x52);

  mapper.cpuWrite(0x9003, 0x33);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x8001), 0x33);
  assert.equal(mapper.ppuRead(0x0000), 0x53);

  // Back to bank 0; register writes mirror throughout $8000-$FFFF.
  mapper.cpuWrite(0xffff, 0x00);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.cpuRead(0x8001), 0x30);

  // Bits 2-3 (lockout defeat) are ignored; upper CHR bits wrap modulo 4.
  mapper.cpuWrite(0x9001, 0x11);
  mapper.cpuWrite(0x9001, 0x0f); // AND table byte $11 -> $11 still bank 1 / CHR 1
  assert.equal(mapper.prgBank, 1);
  mapper.cpuWrite(0x9002, 0x66); // AND table byte $22 -> $22, upper bits 6 wrap to CHR 2
  assert.equal(mapper.chrBank, 2);

  // Writes to CHR ROM are ignored; mirroring stays hardwired.
  const before = mapper.ppuRead(0x0100);
  mapper.ppuWrite(0x0100, 0x99);
  assert.equal(mapper.ppuRead(0x0100), before, 'CHR ROM ignores writes');
  assert.equal(mapper.mirroring, 'vertical');

  // Save state roundtrip.
  mapper.cpuWrite(0x9002, 0x22);
  mapper.cpuWrite(0x9003, 0x33);
  const state = mapper.saveState();
  const fresh = new Mapper11(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 3);
  assert.equal(fresh.chrBank, 3);
  assert.equal(fresh.cpuRead(0x8001), 0x33);
  assert.equal(fresh.ppuRead(0x0000), 0x53);

  assert.throws(
    () => new Mapper11(cartridgeFor({ mapper: 11, prg: new Uint8Array(16384), chr })),
    /Color Dreams needs PRG ROM in 32 KiB banks/,
  );
  const badChr = parseInes(makeInesRom({ mapper: 11, prg, chr: new Uint8Array(8192) }));
  badChr.chrRom = new Uint8Array(4096);
  badChr.chrRomSize = 4096;
  assert.throws(() => new Mapper11(new NesCartridge(badChr)), /Color Dreams needs CHR ROM in 8 KiB banks or CHR RAM/);
});

// --- Mapper 66 (GxROM) -----------------------------------------------------

test('GxROM (mapper 66): 32 KiB PRG / 8 KiB CHR nibble banking with AND bus conflicts', () => {
  const prg = new Uint8Array(131072);
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 0x8000;
    prg[base + 1] = 0xb0 + bank;
    prg[base + 0x1000] = 0x00;
    prg[base + 0x1001] = 0x11;
    prg[base + 0x1002] = 0x22;
    prg[base + 0x1003] = 0x30;
  }
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 4; bank++) chr.fill(0x60 + bank, bank * 0x2000, (bank + 1) * 0x2000);
  const cartridge = cartridgeFor({ mapper: 66, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper66(cartridge);

  assert.equal(mapper.cpuRead(0x8001), 0xb0);
  assert.equal(mapper.ppuRead(0x0000), 0x60);
  assert.equal(mapper.cpuRead(0x6000), 0, 'no PRG RAM on GxROM');
  mapper.cpuWrite(0x8000, 0x11); // ROM byte at $8000 is 0 -> conflict yields 0
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);

  mapper.cpuWrite(0x9001, 0x11);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 1);
  assert.equal(mapper.cpuRead(0x8001), 0xb1);
  assert.equal(mapper.ppuRead(0x0000), 0x61);

  mapper.cpuWrite(0x9002, 0xff); // $FF AND $22 = $22
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.chrBank, 2);
  assert.equal(mapper.cpuRead(0x8001), 0xb2);
  assert.equal(mapper.ppuRead(0x0000), 0x62);

  mapper.cpuWrite(0x9003, 0x30);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.chrBank, 0, 'bits 0-1 select CHR bank 0');
  assert.equal(mapper.cpuRead(0x8001), 0xb3);
  assert.equal(mapper.ppuRead(0x0000), 0x60);

  // Bits 7-6 and 3-2 are unused; table write-safe wrap back to bank 0.
  mapper.cpuWrite(0x9000, 0x00);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.cpuRead(0x8001), 0xb0);

  const before = mapper.ppuRead(0x0100);
  mapper.ppuWrite(0x0100, 0x99);
  assert.equal(mapper.ppuRead(0x0100), before, 'CHR ROM ignores writes');

  mapper.cpuWrite(0x9001, 0x11);
  mapper.cpuWrite(0x9002, 0x22);
  mapper.cpuWrite(0x9003, 0x30);
  const state = mapper.saveState();
  const fresh = new Mapper66(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 3);
  assert.equal(fresh.chrBank, 0);
  assert.equal(fresh.cpuRead(0x8001), 0xb3);
  assert.equal(fresh.ppuRead(0x0000), 0x60);

  assert.throws(
    () => new Mapper66(cartridgeFor({ mapper: 66, prg: new Uint8Array(16384), chr })),
    /GxROM needs PRG ROM in 32 KiB banks/,
  );
  const badChr = parseInes(makeInesRom({ mapper: 66, prg, chr: new Uint8Array(8192) }));
  badChr.chrRom = new Uint8Array(4096);
  badChr.chrRomSize = 4096;
  assert.throws(() => new Mapper66(new NesCartridge(badChr)), /GxROM needs CHR ROM in 8 KiB banks or CHR RAM/);
});

// --- Mapper 71 (Camerica) --------------------------------------------------

test('Camerica (mapper 71): 16 KiB PRG banking, fixed last bank, Fire Hawk mirroring latch, CHR RAM', () => {
  const prg = new Uint8Array(131072);
  for (let bank = 0; bank < 8; bank++) prg[bank * 0x4000] = 0xa0 + bank;
  const cartridge = cartridgeFor({ mapper: 71, prg, chr: new Uint8Array(0), mirroring: 'horizontal' });
  assert.equal(cartridge.hasChrRam, true);
  const mapper = new Mapper71(cartridge);
  const changes = [];
  mapper.onMirroring = (m) => changes.push(m);

  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.cpuRead(0x8000), 0xa0);
  assert.equal(mapper.cpuRead(0xc000), 0xa7, 'last 16 KiB bank fixed at $C000');
  mapper.cpuWrite(0xc000, 0x01);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.cpuRead(0x8000), 0xa1);
  assert.equal(mapper.cpuRead(0xffff), prg[0x1ffff]);
  mapper.cpuWrite(0xffff, 0x02);
  assert.equal(mapper.prgBank, 2);
  mapper.cpuWrite(0xc123, 0x0f);
  assert.equal(mapper.prgBank, 7, 'writes mirror through $C000-$FFFF, bits 0-3 wrap');

  // Writes to $8000-$8FFF and $A000-$BFFF do not change banks or mirroring.
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x8000, 0x10);
  mapper.cpuWrite(0x8fff, 0x10);
  mapper.cpuWrite(0xa000, 0x10);
  mapper.cpuWrite(0xbfff, 0x10);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(changes, []);

  // Fire Hawk mirroring latch at $9000-$9FFF: bit 4 selects single/high.
  mapper.cpuWrite(0x9000, 0x10);
  assert.equal(mapper.mirroring, 'single-high');
  assert.equal(mapper.prgBank, 1, 'mirroring write does not change the PRG bank');
  mapper.cpuWrite(0x9fff, 0x00);
  assert.equal(mapper.mirroring, 'single');
  assert.deepEqual(changes, ['single-high', 'single']);

  // No PRG RAM; CHR is fixed 8 KiB RAM.
  mapper.cpuWrite(0x6000, 0xaa);
  assert.equal(mapper.cpuRead(0x6000), 0);
  mapper.ppuWrite(0x0123, 0xde);
  mapper.ppuWrite(0x1fff, 0xad);
  assert.equal(mapper.ppuRead(0x0123), 0xde);
  assert.equal(mapper.ppuRead(0x1fff), 0xad);

  // Save state restores PRG bank, latch and mirroring.
  mapper.cpuWrite(0xc000, 0x03);
  mapper.cpuWrite(0x9000, 0x10);
  const state = mapper.saveState();
  const fresh = new Mapper71(cartridge);
  const freshChanges = [];
  fresh.onMirroring = (m) => freshChanges.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 3);
  assert.equal(fresh.mirrorLatch, 1);
  assert.equal(fresh.mirroring, 'single-high');
  assert.deepEqual(freshChanges, ['single-high']);
  assert.equal(fresh.cpuRead(0x8000), 0xa3);

  assert.throws(
    () => new Mapper71(cartridgeFor({ mapper: 71, prg: new Uint8Array(16384), chr: new Uint8Array(0) })),
    /Camerica needs at least 32 KiB PRG ROM in 16 KiB banks/,
  );
});

// --- Checked-in test ROMs --------------------------------------------------

test('MMC4 test ROM: iNES mapper 10, generator match, PRG banks, PRG RAM, full-range latches and mirroring', () => {
  const { cartridge, bytes, sys } = loadRom(MMC4_PATH, 'PolyCore MMC4');
  assert.equal(bytes[4], 4, 'four 16 KiB PRG banks');
  assert.equal(bytes[5], 4, 'four 8 KiB CHR banks');
  assert.equal(bytes[6], 0xa0, 'mapper 10 low nibble, horizontal mirroring, iNES 1.0');
  assert.equal(bytes[7], 0x00);
  assert.equal(cartridge.header.mapper, 10);
  assert.equal(cartridge.mirroring, 'horizontal');
  assert.equal(cartridge.prgRom.length, 65536);
  assert.equal(cartridge.chrRom.length, 32768);
  assert.equal(sys.mapper.name, 'MMC4');
  assert.equal(bytesEqual(buildMmc4Rom(), bytes), true, 'checked-in ROM matches generator');
  assert.equal(bytesEqual(buildMmc4ChrRom(), cartridge.chrRom), true);

  for (let i = 0; i < 4; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 0xa3, 'fixed $C000 signature');
  assert.equal(sys.ram[0x01], 0xa1, '$A000=1 maps bank 1 at $8000');
  assert.equal(sys.ram[0x02], 0xa2, '$A000=2 maps bank 2 at $8000');
  assert.equal(sys.ram[0x03], 0xa0, '$A000=0 maps bank 0 at $8000');
  assert.equal(sys.ram[0x04], 0x5a, 'PRG RAM $6000 write/read');
  assert.equal(sys.ram[0x05], 0x44, 'PPU read at $0FD9 switched left latch to $FD bank 4');
  assert.equal(sys.ram[0x06], 0x45, 'PPU read at $0FEA switched left latch to $FE bank 5');
  assert.equal(sys.ram[0x07], 0x46, 'PPU read at $1FDB switched right latch to $FD bank 6');
  assert.equal(sys.ram[0x08], 0x47, 'PPU read at $1FEC switched right latch to $FE bank 7');
  assert.equal(sys.ppu.mirroring, 'horizontal', '$F000=1 selected horizontal mirroring');
  assert.equal(sys.mapper.prgBank, 0);
  assert.equal(sys.mapper.leftLatch, 1);
  assert.equal(sys.mapper.rightLatch, 1);
});

test('Color Dreams test ROM: iNES mapper 11, generator match, PRG/CHR switching and bus-conflict-safe writes', () => {
  const { cartridge, bytes, sys } = loadRom(COLOR_DREAMS_PATH, 'PolyCore Color Dreams');
  assert.equal(bytes[4], 8, 'eight 16 KiB PRG units = 128 KiB');
  assert.equal(bytes[5], 4, 'four 8 KiB CHR banks = 32 KiB');
  assert.equal(bytes[6], 0xb1, 'mapper 11 low nibble + vertical mirroring');
  assert.equal(bytes[7], 0x00);
  assert.equal(cartridge.header.mapper, 11);
  assert.equal(cartridge.mirroring, 'vertical');
  assert.equal(cartridge.prgRom.length, 131072);
  assert.equal(cartridge.chrRom.length, 32768);
  assert.equal(sys.mapper.name, 'Color Dreams');
  assert.equal(bytesEqual(buildColorDreamsRom(), bytes), true, 'checked-in ROM matches generator');
  assert.equal(bytesEqual(buildColorDreamsChrRom(), cartridge.chrRom), true);

  for (let i = 0; i < 6; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 1, 'PRG bank 1/2 signatures and bank 0 return matched');
  assert.equal(sys.ram[0x01], 1, 'CHR bank 1/2 markers via PPU $2007 matched');
  assert.equal(sys.ram[0x02], 0xa2, 'PRG bank 2 signature at $8000');
  assert.equal(sys.ram[0x03], 0xa0, 'back on PRG bank 0 signature at $8000');
  assert.equal(sys.ram[0x04], 0x52, 'last CHR read was bank 2 marker $52');
  assert.equal(sys.mapper.prgBank, 0);
  assert.equal(sys.mapper.chrBank, 0);
  assert.equal(sys.ppu.mirroring, 'vertical');
});

test('GxROM test ROM: iNES mapper 66, generator match, PRG/CHR nibble banks and bus-conflict-safe writes', () => {
  const { cartridge, bytes, sys } = loadRom(GXROM_PATH, 'PolyCore GxROM');
  assert.equal(bytes[4], 8, '128 KiB PRG');
  assert.equal(bytes[5], 4, '32 KiB CHR');
  assert.equal(bytes[6], 0x21, 'mapper 66 low nibble + vertical mirroring');
  assert.equal(bytes[7], 0x40, 'mapper 66 high nibble');
  assert.equal(cartridge.header.mapper, 66);
  assert.equal(cartridge.format, 'iNES');
  assert.equal(cartridge.mirroring, 'vertical');
  assert.equal(cartridge.prgRom.length, 131072);
  assert.equal(cartridge.chrRom.length, 32768);
  assert.equal(sys.mapper.name, 'GxROM');
  assert.equal(bytesEqual(buildGxromRom(), bytes), true, 'checked-in ROM matches generator');
  assert.equal(bytesEqual(buildGxromChrRom(), cartridge.chrRom), true);

  for (let i = 0; i < 6; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 1, 'PRG bank 1/2/3 signatures matched');
  assert.equal(sys.ram[0x01], 1, 'CHR bank 1/2/0 markers matched');
  assert.equal(sys.ram[0x02], 0xb3, 'PRG bank 3 signature at $8000');
  assert.equal(sys.ram[0x03], 0x60, 'CHR bank 0 marker after 0x30 write');
  assert.equal(sys.ram[0x04], 0xb0, 'back on PRG bank 0 signature at $8000');
  assert.equal(sys.mapper.prgBank, 0);
  assert.equal(sys.mapper.chrBank, 0);
  assert.equal(sys.ppu.mirroring, 'vertical');
});

test('Camerica test ROM: iNES mapper 71, generator match, PRG banking, CHR RAM and Fire Hawk mirroring', () => {
  const { cartridge, bytes, sys } = loadRom(CAMERICA_PATH, 'PolyCore Camerica');
  assert.equal(bytes[4], 8, '128 KiB PRG = eight 16 KiB banks');
  assert.equal(bytes[5], 0, 'CHR ROM size 0 means CHR RAM');
  assert.equal(bytes[6], 0x70, 'mapper 71 low nibble, horizontal mirroring');
  assert.equal(bytes[7], 0x40, 'mapper 71 high nibble');
  assert.equal(cartridge.header.mapper, 71);
  assert.equal(cartridge.hasChrRam, true);
  assert.equal(cartridge.prgRom.length, 131072);
  assert.equal(sys.mapper.name, 'Camerica');
  assert.equal(bytesEqual(buildCamericaRom(), bytes), true, 'checked-in ROM matches generator');

  for (let i = 0; i < 4; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 1, 'PRG bank 1/2 signatures matched');
  assert.equal(sys.ram[0x01], 1, 'CHR RAM write/read via PPU $2007 matched $5A');
  assert.equal(sys.ram[0x02], 0xa2, 'PRG bank 2 signature at $8000');
  assert.equal(sys.ram[0x03], 0xa0, 'back on PRG bank 0 signature at $8000');
  assert.equal(sys.ppu.mirroring, 'single-high', '$9000=$10 selected single-screen high page');
  assert.equal(sys.mapper.mirroring, 'single-high');
  assert.equal(sys.mapper.mirrorLatch, 1);
  assert.equal(sys.mapper.prgBank, 0, '$8000=$00 after $9000=$10 did not change the PRG bank');
});
