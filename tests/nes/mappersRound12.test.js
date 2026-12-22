import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper10, Mapper11, Mapper66 } from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

/** PRG with a distinct marker byte at the start of each 32 KiB bank. */
function patternPrg(size, unit = 0x8000) {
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

// --- Mapper 10 (MMC4) ------------------------------------------------------

test('MMC4 (mapper 10): latch updates after the trigger fetch, so the trigger read returns the old bank and the next read the new bank', () => {
  const prg = patternPrg(0x10000, 0x4000); // four 16 KiB banks
  const chr = markerChr(32); // eight 4 KiB banks ($30..$37 markers)
  const cartridge = cartridgeFor({ mapper: 10, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper10(cartridge);

  // $B000/$C000 = left $FD/$FE banks, $D000/$E000 = right $FD/$FE banks.
  mapper.cpuWrite(0xb000, 0x01); // bank $31
  mapper.cpuWrite(0xc000, 0x02); // bank $32
  mapper.cpuWrite(0xd000, 0x03); // bank $33
  mapper.cpuWrite(0xe000, 0x04); // bank $34
  assert.equal(mapper.leftLatch, 1, 'reset selects $FE');
  assert.equal(mapper.rightLatch, 1, 'reset selects $FE');
  assert.equal(mapper.ppuRead(0x0000), 0x32);
  assert.equal(mapper.ppuRead(0x1000), 0x34);

  // Left tile $FD: low bitplane at $0FD0 and high bitplane at $0FD8 both come
  // from the old $FE bank; $0FD8 updates the latch only after its byte is read.
  assert.equal(mapper.ppuRead(0x0fd0), 0x32, 'low bitplane uses old $FE bank');
  assert.equal(mapper.leftLatch, 1, '$0FD0 does not trigger');
  assert.equal(mapper.ppuRead(0x0fd8), 0x32, 'trigger read returns old $FE bank byte');
  assert.equal(mapper.leftLatch, 0, 'latch is now $FD');
  assert.equal(mapper.ppuRead(0x0fd0), 0x31, 'next read uses new $FD bank');
  assert.equal(mapper.ppuRead(0x0fdf), 0x31, '$0FDF is inside the trigger range');
  assert.equal(mapper.leftLatch, 0, '$0FDF keeps $FD');

  // Whole $0FE8-$0FEF range switches back to $FE; trigger read still old.
  assert.equal(mapper.ppuRead(0x0fe8), 0x31, 'left $0FE8 trigger returns old $FD bank');
  assert.equal(mapper.leftLatch, 1);
  assert.equal(mapper.ppuRead(0x0000), 0x32, 'next read uses $FE bank');
  assert.equal(mapper.ppuRead(0x0fef), 0x32, 'left $0FEF trigger returns old $FE bank');
  assert.equal(mapper.leftLatch, 1);

  // Right tile $FD: low plane $1FD0, high plane $1FD8 triggers after fetch.
  assert.equal(mapper.ppuRead(0x1fd0), 0x34, 'right low plane uses old $FE bank');
  assert.equal(mapper.rightLatch, 1);
  assert.equal(mapper.ppuRead(0x1fd8), 0x34, 'right trigger read returns old $FE bank');
  assert.equal(mapper.rightLatch, 0);
  assert.equal(mapper.ppuRead(0x1fd0), 0x33, 'next right read uses new $FD bank');
  assert.equal(mapper.ppuRead(0x1fdf), 0x33);
  assert.equal(mapper.rightLatch, 0);
  assert.equal(mapper.ppuRead(0x1fe8), 0x33, 'right $1FE8 trigger returns old $FD bank');
  assert.equal(mapper.rightLatch, 1);
  assert.equal(mapper.ppuRead(0x1000), 0x34);
  assert.equal(mapper.ppuRead(0x1fef), 0x34, 'right $1FEF trigger returns old $FE bank');
  assert.equal(mapper.rightLatch, 1);

  // Addresses just outside the four ranges never trigger.
  mapper.cpuWrite(0xb000, 0x05);
  mapper.cpuWrite(0xc000, 0x06);
  mapper.cpuWrite(0xd000, 0x07);
  mapper.cpuWrite(0xe000, 0x00);
  for (const address of [0x0fd7, 0x0fe0, 0x0fe7, 0x1fd7, 0x1fe0, 0x1fe7]) {
    mapper.ppuRead(address);
  }
  assert.equal(mapper.leftLatch, 1, 'left latch unchanged outside triggers');
  assert.equal(mapper.rightLatch, 1, 'right latch unchanged outside triggers');
  assert.equal(mapper.ppuRead(0x0000), 0x36, 'left reset $FE bank 6');
  assert.equal(mapper.ppuRead(0x1000), 0x30, 'right reset $FE bank 0');

  // PRG banking still works around triggered latch reads.
  mapper.cpuWrite(0xa000, 0x02);
  assert.equal(mapper.cpuRead(0x8000), prg[2 * 0x4000]);
  assert.equal(mapper.cpuRead(0xc000), prg[3 * 0x4000], 'last 16 KiB PRG bank stays fixed');

  // Save state preserves both latch states and bank registers.
  const state = mapper.saveState();
  const fresh = new Mapper10(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.leftLatch, 1);
  assert.equal(fresh.rightLatch, 1);
  assert.deepEqual(Array.from(fresh.leftBanks), [5, 6]);
  assert.deepEqual(Array.from(fresh.rightBanks), [7, 0]);
  assert.equal(fresh.ppuRead(0x0000), 0x36);
  assert.equal(fresh.ppuRead(0x1000), 0x30);
});

test('MMC4 (mapper 10): CHR RAM latch reads use old bank, writes never trigger latches', () => {
  const cartridge = cartridgeFor({
    mapper: 10,
    prg: patternPrg(0x8000, 0x4000),
    chr: new Uint8Array(0),
  });
  assert.equal(cartridge.hasChrRam, true);
  const mapper = new Mapper10(cartridge);
  // Two 4 KiB CHR RAM banks: $FD = bank 0, $FE = bank 1 (reset latch).
  mapper.cpuWrite(0xb000, 0x00);
  mapper.cpuWrite(0xc000, 0x01);
  assert.equal(mapper.leftLatch, 1);
  mapper.ppuWrite(0x0000, 0xaa); // bank 1 offset 0
  mapper.ppuWrite(0x0fd8, 0x5a); // bank 1 offset $1FD8 (no latch trigger on write)
  assert.equal(mapper.leftLatch, 1, 'CHR RAM writes do not trigger latch');
  assert.equal(cartridge.chrRam[0x1fd8], 0x5a, 'bank 1 (4 KiB offset) at $0FD8');

  const trigger = mapper.ppuRead(0x0fd8); // old bank 1, then latch -> $FD bank 0
  assert.equal(trigger, 0x5a, 'trigger read comes from old $FE bank (bank 1)');
  assert.equal(mapper.leftLatch, 0);
  mapper.ppuWrite(0x0000, 0xbb); // bank 0 offset 0
  mapper.ppuWrite(0x0fe8, 0x6b); // bank 0 offset $0FE8 (no trigger)
  assert.equal(mapper.ppuRead(0x0000), 0xbb, 'new $FD bank 0 selected');
  assert.equal(mapper.ppuRead(0x0fe8), 0x6b, 'trigger read returns old bank 0 byte');
  assert.equal(mapper.leftLatch, 1, 'latch switched back to $FE');
  assert.equal(mapper.ppuRead(0x0000), 0xaa, 'old $FE bank 1 RAM byte still there');
  mapper.ppuRead(0x0fd8); // switch to $FD bank 0 again
  assert.equal(mapper.leftLatch, 0);
  assert.equal(mapper.ppuRead(0x0000), 0xbb);

  // Writes outside the trigger range and at $1FD8 likewise do not touch latches.
  mapper.ppuWrite(0x1fd8, 0x77);
  assert.equal(mapper.rightLatch, 1, 'right latch unchanged by write');
  mapper.ppuWrite(0x1fe8, 0x88);
  assert.equal(mapper.rightLatch, 1);
});

// --- Mapper 11 (Color Dreams) ---------------------------------------------

test('Color Dreams (mapper 11): NES 2.0 submappers select AND conflicts vs prototype no-conflict boards', () => {
  const prg = new Uint8Array(0x20000);
  prg.fill(0xff);
  // Distinct ROM bytes at $9000/$8000 in each bank so the bus-conflict result
  // depends on the bank currently mapped when the write happens.
  prg[0x1000] = 0x21; // bank 0 CPU $9000
  prg[0x8000 + 0x1000] = 0x12; // bank 1 CPU $9000
  prg[0x0000] = 0x00; // bank 0 CPU $8000
  prg[0x8000] = 0x00; // bank 1 CPU $8000
  const chr = markerChr8(128); // sixteen 8 KiB banks

  // iNES 1.0 keeps the commercial AND-conflict board behavior.
  const ines = new Mapper11(cartridgeFor({ mapper: 11, prg, chr }));
  assert.equal(ines.busConflicts, true);
  ines.cpuWrite(0x9000, 0x3f); // current bank 0 byte $21 -> $21
  assert.equal(ines.prgBank, 1);
  assert.equal(ines.chrBank, 2);
  ines.cpuWrite(0x9000, 0x33); // now bank 1 mapped, byte $12 -> $12
  assert.equal(ines.prgBank, 2, 'conflict reads the currently mapped bank byte');
  assert.equal(ines.chrBank, 1);

  // NES 2.0 submapper 2 explicitly requests AND conflicts.
  const sub2 = new Mapper11(cartridgeFor({ mapper: 11, submapper: 2, nes2: true, prg, chr }));
  assert.equal(sub2.busConflicts, true);
  sub2.cpuWrite(0x9000, 0x3f);
  assert.equal(sub2.prgBank, 1);
  assert.equal(sub2.chrBank, 2);
  sub2.cpuWrite(0x9000, 0x33);
  assert.equal(sub2.prgBank, 2);

  // Submapper 1 (no-conflict prototype boards, e.g. Free Fall) applies the
  // written byte even when the ROM byte at the write address is $00.
  const sub1 = new Mapper11(cartridgeFor({ mapper: 11, submapper: 1, nes2: true, prg, chr }));
  assert.equal(sub1.busConflicts, false);
  sub1.cpuWrite(0x8000, 0xff); // ROM byte is $00, but no conflict
  assert.equal(sub1.prgBank, 3);
  assert.equal(sub1.chrBank, 15);
  assert.equal(sub1.cpuRead(0x8000), prg[3 * 0x8000]);

  // NES 2.0 submapper 0 (and unknown values) use the NESdev safety default:
  // no bus conflicts.
  for (const submapper of [0, 3]) {
    const safety = new Mapper11(cartridgeFor({ mapper: 11, submapper, nes2: true, prg, chr }));
    assert.equal(safety.busConflicts, false, `submapper ${submapper} has no conflicts`);
    safety.cpuWrite(0x9000, 0xf3); // ROM byte $21 at bank 0, but no conflict
    assert.equal(safety.prgBank, 3);
    assert.equal(safety.chrBank, 15);
  }

  // Reset state and save-state round-trip remain unchanged.
  const mapper = new Mapper11(cartridgeFor({ mapper: 11, submapper: 2, nes2: true, prg, chr }));
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  mapper.cpuWrite(0x8000, 0x10); // bank 0 ROM byte $00 -> conflict result $00
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 0);
  mapper.cpuWrite(0x9000, 0x3f); // bank 0 byte $21 -> PRG 1, CHR 2
  const state = mapper.saveState();
  const fresh = new Mapper11(cartridgeFor({ mapper: 11, submapper: 2, nes2: true, prg, chr }));
  fresh.loadState(state);
  assert.equal(fresh.busConflicts, true, 'submapper conflict mode is derived from the header');
  assert.equal(fresh.prgBank, 1);
  assert.equal(fresh.chrBank, 2);
  assert.equal(fresh.cpuRead(0x8000), prg[0x8000]);
});

// --- Mapper 66 (GxROM) -----------------------------------------------------

test('GxROM (mapper 66): AND bus conflicts always apply, read the currently mapped bank byte and support conflict-safe table writes', () => {
  const prg = new Uint8Array(0x20000);
  prg.fill(0xff);
  // Conflict table bytes per mapped bank at CPU $8100 and $8200.
  const table8100 = [0x23, 0x12, 0x00, 0x31];
  const table8200 = [0x33, 0x23, 0x13, 0x01];
  for (let bank = 0; bank < 4; bank++) {
    prg[bank * 0x8000 + 0x0100] = table8100[bank];
    prg[bank * 0x8000 + 0x0200] = table8200[bank];
  }
  const chr = markerChr8(32); // four 8 KiB banks

  for (const header of [
    { mapper: 66 }, // iNES 1.0
    { mapper: 66, submapper: 0, nes2: true },
    { mapper: 66, submapper: 1, nes2: true },
    { mapper: 66, submapper: 2, nes2: true },
  ]) {
    const mapper = new Mapper66(cartridgeFor({ ...header, prg, chr, mirroring: 'horizontal' }));
    assert.equal(mapper.busConflicts, true, 'GNROM/MHROM always conflict');
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrBank, 0);
    assert.deepEqual([mapper.cpuRead(0x8100), mapper.cpuRead(0x8200)], [0x23, 0x33]);

    // $33 written at $8100 conflicts with bank 0 ROM byte $23 -> $23: PRG 2, CHR 3.
    mapper.cpuWrite(0x8100, 0x33);
    assert.equal(mapper.prgBank, 2);
    assert.equal(mapper.chrBank, 3);
    assert.equal(mapper.cpuRead(0x8000), prg[2 * 0x8000]);
    assert.equal(mapper.ppuRead(0x0000), 0x33);

    // Bank 2 is now mapped, so its ROM byte $00 at $8100 forces result $00.
    mapper.cpuWrite(0x8100, 0xff);
    assert.equal(mapper.prgBank, 0, 'conflict uses the currently mapped bank ROM byte');
    assert.equal(mapper.chrBank, 0);

    // Conflict-safe write to a table address whose byte equals the value.
    mapper.cpuWrite(0x8200, 0x33);
    assert.equal(mapper.prgBank, 3);
    assert.equal(mapper.chrBank, 3);
    assert.equal(mapper.cpuRead(0x8200), table8200[3], 'mapped bank 3 ROM byte at $8200');

    // Bits 6-7 and 2-3 stay ignored after the conflict AND.
    mapper.cpuWrite(0x8100, 0xc0 | 0x0c | 0x00);
    assert.equal(mapper.prgBank, 0);
    assert.equal(mapper.chrBank, 0);

    // Save state round-trip still works for both iNES and NES 2.0 headers.
    mapper.cpuWrite(0x8200, 0x33); // bank 3
    const state = mapper.saveState();
    const fresh = new Mapper66(cartridgeFor({ ...header, prg, chr, mirroring: 'horizontal' }));
    fresh.loadState(state);
    assert.equal(fresh.prgBank, 3);
    assert.equal(fresh.chrBank, 3);
    assert.equal(fresh.cpuRead(0x8000), prg[3 * 0x8000]);
    assert.equal(fresh.ppuRead(0x0000), 0x33);
  }
});
