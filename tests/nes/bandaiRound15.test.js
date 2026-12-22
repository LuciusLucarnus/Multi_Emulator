import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { createMapper, supportedMappers } from '../../systems/nes/Mapper.js';
import {
  BandaiSerialEeprom,
  BANDAI_MIRRORING_MODES,
  Mapper16,
  Mapper159,
} from '../../systems/nes/Mapper16.js';
import { makeInesRom } from '../helpers/fixtures.js';
import '../../systems/nes/Mapper16.js';

function patternPrg(banks = 16) {
  const prg = new Uint8Array(banks * 0x4000);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 0x4000;
    prg.fill((0x20 + bank) & 0xff, base, base + 0x4000);
    prg[base] = (0xa0 + bank) & 0xff;
    prg[base + 0x1234] = (0x70 + bank) & 0xff;
  }
  return prg;
}

function patternChr(banks = 16) {
  const chr = new Uint8Array(banks * 1024);
  for (let bank = 0; bank < banks; bank++) {
    chr.fill((0x40 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
    chr[bank * 1024 + 0x155] = (0x80 + bank) & 0xff;
  }
  return chr;
}

function cartridgeFor({
  mapper = 16,
  submapper = 0,
  nes2 = false,
  prg = patternPrg(),
  chr = patternChr(),
  mirroring = 'vertical',
  battery = false,
  prgRamShift = 0,
} = {}) {
  const rom = makeInesRom({
    mapper,
    submapper,
    nes2,
    prg,
    chr,
    mirroring,
    battery,
    prgRamShift,
  });
  return new NesCartridge(parseInes(rom));
}

function makeMapper(options = {}) {
  const cartridge = cartridgeFor(options);
  const MapperClass = options.mapper === 159 ? Mapper159 : Mapper16;
  return { cartridge, mapper: new MapperClass(cartridge) };
}

/** Drive the Bandai I2C pins through $800D (or $600D for FCG-only). */
function bus(mapper, scl, sda, ctrlAddress = 0x800d, read = false) {
  mapper.cpuWrite(ctrlAddress, (read ? 0x80 : 0) | ((sda ? 1 : 0) << 6) | ((scl ? 1 : 0) << 5));
}

function i2cStart(mapper, ctrlAddress = 0x800d) {
  bus(mapper, 1, 1, ctrlAddress);
  bus(mapper, 1, 0, ctrlAddress);
  bus(mapper, 0, 0, ctrlAddress);
}

function i2cStop(mapper, ctrlAddress = 0x800d) {
  bus(mapper, 0, 0, ctrlAddress);
  bus(mapper, 1, 0, ctrlAddress);
  bus(mapper, 1, 1, ctrlAddress);
}

/** Clock one byte MSB-first and return true when the EEPROM ACKed. */
function i2cWriteByte(mapper, byte, ctrlAddress = 0x800d, { read = false } = {}) {
  for (let bit = 7; bit >= 0; bit--) {
    const value = (byte >> bit) & 1;
    bus(mapper, 0, value, ctrlAddress, read);
    bus(mapper, 1, value, ctrlAddress, read);
  }
  bus(mapper, 0, 1, ctrlAddress, read);
  bus(mapper, 1, 1, ctrlAddress, read);
  const ack = (mapper.cpuRead(0x6000) & 0x10) === 0;
  bus(mapper, 0, 1, ctrlAddress, read);
  return ack;
}

/** Clock one byte out MSB-first; `ack` drives the master ACK/NACK. */
function i2cReadByte(mapper, ack = true, ctrlAddress = 0x800d) {
  let value = 0;
  for (let bit = 0; bit < 8; bit++) {
    bus(mapper, 0, 1, ctrlAddress, true);
    bus(mapper, 1, 1, ctrlAddress, true);
    value = (value << 1) | ((mapper.cpuRead(0x6000) >> 4) & 1);
  }
  bus(mapper, 0, ack ? 0 : 1, ctrlAddress, true);
  bus(mapper, 1, ack ? 0 : 1, ctrlAddress, true);
  bus(mapper, 0, 1, ctrlAddress, true);
  return value;
}

function eeprom24c02WriteByte(mapper, address, value, ctrlAddress = 0x800d) {
  i2cStart(mapper, ctrlAddress);
  assert.equal(i2cWriteByte(mapper, 0xa0, ctrlAddress), true, 'device address ACK');
  assert.equal(i2cWriteByte(mapper, address & 0xff, ctrlAddress), true, 'word address ACK');
  assert.equal(i2cWriteByte(mapper, value & 0xff, ctrlAddress), true, 'data ACK');
  i2cStop(mapper, ctrlAddress);
}

function eeprom24c02ReadByte(mapper, address, ctrlAddress = 0x800d) {
  i2cStart(mapper, ctrlAddress);
  assert.equal(i2cWriteByte(mapper, 0xa0, ctrlAddress), true);
  assert.equal(i2cWriteByte(mapper, address & 0xff, ctrlAddress), true);
  i2cStart(mapper, ctrlAddress);
  assert.equal(i2cWriteByte(mapper, 0xa1, ctrlAddress), true);
  const value = i2cReadByte(mapper, false, ctrlAddress);
  i2cStop(mapper, ctrlAddress);
  return value;
}

function x24c01WriteByte(mapper, address, value, ctrlAddress = 0x800d) {
  i2cStart(mapper, ctrlAddress);
  assert.equal(i2cWriteByte(mapper, ((address & 0x7f) << 1) | 0, ctrlAddress), true, 'address ACK');
  assert.equal(i2cWriteByte(mapper, value & 0xff, ctrlAddress), true, 'data ACK');
  i2cStop(mapper, ctrlAddress);
}

function x24c01ReadByte(mapper, address, ctrlAddress = 0x800d) {
  i2cStart(mapper, ctrlAddress);
  assert.equal(i2cWriteByte(mapper, ((address & 0x7f) << 1) | 1, ctrlAddress), true, 'address ACK');
  const value = i2cReadByte(mapper, false, ctrlAddress);
  i2cStop(mapper, ctrlAddress);
  return value;
}

test('Round 15 Bandai FCG: mappers 16 and 159 registration, names, variants and validation', () => {
  assert.equal(supportedMappers().includes(16), true);
  assert.equal(supportedMappers().includes(159), true);
  const m16 = createMapper(cartridgeFor({ mapper: 16 }));
  assert.ok(m16 instanceof Mapper16);
  assert.equal(m16.name, 'Bandai FCG');
  assert.equal(m16.variant, 'fcg-lz93d50');
  assert.equal(m16.eepromSize, 256);
  assert.equal(m16.eeprom.size, 256);
  assert.equal(m16.eeprom.kind, '24c02');
  assert.equal(m16.cpuRead(0x8000), 0xa0, 'PRG bank 0 at $8000 after reset');
  assert.equal(m16.cpuRead(0xc000), 0xaf, 'last 16 KiB PRG bank fixed at $C000');
  assert.equal(m16.mirroring, 'vertical');
  for (let window = 0; window < 8; window++) {
    assert.equal(m16.ppuRead(window * 1024), 0x40, `CHR window ${window} bank 0`);
  }
  assert.equal(m16.irqLine, false);
  assert.equal(m16.irqCounter, 0);
  assert.equal(m16.irqLatch, 0);

  const m159 = createMapper(cartridgeFor({ mapper: 159, mirroring: 'horizontal' }));
  assert.ok(m159 instanceof Mapper159);
  assert.equal(m159.name, 'Bandai FCG');
  assert.equal(m159.variant, 'lz93d50-x24c01');
  assert.equal(m159.eepromSize, 128);
  assert.equal(m159.eeprom.size, 128);
  assert.equal(m159.eeprom.kind, 'x24c01');
  assert.equal(m159.mirroring, 'horizontal');

  const fcg = new Mapper16(cartridgeFor({ mapper: 16, nes2: true, submapper: 4 }));
  assert.equal(fcg.variant, 'fcg1-2');
  assert.equal(fcg.eeprom, null);
  assert.equal(fcg.eepromSize, 0);
  assert.equal(fcg.registersAt6000, true);
  assert.equal(fcg.registersAt8000, false);

  const lz = new Mapper16(cartridgeFor({ mapper: 16, nes2: true, submapper: 5 }));
  assert.equal(lz.variant, 'lz93d50-24c02');
  assert.equal(lz.eepromSize, 256);
  assert.equal(lz.registersAt6000, false);
  assert.equal(lz.registersAt8000, true);

  assert.throws(
    () => new Mapper16(cartridgeFor({ mapper: 159 })),
    /Mapper16 needs cartridge mapper 16/,
  );
  assert.throws(
    () => new Mapper159(cartridgeFor({ mapper: 16 })),
    /Mapper159 needs cartridge mapper 159/,
  );
  const badPrg = parseInes(makeInesRom({ mapper: 16, prg: new Uint8Array(16384), chr: patternChr(8) }));
  badPrg.prgRom = new Uint8Array(8192);
  assert.throws(() => new Mapper16(new NesCartridge(badPrg)), /16 KiB banks/);
  const tooBig = parseInes(makeInesRom({ mapper: 16, prg: new Uint8Array(16384), chr: patternChr(8) }));
  tooBig.prgRom = new Uint8Array(0x80000);
  assert.throws(() => new Mapper16(new NesCartridge(tooBig)), /at most 256 KiB PRG/);
  assert.deepEqual(BANDAI_MIRRORING_MODES, ['vertical', 'horizontal', 'single', 'single-high']);
  assert.equal(new BandaiSerialEeprom(256).size, 256);
  assert.equal(new BandaiSerialEeprom(128).size, 128);
});

test('Round 15 Bandai FCG: PRG/CHR banking, mirroring registers and register range rules', () => {
  const { mapper } = makeMapper({ mapper: 16 });
  const changes = [];
  mapper.onMirroring = (value) => changes.push(value);

  // Mapper 16 default accepts registers in both ranges.
  mapper.cpuWrite(0x8008, 3);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0xa3);
  assert.equal(mapper.cpuRead(0xbfff), 0x23);
  assert.equal(mapper.cpuRead(0xc000), 0xaf, 'fixed bank unaffected');
  mapper.cpuWrite(0x6008, 7);
  assert.equal(mapper.prgBank, 7);
  assert.equal(mapper.cpuRead(0x8000), 0xa7);
  mapper.cpuWrite(0x8018, 0x1f); // mirrors $8008, low nibble only
  assert.equal(mapper.prgBank, 0x0f);
  assert.equal(mapper.cpuRead(0x8000), 0xaf);
  mapper.cpuWrite(0x8008, 0x13); // bits 4-7 ignored
  assert.equal(mapper.prgBank, 3);

  // Eight 1 KiB CHR windows.
  const banks = [1, 2, 3, 4, 5, 6, 7, 0];
  for (let i = 0; i < 8; i++) {
    mapper.cpuWrite(0x8000 + i, banks[i]);
    mapper.cpuWrite(0x6000 + i, banks[i]);
  }
  for (let i = 0; i < 8; i++) {
    assert.equal(mapper.ppuRead(i * 1024), 0x40 + banks[i], `CHR window ${i}`);
    assert.equal(mapper.ppuRead(i * 1024 + 0x155), 0x80 + banks[i]);
  }
  mapper.cpuWrite(0x8003, 0x11); // 17 % 16 = 1
  assert.equal(mapper.ppuRead(3 * 1024), 0x41);
  mapper.cpuWrite(0x8003, 3);

  // Mirroring register in both ranges, propagated through onMirroring.
  mapper.cpuWrite(0x8009, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0x6009, 2);
  assert.equal(mapper.mirroring, 'single');
  mapper.cpuWrite(0x8009, 3);
  assert.equal(mapper.mirroring, 'single-high');
  mapper.cpuWrite(0x8009, 0);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, ['horizontal', 'single', 'single-high', 'vertical']);

  // Mapper 159 only decodes $8000-$FFFF; $6000 writes are ignored and reads
  // return EEPROM bit 4.
  const m159 = makeMapper({ mapper: 159 }).mapper;
  m159.cpuWrite(0x6008, 5);
  m159.cpuWrite(0x6000, 4);
  assert.equal(m159.prgBank, 0);
  assert.equal(m159.chrBankRegs[0], 0);
  m159.cpuWrite(0x8008, 2);
  m159.cpuWrite(0x8000, 5);
  assert.equal(m159.cpuRead(0x8000), 0xa2);
  assert.equal(m159.ppuRead(0), 0x45);
  const m159Changes = [];
  m159.onMirroring = (m) => m159Changes.push(m);
  m159.cpuWrite(0x6009, 2);
  assert.equal(m159.mirroring, 'vertical', '$6009 ignored on mapper 159');
  m159.cpuWrite(0x8009, 1);
  assert.equal(m159.mirroring, 'horizontal');
  assert.deepEqual(m159Changes, ['horizontal']);

  // FCG-1/2 (mapper 16 submapper 4) only decodes $6000-$7FFF.
  const fcg = makeMapper({ mapper: 16, nes2: true, submapper: 4 }).mapper;
  fcg.cpuWrite(0x8008, 5);
  fcg.cpuWrite(0x6008, 4);
  assert.equal(fcg.prgBank, 4);
  assert.equal(fcg.cpuRead(0x8000), 0xa4);
  fcg.cpuWrite(0x8009, 1);
  assert.equal(fcg.mirroring, 'vertical');
  fcg.cpuWrite(0x6009, 1);
  assert.equal(fcg.mirroring, 'horizontal');

  // CHR RAM uses the same 1 KiB window mapping and is writable.
  const ramCartridge = cartridgeFor({ mapper: 16, chr: new Uint8Array(0) });
  const ramMapper = new Mapper16(ramCartridge);
  ramMapper.cpuWrite(0x8000, 2);
  ramMapper.ppuWrite(0x0010, 0xab);
  ramMapper.ppuWrite(0x0400 + 0x20, 0xcd);
  assert.equal(ramMapper.ppuRead(0x0010), 0xab);
  assert.equal(ramMapper.ppuRead(0x0420), 0xcd);
});

test('Round 15 Bandai FCG: cycle IRQ latched (LZ93D50) and direct (FCG-1/2) behavior', () => {
  // LZ93D50 (mapper 16 default high range and mapper 159): $B/$C write latch.
  const { mapper } = makeMapper({ mapper: 16 });
  mapper.cpuWrite(0x800b, 0x34);
  mapper.cpuWrite(0x800c, 0x12);
  assert.equal(mapper.irqLatch, 0x1234);
  assert.equal(mapper.irqCounter, 0, 'LZ93D50 counter is not modified before $A write');
  mapper.cpuWrite(0x800a, 1);
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqCounter, 0x1234, '$A copies latch to counter');
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(0x1232);
  assert.equal(mapper.irqCounter, 2);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 1);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, false, 'zero is checked before decrementing');
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true, 'next cycle raises IRQ while counter holds zero');
  assert.equal(mapper.irqCounter, 0xffff);
  mapper.cpuWrite(0x800a, 0);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqLine, false, '$A write acknowledges the IRQ');
  mapper.advanceCpuCycles(100);
  assert.equal(mapper.irqLine, false, 'disabled counter does not clock');

  // Enabling with a zero counter raises IRQ immediately.
  mapper.cpuWrite(0x800b, 0);
  mapper.cpuWrite(0x800c, 0);
  mapper.cpuWrite(0x800a, 1);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true, 'immediate IRQ when enabling at counter 0');
  mapper.cpuWrite(0x800a, 0);
  assert.equal(mapper.irqLine, false);

  // Mapper 16 default: $6000-$7FFF uses FCG direct-counter behavior, while
  // $8000-$FFFF uses LZ93D50 latch behavior.
  const both = makeMapper({ mapper: 16 }).mapper;
  both.cpuWrite(0x600b, 5);
  both.cpuWrite(0x600c, 0);
  assert.equal(both.irqCounter, 5, 'FCG range modifies counter directly');
  assert.equal(both.irqLatch, 0);
  both.cpuWrite(0x800b, 9);
  both.cpuWrite(0x800c, 0);
  assert.equal(both.irqLatch, 9, 'LZ range modifies latch');
  assert.equal(both.irqCounter, 5, 'LZ latch write leaves counter alone');
  both.cpuWrite(0x800a, 1);
  assert.equal(both.irqCounter, 9, 'high-range $A copies latch');
  both.cpuWrite(0x600b, 2); // direct counter write while enabled
  assert.equal(both.irqCounter, 2);
  both.cpuWrite(0x600a, 1);
  assert.equal(both.irqCounter, 2, 'FCG $A does not copy the latch');
  both.cpuWrite(0x600a, 0);

  // FCG-1/2 (NES 2.0 submapper 4): direct counter only.
  const fcg = makeMapper({ mapper: 16, nes2: true, submapper: 4 }).mapper;
  fcg.cpuWrite(0x600b, 8);
  fcg.cpuWrite(0x600c, 0);
  assert.equal(fcg.irqCounter, 8);
  assert.equal(fcg.irqLatch, 0);
  fcg.cpuWrite(0x600a, 1);
  assert.equal(fcg.irqCounter, 8);
  fcg.advanceCpuCycles(8);
  assert.equal(fcg.irqLine, false);
  fcg.advanceCpuCycles(1);
  assert.equal(fcg.irqLine, true);
  fcg.cpuWrite(0x600a, 0);
  assert.equal(fcg.irqLine, false);

  // Mapper 159 follows LZ93D50 behavior at $8000-$FFFF.
  const lz159 = makeMapper({ mapper: 159 }).mapper;
  lz159.cpuWrite(0x800b, 4);
  lz159.cpuWrite(0x800c, 0);
  lz159.cpuWrite(0x800a, 1);
  assert.equal(lz159.irqCounter, 4);
  lz159.advanceCpuCycles(5);
  assert.equal(lz159.irqLine, true);
  lz159.cpuWrite(0x800a, 0);
  assert.equal(lz159.irqLine, false);
});

test('Round 15 Bandai FCG: 256-byte 24C02 EEPROM protocol and save-state persistence', () => {
  const { mapper } = makeMapper({ mapper: 16 });
  assert.ok(mapper.eeprom);
  assert.equal(mapper.getEepromData().length, 256);

  eeprom24c02WriteByte(mapper, 0x00, 0x5a);
  eeprom24c02WriteByte(mapper, 0x7f, 0xc3);
  eeprom24c02WriteByte(mapper, 0xff, 0x96);
  assert.equal(mapper.eeprom.data[0x00], 0x5a);
  assert.equal(mapper.eeprom.data[0x7f], 0xc3);
  assert.equal(mapper.eeprom.data[0xff], 0x96);
  assert.equal(eeprom24c02ReadByte(mapper, 0x00), 0x5a);
  assert.equal(eeprom24c02ReadByte(mapper, 0x7f), 0xc3);
  assert.equal(eeprom24c02ReadByte(mapper, 0xff), 0x96);

  // Sequential write (two bytes starting at $FE wraps to $00) and read.
  i2cStart(mapper);
  assert.equal(i2cWriteByte(mapper, 0xa0), true);
  assert.equal(i2cWriteByte(mapper, 0xfe), true);
  assert.equal(i2cWriteByte(mapper, 0x11), true);
  assert.equal(i2cWriteByte(mapper, 0x22), true);
  i2cStop(mapper);
  assert.equal(mapper.eeprom.data[0xfe], 0x11);
  assert.equal(mapper.eeprom.data[0xff], 0x22);
  assert.equal(mapper.eeprom.data[0x00], 0x5a, 'sequential write wraps at $FF');

  // Sequential/current-address read after a random read setup.
  i2cStart(mapper);
  assert.equal(i2cWriteByte(mapper, 0xa0), true);
  assert.equal(i2cWriteByte(mapper, 0xfd), true);
  i2cStart(mapper);
  assert.equal(i2cWriteByte(mapper, 0xa1), true);
  assert.equal(i2cReadByte(mapper, true), mapper.eeprom.data[0xfd]);
  assert.equal(i2cReadByte(mapper, false), mapper.eeprom.data[0xfe]);
  i2cStop(mapper);

  // Unselected device addresses are ignored.
  i2cStart(mapper);
  assert.equal(i2cWriteByte(mapper, 0x50), false);
  i2cStop(mapper);

  // Save state contains all 256 bytes and the protocol state.
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(Array.isArray(state.eeprom), true);
  assert.equal(state.eeprom.length, 256);
  assert.equal(state.eeprom[0x00], 0x5a);
  assert.equal(state.eeprom[0xfe], 0x11);
  assert.equal(state.eeprom[0xff], 0x22);
  assert.ok(state.eepromState && Number.isInteger(state.eepromState.mode));

  const fresh = makeMapper({ mapper: 16 }).mapper;
  fresh.loadState(state);
  assert.deepEqual(Array.from(fresh.eeprom.data), state.eeprom);
  assert.equal(eeprom24c02ReadByte(fresh, 0x00), 0x5a);
  assert.equal(eeprom24c02ReadByte(fresh, 0xfe), 0x11);
  assert.equal(eeprom24c02ReadByte(fresh, 0xff), 0x22);

  // Direct API copies in/out without aliasing.
  const data = fresh.getEepromData();
  data[0] = 0x00;
  assert.equal(fresh.eeprom.data[0], 0x5a, 'getEepromData returns a copy');
  fresh.setEepromData(Uint8Array.from([1, 2, 3]));
  assert.deepEqual(Array.from(fresh.eeprom.data.subarray(0, 4)), [1, 2, 3, 0]);
  assert.equal(fresh.eeprom.data[0xff], 0);
});

test('Round 15 Bandai FCG: mapper 159 X24C01 128-byte EEPROM and save state', () => {
  const { mapper } = makeMapper({ mapper: 159 });
  assert.equal(mapper.eeprom.size, 128);
  x24c01WriteByte(mapper, 0x00, 0xa5);
  x24c01WriteByte(mapper, 0x2a, 0x3c);
  x24c01WriteByte(mapper, 0x7f, 0x81);
  assert.equal(mapper.eeprom.data[0x00], 0xa5);
  assert.equal(mapper.eeprom.data[0x2a], 0x3c);
  assert.equal(mapper.eeprom.data[0x7f], 0x81);
  assert.equal(x24c01ReadByte(mapper, 0x00), 0xa5);
  assert.equal(x24c01ReadByte(mapper, 0x2a), 0x3c);
  assert.equal(x24c01ReadByte(mapper, 0x7f), 0x81);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.eeprom.length, 128, 'X24C01 is 128 bytes as on hardware');
  assert.equal(state.eeprom[0x7f], 0x81);
  const fresh = makeMapper({ mapper: 159 }).mapper;
  fresh.loadState(state);
  assert.equal(x24c01ReadByte(fresh, 0x2a), 0x3c);
  assert.equal(x24c01ReadByte(fresh, 0x7f), 0x81);
  assert.deepEqual(Array.from(fresh.getEepromData()), state.eeprom);
});

test('Round 15 Bandai FCG: full save-state roundtrip for banks, mirroring, IRQ and EEPROM', () => {
  const { mapper } = makeMapper({ mapper: 16 });
  mapper.cpuWrite(0x8008, 6);
  const chrBanks = [1, 2, 3, 4, 5, 6, 7, 8];
  for (let i = 0; i < 8; i++) mapper.cpuWrite(0x8000 + i, chrBanks[i]);
  mapper.cpuWrite(0x8009, 1);
  mapper.cpuWrite(0x800b, 7);
  mapper.cpuWrite(0x800c, 0);
  mapper.cpuWrite(0x800a, 1);
  mapper.advanceCpuCycles(2); // counter 5
  eeprom24c02WriteByte(mapper, 0x40, 0xbe);
  const changes = [];
  mapper.onMirroring = (m) => changes.push(m);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.prgBank, 6);
  assert.equal(state.irqCounter, 5);
  assert.equal(state.irqEnabled, true);
  assert.equal(state.mirroring, 'horizontal');
  assert.equal(state.eeprom.length, 256);

  const fresh = makeMapper({ mapper: 16 }).mapper;
  const freshChanges = [];
  fresh.onMirroring = (m) => freshChanges.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 6);
  assert.equal(fresh.cpuRead(0x8000), 0xa6);
  assert.deepEqual(Array.from(fresh.chrBankRegs), chrBanks);
  for (let i = 0; i < 8; i++) assert.equal(fresh.ppuRead(i * 1024), 0x40 + chrBanks[i]);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.deepEqual(freshChanges, ['horizontal']);
  assert.equal(fresh.irqCounter, 5);
  assert.equal(fresh.irqEnabled, true);
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(6);
  assert.equal(fresh.irqLine, true);
  assert.equal(eeprom24c02ReadByte(fresh, 0x40), 0xbe);
  assert.deepEqual(changes, []);
});
