import test from 'node:test';
import assert from 'node:assert/strict';
import { SegaMapper } from '../../systems/sms/Mapper.js';

function makeRom(size) {
  const rom = new Uint8Array(size);
  for (let i = 0; i < size; i++) rom[i] = ((i >> 14) & 0xff) ^ (i & 0xff);
  return rom;
}

test('Sega mapper: reset state and default bank mapping', () => {
  const rom = makeRom(0x20000); // 128 KiB, 8 banks
  const m = new SegaMapper(rom);
  assert.equal(m.fffc, 0x00);
  assert.equal(m.fffd, 0x00);
  assert.equal(m.fffe, 0x01);
  assert.equal(m.ffff, 0x02);
  // Fixed first KiB (bank 0 offset 0)
  assert.equal(m.read(0x0000), rom[0x0000]);
  assert.equal(m.read(0x03ff), rom[0x03ff]);
  // Slot 0 upper 15 KiB: bank 0
  assert.equal(m.read(0x0400), rom[0x0400]);
  assert.equal(m.read(0x3fff), rom[0x3fff]);
  // Slot 1: bank 1
  assert.equal(m.read(0x4000), rom[0x4000]);
  assert.equal(m.read(0x7fff), rom[0x7fff]);
  // Slot 2: bank 2
  assert.equal(m.read(0x8000), rom[0x8000]);
  assert.equal(m.read(0xbfff), rom[0xbfff]);
});

test('Sega mapper: bank registers $FFFD-$FFFF switch 16 KiB slots', () => {
  const rom = makeRom(0x40000); // 256 KiB, 16 banks
  const m = new SegaMapper(rom);
  // Switch slot 2 to bank 5
  m.write(0xffff, 5);
  assert.equal(m.read(0x8000), rom[5 * 0x4000 + 0x0000]);
  assert.equal(m.read(0xbfff), rom[5 * 0x4000 + 0x3fff]);
  // Switch slot 1 to bank 3
  m.write(0xfffe, 3);
  assert.equal(m.read(0x4000), rom[3 * 0x4000]);
  assert.equal(m.read(0x7fff), rom[3 * 0x4000 + 0x3fff]);
  // Switch slot 0 to bank 4: first KiB stays bank 0, rest from bank 4
  m.write(0xfffd, 4);
  assert.equal(m.read(0x0000), rom[0x0000]);
  assert.equal(m.read(0x03ff), rom[0x03ff]);
  assert.equal(m.read(0x0400), rom[4 * 0x4000 + 0x0400]);
  assert.equal(m.read(0x3fff), rom[4 * 0x4000 + 0x3fff]);
  // Registers are visible through the RAM mirror
  assert.equal(m.read(0xffff), 5);
  assert.equal(m.read(0xdffe), 3);
  assert.equal(m.read(0xdffd), 4);
  // ROM area writes are ignored
  const before = m.read(0x4000);
  m.write(0x4000, 0x12);
  assert.equal(m.read(0x4000), before);
});

test('Sega mapper: bank shift bits multiply bank numbers', () => {
  const rom = makeRom(0x40000);
  const m = new SegaMapper(rom);
  m.write(0xffff, 2);
  m.write(0xfffc, 0x01); // shift = 1
  assert.equal(m.read(0x8000), rom[4 * 0x4000]);
  m.write(0xfffc, 0x02); // shift = 2
  m.write(0xfffe, 3);
  assert.equal(m.read(0x4000), rom[12 * 0x4000]);
  // High bits of bank registers are masked (6-bit bank numbers)
  m.write(0xfffd, 0xff);
  assert.equal(m.fffd, 0x3f);
});

test('Sega mapper: system RAM is mirrored at $C000-$FFFF', () => {
  const rom = makeRom(0x8000);
  const m = new SegaMapper(rom);
  m.write(0xc000, 0x11);
  m.write(0xdfff, 0x22);
  assert.equal(m.read(0xe000), 0x11);
  assert.equal(m.read(0xffff), m.read(0xdfff));
  m.write(0xe123, 0x33);
  assert.equal(m.read(0xc123), 0x33);
  assert.equal(m.ram.length, 0x2000);
});

test('Sega mapper: cartridge RAM in slot 2 ($8000-$BFFF) via $FFFC', () => {
  const rom = makeRom(0x10000);
  const m = new SegaMapper(rom);
  // Disabled by default: reads ROM
  assert.equal(m.read(0x8000), rom[0x8000]);
  // Enable cart RAM (bit 3), bank 0 (bit 2 = 0)
  m.write(0xfffc, 0x08);
  m.write(0x8000, 0x42);
  assert.equal(m.read(0x8000), 0x42);
  assert.equal(m.read(0x9fff), 0);
  assert.equal(m.cartRam[0], 0x42);
  // Select cart RAM bank 1 (bit 2)
  m.write(0xfffc, 0x0c);
  assert.equal(m.read(0x8000), 0x00);
  m.write(0x8000, 0x99);
  assert.equal(m.read(0x8000), 0x99);
  // Back to bank 0: data retained
  m.write(0xfffc, 0x08);
  assert.equal(m.read(0x8000), 0x42);
  // Disable again: ROM
  m.write(0xfffc, 0x00);
  assert.equal(m.read(0x8000), rom[0x8000]);
  // System RAM is not affected by cart RAM
  m.write(0xc000, 0x77);
  m.write(0xfffc, 0x08);
  assert.equal(m.read(0xc000), 0x77);
});

test('Sega mapper: small ROMs wrap bank offsets and save/load state round-trips', () => {
  const rom = makeRom(0x8000); // 32 KiB
  const m = new SegaMapper(rom);
  m.write(0xffff, 3); // bank 3 -> wraps modulo 32 KiB
  assert.equal(m.read(0x8000), rom[(3 * 0x4000 + 0x8000) % rom.length]);
  m.write(0x8000, 0xde); // no cart RAM enabled by default -> ROM
  assert.equal(m.read(0x8000), rom[(3 * 0x4000 + 0x8000) % rom.length]);

  m.write(0xfffc, 0x0d);
  m.write(0x8100, 0xab);
  m.write(0xc200, 0xcd);
  const snap = JSON.parse(JSON.stringify(m.saveState()));
  m.reset();
  assert.equal(m.fffc, 0);
  assert.equal(m.read(0xc200), 0);
  m.loadState(snap);
  assert.equal(m.fffc, 0x0d);
  assert.equal(m.fffd, 0);
  assert.equal(m.fffe, 1);
  assert.equal(m.ffff, 3);
  assert.equal(m.cartRam[0x2100], 0xab); // $FFFC bit2 selected RAM bank 1
  assert.equal(m.ram[0x0200], 0xcd);
});
