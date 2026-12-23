import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Nes,
  NesCartridge,
  parseInes,
} from '../../systems/nes/index.js';
import { Mapper15 } from '../../systems/nes/Mapper15.js';
import { Mapper42 } from '../../systems/nes/Mapper42.js';
import { Mapper180 } from '../../systems/nes/Mapper180.js';
import { Mapper185 } from '../../systems/nes/Mapper185.js';
import { Mapper206 } from '../../systems/nes/Mapper206.js';
import {
  ROUND28_SMALL_ROMS,
  buildMapper15Rom,
  buildMapper42Rom,
  buildMapper180Rom,
  buildMapper185Rom,
  buildMapper206Rom,
} from '../../scripts/round28-small-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

function loadRom(build) {
  const bytes = build();
  const sys = new Nes(new NesCartridge(parseInes(bytes)), {
    headless: true,
    rewind: false,
  });
  return { sys, bytes };
}

function runUntilMarker(sys, index, limit = 12) {
  let frames = 0;
  while (frames < limit && sys.ram[index] !== 0xd0) {
    sys.runFrame();
    frames += 1;
  }
  return frames;
}

function assertSaveStateRoundtrip(mapper, makeFresh, check) {
  const saved = JSON.parse(JSON.stringify(mapper.saveState()));
  const restored = makeFresh();
  restored.loadState(saved);
  assert.deepEqual(
    JSON.parse(JSON.stringify(restored.saveState())),
    saved,
    'restored state serializes identically',
  );
  check(restored);
  return restored;
}

/* ------------------------------------------------------------------ */
/* Mapper 15 – 100-in-1 (K-1029/K-1030P)                               */
/* ------------------------------------------------------------------ */

test('Round 28 Mapper 15: 100-in-1 modes, PRG banking, CHR RAM protection and save state', () => {
  const prg = new Uint8Array(128 * 1024);
  for (let bank = 0; bank < 8; bank++) {
    prg[bank * 0x4000] = 0xa0 + bank;
  }
  prg[0x2000] = 0xb0; // 16K bank 0, second 8K half (mode 2 with p=1)
  const cart = cartridgeFor({ mapper: 15, prg, chr: new Uint8Array(0), mirroring: 'vertical' });
  const mapper = new Mapper15(cart);
  assert.equal(mapper.id, 15);
  assert.match(mapper.name, /100-in-1/);
  assert.equal(mapper.mirroring, 'vertical');

  // Reset: mode 0 NROM-256, 32 KiB bank 0 ($8000 = bank 0, $C000 = bank 1).
  assert.equal(mapper.cpuRead(0x8000), 0xa0);
  assert.equal(mapper.cpuRead(0xc000), 0xa1);

  // $8001: mode 1 UNROM, data 2 -> lower 16K bank 2, upper fixed bank 7.
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.bankingMode, 1);
  assert.equal(mapper.cpuRead(0x8000), 0xa2);
  assert.equal(mapper.cpuRead(0xc000), 0xa7);

  // Bit 6 selects horizontal mirroring; low bits still select the PRG bank.
  mapper.cpuWrite(0x8001, 0x42);
  assert.equal(mapper.cpuRead(0x8000), 0xa2);
  assert.equal(mapper.mirroring, 'horizontal');

  // Mode 2 NROM-64: 8 KiB mirrored, data bit 7 = PRG A13.
  mapper.cpuWrite(0x8002, 0x80);
  assert.equal(mapper.bankingMode, 2);
  assert.equal(mapper.cpuRead(0x8000), 0xb0);
  assert.equal(mapper.cpuRead(0xc000), 0xb0);
  mapper.cpuWrite(0x8002, 0x81);
  assert.equal(mapper.cpuRead(0x8000), prg[0x6000]);
  assert.equal(mapper.cpuRead(0xc000), prg[0x6000]);

  // Mode 3 NROM-128: 16 KiB bank mirrored at both halves.
  mapper.cpuWrite(0x8003, 2);
  assert.equal(mapper.cpuRead(0x8000), 0xa2);
  assert.equal(mapper.cpuRead(0xc000), 0xa2);

  // CHR RAM is write-protected in mode 3 and mode 0, writable in 1 and 2.
  assert.equal(mapper.chrWritable(), false);
  mapper.ppuWrite(0x0100, 0x55);
  assert.equal(mapper.ppuRead(0x0100), 0x00);
  mapper.cpuWrite(0x8003, 0); // mode 3
  mapper.ppuWrite(0x0100, 0x55);
  assert.equal(mapper.ppuRead(0x0100), 0x00);
  mapper.cpuWrite(0x8001, 0); // mode 1
  assert.equal(mapper.chrWritable(), true);
  mapper.ppuWrite(0x0100, 0x55);
  assert.equal(mapper.ppuRead(0x0100), 0x55);
  mapper.cpuWrite(0x8002, 0); // mode 2
  mapper.ppuWrite(0x0100, 0x66);
  assert.equal(mapper.ppuRead(0x0100), 0x66);

  // No PRG RAM: $6000-$7FFF returns open bus and ignores writes.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 0x12);
  assert.equal(mapper.cpuRead(0x6000), 0xab);
  assert.equal(mapper.cpuRead(0x4020), 0xab);

  // Save-state roundtrip.
  mapper.cpuWrite(0x8001, 0x43);
  assertSaveStateRoundtrip(mapper, () => new Mapper15(cart), (restored) => {
    assert.equal(restored.bankingMode, 1);
    assert.equal(restored.mirroring, 'horizontal');
    assert.equal(restored.cpuRead(0x8000), 0xa3);
    assert.equal(restored.cpuRead(0xc000), 0xa7);
    assert.equal(restored.ppuRead(0x0100), 0x66);
  });

  // Mode 0 body: PRG A14 from CPU A14.
  mapper.cpuWrite(0x8000, 4); // 32 KiB pair at 16K banks 4/5
  assert.equal(mapper.cpuRead(0x8000), 0xa4);
  assert.equal(mapper.cpuRead(0xc000), 0xa5);

  // Validation.
  assert.throws(
    () => new Mapper15({
      mapperId: 15,
      prgRom: new Uint8Array(16384 + 1),
      chrRom: new Uint8Array(0),
      hasChrRam: true,
      mirroring: 'vertical',
    }),
    /16 KiB banks/,
  );

  // Test ROM.
  const rom = loadRom(buildMapper15Rom);
  assert.equal(bytesEqual(rom.bytes, buildMapper15Rom()), true);
  const parsed = parseInes(rom.bytes);
  assert.equal(parsed.mapper, 15);
  const frames = runUntilMarker(rom.sys, 7);
  assert.ok(frames < 8, `marker reached in ${frames} frames`);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 8)), [0x5e, 1, 1, 1, 1, 1, 1, 0xd0]);
  assert.equal(rom.sys.mapper.irqLine, false);
});

/* ------------------------------------------------------------------ */
/* Mapper 42 – FDS conversion                                          */
/* ------------------------------------------------------------------ */

test('Round 28 Mapper 42: FDS conversion PRG/CHR banking, IRQ counter and save state', () => {
  const prg = new Uint8Array(128 * 1024);
  for (let bank = 0; bank < 16; bank++) prg[bank * 0x2000 + 0x100] = 0x40 + bank;
  const chr = new Uint8Array(16384);
  chr.fill(0x80, 0, 8192);
  chr.fill(0x81, 8192, 16384);
  const cart = cartridgeFor({ mapper: 42, prg, chr, mirroring: 'horizontal' });
  const mapper = new Mapper42(cart);
  assert.equal(mapper.id, 42);
  assert.match(mapper.name, /FDS/);
  assert.equal(mapper.mirroring, 'vertical', 'register default is vertical');
  assert.equal(mapper.cpuRead(0x6100), 0x40);
  assert.equal(mapper.cpuRead(0x8100), 0x4c, 'last 32 KiB fixed');
  assert.equal(mapper.cpuRead(0xff00), prg[prg.length - 0x100]);

  // $E000 selects the 8 KiB bank at $6000; $8000 selects the CHR bank.
  mapper.cpuWrite(0xe000, 3);
  assert.equal(mapper.cpuRead(0x6100), 0x43);
  mapper.cpuWrite(0x8000, 1);
  assert.equal(mapper.ppuRead(0x0000), 0x81);
  mapper.cpuWrite(0x8004, 0); // mask $E003 also matches $8004
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // Mirroring register bit 3.
  mapper.cpuWrite(0xe001, 0x08);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xe001, 0x00);
  assert.equal(mapper.mirroring, 'vertical');

  // PRG RAM does not exist; $6000 is PRG ROM and $5000 is open bus.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 0x12);
  assert.equal(mapper.cpuRead(0x5000), 0xab);
  assert.equal(mapper.cpuRead(0x6000), prg[3 * 0x2000], 'writes do not change PRG ROM');

  // IRQ: 24576 low cycles, 8192 high cycles, period 32768.
  mapper.cpuWrite(0xe002, 0x01);
  mapper.advanceCpuCycles(24575);
  assert.equal(mapper.irqCounter, 0x5fff);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0x6000);
  assert.equal(mapper.irqLine, true);
  mapper.advanceCpuCycles(8191);
  assert.equal(mapper.irqCounter, 0x7fff);
  assert.equal(mapper.irqLine, true);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(24576);
  assert.equal(mapper.irqLine, true);

  // Disabling acknowledges and resets the counter.
  mapper.cpuWrite(0xe002, 0x00);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqCounter, 0);
  mapper.advanceCpuCycles(100000);
  assert.equal(mapper.irqCounter, 0, 'disabled timer does not count');
  assert.equal(mapper.irqLine, false);

  // Mid-timer save-state roundtrip.
  mapper.cpuWrite(0xe002, 0x01);
  mapper.advanceCpuCycles(1000);
  mapper.cpuWrite(0xe000, 5);
  mapper.cpuWrite(0xe001, 0x08);
  const restored = assertSaveStateRoundtrip(mapper, () => new Mapper42(cart), (fresh) => {
    assert.equal(fresh.irqEnabled, true);
    assert.equal(fresh.irqCounter, 1000);
    assert.equal(fresh.mirroring, 'horizontal');
    assert.equal(fresh.cpuRead(0x6100), 0x45);
  });
  mapper.advanceCpuCycles(23575);
  restored.advanceCpuCycles(23575);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  restored.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true);
  assert.equal(restored.irqLine, true);
  assert.equal(restored.irqCounter, mapper.irqCounter);

  // CHR RAM mode ignores $8000 CHR select.
  const ramCart = cartridgeFor({ mapper: 42, prg, chr: new Uint8Array(0) });
  const ramMapper = new Mapper42(ramCart);
  ramMapper.ppuWrite(0x0123, 0x5a);
  assert.equal(ramMapper.ppuRead(0x0123), 0x5a);
  ramMapper.cpuWrite(0x8000, 7);
  assert.equal(ramMapper.ppuRead(0x0123), 0x5a);

  // Validation.
  assert.throws(
    () => new Mapper42({
      mapperId: 42,
      prgRom: new Uint8Array(16384),
      chrRom: new Uint8Array(8192),
      hasChrRam: false,
      mirroring: 'vertical',
    }),
    /at least 32 KiB/,
  );

  // Test ROM.
  const rom = loadRom(buildMapper42Rom);
  const parsed = parseInes(rom.bytes);
  assert.equal(parsed.mapper, 42);
  const frames = runUntilMarker(rom.sys, 6);
  assert.ok(frames < 8, `marker reached in ${frames} frames`);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 7)), [0x5e, 1, 1, 1, 1, 1, 0xd0]);
  assert.equal(rom.sys.mapper.irqLine, false, 'no stuck IRQ after the test ROM');
});

/* ------------------------------------------------------------------ */
/* Mapper 180 – inverted UxROM                                         */
/* ------------------------------------------------------------------ */

test('Round 28 Mapper 180: inverted UxROM banking, AND bus conflicts and save state', () => {
  const prg = new Uint8Array(128 * 1024).fill(0xff);
  for (let bank = 0; bank < 8; bank++) {
    prg[bank * 0x4000 + 0x100] = 0x10 + bank;
  }
  // Bus-conflict table in the fixed first bank.
  prg[0x200] = 0x02;
  prg[0x201] = 0x04;
  prg[0x202] = 0x06;
  const cart = cartridgeFor({ mapper: 180, prg, chr: new Uint8Array(0), mirroring: 'horizontal' });
  const mapper = new Mapper180(cart);
  assert.equal(mapper.id, 180);
  assert.match(mapper.name, /UxROM/);
  assert.equal(mapper.mirroring, 'horizontal');

  // $8000 fixed to bank 0; $C000 starts on bank 0.
  assert.equal(mapper.cpuRead(0x8100), 0x10);
  assert.equal(mapper.cpuRead(0xc100), 0x10);

  // Write $FF to $8200 (ROM byte $02) -> bank 2.
  mapper.cpuWrite(0x8200, 0xff);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.cpuRead(0xc100), 0x12);
  assert.equal(mapper.cpuRead(0x8100), 0x10, 'first bank stays fixed');

  // $8201 (ROM byte $04) -> bank 4.
  mapper.cpuWrite(0x8201, 0xff);
  assert.equal(mapper.prgBank, 4);
  assert.equal(mapper.cpuRead(0xc100), 0x14);

  // AND bus conflict: value $01 & ROM byte $06 = 0 -> bank 0.
  mapper.cpuWrite(0x8202, 0x01);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.cpuRead(0xc100), 0x10);

  // Low 3 bits only; bank numbers wrap modulo the bank count.
  mapper.cpuWrite(0x8202, 0xff);
  assert.equal(mapper.prgBank, 6);
  mapper.cpuWrite(0x8202, 0x0e); // value $0e & $06 = $06 -> bank 6
  assert.equal(mapper.prgBank, 6);
  assert.equal(mapper.cpuRead(0xc100), 0x16);

  // No PRG RAM; 8 KiB unbanked CHR RAM.
  mapper.openBus = () => 0xcd;
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0xcd);
  mapper.ppuWrite(0x0123, 0x5a);
  mapper.ppuWrite(0x1fff, 0xa5);
  assert.equal(mapper.ppuRead(0x0123), 0x5a);
  assert.equal(mapper.ppuRead(0x1fff), 0xa5);

  // Save-state roundtrip.
  mapper.cpuWrite(0x8201, 0xff); // bank 4
  assertSaveStateRoundtrip(mapper, () => new Mapper180(cart), (fresh) => {
    assert.equal(fresh.prgBank, 4);
    assert.equal(fresh.cpuRead(0xc100), 0x14);
    assert.equal(fresh.ppuRead(0x0123), 0x5a);
    assert.equal(fresh.mirroring, 'horizontal');
  });

  // Validation.
  assert.throws(
    () => new Mapper180({
      mapperId: 180,
      prgRom: new Uint8Array(16384),
      chrRom: new Uint8Array(0),
      hasChrRam: true,
      mirroring: 'vertical',
    }),
    /two 16 KiB PRG banks/,
  );

  // Test ROM.
  const rom = loadRom(buildMapper180Rom);
  const parsed = parseInes(rom.bytes);
  assert.equal(parsed.mapper, 180);
  const frames = runUntilMarker(rom.sys, 8);
  assert.ok(frames < 8, `marker reached in ${frames} frames`);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 9)), [
    0x5e, 1, 1, 1, 1, 1, 1, 1, 0xd0,
  ]);
  assert.equal(rom.sys.mapper.irqLine, false);
});

/* ------------------------------------------------------------------ */
/* Mapper 185 – CNROM copy protection                                  */
/* ------------------------------------------------------------------ */

function mapper185Fixture(submapper, options = {}) {
  const prg = new Uint8Array(32768).fill(0x00);
  prg.fill(0xff, 0x3000, 0x3004); // $B000-$B003 table
  prg[0x3000] = 0xfc;
  prg[0x3001] = 0xfd;
  prg[0x3002] = 0xfe;
  prg[0x3003] = 0xff;
  const chr = new Uint8Array(8192);
  chr[0] = 0x5a;
  chr[1] = 0xa5;
  chr[0x100] = 0x3c;
  const cartridge = cartridgeFor({
    mapper: 185,
    prg,
    chr,
    nes2: options.nes2 ?? submapper >= 4,
    submapper,
    mirroring: options.mirroring ?? 'horizontal',
  });
  const mapper = new Mapper185(cartridge);
  mapper.ppu = { openBus: 0xee };
  return { mapper, prg, chr, cartridge };
}

test('Round 28 Mapper 185: CNROM copy-protection latch, submappers and save state', () => {
  // Submapper 4: CHR enabled while latch bits 0-1 == 0.
  {
    const { mapper } = mapper185Fixture(4);
    assert.equal(mapper.id, 185);
    assert.match(mapper.name, /CNROM/);
    assert.equal(mapper.mirroring, 'horizontal');
    assert.equal(mapper.chrEnabled, true, 'reset latch 0 enables on submapper 4');
    assert.equal(mapper.ppuRead(0x0000), 0x5a);

    // AND conflict: $03 & ROM byte $FD at $B001 = $01 -> disabled.
    mapper.cpuWrite(0xb001, 0x03);
    assert.equal(mapper.latch, 0x01);
    assert.equal(mapper.chrEnabled, false);
    assert.equal(mapper.ppuRead(0x0000), 0xee, 'disabled CHR ROM returns PPU open bus');

    // $03 & $FE = $02 -> still disabled; $03 & $FF = $03 -> disabled.
    mapper.cpuWrite(0xb002, 0x03);
    assert.equal(mapper.latch, 0x02);
    mapper.cpuWrite(0xb003, 0x03);
    assert.equal(mapper.latch, 0x03);
    assert.equal(mapper.chrEnabled, false);

    // Write $00 to $B000 (AND result 0) -> enabled again.
    mapper.cpuWrite(0xb000, 0x00);
    assert.equal(mapper.latch, 0x00);
    assert.equal(mapper.chrEnabled, true);
    assert.equal(mapper.ppuRead(0x0001), 0xa5);

    // CHR ROM ignores writes; PRG is fixed 32 KiB; no PRG RAM.
    mapper.ppuWrite(0x0000, 0x11);
    assert.equal(mapper.ppuRead(0x0000), 0x5a);
    mapper.openBus = () => 0xab;
    mapper.cpuWrite(0x6000, 0x12);
    assert.equal(mapper.cpuRead(0x6000), 0xab);
    assert.equal(mapper.cpuRead(0x8000), 0x00);
    assert.equal(mapper.cpuRead(0xffff), 0x00);

    // Save-state roundtrip.
    mapper.cpuWrite(0xb001, 0x03); // latch 1, disabled
    assertSaveStateRoundtrip(mapper, () => {
      const fixture = mapper185Fixture(4);
      fixture.mapper.ppu = mapper.ppu;
      return fixture.mapper;
    }, (fresh) => {
      fresh.ppu = mapper.ppu;
      assert.equal(fresh.latch, 1);
      assert.equal(fresh.chrEnabled, false);
      assert.equal(fresh.ppuRead(0x0000), 0xee);
    });
  }

  // Submappers 5, 6 and 7: expected latch value 1, 2 and 3.
  for (const submapper of [5, 6, 7]) {
    const { mapper } = mapper185Fixture(submapper);
    const expected = submapper - 4;
    assert.equal(mapper.chrEnabled, false, `submapper ${submapper} disabled at reset`);
    assert.equal(mapper.ppuRead(0x0000), 0xee);
    // Table byte at $B000+expected: FC+? Actually write to B000..B003 with
    // a value that ANDs to the expected bits.
    mapper.cpuWrite(0xb000 + expected, 0xff);
    assert.equal(mapper.latch & 0x03, expected, `latch CS value ${expected}`);
    assert.equal(mapper.chrEnabled, true);
    assert.equal(mapper.ppuRead(0x0000), 0x5a);
  }

  // Submapper 0 (plain iNES): first two CHR reads return $FF, then enabled.
  {
    const { mapper } = mapper185Fixture(0, { nes2: false });
    assert.equal(mapper.ppuRead(0x0000), 0xff);
    assert.equal(mapper.chrReadCount, 1);
    assert.equal(mapper.ppuRead(0x0001), 0xff);
    assert.equal(mapper.chrReadCount, 2);
    assert.equal(mapper.chrEnabled, true);
    assert.equal(mapper.ppuRead(0x0000), 0x5a);
    const state = JSON.parse(JSON.stringify(mapper.saveState()));
    const fresh = mapper185Fixture(0, { nes2: false }).mapper;
    fresh.loadState(state);
    assert.equal(fresh.chrReadCount, 2);
    assert.equal(fresh.ppuRead(0x0000), 0x5a);
  }

  // Validation.
  assert.throws(
    () => new Mapper185({
      mapperId: 185,
      format: 'NES 2.0',
      submapper: 4,
      prgRom: new Uint8Array(32768),
      chrRom: new Uint8Array(0),
      hasChrRam: true,
      mirroring: 'vertical',
    }),
    /8 KiB CHR ROM/,
  );
  assert.throws(
    () => new Mapper185({
      mapperId: 185,
      format: 'NES 2.0',
      submapper: 4,
      prgRom: new Uint8Array(16384),
      chrRom: new Uint8Array(8192),
      hasChrRam: false,
      mirroring: 'vertical',
    }),
    /32 KiB PRG ROM/,
  );

  // Test ROM (NES 2.0 mapper 185 submapper 4).
  const rom = loadRom(buildMapper185Rom);
  const parsed = parseInes(rom.bytes);
  assert.equal(parsed.mapper, 185);
  assert.equal(parsed.submapper, 4);
  const frames = runUntilMarker(rom.sys, 5);
  assert.ok(frames < 8, `marker reached in ${frames} frames`);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 6)), [0x5e, 1, 1, 1, 1, 0xd0]);
  assert.equal(rom.sys.mapper.irqLine, false);
});

/* ------------------------------------------------------------------ */
/* Mapper 206 – Namco 118 / DxROM                                      */
/* ------------------------------------------------------------------ */

function mapper206Fixture(options = {}) {
  const prg = new Uint8Array(128 * 1024).fill(0xff);
  for (let bank = 0; bank < 16; bank++) {
    prg[bank * 0x2000 + 0x100] = 0x50 + bank;
    prg[bank * 0x2000 + 0x101] = bank;
  }
  const chr = new Uint8Array(64 * 1024);
  for (let bank = 0; bank < 64; bank++) chr.fill(0x80 + bank, bank * 1024, (bank + 1) * 1024);
  const cartridge = cartridgeFor({
    mapper: 206,
    prg,
    chr,
    mirroring: options.mirroring ?? 'horizontal',
    battery: options.battery ?? false,
    nes2: options.nes2 ?? false,
    submapper: options.submapper ?? 0,
  });
  return { mapper: new Mapper206(cartridge), cartridge, prg, chr };
}

test('Round 28 Mapper 206: Namco 118 PRG/CHR banking, PRG RAM, submapper 1 and save state', () => {
  const { mapper, cartridge } = mapper206Fixture();
  assert.equal(mapper.id, 206);
  assert.match(mapper.name, /Namco 118/);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x8100), 0x50);
  assert.equal(mapper.cpuRead(0xa100), 0x50);
  assert.equal(mapper.cpuRead(0xc100), 0x5e, 'last 16 KiB fixed (8 KiB bank 14)');

  // Bank select 6 -> data 3 selects 8 KiB PRG bank 3 at $8000.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 3);
  assert.equal(mapper.bankSelect, 6);
  assert.equal(mapper.cpuRead(0x8100), 0x53);
  // Bank select 7 -> data 5 at $A000.
  mapper.cpuWrite(0x8000, 7);
  mapper.cpuWrite(0x8001, 5);
  assert.equal(mapper.cpuRead(0xa100), 0x55);

  // 1 KiB CHR register 2 at $1000-$13FF.
  mapper.cpuWrite(0x8000, 2);
  mapper.cpuWrite(0x8001, 7);
  assert.equal(mapper.ppuRead(0x1000), 0x87);
  assert.equal(mapper.ppuRead(0x13ff), 0x87);
  // 1 KiB registers 3..5 select $1400/$1800/$1C00 independently.
  mapper.cpuWrite(0x8000, 3);
  mapper.cpuWrite(0x8001, 9);
  assert.equal(mapper.ppuRead(0x1400), 0x89);
  assert.equal(mapper.ppuRead(0x1800), 0x80, 'next 1 KiB window still on bank 0');

  // 2 KiB CHR register 0: data $06 -> (6 >> 1) = 3 -> 1 KiB banks 6/7.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x06);
  assert.equal(mapper.ppuRead(0x0000), 0x86);
  assert.equal(mapper.ppuRead(0x03ff), 0x86);
  assert.equal(mapper.ppuRead(0x0400), 0x87);
  assert.equal(mapper.ppuRead(0x07ff), 0x87);
  // 2 KiB CHR register 1 covers $0800-$0FFF with its own 2 KiB bank.
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8001, 0x08); // 2 KiB bank 4 -> 1 KiB banks 8/9
  assert.equal(mapper.ppuRead(0x0800), 0x88);
  assert.equal(mapper.ppuRead(0x0bff), 0x88);
  assert.equal(mapper.ppuRead(0x0c00), 0x89);
  assert.equal(mapper.ppuRead(0x0fff), 0x89);

  // Standard boards have no PRG RAM.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 0x12);
  assert.equal(mapper.cpuRead(0x6000), 0xab);

  // Fixed mirroring: $A000-$FFFF writes are ignored.
  mapper.cpuWrite(0xa000, 0x01);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.bankSelect, 1, 'bank select register kept its previous value');

  // Magnitude Puzzle Popils prototype: battery-backed PRG RAM works.
  const ram = mapper206Fixture({ battery: true });
  assert.equal(ram.mapper.prgRamEnabled, true);
  ram.mapper.cpuWrite(0x6000, 0x42);
  ram.mapper.cpuWrite(0x7fff, 0x24);
  assert.equal(ram.mapper.cpuRead(0x6000), 0x42);
  assert.equal(ram.mapper.cpuRead(0x7fff), 0x24);

  // NES 2.0 submapper 1: unbanked 32 KiB PRG, PRG registers ignored.
  const unbankedPrg = new Uint8Array(32768);
  for (let bank = 0; bank < 4; bank++) unbankedPrg[bank * 0x2000 + 0x100] = 0x20 + bank;
  const unbankedCart = cartridgeFor({
    mapper: 206,
    prg: unbankedPrg,
    chr: new Uint8Array(8192),
    nes2: true,
    submapper: 1,
    mirroring: 'vertical',
  });
  const unbanked = new Mapper206(unbankedCart);
  assert.equal(unbanked.unbankedPrg, true);
  assert.equal(unbanked.cpuRead(0x8100), 0x20);
  assert.equal(unbanked.cpuRead(0xa100), 0x21);
  assert.equal(unbanked.cpuRead(0xc100), 0x22);
  assert.equal(unbanked.cpuRead(0xe100), 0x23);
  unbanked.cpuWrite(0x8000, 6);
  unbanked.cpuWrite(0x8001, 3);
  assert.equal(unbanked.cpuRead(0x8100), 0x20, 'PRG banking ignored in submapper 1');

  // CHR RAM cartridge.
  const chrRamCart = cartridgeFor({
    mapper: 206,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(0),
  });
  const chrRam = new Mapper206(chrRamCart);
  chrRam.ppuWrite(0x0123, 0x5a);
  assert.equal(chrRam.ppuRead(0x0123), 0x5a);
  chrRam.cpuWrite(0x8000, 2);
  chrRam.cpuWrite(0x8001, 7);
  assert.equal(chrRam.ppuRead(0x0123), 0x5a, 'CHR RAM is unbanked');

  // Save-state roundtrip.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 3);
  mapper.cpuWrite(0x8000, 7);
  mapper.cpuWrite(0x8001, 5);
  assertSaveStateRoundtrip(mapper, () => new Mapper206(cartridge), (fresh) => {
    assert.equal(fresh.bankSelect, 7);
    assert.equal(fresh.cpuRead(0x8100), 0x53);
    assert.equal(fresh.cpuRead(0xa100), 0x55);
    assert.equal(fresh.ppuRead(0x0000), 0x86);
    assert.equal(fresh.mirroring, 'horizontal');
  });

  // Validation.
  assert.throws(
    () => new Mapper206({
      mapperId: 206,
      format: 'iNES',
      prgRom: new Uint8Array(128 * 1024 + 8192),
      chrRom: new Uint8Array(8192),
      hasChrRam: false,
      header: {},
      battery: false,
      mirroring: 'vertical',
    }),
    /up to 128 KiB/,
  );
  assert.throws(
    () => new Mapper206({
      mapperId: 206,
      format: 'iNES',
      prgRom: new Uint8Array(32768),
      chrRom: new Uint8Array(1024 + 1),
      hasChrRam: false,
      header: {},
      battery: false,
      mirroring: 'vertical',
    }),
    /1 KiB banks up to 64 KiB/,
  );

  // Test ROM.
  const rom = loadRom(buildMapper206Rom);
  const parsed = parseInes(rom.bytes);
  assert.equal(parsed.mapper, 206);
  const frames = runUntilMarker(rom.sys, 8);
  assert.ok(frames < 8, `marker reached in ${frames} frames`);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 9)), [
    0x5e, 1, 1, 1, 1, 1, 1, 1, 0xd0,
  ]);
  assert.equal(rom.sys.mapper.irqLine, false);
});

test('Round 28 small-mapper ROM builder list covers all five mappers', () => {
  assert.deepEqual(
    ROUND28_SMALL_ROMS.map(([name]) => name),
    [
      'polycore-mapper15.nes',
      'polycore-mapper42.nes',
      'polycore-mapper180.nes',
      'polycore-mapper185.nes',
      'polycore-mapper206.nes',
    ],
  );
  assert.equal(bytesEqual(buildMapper15Rom(), buildMapper15Rom()), true);
});
