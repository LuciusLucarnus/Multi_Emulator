import test from 'node:test';
import assert from 'node:assert/strict';
import { RomLoader } from '../../core/Cartridge.js';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper0,
  createMapper,
  isMapperSupported,
  registerMapper,
  supportedMappers,
} from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

test('mapper 0 (NROM) is registered', () => {
  assert.ok(supportedMappers().includes(0));
  assert.equal(isMapperSupported(0), true);
  assert.equal(isMapperSupported(5), true);
  assert.equal(isMapperSupported(6), true);
  assert.equal(isMapperSupported(7), true);
  assert.equal(isMapperSupported(8), false);
  assert.equal(isMapperSupported(9), true);
  for (const id of [10, 11, 66, 71]) assert.equal(isMapperSupported(id), true);
  const mapper = createMapper(cartridgeFor());
  assert.ok(mapper instanceof Mapper0);
  assert.equal(mapper.name, 'NROM');
});

test('NROM maps 32 KiB PRG ROM at $8000-$FFFF', () => {
  const prg = new Uint8Array(32768);
  for (let i = 0; i < prg.length; i++) prg[i] = (i * 7 + 3) & 0xff;
  const mapper = createMapper(cartridgeFor({ prg }));
  for (let address = 0x8000; address <= 0xffff; address++) {
    assert.equal(mapper.cpuRead(address), prg[address - 0x8000], `address $${address.toString(16)}`);
  }
  // Writes to ROM are ignored.
  mapper.cpuWrite(0x8000, 0x12);
  assert.equal(mapper.cpuRead(0x8000), prg[0]);
});

test('NROM mirrors a 16 KiB PRG ROM at $8000 and $C000', () => {
  const prg = new Uint8Array(16384);
  for (let i = 0; i < prg.length; i++) prg[i] = i & 0xff;
  const mapper = createMapper(cartridgeFor({ prg }));
  assert.equal(mapper.cpuRead(0x8000), 0x00);
  assert.equal(mapper.cpuRead(0xc000), 0x00);
  assert.equal(mapper.cpuRead(0xbfff), prg[0x3fff]);
  assert.equal(mapper.cpuRead(0xffff), prg[0x3fff]);
  assert.equal(mapper.cpuRead(0x9234), prg[0x1234]);
  assert.equal(mapper.cpuRead(0xd234), prg[0x1234]);
});

test('NROM PRG RAM at $6000-$7FFF is readable and writable', () => {
  const cartridge = cartridgeFor();
  const mapper = createMapper(cartridge);
  assert.equal(mapper.cpuRead(0x6000), 0);
  mapper.cpuWrite(0x6000, 0xaa);
  mapper.cpuWrite(0x7fff, 0x55);
  assert.equal(mapper.cpuRead(0x6000), 0xaa);
  assert.equal(mapper.cpuRead(0x7fff), 0x55);
  assert.equal(cartridge.prgRam[0], 0xaa);
  assert.equal(mapper.cpuRead(0x5fff), 0, 'open bus below cartridge space');
});

test('NROM reads CHR ROM for pattern tables and ignores writes', () => {
  const chr = new Uint8Array(8192);
  for (let i = 0; i < chr.length; i++) chr[i] = (i * 3) & 0xff;
  const mapper = createMapper(cartridgeFor({ chr }));
  assert.equal(mapper.ppuRead(0x0000), chr[0]);
  assert.equal(mapper.ppuRead(0x1234), chr[0x1234]);
  assert.equal(mapper.ppuRead(0x1fff), chr[0x1fff]);
  mapper.ppuWrite(0x0000, 0x99);
  assert.equal(mapper.ppuRead(0x0000), chr[0], 'CHR ROM is not writable');
});

test('NROM uses writable 8 KiB CHR RAM when the header has no CHR ROM', () => {
  const cartridge = cartridgeFor({ chr: new Uint8Array(0) });
  assert.equal(cartridge.hasChrRam, true);
  assert.equal(cartridge.chrRam.length, 8192);
  const mapper = createMapper(cartridge);
  mapper.ppuWrite(0x0010, 0xde);
  mapper.ppuWrite(0x1fff, 0xad);
  assert.equal(mapper.ppuRead(0x0010), 0xde);
  assert.equal(mapper.ppuRead(0x1fff), 0xad);
  assert.equal(mapper.ppuRead(0x2010), 0xde, 'pattern table address is masked to 8 KiB');
});

test('NROM rejects unusual ROM sizes', () => {
  const parserOutput = parseInes(
    makeInesRom({ prg: new Uint8Array(16384) }),
  );
  parserOutput.prgRom = new Uint8Array(8192); // simulate an invalid NROM dump
  const cartridge = new NesCartridge(parserOutput);
  assert.throws(() => new Mapper0(cartridge), /NROM needs 16 KiB or 32 KiB PRG ROM/);
});

test('createMapper throws a helpful error for unsupported mappers', () => {
  const cartridge = cartridgeFor({ mapper: 8 });
  assert.throws(() => createMapper(cartridge), /mapper 8 is not supported.*0/);
});

test('registerMapper adds new mappers to the registry', () => {
  class DummyMapper extends Mapper0 {
    constructor(cartridge) {
      super(cartridge);
      this.name = 'Dummy';
    }
  }
  registerMapper(200, DummyMapper);
  try {
    const mapper = createMapper(cartridgeFor({ mapper: 200 }));
    assert.equal(mapper.name, 'Dummy');
    assert.equal(isMapperSupported(200), true);
  } finally {
    // Remove test mapper again by registering on a clean check: registry is module-global,
    // so keep the id reserved for this test file only.
  }
});

test('cartridge save state preserves PRG RAM and CHR RAM', () => {
  const cartridge = cartridgeFor({ chr: new Uint8Array(0), nes2: true, prgRamShift: 7 });
  const mapper = createMapper(cartridge);
  mapper.cpuWrite(0x6000, 0x42);
  mapper.ppuWrite(0x0100, 0x77);
  const snapshot = cartridge.saveState();
  mapper.cpuWrite(0x6000, 0x00);
  mapper.ppuWrite(0x0100, 0x00);
  cartridge.loadState(snapshot);
  assert.equal(mapper.cpuRead(0x6000), 0x42);
  assert.equal(mapper.ppuRead(0x0100), 0x77);
});

test('RomLoader registers and loads iNES through the shared interface', async () => {
  const { registerNesRomFormat } = await import('../../systems/nes/index.js');
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  assert.deepEqual(
    loader.supportedFormats.map((f) => f.id),
    ['ines'],
  );
  assert.equal(loader.supportedFormats[0].extensions[0], '.nes');
  assert.throws(() => registerNesRomFormat(loader), /already registered/);

  const rom = makeInesRom({ mapper: 0, chr: new Uint8Array(0) });
  assert.equal(loader.findFormat(rom).id, 'ines');
  const cartridge = loader.load(rom, { title: 'Test ROM' });
  assert.ok(cartridge instanceof NesCartridge);
  assert.equal(cartridge.system, 'nes');
  assert.equal(cartridge.title, 'Test ROM');
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.format, 'iNES');

  assert.equal(loader.findFormat(new Uint8Array([1, 2, 3, 4])), null);
  assert.throws(() => loader.load(new Uint8Array(64)), /Unknown ROM format/);
  assert.throws(() => loader.load(new Uint8Array(0)), /empty/);
  assert.equal(loader.unregister('ines'), true);
  assert.equal(loader.unregister('ines'), false);
});
