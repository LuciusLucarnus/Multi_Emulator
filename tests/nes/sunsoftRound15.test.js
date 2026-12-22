import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper67 } from '../../systems/nes/Mapper67.js';
import { Mapper68 } from '../../systems/nes/Mapper68.js';
import { isMapperSupported, supportedMappers } from '../../systems/nes/Mapper.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(mapper, options = {}) {
  return new NesCartridge(parseInes(makeInesRom({ mapper, ...options })));
}

function markerPrg(banks16k) {
  const prg = new Uint8Array(banks16k * 16384);
  for (let bank = 0; bank < banks16k; bank++) {
    prg.fill((0x40 + bank) & 0xff, bank * 16384, (bank + 1) * 16384);
  }
  return prg;
}

function chrMarker(bank1k) {
  return (bank1k * 5 + 0x21) & 0xff;
}

function markerChr(kib) {
  const banks1k = kib;
  const chr = new Uint8Array(banks1k * 1024);
  for (let bank = 0; bank < banks1k; bank++) {
    chr.fill(chrMarker(bank), bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

function fakeCart(mapper, overrides = {}) {
  return {
    mapperId: mapper,
    mirroring: 'horizontal',
    prgRom: markerPrg(4),
    chrRom: markerChr(32),
    hasChrRam: false,
    chrRam: null,
    prgRam: new Uint8Array(8192),
    ...overrides,
  };
}

function makeMapper67(options = {}) {
  return new Mapper67(
    cartridgeFor(67, {
      prg: markerPrg(8),
      chr: markerChr(128),
      mirroring: 'horizontal',
      ...options,
    }),
  );
}

function makeMapper68(options = {}) {
  return new Mapper68(
    cartridgeFor(68, {
      prg: markerPrg(8),
      chr: markerChr(256),
      mirroring: 'horizontal',
      ...options,
    }),
  );
}

test('Sunsoft-3/4 registration, names and size validation', () => {
  assert.equal(isMapperSupported(67), true);
  assert.equal(isMapperSupported(68), true);
  assert.ok(supportedMappers().includes(67));
  assert.ok(supportedMappers().includes(68));

  const m67 = makeMapper67();
  assert.equal(m67.name, 'Sunsoft-3');
  assert.equal(m67.id, 67);
  assert.equal(m67.prgBanks, 8);
  assert.equal(m67.chrBanks, 64);
  assert.equal(m67.irqLine, false);
  assert.equal('audioMix' in m67, false);

  const m68 = makeMapper68();
  assert.equal(m68.name, 'Sunsoft-4');
  assert.equal(m68.id, 68);
  assert.equal(m68.prgBanks, 8);
  assert.equal(m68.chrBanks, 128);
  assert.equal(m68.ntBankCount, 256);
  assert.equal(m68.irqLine, false);
  assert.equal('audioMix' in m68, false);

  assert.throws(() => new Mapper67(fakeCart(67, { prgRom: new Uint8Array(16384 + 100) })), /16 KiB banks/);
  assert.throws(() => new Mapper67(fakeCart(67, { prgRom: new Uint8Array(0x40000 + 16384) })), /256 KiB PRG/);
  assert.throws(() => new Mapper67(fakeCart(67, { chrRom: new Uint8Array(2048 + 100) })), /2 KiB banks/);
  assert.throws(() => new Mapper67(fakeCart(67, { chrRom: new Uint8Array(0x20000 + 2048) })), /128 KiB CHR/);
  assert.throws(() => new Mapper68(fakeCart(68, { prgRom: new Uint8Array(16384 + 100) })), /16 KiB banks/);
  assert.throws(() => new Mapper68(fakeCart(68, { prgRom: new Uint8Array(0x40000 + 16384) })), /256 KiB PRG/);
  assert.throws(() => new Mapper68(fakeCart(68, { chrRom: new Uint8Array(2048 + 100) })), /2 KiB banks/);
  assert.throws(() => new Mapper68(fakeCart(68, { chrRom: new Uint8Array(0x40000 + 2048) })), /256 KiB CHR/);
});

test('Sunsoft-3 (mapper 67): PRG banking, four 2 KiB CHR registers and CHR mask/wrap', () => {
  const mapper = makeMapper67();
  assert.equal(mapper.prgBank, 0);
  assert.deepEqual(Array.from(mapper.chrBankRegs), [0, 0, 0, 0]);
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 0) & 0xff);
  assert.equal(mapper.cpuRead(0xc000), (0x40 + 7) & 0xff, 'last 16 KiB PRG bank is fixed');

  // $F800-$FFFF selects the 16 KiB bank at $8000-$BFFF (bits 0-3, bit 4 unused).
  mapper.cpuWrite(0xf800, 0x05);
  assert.equal(mapper.prgBank, 5);
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 5) & 0xff);
  assert.equal(mapper.cpuRead(0xbfff), (0x40 + 5) & 0xff);
  assert.equal(mapper.cpuRead(0xc000), (0x40 + 7) & 0xff, 'fixed bank unaffected');
  mapper.cpuWrite(0xffff, 0x13); // low bits 3, bit 4 (unused latch) ignored
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 3) & 0xff);
  mapper.cpuWrite(0xfabc, 0x00); // A10-A0 ignored within the $F800 window
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 0) & 0xff);

  // Four 2 KiB CHR registers at $8800/$9800/$A800/$B800; full 2 KiB window.
  const banks = [1, 2, 3, 4];
  const addresses = [0x8800, 0x9800, 0xa800, 0xb800];
  for (let i = 0; i < 4; i++) {
    mapper.cpuWrite(addresses[i], banks[i]);
    assert.equal(mapper.chrBankRegs[i], banks[i]);
    const base = i * 0x800;
    assert.equal(mapper.ppuRead(base), chrMarker(banks[i] * 2));
    assert.equal(mapper.ppuRead(base + 0x3ff), chrMarker(banks[i] * 2));
    assert.equal(mapper.ppuRead(base + 0x400), chrMarker(banks[i] * 2 + 1));
    assert.equal(mapper.ppuRead(base + 0x7ff), chrMarker(banks[i] * 2 + 1));
  }
  // Address mirrors inside each 2 KiB register block.
  mapper.cpuWrite(0x8fff, 5);
  assert.equal(mapper.chrBankRegs[0], 5);
  assert.equal(mapper.ppuRead(0x0000), chrMarker(5 * 2));
  mapper.cpuWrite(0xbfff, 6);
  assert.equal(mapper.chrBankRegs[3], 6);
  assert.equal(mapper.ppuRead(0x1800), chrMarker(6 * 2));

  // Only six CHR bank pins exist: bits 7-6 are dropped.
  mapper.cpuWrite(0x8800, 0xff);
  assert.equal(mapper.chrBankRegs[0], 0x3f);
  assert.equal(mapper.ppuRead(0x0000), chrMarker(0x3f * 2));
  mapper.cpuWrite(0xa800, 0xc5);
  assert.equal(mapper.chrBankRegs[2], 0x05);

  // CHR ROM ignores writes; CHR RAM uses the same 2 KiB bank mapping.
  const before = mapper.ppuRead(0x0000);
  mapper.ppuWrite(0x0000, 0x99);
  assert.equal(mapper.ppuRead(0x0000), before);
  const ramCart = cartridgeFor(67, {
    prg: markerPrg(4),
    chr: new Uint8Array(0),
    nes2: true,
    chrRamShift: 7, // 64 << 7 = 8192 bytes = four 2 KiB banks
  });
  assert.equal(ramCart.hasChrRam, true);
  const ram = new Mapper67(ramCart);
  assert.equal(ram.chrBanks, 4);
  assert.equal(ram.chrBankRegs[0], 0, 'reset bank 0 maps window 0');
  ram.ppuWrite(0x0110, 0xaa);
  assert.equal(ram.ppuRead(0x0110), 0xaa);
  ram.cpuWrite(0x8800, 0x05); // 5 % 4 = 1
  ram.ppuWrite(0x0010, 0xbb);
  assert.equal(ram.ppuRead(0x0010), 0xbb);
  assert.equal(ramCart.chrRam[2048 + 0x10], 0xbb);
});

test('Sunsoft-3 (mapper 67): mirroring register and save/load with PPU resync', () => {
  const mapper = makeMapper67({ mirroring: 'horizontal' });
  assert.equal(mapper.mirroringMode, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  const changes = [];
  mapper.onMirroring = (mode) => changes.push(mode);

  const modes = [
    [0, 'vertical'],
    [1, 'horizontal'],
    [2, 'single'],
    [3, 'single-high'],
  ];
  for (const [value, name] of modes) {
    mapper.cpuWrite(0xe800, value | 0xf0); // only bits 0-1 matter
    assert.equal(mapper.mirroringMode, value);
    assert.equal(mapper.mirroring, name);
  }
  // $E000-$E7FF is the low half (IRQ acknowledge), not the mirroring register.
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.mirroring, 'single-high');
  // $EFFF mirrors $E800.
  mapper.cpuWrite(0xefff, 0x01);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(changes, ['vertical', 'horizontal', 'single', 'single-high', 'horizontal']);

  mapper.cpuWrite(0xf800, 4);
  mapper.cpuWrite(0x8800, 9);
  mapper.cpuWrite(0xc800, 0x00);
  mapper.cpuWrite(0xc800, 0x05);
  mapper.cpuWrite(0xd800, 0x10);
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.irqPending, false);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.mirroring, 'horizontal');
  assert.equal(state.mirroringMode, 1);
  assert.equal(state.chrBankRegs.length, 4);
  assert.equal(state.irqCounter, 3);

  const fresh = makeMapper67({ mirroring: 'vertical' });
  const restored = [];
  fresh.onMirroring = (mode) => restored.push(mode);
  fresh.loadState(state);
  assert.deepEqual(restored, ['horizontal'], 'loadState resyncs the PPU mirroring');
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.prgBank, 4);
  assert.equal(fresh.chrBankRegs[0], 9);
  assert.equal(fresh.cpuRead(0x8000), (0x40 + 4) & 0xff);
  assert.equal(fresh.ppuRead(0x0000), chrMarker(9 * 2));
  assert.equal(fresh.irqCounter, 3);
  assert.equal(fresh.irqEnabled, true);
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(4);
  assert.equal(fresh.irqPending, true);
  assert.equal(fresh.irqCounter, 0xffff);
  assert.equal(fresh.irqEnabled, false);
});

test('Sunsoft-3 (mapper 67): 16-bit CPU-cycle IRQ, high/low toggle, enable/pause and acknowledge', () => {
  const mapper = makeMapper67();
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.irqWriteLatch, false);
  mapper.advanceCpuCycles(100);
  assert.equal(mapper.irqCounter, 0, 'disabled counter does not clock');

  // $C800 is write-twice: first high byte, then low byte, changing the live count.
  mapper.cpuWrite(0xc800, 0x12);
  assert.equal(mapper.irqCounter, 0x1200);
  assert.equal(mapper.irqWriteLatch, true);
  mapper.cpuWrite(0xcfff, 0x34); // $C800-$CFFF mirrors the register
  assert.equal(mapper.irqCounter, 0x1234);
  assert.equal(mapper.irqWriteLatch, false);

  // Countdown: 2 -> 1 -> 0 -> wrap to $FFFF asserts IRQ and pauses counting.
  mapper.cpuWrite(0xc800, 0x00);
  mapper.cpuWrite(0xc800, 0x02);
  mapper.cpuWrite(0xd800, 0x10); // bit 4 enables, resets the write latch
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqCounter, 2);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 1);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xffff);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqEnabled, false, 'wrap pauses counting');
  assert.equal(mapper.irqLine, true);
  mapper.advanceCpuCycles(50);
  assert.equal(mapper.irqCounter, 0xffff);
  assert.equal(mapper.irqLine, true);

  // NESdev: writes to $D800 (IRQ enable/pause) do NOT acknowledge a pending IRQ.
  mapper.cpuWrite(0xd800, 0x00);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqEnabled, false);
  mapper.cpuWrite(0xd800, 0x10);
  assert.equal(mapper.irqPending, true);

  // Low-half mirrors ($8800 mask = $8000) acknowledge the IRQ and do not
  // touch any bank/mirroring register.
  mapper.cpuWrite(0x8000, 0x00);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnabled, true, 'acknowledge does not re-enable/pause');

  // $D800 resets the write toggle so the next $C800 write is the high byte.
  mapper.cpuWrite(0xc800, 0xab); // high -> ABxx, latch now expects low
  assert.equal(mapper.irqCounter, 0xabff);
  mapper.cpuWrite(0xd800, 0x00); // pause + reset toggle
  mapper.cpuWrite(0xc800, 0xcd); // high again
  assert.equal(mapper.irqCounter, 0xcdff);
  mapper.cpuWrite(0xc800, 0x12); // low
  assert.equal(mapper.irqCounter, 0xcd12);

  // Mirror checks for the acknowledge window: $C000/$D000/$F000 reach ack,
  // while their high halves remain the register addresses.
  mapper.cpuWrite(0xc800, 0x00);
  mapper.cpuWrite(0xc800, 0x00);
  mapper.cpuWrite(0xd800, 0x10); // counter 0 -> next cycle wraps
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xf000, 0x00);
  assert.equal(mapper.irqLine, false);
});

test('Sunsoft-4 (mapper 68): PRG banking, WRAM enable/open bus and CHR pattern banks', () => {
  const mapper = makeMapper68();
  assert.equal(mapper.prgBank, 0);
  assert.deepEqual(Array.from(mapper.chrBankRegs), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(mapper.ntBankRegs), [0, 0]);
  assert.equal(mapper.wramEnable, false);
  assert.equal(mapper.useChrNametables, false);
  assert.equal(mapper.mirroringMode, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 0) & 0xff);
  assert.equal(mapper.cpuRead(0xc000), (0x40 + 7) & 0xff);

  // $F000-$FFFF: bits 0-3 PRG bank, bit 4 enables the 8 KiB WRAM window.
  mapper.cpuWrite(0xf000, 0x15);
  assert.equal(mapper.prgBank, 5);
  assert.equal(mapper.wramEnable, true);
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 5) & 0xff);
  assert.equal(mapper.cpuRead(0xbfff), (0x40 + 5) & 0xff);
  assert.equal(mapper.cpuRead(0xc000), (0x40 + 7) & 0xff, 'fixed last bank');
  mapper.cpuWrite(0xffff, 0xf3); // bits 0-3 = 3, bit 4 set; upper bits ignored
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.wramEnable, true);
  mapper.cpuWrite(0xfabc, 0x00); // A11-A0 ignored in $F000-$FFFF
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.wramEnable, false);

  // WRAM is disabled on reset -> open-bus reads and ignored writes.
  mapper.openBus = () => 0xa5;
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  assert.equal(mapper.cpuRead(0x7fff), 0xa5);
  mapper.cpuWrite(0x6000, 0x11);
  assert.equal(mapper.cartridge.prgRam[0], 0);
  mapper.cpuWrite(0xf000, 0x10);
  assert.equal(mapper.cpuRead(0x6000), 0x00, 'enabled WRAM is readable');
  mapper.cpuWrite(0x6000, 0x42);
  mapper.cpuWrite(0x7fff, 0x24);
  assert.equal(mapper.cpuRead(0x6000), 0x42);
  assert.equal(mapper.cpuRead(0x7fff), 0x24);
  mapper.cpuWrite(0xf000, 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0xa5, 'disabled WRAM reads open bus');
  mapper.cpuWrite(0x6000, 0x99);
  mapper.cpuWrite(0xf000, 0x10);
  assert.equal(mapper.cpuRead(0x6000), 0x42, 'disabled write was ignored, RAM persists');

  // Pattern CHR: four 2 KiB windows at $8000/$9000/$A000/$B000.
  const banks = [1, 2, 3, 4];
  const addresses = [0x8000, 0x9000, 0xa000, 0xb000];
  for (let i = 0; i < 4; i++) {
    mapper.cpuWrite(addresses[i] + 0x123, banks[i]); // A11-A0 ignored
    assert.equal(mapper.chrBankRegs[i], banks[i]);
    const base = i * 0x800;
    assert.equal(mapper.ppuRead(base), chrMarker(banks[i] * 2));
    assert.equal(mapper.ppuRead(base + 0x3ff), chrMarker(banks[i] * 2));
    assert.equal(mapper.ppuRead(base + 0x400), chrMarker(banks[i] * 2 + 1));
    assert.equal(mapper.ppuRead(base + 0x7ff), chrMarker(banks[i] * 2 + 1));
  }
  mapper.cpuWrite(0x8000, 0x85); // 133 % 128 2 KiB banks = bank 5
  assert.equal(mapper.ppuRead(0x0000), chrMarker(5 * 2));
  const before = mapper.ppuRead(0x0000);
  mapper.ppuWrite(0x0000, 0x99);
  assert.equal(mapper.ppuRead(0x0000), before, 'CHR ROM ignores writes');

  // CHR RAM uses the same 2 KiB mapping for reads and writes.
  const ramCart = cartridgeFor(68, {
    prg: markerPrg(4),
    chr: new Uint8Array(0),
    nes2: true,
    chrRamShift: 7, // 8192 bytes = four 2 KiB banks / eight 1 KiB banks
  });
  assert.equal(ramCart.hasChrRam, true);
  const ram = new Mapper68(ramCart);
  assert.equal(ram.chrBanks, 4);
  assert.equal(ram.ntBankCount, 8);
  ram.ppuWrite(0x0120, 0xde);
  assert.equal(ram.ppuRead(0x0120), 0xde);
  ram.cpuWrite(0x8000, 1);
  ram.ppuWrite(0x0020, 0xad);
  assert.equal(ram.ppuRead(0x0020), 0xad);
  assert.equal(ramCart.chrRam[2048 + 0x20], 0xad);
});

test('Sunsoft-4 (mapper 68): CIRAM mirroring modes, CHR-ROM nametable banks and writes', () => {
  const mapper = makeMapper68({ mirroring: 'vertical' });
  assert.equal(mapper.mirroringMode, 0);
  assert.equal(mapper.mirroring, 'vertical');
  const changes = [];
  mapper.onMirroring = (mode) => changes.push(mode);

  // CIRAM mode: write distinct values to the four PPU nametables and verify
  // the mirroring alias pattern for each mode.
  const expectations = [
    [0, 'vertical', [0x33, 0x44, 0x33, 0x44]],
    [1, 'horizontal', [0x22, 0x22, 0x44, 0x44]],
    [2, 'single', [0x44, 0x44, 0x44, 0x44]],
    [3, 'single-high', [0x44, 0x44, 0x44, 0x44]],
  ];
  for (const [mode, name, expected] of expectations) {
    mapper.ciram.fill(0);
    mapper.cpuWrite(0xe000, mode);
    assert.equal(mapper.mirroringMode, mode);
    assert.equal(mapper.mirroring, name);
    assert.equal(mapper.useChrNametables, false);
    const values = [0x11, 0x22, 0x33, 0x44];
    for (let page = 0; page < 4; page++) {
      mapper.ppuWriteNametable(0x2000 + page * 0x400, values[page]);
    }
    for (let page = 0; page < 4; page++) {
      assert.equal(
        mapper.ppuReadNametable(0x2000 + page * 0x400),
        expected[page],
        `${name} nametable ${page}`,
      );
    }
    if (mode === 2) {
      assert.equal(mapper.ciram[0], 0x44);
      assert.equal(mapper.ciram[0x400], 0x00, 'single mode only uses page 0');
    } else if (mode === 3) {
      assert.equal(mapper.ciram[0], 0x00, 'single-high mode only uses page 1');
      assert.equal(mapper.ciram[0x400], 0x44);
    }
  }
  // $2000-$3EFF mirrors every 4 KiB: $3000 has the same offset as $2000.
  mapper.cpuWrite(0xe000, 0);
  mapper.ppuWriteNametable(0x2000, 0x5a);
  assert.equal(mapper.ppuReadNametable(0x3000), 0x5a);

  // CHR-ROM nametable mode: $C000/$D000 select 1 KiB banks in the last
  // 128 KiB (D7 forced to 1). $E000 bit 4 enables CHR-ROM nametables.
  mapper.cpuWrite(0xc000, 0x05);
  mapper.cpuWrite(0xd000, 0x07);
  assert.deepEqual(Array.from(mapper.ntBankRegs), [0x85, 0x87]);
  mapper.cpuWrite(0xcfff, 0x85); // D7 ignored/treated as 1; same bank
  mapper.cpuWrite(0xd000, 0x87);
  assert.deepEqual(Array.from(mapper.ntBankRegs), [0x85, 0x87]);
  const ntBanks = { low: chrMarker(0x85), high: chrMarker(0x87) };

  const chrExpectations = [
    [0x10, 'vertical', [ntBanks.low, ntBanks.high, ntBanks.low, ntBanks.high]],
    [0x11, 'horizontal', [ntBanks.low, ntBanks.low, ntBanks.high, ntBanks.high]],
    [0x12, 'single', [ntBanks.low, ntBanks.low, ntBanks.low, ntBanks.low]],
    [0x13, 'single-high', [ntBanks.high, ntBanks.high, ntBanks.high, ntBanks.high]],
  ];
  for (const [value, name, expected] of chrExpectations) {
    mapper.cpuWrite(0xe000, value);
    assert.equal(mapper.useChrNametables, true);
    assert.equal(mapper.mirroring, name);
    for (let page = 0; page < 4; page++) {
      assert.equal(
        mapper.ppuReadNametable(0x2000 + page * 0x400),
        expected[page],
        `CHR nametable ${page} ${name}`,
      );
    }
  }
  // Writes to CHR-ROM nametables are dropped; the underlying bytes stay intact.
  mapper.cpuWrite(0xe000, 0x10);
  const before = mapper.ppuReadNametable(0x2000);
  mapper.ppuWriteNametable(0x2000, 0x99);
  assert.equal(mapper.ppuReadNametable(0x2000), before);
  // Switching back to CIRAM restores the earlier CIRAM contents.
  mapper.cpuWrite(0xe000, 0x00);
  assert.equal(mapper.useChrNametables, false);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x5a);
  assert.deepEqual(changes, [
    'horizontal',
    'single',
    'single-high',
    'vertical',
    'horizontal',
    'single',
    'single-high',
    'vertical',
  ]);
});

test('Sunsoft-4 (mapper 68): save/load preserves banks, nametable mode, WRAM, CIRAM and PPU resync', () => {
  const cartridge = cartridgeFor(68, {
    prg: markerPrg(8),
    chr: markerChr(256),
    mirroring: 'vertical',
  });
  const mapper = new Mapper68(cartridge);
  mapper.openBus = () => 0xa5;

  // CIRAM contents in vertical mode (page 0 and page 1).
  mapper.ppuWriteNametable(0x2000, 0xab);
  mapper.ppuWriteNametable(0x2400, 0xcd);
  // PRG bank 5, WRAM enabled; pattern CHR banks 3..6; NT banks $85/$86.
  mapper.cpuWrite(0xf000, 0x15);
  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0x8000, 3);
  mapper.cpuWrite(0x9000, 4);
  mapper.cpuWrite(0xa000, 5);
  mapper.cpuWrite(0xb000, 6);
  mapper.cpuWrite(0xc000, 0x05);
  mapper.cpuWrite(0xd000, 0x06);
  mapper.cpuWrite(0xe000, 0x11); // horizontal CHR-ROM nametables
  const beforeChrNt = mapper.ppuReadNametable(0x2800);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.prgBank, 5);
  assert.deepEqual(state.chrBankRegs, [3, 4, 5, 6]);
  assert.deepEqual(state.ntBankRegs, [0x85, 0x86]);
  assert.equal(state.mirroring, 'horizontal');
  assert.equal(state.mirroringMode, 1);
  assert.equal(state.useChrNametables, true);
  assert.equal(state.wramEnable, true);
  assert.equal(state.ciram.length, 0x800);

  const freshCartridge = cartridgeFor(68, {
    prg: markerPrg(8),
    chr: markerChr(256),
    mirroring: 'horizontal',
  });
  freshCartridge.prgRam.set(cartridge.prgRam);
  const fresh = new Mapper68(freshCartridge);
  const restored = [];
  fresh.onMirroring = (mode) => restored.push(mode);
  fresh.loadState(state);
  assert.deepEqual(restored, ['horizontal'], 'loadState resyncs the PPU mirroring');
  assert.equal(fresh.prgBank, 5);
  assert.deepEqual(Array.from(fresh.chrBankRegs), [3, 4, 5, 6]);
  assert.deepEqual(Array.from(fresh.ntBankRegs), [0x85, 0x86]);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.mirroringMode, 1);
  assert.equal(fresh.useChrNametables, true);
  assert.equal(fresh.wramEnable, true);
  assert.equal(fresh.cpuRead(0x8000), (0x40 + 5) & 0xff);
  assert.equal(fresh.cpuRead(0x6000), 0x5a);
  assert.equal(fresh.ppuRead(0x0000), chrMarker(3 * 2));
  assert.equal(fresh.ppuReadNametable(0x2800), beforeChrNt);
  assert.equal(fresh.ppuReadNametable(0x2800), chrMarker(0x86));
  // Back to CIRAM horizontal mode: both pages survived the save/load.
  fresh.cpuWrite(0xe000, 0x01);
  assert.equal(fresh.useChrNametables, false);
  assert.equal(fresh.ppuReadNametable(0x2000), 0xab);
  assert.equal(fresh.ppuReadNametable(0x2800), 0xcd);
});
