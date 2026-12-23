import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import {
  Mapper1,
  Mapper2,
  Mapper3,
  Mapper4,
  Mapper5,
  Mapper6,
  Mapper7,
  Mapper9,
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

/** Fill PRG ROM with distinct bytes per 8 KiB / 16 KiB unit. */
function patternPrg(size, unit = 0x2000) {
  const prg = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    prg[i] = (Math.floor(i / unit) * 17 + (i % unit)) & 0xff;
  }
  return prg;
}

function patternChr(size) {
  const chr = new Uint8Array(size);
  for (let i = 0; i < size; i++) chr[i] = (Math.floor(i / 0x400) * 29 + 3 + (i % 251)) & 0xff;
  return chr;
}

/** Five serial writes to an MMC1 register (LSB first). */
function mmc1Write(mapper, address, value) {
  for (let bit = 0; bit < 5; bit++) mapper.cpuWrite(address, (value >> bit) & 1);
}

test('all 72 NES mapper IDs are registered; mapper 8 is still unsupported', () => {
  assert.deepEqual(supportedMappers(), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]);
  for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]) assert.equal(isMapperSupported(id), true);
  assert.equal(isMapperSupported(8), false);
  assert.equal(createMapper(cartridgeFor({ mapper: 1, prg: new Uint8Array(65536) })).name, 'MMC1');
  assert.equal(createMapper(cartridgeFor({ mapper: 2, prg: new Uint8Array(65536), chr: new Uint8Array(0) })).name, 'UxROM');
  assert.equal(createMapper(cartridgeFor({ mapper: 3, chr: patternChr(16384) })).name, 'CNROM');
  assert.equal(createMapper(cartridgeFor({ mapper: 4, chr: patternChr(16384) })).name, 'MMC3');
  assert.equal(createMapper(cartridgeFor({ mapper: 5, prg: patternPrg(65536), chr: patternChr(16384) })).name, 'MMC5');
  assert.ok(new Mapper5(cartridgeFor({ mapper: 5, prg: patternPrg(65536), chr: patternChr(16384) })) instanceof Mapper5);
  assert.equal(createMapper(cartridgeFor({ mapper: 6, prg: patternPrg(65536), chr: patternChr(16384) })).name, 'MMC3 clone');
  assert.equal(createMapper(cartridgeFor({ mapper: 7, prg: patternPrg(32768), chr: new Uint8Array(0) })).name, 'AxROM');
  assert.equal(createMapper(cartridgeFor({ mapper: 9, prg: patternPrg(32768), chr: patternChr(16384) })).name, 'MMC2');
  assert.equal(createMapper(cartridgeFor({ mapper: 10, prg: patternPrg(65536), chr: patternChr(16384) })).name, 'MMC4');
  assert.equal(createMapper(cartridgeFor({ mapper: 11, prg: patternPrg(65536), chr: patternChr(16384) })).name, 'Color Dreams');
  assert.equal(createMapper(cartridgeFor({ mapper: 66, prg: patternPrg(65536), chr: patternChr(16384) })).name, 'GxROM');
  assert.equal(createMapper(cartridgeFor({ mapper: 71, prg: patternPrg(65536), chr: new Uint8Array(0) })).name, 'Camerica');
  assert.ok(new Mapper10(cartridgeFor({ mapper: 10, prg: patternPrg(65536), chr: patternChr(16384) })) instanceof Mapper10);
  assert.ok(new Mapper11(cartridgeFor({ mapper: 11, prg: patternPrg(65536), chr: patternChr(16384) })) instanceof Mapper11);
  assert.ok(new Mapper66(cartridgeFor({ mapper: 66, prg: patternPrg(65536), chr: patternChr(16384) })) instanceof Mapper66);
  assert.ok(new Mapper71(cartridgeFor({ mapper: 71, prg: patternPrg(65536), chr: new Uint8Array(0) })) instanceof Mapper71);
  assert.ok(new Mapper6(cartridgeFor({ mapper: 6, prg: patternPrg(65536), chr: patternChr(16384) })) instanceof Mapper6);
  assert.ok(new Mapper7(cartridgeFor({ mapper: 7, prg: patternPrg(32768), chr: new Uint8Array(0) })) instanceof Mapper7);
  assert.ok(new Mapper9(cartridgeFor({ mapper: 9, prg: patternPrg(32768), chr: patternChr(16384) })) instanceof Mapper9);
});

// --- Mapper 1 (MMC1) -------------------------------------------------------

test('MMC1: serial port, PRG modes and reset-on-bit-7', () => {
  const prg = patternPrg(65536, 0x4000); // 4 banks of 16 KiB
  const cartridge = cartridgeFor({ mapper: 1, prg, mirroring: 'vertical' });
  const mapper = new Mapper1(cartridge);
  assert.equal(mapper.name, 'MMC1');
  const bank = (address) => Math.floor(mapper.cpuRead(address) / 1);

  // Reset state: control = $0C -> PRG mode 3, $8000 = bank 0, $C000 = last bank 3.
  assert.equal(mapper.control, 0x0c);
  assert.equal(mapper.mirroring, 'single', 'power-on mirroring is single-screen');
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000], 'last bank fixed at $C000');

  // Mode 3: switch bank at $8000, last bank fixed.
  mmc1Write(mapper, 0xe000, 1);
  assert.equal(mapper.cpuRead(0x8000), prg[0x4000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[0x7fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000]);

  // Mode 2: first bank fixed at $8000, bank register at $C000.
  mmc1Write(mapper, 0x8000, 0x08);
  mmc1Write(mapper, 0xe000, 2);
  assert.equal(mapper.cpuRead(0x8000), prg[0x0000]);
  assert.equal(mapper.cpuRead(0xc000), prg[0x8000]);

  // Mode 0: 32 KiB mode, bank register bit 0 ignored for the pair.
  mmc1Write(mapper, 0x8000, 0x00);
  mmc1Write(mapper, 0xe000, 3);
  assert.equal(mapper.cpuRead(0x8000), prg[0x8000]);
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000]);
  mmc1Write(mapper, 0xe000, 2);
  assert.equal(mapper.cpuRead(0x8000), prg[0x8000], 'even bank pair selected');

  // Bit 7 resets the shift register and forces PRG mode 3 (without touching
  // mirroring/CHR mode bits in the control register).
  mmc1Write(mapper, 0x8000, 0x0e); // vertical mirroring, PRG mode 3
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8000, 0x80); // reset shift register
  mmc1Write(mapper, 0xe000, 1);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.control & 0x03, 2, 'mirroring bits preserved');
  assert.equal(mapper.control & 0x0c, 0x0c, 'PRG mode forced to 3');
});

test('MMC1: CHR banking, mirroring changes and CHR RAM', () => {
  const chr = patternChr(16384); // four 4 KiB banks
  const cartridge = cartridgeFor({ mapper: 1, prg: new Uint8Array(65536), chr });
  const mapper = new Mapper1(cartridge);

  // 8 KiB mode: CHR bank register bit 0 ignored, bits 1+ select an 8 KiB bank.
  mmc1Write(mapper, 0x8000, 0x0c); // CHR mode 0 (8 KiB), PRG mode 3
  mmc1Write(mapper, 0xa000, 2); // 8 KiB bank 1 -> 4 KiB banks 2 and 3
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000]);
  assert.equal(mapper.ppuRead(0x1000), chr[0x3000]);
  assert.equal(mapper.ppuRead(0x1fff), chr[0x3fff]);
  mmc1Write(mapper, 0xa000, 3); // bit 0 ignored
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000]);

  // 4 KiB mode: independent CHR bank 0 and CHR bank 1.
  mmc1Write(mapper, 0x8000, 0x1c); // CHR mode 1
  mmc1Write(mapper, 0xa000, 1);
  mmc1Write(mapper, 0xc000, 3);
  assert.equal(mapper.ppuRead(0x0000), chr[0x1000]);
  assert.equal(mapper.ppuRead(0x0fff), chr[0x1fff]);
  assert.equal(mapper.ppuRead(0x1000), chr[0x3000]);
  assert.equal(mapper.ppuRead(0x1fff), chr[0x3fff]);

  // Writes to CHR ROM are ignored.
  mapper.ppuWrite(0x0000, 0x99);
  assert.equal(mapper.ppuRead(0x0000), chr[0x1000]);

  // Mirroring from control bits 0-1, propagated through onMirroring.
  const seen = [];
  mapper.onMirroring = (value) => seen.push(value);
  mmc1Write(mapper, 0x8000, 0x1c); // single-screen lower (0)
  assert.equal(mapper.mirroring, 'single');
  mmc1Write(mapper, 0x8000, 0x1f); // horizontal (3)
  assert.equal(mapper.mirroring, 'horizontal');
  mmc1Write(mapper, 0x8000, 0x1d); // single-screen upper (1)
  assert.equal(mapper.mirroring, 'single-high');
  mmc1Write(mapper, 0x8000, 0x1e); // vertical (2)
  assert.equal(mapper.mirroring, 'vertical');
  mmc1Write(mapper, 0x8000, 0x1f); // horizontal again
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(seen, ['horizontal', 'single-high', 'vertical', 'horizontal']);

  // CHR RAM cartridge: writes/reads work through the mapping.
  const ramCart = cartridgeFor({ mapper: 1, prg: new Uint8Array(65536), chr: new Uint8Array(0) });
  const ramMapper = new Mapper1(ramCart);
  ramMapper.ppuWrite(0x0010, 0xab);
  ramMapper.ppuWrite(0x1ff0, 0xcd);
  assert.equal(ramMapper.ppuRead(0x0010), 0xab);
  assert.equal(ramMapper.ppuRead(0x1ff0), 0xcd);
});

test('MMC1: PRG RAM, save state roundtrip and invalid sizes', () => {
  const cartridge = cartridgeFor({ mapper: 1, prg: new Uint8Array(65536), battery: true });
  const mapper = new Mapper1(cartridge);
  mapper.cpuWrite(0x6000, 0x42);
  mapper.cpuWrite(0x7fff, 0x24);
  assert.equal(mapper.cpuRead(0x6000), 0x42);
  assert.equal(mapper.cpuRead(0x7fff), 0x24);

  mmc1Write(mapper, 0x8000, 0x0e); // vertical, PRG mode 3
  mmc1Write(mapper, 0xe000, 1);
  mmc1Write(mapper, 0xa000, 2);
  const snapshot = mapper.saveState();
  mmc1Write(mapper, 0xe000, 0);
  mmc1Write(mapper, 0x8000, 0x0c);
  const mirrored = [];
  mapper.onMirroring = (value) => mirrored.push(value);
  mapper.loadState(snapshot);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank0, 2);
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.control & 3, 2);
  assert.deepEqual(mirrored, ['vertical'], 'loadState resyncs the PPU mirroring');

  const invalid = parseInes(makeInesRom({ mapper: 1, prg: new Uint8Array(65536) }));
  invalid.prgRom = new Uint8Array(8192);
  assert.throws(() => new Mapper1(new NesCartridge(invalid)), /MMC1 needs PRG ROM in 16 KiB banks/);
});

// --- Mapper 2 (UxROM) ------------------------------------------------------

test('UxROM: switchable $8000 bank, fixed last bank, CHR RAM and save state', () => {
  const prg = patternPrg(65536, 0x4000); // 4 banks of 16 KiB
  const cartridge = cartridgeFor({ mapper: 2, prg, chr: new Uint8Array(0) });
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof Mapper2);

  assert.equal(mapper.cpuRead(0x8000), prg[0x0000], 'bank 0 on reset');
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000], 'last bank fixed');
  mapper.cpuWrite(0x8000, 1);
  assert.equal(mapper.cpuRead(0x8000), prg[0x4000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[0x7fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[0xc000], 'fixed bank unchanged');
  mapper.cpuWrite(0xffff, 7); // masked modulo the bank count
  assert.equal(mapper.cpuRead(0x8000), prg[0xc000]);
  mapper.cpuWrite(0x8000, 2);
  assert.equal(mapper.cpuRead(0x8000), prg[0x8000]);

  // CHR RAM is 8 KiB, writable, and PRG RAM lives at $6000.
  mapper.ppuWrite(0x0123, 0x5a);
  assert.equal(mapper.ppuRead(0x0123), 0x5a);
  mapper.cpuWrite(0x6000, 0x77);
  assert.equal(mapper.cpuRead(0x6000), 0x77);

  const snapshot = mapper.saveState();
  mapper.cpuWrite(0x8000, 0);
  mapper.loadState(snapshot);
  assert.equal(mapper.cpuRead(0x8000), prg[0x8000], 'selected bank restored');

  assert.throws(
    () => new Mapper2(cartridgeFor({ mapper: 2, prg: new Uint8Array(16384), chr: new Uint8Array(0) })),
    /UxROM needs at least two 16 KiB PRG banks/,
  );

  // CHR ROM is read-only.
  const chrRomCart = cartridgeFor({ mapper: 2, prg: new Uint8Array(32768), chr: patternChr(8192) });
  const chrRomMapper = new Mapper2(chrRomCart);
  const before = chrRomMapper.ppuRead(0x0040);
  chrRomMapper.ppuWrite(0x0040, 0x00);
  assert.equal(chrRomMapper.ppuRead(0x0040), before);
});

// --- Mapper 3 (CNROM) ------------------------------------------------------

test('CNROM: fixed PRG mirroring and switchable 8 KiB CHR banks', () => {
  const prg = patternPrg(32768, 0x8000); // 32 KiB
  const chr = patternChr(16384); // 2 banks of 8 KiB
  const cartridge = cartridgeFor({ mapper: 3, prg, chr });
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof Mapper3);

  for (const address of [0x8000, 0x9abc, 0xc000, 0xffff]) {
    assert.equal(mapper.cpuRead(address), prg[address - 0x8000], `PRG read $${address.toString(16)}`);
  }
  assert.equal(mapper.ppuRead(0x0000), chr[0x0000]);
  assert.equal(mapper.ppuRead(0x1fff), chr[0x1fff]);
  mapper.cpuWrite(0x8000, 1);
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000]);
  assert.equal(mapper.ppuRead(0x1fff), chr[0x3fff]);
  mapper.cpuWrite(0xc000, 3); // 3 % 2 = bank 1
  assert.equal(mapper.ppuRead(0x1234), chr[0x3234]);
  mapper.ppuWrite(0x0000, 0x00);
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000], 'CHR ROM ignores writes');

  const snapshot = mapper.saveState();
  mapper.cpuWrite(0x8000, 0);
  assert.equal(mapper.ppuRead(0x0000), chr[0x0000]);
  mapper.loadState(snapshot);
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000]);

  // 16 KiB PRG is mirrored at $8000 and $C000.
  const small = new Mapper3(cartridgeFor({ mapper: 3, prg: new Uint8Array(16384), chr }));
  small.cpuWrite(0x8000, 1);
  assert.equal(small.cpuRead(0xc000), small.cpuRead(0x8000));

  // CHR RAM cartridge: writes go to RAM and banking is ignored.
  const ram = new Mapper3(cartridgeFor({ mapper: 3, chr: new Uint8Array(0) }));
  ram.ppuWrite(0x0042, 0x99);
  ram.cpuWrite(0x8000, 1);
  assert.equal(ram.ppuRead(0x0042), 0x99);
});

// --- Mapper 4 (MMC3) -------------------------------------------------------

test('MMC3: PRG bank registers, swap mode and PRG RAM', () => {
  const prg = patternPrg(32768, 0x2000); // 4 banks of 8 KiB
  const chr = patternChr(16384);
  const cartridge = cartridgeFor({ mapper: 4, prg, chr, mirroring: 'vertical' });
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof Mapper4);

  const readBank = (address) => Math.round(mapper.cpuRead(address) / 17) % 4;
  assert.equal(readBank(0x8000), 0, 'R6 = 0 on reset');
  assert.equal(readBank(0xa000), 0, 'R7 = 0 on reset');
  assert.equal(readBank(0xc000), 2, 'second-to-last bank fixed at $C000');
  assert.equal(readBank(0xe000), 3, 'last bank fixed at $E000');

  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  mapper.cpuWrite(0x8000, 7);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(readBank(0x8000), 1);
  assert.equal(readBank(0xa000), 2);
  assert.equal(readBank(0xc000), 2, 'mode 0 keeps bank 2 at $C000');

  // PRG mode 1 (bit 6): $8000 and $C000 swap roles.
  mapper.cpuWrite(0x8000, 0x40 | 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(readBank(0x8000), 2, 'second-to-last bank at $8000');
  assert.equal(readBank(0xa000), 2, 'R7 unaffected by mode');
  assert.equal(readBank(0xc000), 1);
  assert.equal(readBank(0xe000), 3);

  mapper.cpuWrite(0x6000, 0x88);
  assert.equal(mapper.cpuRead(0x6000), 0x88, 'PRG RAM works');
  const invalid = parseInes(makeInesRom({ mapper: 4, prg: new Uint8Array(32768), chr }));
  invalid.prgRom = new Uint8Array(12288);
  assert.throws(() => new Mapper4(new NesCartridge(invalid)), /MMC3 needs PRG ROM in 8 KiB banks/);
});

test('MMC3: CHR banking in normal and inverted mode, mirroring, save state', () => {
  const chr = patternChr(16384); // 16 banks of 1 KiB
  const cartridge = cartridgeFor({ mapper: 4, prg: new Uint8Array(32768), chr, mirroring: 'vertical' });
  const mapper = new Mapper4(cartridge);
  const chrAt = (address) => {
    const value = mapper.ppuRead(address);
    for (let offset = 0; offset < chr.length; offset++) {
      if (chr[offset] === value && (offset & 0x3ff) === (address & 0x3ff)) return Math.floor(offset / 0x400);
    }
    return -1;
  };
  const setBank = (reg, value) => {
    mapper.cpuWrite(0x8000, reg);
    mapper.cpuWrite(0x8001, value);
  };

  // Normal mode: R0/R1 are 2 KiB banks at $0000/$0800, R2-R5 1 KiB everywhere else.
  setBank(0, 2); // 1 KiB banks 2 and 3
  setBank(1, 4); // 1 KiB banks 4 and 5
  setBank(2, 6);
  setBank(3, 7);
  setBank(4, 8);
  setBank(5, 9);
  assert.equal(chrAt(0x0000), 2);
  assert.equal(chrAt(0x0400), 3);
  assert.equal(chrAt(0x0800), 4);
  assert.equal(chrAt(0x0c00), 5);
  assert.equal(chrAt(0x1000), 6);
  assert.equal(chrAt(0x1400), 7);
  assert.equal(chrAt(0x1800), 8);
  assert.equal(chrAt(0x1c00), 9);

  // Inverted mode (bit 7): R2-R5 at $0000-$0FFF, R0/R1 at $1000/$1800.
  mapper.cpuWrite(0x8000, 0x80);
  assert.equal(chrAt(0x0000), 6);
  assert.equal(chrAt(0x0400), 7);
  assert.equal(chrAt(0x0800), 8);
  assert.equal(chrAt(0x0c00), 9);
  assert.equal(chrAt(0x1000), 2);
  assert.equal(chrAt(0x1400), 3);
  assert.equal(chrAt(0x1800), 4);
  assert.equal(chrAt(0x1c00), 5);

  // Mirroring register $A000.
  const seen = [];
  mapper.onMirroring = (value) => seen.push(value);
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa001, 0); // odd address is ignored
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa000, 0);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(seen, ['horizontal', 'vertical']);

  // Save state restores bank registers, mirroring and IRQ state.
  mapper.cpuWrite(0xa000, 1);
  mapper.cpuWrite(0xc000, 20);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  const snapshot = mapper.saveState();
  mapper.cpuWrite(0x8000, 0x80 | 2);
  mapper.cpuWrite(0x8001, 0);
  mapper.cpuWrite(0xa000, 0);
  mapper.cpuWrite(0xe000, 0);
  mapper.cpuWrite(0xc000, 0);
  mapper.loadState(snapshot);
  assert.equal(mapper.bankSelect, 0x80);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.irqLatch, 20);
  assert.equal(mapper.irqEnabled, true);
  assert.equal(chrAt(0x1000), 2);

  // Four-screen cartridges ignore $A000 mirroring writes.
  const four = new Mapper4(cartridgeFor({ mapper: 4, prg: new Uint8Array(32768), chr, fourScreen: true }));
  assert.equal(four.mirroring, 'four');
  four.cpuWrite(0xa000, 1);
  assert.equal(four.mirroring, 'four');

  // CHR RAM works through the MMC3 mapping.
  const ram = new Mapper4(cartridgeFor({ mapper: 4, prg: new Uint8Array(32768), chr: new Uint8Array(0) }));
  ram.cpuWrite(0x8000, 2);
  ram.cpuWrite(0x8001, 4);
  ram.ppuWrite(0x1010, 0x77);
  assert.equal(ram.ppuRead(0x1010), 0x77);
});

test('MMC3: scanline IRQ counter clocks on A12 rising edges', () => {
  const mapper = new Mapper4(cartridgeFor({ mapper: 4, prg: new Uint8Array(32768), chr: patternChr(16384) }));
  const low = () => mapper.ppuRead(0x0000);
  const high = () => mapper.ppuRead(0x1000);
  const clockLine = () => {
    low();
    high();
  };

  mapper.cpuWrite(0xc000, 3); // latch = 3
  mapper.cpuWrite(0xc001, 0); // reload flag
  mapper.cpuWrite(0xe001, 0); // enable IRQ, acknowledge

  clockLine(); // reload: counter = 3
  assert.equal(mapper.irqCounter, 3);
  assert.equal(mapper.irqPending, false);
  clockLine(); // 2
  assert.equal(mapper.irqCounter, 2);
  clockLine(); // 1
  assert.equal(mapper.irqCounter, 1);
  clockLine(); // 0 -> IRQ
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, true);

  // Reading A12 high repeatedly without a low phase does not clock again.
  mapper.cpuWrite(0xc000, 5);
  mapper.cpuWrite(0xc001, 0); // OR $80 immediately, reload flag waits for a clock
  high();
  high();
  assert.equal(mapper.irqCounter, 0x80, 'no clock without a fresh rising edge; $C001 OR $80');

  // Acknowledge/disable via $E000.
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.irqLine, false);

  // While disabled the counter still reloads/decrements but raises no IRQ.
  mapper.cpuWrite(0xe000, 1); // odd address: no effect (still disabled)
  clockLine(); // reload 5
  assert.equal(mapper.irqCounter, 5);
  clockLine(); // 4
  clockLine(); // 3
  mapper.cpuWrite(0xc000, 1);
  mapper.cpuWrite(0xc001, 0);
  clockLine(); // reload 1
  clockLine(); // 0, but disabled
  assert.equal(mapper.irqPending, false);
  mapper.cpuWrite(0xe001, 0); // enable + acknowledge
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqPending, false);
  clockLine(); // counter was 0 -> reload 1
  assert.equal(mapper.irqCounter, 1);
  clockLine(); // 0 -> IRQ
  assert.equal(mapper.irqPending, true);

  // Save state preserves the IRQ counter and A12 edge detector.
  const snapshot = mapper.saveState();
  mapper.irqPending = false;
  mapper.irqCounter = 99;
  mapper.lastA12 = 0;
  mapper.loadState(snapshot);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.lastA12, 1);
});

test('system integration: mapper mirroring changes reach the PPU and MMC3 IRQ reaches the CPU', () => {
  // MMC1: control register write changes PPU mirroring at runtime.
  const mmc1 = new Nes(cartridgeFor({ mapper: 1, prg: new Uint8Array(65536) }));
  assert.equal(mmc1.ppu.mirroring, 'single', 'MMC1 reset selects single-screen mirroring');
  mmc1Write(mmc1.mapper, 0x8000, 0x0e); // vertical
  assert.equal(mmc1.ppu.mirroring, 'vertical');
  mmc1Write(mmc1.mapper, 0x8000, 0x0f); // horizontal
  assert.equal(mmc1.ppu.mirroring, 'horizontal');

  // MMC3: $A000 changes PPU mirroring and a pending IRQ asserts the CPU IRQ line.
  const mmc3 = new Nes(cartridgeFor({ mapper: 4, prg: new Uint8Array(32768), chr: patternChr(16384) }));
  mmc3.bus.write8(0xa000, 1);
  assert.equal(mmc3.ppu.mirroring, 'horizontal');
  mmc3.cpu.p &= ~0x04; // clear I so IRQ is serviceable
  mmc3.mapper.irqPending = true;
  mmc3.step();
  assert.equal(mmc3.cpu.irqLine, true);
  // The next step services the IRQ through $FFFE (default vector 0 here).
  const cycles = mmc3.step();
  assert.equal(cycles, 7);
});
