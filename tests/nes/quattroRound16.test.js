import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper232,
  QUATTRO_PRG_PAGE_SIZE,
  QUATTRO_PRG_BLOCK_SIZE,
  QUATTRO_MAX_PRG_SIZE,
} from '../../systems/nes/Mapper232.js';
import {
  createMapper,
  isMapperSupported,
  registerMapper,
  supportedMappers,
} from '../../systems/nes/Mapper.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor({
  mapper = 232,
  submapper = 0,
  nes2 = false,
  prg = patternPrg(16),
  chr = new Uint8Array(0),
  mirroring = 'vertical',
  fourScreen = false,
} = {}) {
  const rom = makeInesRom({
    mapper,
    submapper,
    nes2,
    prg,
    chr,
    mirroring,
    fourScreen,
  });
  return new NesCartridge(parseInes(rom));
}

function patternPrg(banks16k = 16) {
  const prg = new Uint8Array(banks16k * 16384);
  for (let bank = 0; bank < banks16k; bank++) {
    const base = bank * 16384;
    prg.fill((0x20 + bank) & 0xff, base, base + 16384);
    prg[base] = (0xa0 + bank) & 0xff;
    prg[base + 0x1234] = (0x70 + bank) & 0xff;
    prg[base + 0x3fff] = (0x50 + bank) & 0xff;
  }
  return prg;
}

function makeMapper(options = {}) {
  return new Mapper232(cartridgeFor(options));
}

test('Mapper 232 (Quattro): registration, name, reset defaults and validation', () => {
  assert.equal(isMapperSupported(232), true);
  assert.ok(supportedMappers().includes(232));
  const cartridge = cartridgeFor();
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof Mapper232);
  assert.equal(mapper.id, 232);
  assert.equal(mapper.name, 'Codemasters Quattro');
  assert.equal(mapper.prgBanks, 16);
  assert.equal(mapper.prgBlocks, 4);
  assert.equal(mapper.prgBlock, 0);
  assert.equal(mapper.prgPage, 0);
  assert.equal(mapper.cicStunLatch, 0);
  assert.equal(mapper.licenseLatch, 0);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.busConflicts, false);
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.isAladdin, false);
  assert.equal(mapper.cpuRead(0x8000), 0xa0, 'block 0 page 0 at $8000');
  assert.equal(mapper.cpuRead(0xc000), 0xa3, 'block 0 page 3 fixed at $C000');

  // NES 2.0 submapper 1 identifies the Aladdin Deck Enhancer variant.
  const aladdin = makeMapper({ nes2: true, submapper: 1 });
  assert.equal(aladdin.isAladdin, true);
  assert.equal(aladdin.name, 'Codemasters Quattro');
  const sub0 = makeMapper({ nes2: true, submapper: 0 });
  assert.equal(sub0.isAladdin, false);

  // PRG size validation: 64 KiB minimum, 16 KiB banks, 256 KiB maximum.
  assert.throws(
    () => new Mapper232(cartridgeFor({ prg: new Uint8Array(32768) })),
    /at least 64 KiB PRG ROM in 16 KiB banks/,
  );
  const unaligned = cartridgeFor();
  unaligned.prgRom = new Uint8Array(65536 + 16384 + 1);
  assert.throws(() => new Mapper232(unaligned), /16 KiB banks/);
  assert.throws(
    () => new Mapper232(cartridgeFor({ prg: new Uint8Array(QUATTRO_MAX_PRG_SIZE + 16384) })),
    /at most 256 KiB/,
  );
  assert.equal(QUATTRO_PRG_PAGE_SIZE, 16384);
  assert.equal(QUATTRO_PRG_BLOCK_SIZE, 65536);
  // 64 KiB and 128 KiB PRG images are valid (bank indices wrap).
  assert.equal(makeMapper({ prg: patternPrg(4) }).prgBlocks, 1);
  assert.equal(makeMapper({ prg: patternPrg(8) }).prgBlocks, 2);
  // Unsupported mappers are still rejected cleanly.
  assert.throws(() => createMapper(cartridgeFor({ mapper: 8 })), /mapper 8 is not supported/);
  // Re-registering the same class leaves the registry intact.
  registerMapper(232, Mapper232);
  assert.equal(isMapperSupported(232), true);
});

test('Mapper 232 (Quattro): 64 KiB outer block register bits 3-4 and 16 KiB page register', () => {
  const mapper = makeMapper();
  const bankAt = (address) => Math.round((mapper.cpuRead(address) - 0xa0) & 0xff);

  assert.equal(bankAt(0x8000), 0);
  assert.equal(bankAt(0xc000), 3);

  // Outer register: bit 3 = block bit 0, bit 4 = block bit 1; other bits ignored.
  mapper.cpuWrite(0x8000, 0x08);
  assert.equal(mapper.prgBlock, 1);
  assert.equal(bankAt(0x8000), 4);
  assert.equal(bankAt(0xc000), 7, 'page 3 of block 1 fixed at $C000');
  mapper.cpuWrite(0xa999, 0x10);
  assert.equal(mapper.prgBlock, 2);
  assert.equal(bankAt(0x8000), 8);
  assert.equal(bankAt(0xc000), 11);
  mapper.cpuWrite(0xbfff, 0x18);
  assert.equal(mapper.prgBlock, 3);
  assert.equal(bankAt(0x8000), 12);
  assert.equal(bankAt(0xc000), 15);
  // Only bits 3-4 are used ($ff -> block 3).
  mapper.cpuWrite(0x8000, 0xff);
  assert.equal(mapper.prgBlock, 3);
  // $8000-$bfff writes never affect the page register.
  assert.equal(mapper.prgPage, 0);

  // Page register: bits 0-1 select the 16 KiB page mapped at $8000-$bfff.
  for (const page of [0, 1, 2, 3]) {
    mapper.cpuWrite(0xc000 + page * 0x111, page | 0xf0);
    assert.equal(mapper.prgPage, page);
    assert.equal(bankAt(0x8000), 12 + page);
    assert.equal(mapper.cpuRead(0xa000), (0x20 + 12 + page) & 0xff);
    assert.equal(bankAt(0xc000), 15, 'fixed page 3 unchanged');
    assert.equal(mapper.cpuRead(0xe000), 0x20 + 15);
  }
  // Page writes throughout $C000-$FFFF mirror the same register.
  mapper.cpuWrite(0xffff, 0x01);
  assert.equal(mapper.prgPage, 1);
  assert.equal(bankAt(0x8000), 13);

  // Offset read within a bank maps into the selected bank.
  mapper.cpuWrite(0x8000, 0x10); // block 2
  mapper.cpuWrite(0xc000, 0x02); // page 2 -> bank 10
  assert.equal(mapper.cpuRead(0x9234), 0x70 + 10);
  assert.equal(mapper.cpuRead(0xbfff), 0x50 + 10);
  assert.equal(mapper.cpuRead(0xdf34), 0x20 + 11);

  // Writes outside $8000-$FFFF are ignored; $6000 PRG RAM is absent.
  mapper.cpuWrite(0x6000, 0x55);
  assert.equal(mapper.prgBlock, 2);
  assert.equal(mapper.prgPage, 2);
  assert.equal(mapper.cpuRead(0x6000), 0);
  // Only 256 KiB (4 blocks) is addressable; smaller PRG wraps modulo banks.
  const small = makeMapper({ prg: patternPrg(8) }); // 2 blocks
  small.cpuWrite(0x8000, 0x18); // block 3 -> bank 12 % 8 = 4
  assert.equal(small.prgBlock, 3);
  assert.equal(small.cpuRead(0x8000), 0xa4);
  assert.equal(small.cpuRead(0xc000), 0xa7, 'fixed bank 15 % 8 = 7');
});

test('Mapper 232 NES 2.0 submapper 1: outer block bits are swapped for Aladdin', () => {
  const aladdin = makeMapper({ nes2: true, submapper: 1 });
  aladdin.cpuWrite(0x8000, 0x08); // raw block 1 -> swapped to block 2
  assert.equal(aladdin.prgBlock, 2);
  assert.equal(aladdin.cpuRead(0x8000), 0xa8);
  assert.equal(aladdin.cpuRead(0xc000), 0xab);

  aladdin.cpuWrite(0x9000, 0x10); // raw block 2 -> swapped to block 1
  assert.equal(aladdin.prgBlock, 1);
  assert.equal(aladdin.cpuRead(0x8000), 0xa4);
  assert.equal(aladdin.cpuRead(0xc000), 0xa7);

  aladdin.cpuWrite(0xa000, 0x18); // raw block 3 -> stays block 3
  assert.equal(aladdin.prgBlock, 3);
  assert.equal(aladdin.cpuRead(0x8000), 0xac);
  aladdin.cpuWrite(0xc000, 0x01); // page register is unaffected by the swap
  assert.equal(aladdin.cpuRead(0x8000), 0xad);

  const normal = makeMapper({ nes2: true, submapper: 0 });
  normal.cpuWrite(0x8000, 0x08);
  assert.equal(normal.prgBlock, 1);
  assert.equal(normal.cpuRead(0x8000), 0xa4);
});

test('Mapper 232 (Quattro): CHR RAM, CHR ROM, fixed mirroring and absent PRG RAM', () => {
  const mapper = makeMapper({ mirroring: 'horizontal' });
  mapper.ppuWrite(0x0000, 0x11);
  mapper.ppuWrite(0x1fff, 0x99);
  assert.equal(mapper.ppuRead(0x0000), 0x11);
  assert.equal(mapper.ppuRead(0x1fff), 0x99);
  assert.equal(mapper.ppuWrite(0x0042, 0x77), undefined);
  assert.equal(mapper.ppuRead(0x0042), 0x77);
  // Writes to the outer/page registers never change fixed mirroring.
  const seen = [];
  mapper.onMirroring = (mode) => seen.push(mode);
  mapper.cpuWrite(0x8000, 0x08);
  mapper.cpuWrite(0xc000, 0x02);
  mapper.cpuWrite(0x9000, 0x10);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(seen, []);

  // PRG RAM buffer is not exposed at $6000-$7FFF.
  mapper.cpuWrite(0x6000, 0xab);
  assert.equal(mapper.cpuRead(0x6000), 0);
  assert.equal(mapper.cartridge.prgRam[0], 0);

  // CHR ROM is read-only and mapped without banking.
  const chr = new Uint8Array(8192);
  chr[0] = 0x5a;
  chr[8191] = 0xa5;
  const romChr = makeMapper({ chr });
  assert.equal(romChr.ppuRead(0x0000), 0x5a);
  assert.equal(romChr.ppuRead(0x1fff), 0xa5);
  romChr.ppuWrite(0x0000, 0x00);
  assert.equal(romChr.ppuRead(0x0000), 0x5a, 'CHR ROM ignores writes');

  // Four-screen header mirroring is preserved as-is (fixed header mirroring).
  const four = makeMapper({ fourScreen: true });
  assert.equal(four.mirroring, 'four');
});

test('Mapper 232 (Quattro): CIC stun/license latch at $E000-$FFFF is inverse A0', () => {
  const mapper = makeMapper();
  assert.equal(mapper.cicStunLatch, 0);
  assert.equal(mapper.licenseLatch, 0);

  // Even address writes latch 1, odd address writes latch 0.
  mapper.cpuWrite(0xe000, 0x00);
  assert.equal(mapper.cicStunLatch, 1);
  assert.equal(mapper.licenseLatch, 1);
  assert.equal(mapper.prgPage, 0, 'page register still updates from data');
  mapper.cpuWrite(0xe001, 0x02);
  assert.equal(mapper.cicStunLatch, 0);
  assert.equal(mapper.prgPage, 2);
  mapper.cpuWrite(0xe002, 0x01);
  assert.equal(mapper.cicStunLatch, 1);
  assert.equal(mapper.prgPage, 1);
  mapper.cpuWrite(0xfff0, 0x03);
  assert.equal(mapper.cicStunLatch, 1);
  assert.equal(mapper.prgPage, 3);
  mapper.cpuWrite(0xfff1, 0x00);
  assert.equal(mapper.cicStunLatch, 0);
  assert.equal(mapper.prgPage, 0);
  // $C000-$DFFF updates the page but leaves the license latch untouched.
  mapper.cpuWrite(0xe003, 0x01); // latch 0
  mapper.cpuWrite(0xc123, 0x02);
  assert.equal(mapper.cicStunLatch, 0);
  assert.equal(mapper.prgPage, 2);
  mapper.cpuWrite(0xdfff, 0x03);
  assert.equal(mapper.cicStunLatch, 0);
  assert.equal(mapper.prgPage, 3);
  // Outer register writes do not touch the latch.
  mapper.cpuWrite(0xe001, 0x01); // latch 0
  mapper.cpuWrite(0x8000, 0x10);
  assert.equal(mapper.cicStunLatch, 0);
});

test('Mapper 232 (Quattro): save/load preserves banking, mirroring and license latch', () => {
  const mapper = makeMapper({ mirroring: 'vertical' });
  mapper.cpuWrite(0x8000, 0x18); // block 3
  mapper.cpuWrite(0xc000, 0x02); // page 2 -> bank 14 at $8000, bank 15 at $C000
  mapper.cpuWrite(0xe000, 0x01); // latch 1, page 1
  mapper.ppuWrite(0x1234, 0xbe);
  mapper.cpuWrite(0xd000, 0x00); // page 0, latch stays 1
  assert.equal(mapper.cicStunLatch, 1);
  assert.equal(mapper.prgPage, 0);
  assert.equal(mapper.prgBlock, 3);
  assert.equal(mapper.cpuRead(0x8000), 0xac);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.deepEqual(state, {
    prgBlock: 3,
    prgPage: 0,
    cicStunLatch: 1,
    mirroring: 'vertical',
  });

  const freshCart = cartridgeFor({ mirroring: 'vertical' });
  freshCart.chrRam[0x1234] = 0xbe;
  const fresh = new Mapper232(freshCart);
  const seenMirroring = [];
  fresh.onMirroring = (mode) => seenMirroring.push(mode);
  fresh.loadState(state);
  assert.equal(fresh.prgBlock, 3);
  assert.equal(fresh.prgPage, 0);
  assert.equal(fresh.cicStunLatch, 1);
  assert.equal(fresh.licenseLatch, 1);
  assert.equal(fresh.mirroring, 'vertical');
  assert.equal(fresh.cpuRead(0x8000), 0xac);
  assert.equal(fresh.cpuRead(0xc000), 0xaf);
  assert.equal(fresh.ppuRead(0x1234), 0xbe);
  assert.deepEqual(seenMirroring, ['vertical'], 'loadState resyncs PPU mirroring');

  // loadState accepts the licenseLatch alias and resets missing fields safely.
  const legacy = makeMapper();
  legacy.loadState({ licenseLatch: 1 });
  assert.equal(legacy.cicStunLatch, 1);
  assert.equal(legacy.prgBlock, 0);
  assert.equal(legacy.prgPage, 0);
  legacy.loadState({ prgBlock: 2, prgPage: 1 });
  assert.equal(legacy.prgBlock, 2);
  assert.equal(legacy.prgPage, 1);
  assert.equal(legacy.cicStunLatch, 0);
  // Values outside 2 bits are masked on load.
  legacy.loadState({ prgBlock: 0xff, prgPage: 0xff, cicStunLatch: 2 });
  assert.equal(legacy.prgBlock, 3);
  assert.equal(legacy.prgPage, 3);
  assert.equal(legacy.cicStunLatch, 1);
  legacy.loadState({ prgBlock: -1, prgPage: -1, cicStunLatch: 0 });
  assert.equal(legacy.prgBlock, 3);
  assert.equal(legacy.prgPage, 3);
});
