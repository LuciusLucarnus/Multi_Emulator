import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { isMapperSupported, supportedMappers } from '../../systems/nes/Mapper.js';
import {
  Mapper28,
  ACTION53_CHR_RAM_SIZE,
  ACTION53_MIRRORING,
} from '../../systems/nes/Mapper28.js';
import {
  Mapper111,
  CHEAPOCABRA_PPU_RAM_SIZE,
  isCheapocabraRegisterAddress,
} from '../../systems/nes/Mapper111.js';
import '../../systems/nes/Mapper28.js';
import '../../systems/nes/Mapper111.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options = {}) {
  const {
    mapper = 28,
    prg = new Uint8Array(131072),
    chr = new Uint8Array(0),
    mirroring = 'vertical',
    battery = false,
    submapper = 0,
    nes2 = false,
  } = options;
  return new NesCartridge(parseInes(makeInesRom({
    mapper,
    prg,
    chr,
    mirroring,
    battery,
    submapper,
    nes2,
  })));
}

/** PRG with a distinct 16 KiB bank signature at each bank start. */
function patternPrg16(count, base = 0x20) {
  const prg = new Uint8Array(count * 0x4000);
  for (let bank = 0; bank < count; bank++) {
    const offset = bank * 0x4000;
    prg.fill((base + bank) & 0xff, offset, offset + 0x4000);
    prg[offset] = (0xa0 + bank) & 0xff;
    prg[offset + 0x1234] = (0x50 + bank) & 0xff;
  }
  return prg;
}

/** PRG with a distinct 32 KiB bank signature at each bank start. */
function patternPrg32(count, base = 0x30) {
  const prg = new Uint8Array(count * 0x8000);
  for (let bank = 0; bank < count; bank++) {
    const offset = bank * 0x8000;
    prg.fill((base + bank) & 0xff, offset, offset + 0x8000);
    prg[offset] = (0xb0 + bank) & 0xff;
    prg[offset + 0x4321] = (0x60 + bank) & 0xff;
  }
  return prg;
}

function action53Write(mapper, register, value, address = 0x8000) {
  mapper.cpuWrite(0x5000, register);
  mapper.cpuWrite(address, value);
}

function expectedAction53Bank(address, mode, outer, inner) {
  const cpuA14 = (address >> 14) & 1;
  const outerShifted = outer << 1;
  let bankMode = mode >> 2;
  if (((bankMode ^ cpuA14) & 0x03) === 0x02) bankMode = 0;
  let current = inner & 0x0f;
  if ((bankMode & 0x02) === 0) current = (current << 1) | cpuA14;
  const masks = [0x01, 0x03, 0x07, 0x0f];
  const mask = masks[(bankMode >> 2) & 0x03];
  return ((current & mask) | (outerShifted & ~mask)) >>> 0;
}

test('round 16 homebrew mappers 28 and 111 register with names and validate sizes', () => {
  assert.equal(isMapperSupported(28), true);
  assert.equal(isMapperSupported(111), true);
  assert.ok(supportedMappers().includes(28));
  assert.ok(supportedMappers().includes(111));

  const prg28 = patternPrg16(4);
  const m28 = new Mapper28(cartridgeFor({ mapper: 28, prg: prg28 }));
  assert.equal(m28.name, 'Action 53');
  assert.equal(m28.chrRam.length, ACTION53_CHR_RAM_SIZE);

  const prg111 = patternPrg32(4);
  const m111 = new Mapper111(cartridgeFor({ mapper: 111, prg: prg111 }));
  assert.equal(m111.name, 'Cheapocabra');
  assert.equal(m111.ppuRam.length, CHEAPOCABRA_PPU_RAM_SIZE);

  const invalidPrg28 = parseInes(makeInesRom({ mapper: 28, prg: new Uint8Array(16384), chr: new Uint8Array(0) }));
  invalidPrg28.prgRom = new Uint8Array(8192);
  assert.throws(
    () => new Mapper28(new NesCartridge(invalidPrg28)),
    /Action 53 needs PRG ROM in 16 KiB banks/,
  );
  assert.throws(
    () => new Mapper28(cartridgeFor({ mapper: 28, prg: prg28, chr: new Uint8Array(8192) })),
    /Action 53 uses 32 KiB CHR RAM/,
  );
  const invalidPrg111 = parseInes(makeInesRom({ mapper: 111, prg: new Uint8Array(32768), chr: new Uint8Array(0) }));
  invalidPrg111.prgRom = new Uint8Array(16384);
  assert.throws(
    () => new Mapper111(new NesCartridge(invalidPrg111)),
    /Cheapocabra needs PRG ROM in 32 KiB banks/,
  );
  assert.throws(
    () => new Mapper111(cartridgeFor({ mapper: 111, prg: prg111, chr: new Uint8Array(8192) })),
    /Cheapocabra \(GTROM\) needs CHR RAM/,
  );
  assert.throws(
    () => new Mapper111(cartridgeFor({ mapper: 111, prg: patternPrg32(17) })),
    /Cheapocabra supports at most 512 KiB PRG flash/,
  );
});

// --- Action 53 (mapper 28) ------------------------------------------------

test('Action 53: power-on maps the last 16 KiB at $C000, reset leaves state unchanged, register select separates user/supervisor', () => {
  const prg = patternPrg16(32); // 512 KiB
  const mapper = new Mapper28(cartridgeFor({ mapper: 28, prg, mirroring: 'horizontal' }));
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.prgBankFor(0xc000), 31, 'last 16 KiB bank at $C000 on power-on');
  assert.equal(mapper.cpuRead(0xc000), 0xa0 + 31);
  assert.equal(mapper.cpuRead(0xc000 + 0x1234), (0x50 + 31) & 0xff);
  assert.equal(mapper.cpuRead(0xfffc), (0x20 + 31) & 0xff);
  assert.equal(mapper.prgBankFor(0x8000), 30, 'power-on chooses the last 32 KiB pair');

  // Writes to $5000-$5FFF choose registers: $00/$01 user, $80/$81 supervisor.
  action53Write(mapper, 0x81, 0x03); // outer bank 3
  action53Write(mapper, 0x80, 0x02); // 32 KiB mode, vertical
  action53Write(mapper, 0x01, 0x04); // user inner bank (ignored in 32 KiB mode)
  assert.equal(mapper.outerBank, 3);
  assert.equal(mapper.innerBank, 4);
  assert.equal(mapper.cpuRead(0x8000), 0xa0 + 6);
  assert.equal(mapper.cpuRead(0xc000), 0xa0 + 7);

  const snapshot = mapper.saveState();
  mapper.reset(); // NESdev: mapper state unchanged by reset
  assert.deepEqual(mapper.saveState(), snapshot, 'reset does not change Action 53 registers');
  assert.equal(mapper.cpuRead(0xc000), 0xa0 + 7);
});

test('Action 53: all PRG bank modes and outer sizes match the NESdev reference calculation', () => {
  const prg = patternPrg16(32); // 512 KiB = 32 x 16 KiB banks
  const mapper = new Mapper28(cartridgeFor({ mapper: 28, prg }));
  const cases = [
    // 32 KiB outer size, 32 KiB bank mode: inner ignored, outer*2 / outer*2+1
    { mode: (0 << 4) | (0 << 2) | 2, outer: 3, inner: 5 },
    // 32 KiB outer size, fixed $8000 (mode 2): fixed outer bottom, current at $C000
    { mode: (0 << 4) | (2 << 2) | 2, outer: 5, inner: 1 },
    { mode: (0 << 4) | (2 << 2) | 2, outer: 5, inner: 0 },
    // 32 KiB outer size, fixed $C000 (mode 3): current at $8000, fixed outer top
    { mode: (0 << 4) | (3 << 2) | 2, outer: 5, inner: 0 },
    { mode: (0 << 4) | (3 << 2) | 2, outer: 5, inner: 1 },
    // 64 KiB outer size (SS=1): inner selects one of four 16 KiB banks
    { mode: (1 << 4) | (3 << 2) | 2, outer: 0x3f, inner: 0 },
    { mode: (1 << 4) | (3 << 2) | 2, outer: 0x3f, inner: 3 },
    // 128 KiB outer size (SS=2): inner low 3 bits used
    { mode: (2 << 4) | (2 << 2) | 2, outer: 0x1f, inner: 6 },
    // 256 KiB outer size (SS=3): inner low 4 bits used
    { mode: (3 << 4) | (0 << 2) | 2, outer: 0x03, inner: 9 },
  ];
  for (const { mode, outer, inner } of cases) {
    action53Write(mapper, 0x80, mode);
    action53Write(mapper, 0x81, outer);
    action53Write(mapper, 0x01, inner);
    for (const address of [0x8000, 0xa000, 0xc000, 0xe000]) {
      const expected = expectedAction53Bank(address, mode, outer, inner) % 32;
      assert.equal(
        mapper.prgBankFor(address),
        expected,
        `mode=$${mode.toString(16)} outer=$${outer.toString(16)} inner=${inner} address=$${address.toString(16)}`,
      );
      const bankOffset = (address & 0x3fff);
      const expectedByte = bankOffset === 0x1234
        ? 0
        : prg[expected * 0x4000 + bankOffset];
      if (bankOffset === 0) assert.equal(mapper.cpuRead(address), 0xa0 + expected);
      else assert.equal(mapper.cpuRead(address), expectedByte);
    }
  }

  // Forum standalone example: reg $81=$FF, mode $1E (64 KiB, fixed $C000,
  // vertical) on 512 KiB ROM puts the last 64 KiB at $8000-$FFFF.
  action53Write(mapper, 0x81, 0xff);
  action53Write(mapper, 0x80, 0x1e);
  action53Write(mapper, 0x01, 0x00);
  assert.equal(mapper.prgBankFor(0x8000), 28);
  assert.equal(mapper.prgBankFor(0xc000), 31);
  assert.equal(mapper.cpuRead(0x8000), 0xa0 + 28);
  assert.equal(mapper.cpuRead(0xc000), 0xa0 + 31);
  // PRG RAM at $6000-$7FFF is reachable when present.
  mapper.cpuWrite(0x6123, 0x5a);
  assert.equal(mapper.cpuRead(0x6123), 0x5a);
});

test('Action 53: 32 KiB CHR RAM banking, H/V/1-screen mirroring and D4 mirroring toggles', () => {
  const mapper = new Mapper28(cartridgeFor({ mapper: 28, prg: patternPrg16(4), mirroring: 'vertical' }));
  const mirrorEvents = [];
  mapper.onMirroring = (value) => mirrorEvents.push(value);

  // CHR bank bits 1-0 select four 8 KiB CHR RAM pages.
  for (let bank = 0; bank < 4; bank++) {
    action53Write(mapper, 0x00, bank);
    mapper.ppuWrite(0x0000, 0x10 + bank);
    mapper.ppuWrite(0x1fff, 0x20 + bank);
    mapper.ppuWrite(0x0400 + bank, 0x30 + bank);
  }
  for (let bank = 0; bank < 4; bank++) {
    action53Write(mapper, 0x00, bank);
    assert.equal(mapper.ppuRead(0x0000), 0x10 + bank);
    assert.equal(mapper.ppuRead(0x1fff), 0x20 + bank);
    assert.equal(mapper.ppuRead(0x0400 + bank), 0x30 + bank);
  }
  // Values above bank 3 wrap to bank 0..3 (only two CHR pins).
  action53Write(mapper, 0x00, 0x07);
  assert.equal(mapper.ppuRead(0x0000), 0x13);

  // $80 bits 1-0 select mirroring: 0 single-low, 1 single-high, 2 V, 3 H.
  for (const [bits, name] of [[0, 'single'], [1, 'single-high'], [2, 'vertical'], [3, 'horizontal']]) {
    action53Write(mapper, 0x80, bits);
    assert.equal(mapper.mirroring, name);
    assert.equal(mapper.mirroringMode, bits);
    assert.deepEqual(ACTION53_MIRRORING[bits], name);
  }
  assert.deepEqual(mirrorEvents, ['single', 'single-high', 'vertical', 'horizontal']);

  // In one-screen modes, D4 of $00 or $01 changes mirroring bit 0.
  action53Write(mapper, 0x80, 0x00); // single lower
  action53Write(mapper, 0x00, 0x11); // D4=1, chr bank 1
  assert.equal(mapper.mirroring, 'single-high');
  assert.equal(mapper.chrBank, 1);
  action53Write(mapper, 0x01, 0x02); // D4=0, inner bank 2
  assert.equal(mapper.mirroring, 'single');
  assert.equal(mapper.innerBank, 2);
  // In vertical/horizontal modes D4 is ignored.
  action53Write(mapper, 0x80, 0x02); // vertical
  action53Write(mapper, 0x00, 0x11);
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.chrBank, 1);
  action53Write(mapper, 0x80, 0x03); // horizontal
  action53Write(mapper, 0x01, 0x13);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.innerBank, 3);
});

test('Action 53: save-state keeps registers, mirroring and all 32 KiB CHR RAM and resyncs the PPU', () => {
  const cart = cartridgeFor({ mapper: 28, prg: patternPrg16(8) });
  const mapper = new Mapper28(cart);
  action53Write(mapper, 0x80, (1 << 4) | (3 << 2) | 3); // 64K, fixed C000, horizontal
  action53Write(mapper, 0x81, 0x07);
  action53Write(mapper, 0x01, 0x0b);
  action53Write(mapper, 0x00, 0x03);
  mapper.ppuWrite(0x0123, 0xde);
  mapper.ppuWrite(0x1abc, 0xad);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.chrRam.length, 32768);
  assert.equal(state.mirroring, 'horizontal');

  const fresh = new Mapper28(cart);
  const events = [];
  fresh.onMirroring = (value) => events.push(value);
  fresh.loadState(state);
  assert.equal(fresh.mode, state.mode);
  assert.equal(fresh.outerBank, 0x07);
  assert.equal(fresh.innerBank, 0x0b);
  assert.equal(fresh.chrBank, 0x03);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.deepEqual(events, ['horizontal'], 'loadState resyncs PPU mirroring');
  assert.equal(fresh.prgBankFor(0x8000), mapper.prgBankFor(0x8000));
  assert.equal(fresh.cpuRead(0x8000), mapper.cpuRead(0x8000));
  assert.equal(fresh.ppuRead(0x0123), 0xde);
  assert.equal(fresh.ppuRead(0x1abc), 0xad);
});

// --- Cheapocabra / GTROM (mapper 111) ------------------------------------

test('Cheapocabra: register addresses, 32 KiB PRG banks and open-bus read latch', () => {
  const prg = patternPrg32(16); // 512 KiB = 16 x 32 KiB banks
  const cart = cartridgeFor({ mapper: 111, prg });
  const mapper = new Mapper111(cart);
  assert.equal(mapper.register, 0);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.cpuRead(0x8000), 0xb0);
  assert.equal(mapper.cpuRead(0x8000 + 0x4321), 0x60);
  assert.equal(mapper.cpuRead(0xffff), 0x30);

  // Every address in $5000-$5FFF and $7000-$7FFF latches the same register.
  assert.equal(isCheapocabraRegisterAddress(0x5000), true);
  assert.equal(isCheapocabraRegisterAddress(0x5fff), true);
  assert.equal(isCheapocabraRegisterAddress(0x7000), true);
  assert.equal(isCheapocabraRegisterAddress(0x7fff), true);
  assert.equal(isCheapocabraRegisterAddress(0x4fff), false);
  assert.equal(isCheapocabraRegisterAddress(0x6000), false);
  assert.equal(isCheapocabraRegisterAddress(0x6fff), false);

  for (let bank = 0; bank < 16; bank++) {
    const address = bank % 2 === 0 ? 0x5000 + bank * 0x11 : 0x7000 + bank * 0x13;
    mapper.cpuWrite(address, bank & 0x0f);
    assert.equal(mapper.prgBank, bank);
    assert.equal(mapper.cpuRead(0x8000), 0xb0 + bank, `bank ${bank} at $8000`);
    assert.equal(mapper.cpuRead(0x8000 + 0x4321), (0x60 + bank) & 0xff, `bank ${bank} offset`);
  }

  // Upper register bits select PPU pages and LEDs, not the PRG bank.
  mapper.cpuWrite(0x5abc, 0x05 | 0x10 | 0x20);
  assert.equal(mapper.prgBank, 5);
  assert.equal(mapper.chrPage, 1);
  assert.equal(mapper.nametablePage, 1);
  assert.equal(mapper.redLedOn, true, 'bit 6 clear = red LED on');
  assert.equal(mapper.greenLedOn, true, 'bit 7 clear = green LED on');
  mapper.cpuWrite(0x7fff, 0xc5);
  assert.equal(mapper.prgBank, 5);
  assert.equal(mapper.redLedOn, false, 'bit 6 set = red LED off');
  assert.equal(mapper.greenLedOn, false, 'bit 7 set = green LED off');
  mapper.cpuWrite(0x6000, 0x0f); // not a register address
  assert.equal(mapper.prgBank, 5, '$6000-$6FFF write does not latch');
  mapper.cpuWrite(0x8000, 0x00); // PRG window write is not a register
  assert.equal(mapper.prgBank, 5);

  // Reads in the register ranges latch the current open-bus value.
  let busValue = 0x09;
  mapper.openBus = () => busValue;
  assert.equal(mapper.cpuRead(0x7001), 0x09);
  assert.equal(mapper.register, 0x09, 'read latched open bus');
  assert.equal(mapper.prgBank, 9);
  busValue = 0x03;
  assert.equal(mapper.cpuRead(0x6000), 0x03, '$6000 returns open bus without latching');
  assert.equal(mapper.register, 0x09);
  assert.equal(mapper.cpuRead(0x8000), 0xb0 + 9, '$8000 still reads PRG ROM');
  mapper.reset();
  assert.equal(mapper.register, 0);
  assert.equal(mapper.mirroring, 'four');
});

test('Cheapocabra: two 8 KiB CHR pages, two 4-screen nametable pages and bonus RAM', () => {
  const mapper = new Mapper111(cartridgeFor({ mapper: 111, prg: patternPrg32(4) }));
  assert.equal(mapper.mirroring, 'four', 'GTROM always provides four-screen mirroring');

  // CHR page 0 and 1 are independent 8 KiB banks.
  mapper.ppuWrite(0x0000, 0x11);
  mapper.ppuWrite(0x1fff, 0x22);
  mapper.cpuWrite(0x5000, 0x10); // chrPage = 1
  assert.equal(mapper.ppuRead(0x0000), 0x00);
  assert.equal(mapper.ppuRead(0x1fff), 0x00);
  mapper.ppuWrite(0x0000, 0x33);
  mapper.ppuWrite(0x1fff, 0x44);
  mapper.cpuWrite(0x5000, 0x00); // chrPage = 0
  assert.equal(mapper.ppuRead(0x0000), 0x11);
  assert.equal(mapper.ppuRead(0x1fff), 0x22);

  // Nametable page 0: four independent screens plus bonus RAM $3000-$3EFF.
  const screens = [0x2000, 0x2400, 0x2800, 0x2c00];
  screens.forEach((address, index) => mapper.ppuWriteNametable(address, 0x80 + index));
  mapper.ppuWriteNametable(0x2000 + 0x3ff, 0x91);
  mapper.ppuWriteNametable(0x3000, 0xa0);
  mapper.ppuWriteNametable(0x3eff, 0xaf);
  screens.forEach((address, index) => {
    assert.equal(mapper.ppuReadNametable(address), 0x80 + index, `screen ${index} distinct`);
  });
  assert.equal(mapper.ppuReadNametable(0x23ff), 0x91);
  assert.equal(mapper.ppuReadNametable(0x3000), 0xa0, 'bonus RAM is not a mirror of $2000');
  assert.equal(mapper.ppuReadNametable(0x3eff), 0xaf);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x80);

  // Bit 5 selects the second 8 KiB nametable page (independent contents).
  mapper.cpuWrite(0x5000, 0x20);
  assert.equal(mapper.nametablePage, 1);
  screens.forEach((address) => assert.equal(mapper.ppuReadNametable(address), 0x00));
  assert.equal(mapper.ppuReadNametable(0x3000), 0x00);
  mapper.ppuWriteNametable(0x2400, 0xc0);
  mapper.ppuWriteNametable(0x3000, 0xc1);
  mapper.cpuWrite(0x5000, 0x00);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x81, 'page 0 preserved');
  assert.equal(mapper.ppuReadNametable(0x3000), 0xa0, 'page 0 bonus RAM preserved');
  mapper.cpuWrite(0x5000, 0x20);
  assert.equal(mapper.ppuReadNametable(0x2400), 0xc0);
  assert.equal(mapper.ppuReadNametable(0x3000), 0xc1);

  // CHR page selection is independent of the nametable page.
  mapper.cpuWrite(0x5000, 0x30); // chrPage 1, nametablePage 1
  assert.equal(mapper.ppuRead(0x0000), 0x33);
  mapper.cpuWrite(0x5000, 0x10); // chrPage 1, nametablePage 0
  assert.equal(mapper.ppuRead(0x0000), 0x33);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x81);
});

test('Cheapocabra: save-state preserves register, PPU RAM (32 KiB), LEDs and nametable pages', () => {
  const cart = cartridgeFor({ mapper: 111, prg: patternPrg32(8) });
  const mapper = new Mapper111(cart);
  mapper.cpuWrite(0x5000, 0x59); // bank 9 (wraps 9%8=1), chrPage 1, ntPage 0, red off, green on
  mapper.ppuWrite(0x0042, 0x77);
  mapper.ppuWriteNametable(0x2c10, 0x88);
  mapper.ppuWriteNametable(0x3100, 0x99);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.register, 0x59);
  assert.equal(state.prgBank, 9);
  assert.equal(state.chrPage, 1);
  assert.equal(state.nametablePage, 0);
  assert.equal(state.redLedOn, false);
  assert.equal(state.greenLedOn, true);
  assert.equal(state.ppuRam.length, 32768);
  assert.equal(state.mirroring, 'four');

  const fresh = new Mapper111(cart);
  fresh.loadState(state);
  assert.equal(fresh.register, 0x59);
  assert.equal(fresh.prgBank, 9);
  assert.equal(fresh.chrPage, 1);
  assert.equal(fresh.nametablePage, 0);
  assert.equal(fresh.ppuRead(0x0042), 0x77);
  assert.equal(fresh.ppuReadNametable(0x2c10), 0x88);
  assert.equal(fresh.ppuReadNametable(0x3100), 0x99);
  assert.equal(fresh.mirroring, 'four');
  assert.equal(fresh.cpuRead(0x8000), 0xb0 + (9 % 8));
});
