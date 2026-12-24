import test from 'node:test';
import assert from 'node:assert/strict';
import { SegaMapper, CodemastersMapper } from '../../systems/sms/Mapper.js';
import { Sms, parseSmsRom, detectCodemasters } from '../../systems/sms/index.js';

function bankedRom() {
  const rom = new Uint8Array(0x10000); // 4 x 16 KiB banks
  for (let bank = 0; bank < 4; bank++) {
    for (let off = 0; off < 0x4000; off++) {
      rom[bank * 0x4000 + off] = ((bank << 4) | (off & 0x0f)) & 0xff;
    }
  }
  return rom;
}

function testRom() {
  const rom = new Uint8Array(0x8000);
  rom.fill(0xff);
  for (let i = 0; i < 0x8000; i++) if ((i & 3) === 0) rom[i] = 0x00; // NOPs
  rom[0] = 0x18; rom[1] = 0xfe; // JR $
  rom[0x0100] = 0x11;
  rom[0x4000] = 0x22;
  return rom;
}

test('Mapper: Codemasters bank registers in every slot, reset 0/1/0, no 1KB lock', () => {
  const m = new CodemastersMapper(bankedRom());
  assert.equal(m.kind, 'codemasters');
  assert.deepEqual(m.banks, [0, 1, 0]);
  assert.equal(m.read(0x0000), 0x00); // slot 0 bank 0
  assert.equal(m.read(0x0001), 0x01);
  assert.equal(m.read(0x4000), 0x10); // slot 1 bank 1
  assert.equal(m.read(0x4001), 0x11);
  assert.equal(m.read(0x8000), 0x00); // slot 2 bank 0
  assert.equal(m.read(0x8001), 0x01);

  // Any address in a slot writes that slot's bank register.
  m.write(0x1234, 2);
  assert.equal(m.banks[0], 2);
  assert.equal(m.read(0x0000), 0x20);
  m.write(0x3fff, 3);
  assert.equal(m.read(0x0000), 0x30);
  // No first-1KB protection: writing $0100 changes slot 0 bank.
  m.write(0x0100, 1);
  assert.equal(m.banks[0], 1);
  assert.equal(m.read(0x0100), 0x10);

  m.write(0x4000, 2);
  assert.equal(m.read(0x4000), 0x20);
  m.write(0x7fff, 3);
  assert.equal(m.read(0x4001), 0x31);
  m.write(0x8000, 1);
  assert.equal(m.read(0x8000), 0x10);
  m.write(0xbfff, 2);
  assert.equal(m.read(0x8001), 0x21);

  // System RAM at $C000-$DFFF with mirror, as on Sega mapper.
  m.write(0xc000, 0x5a);
  assert.equal(m.read(0xc000), 0x5a);
  assert.equal(m.read(0xe000), 0x5a);
  m.write(0xffff, 0x77);
  assert.equal(m.read(0xdfff), 0x77);
});

test('Mapper: Codemasters Ernie Els 8 KiB cart RAM at $A000-$BFFF via slot 1 bit 7', () => {
  const m = new CodemastersMapper(bankedRom());
  m.write(0x4000, 0x80 | 2); // slot 1 bank 2, bit 7 enables cart RAM
  assert.equal(m.banks[1], 0x82);
  assert.equal(m.read(0x4000), 0x20); // ROM bank still bank 2
  m.write(0xa000, 0x55);
  m.write(0xbfff, 0xaa);
  assert.equal(m.read(0xa000), 0x55);
  assert.equal(m.read(0xbfff), 0xaa);
  // $8000-$9FFF is still the slot 2 ROM window.
  assert.equal(m.read(0x8000), 0x00);
  m.write(0x8000, 1); // slot 2 bank 1
  assert.equal(m.read(0x9000), 0x10);
  assert.equal(m.read(0xa000), 0x55); // RAM window survives slot 2 writes

  // Clearing bit 7 removes the RAM window; contents stay for re-enable.
  m.write(0x4000, 0x02);
  assert.equal(m.read(0xa000), 0x10); // slot 2 bank 1 ROM at offset $2000
  m.write(0x4000, 0x82);
  assert.equal(m.read(0xa000), 0x55);
  assert.equal(m.read(0xbfff), 0xaa);

  const snap = JSON.parse(JSON.stringify(m.saveState()));
  const m2 = new CodemastersMapper(bankedRom());
  m2.loadState(snap);
  assert.deepEqual(m2.banks, m.banks);
  assert.equal(m2.read(0xa000), 0x55);
  assert.equal(m2.read(0xbfff), 0xaa);
});

test('Mapper: Sega flash ROM write enable ($FFFC bit 7)', () => {
  const base = new Uint8Array(0x8000);
  for (let i = 0; i < base.length; i++) base[i] = (i * 7 + 3) & 0xff;
  const original = base.slice();
  const m = new SegaMapper(base, { flash: true });
  m.write(0xfffe, 1); // slot 1 bank 1
  assert.equal(m.read(0x4000), original[0x4000]);

  // ROM write disabled: write is ignored and the source ROM is untouched.
  m.write(0xfffc, 0x00);
  m.write(0x4000, 0xaa);
  assert.equal(m.read(0x4000), original[0x4000]);

  // ROM write enabled: write lands in the mapped ROM copy.
  m.write(0xfffc, 0x80);
  m.write(0x4000, 0xaa);
  m.write(0x4001, 0xbb);
  assert.equal(m.read(0x4000), 0xaa);
  assert.equal(m.read(0x4001), 0xbb);
  assert.equal(m.rom[0x4000], 0xaa);
  assert.equal(base[0x4000], original[0x4000]); // source not mutated
  // Fixed first 1KB is also writable when flash writes are enabled.
  m.write(0x0000, 0x12);
  assert.equal(m.read(0x0000), 0x12);

  // Disabling write enable again ignores further writes but keeps data.
  m.write(0xfffc, 0x00);
  m.write(0x4001, 0xcc);
  assert.equal(m.read(0x4001), 0xbb);

  // Bank switch + write enable maps writes through the bank register.
  m.write(0xfffe, 0);
  assert.equal(m.read(0x4001), original[0x0001]);
  m.write(0xfffc, 0x80);
  m.write(0x4001, 0xdd);
  assert.equal(m.rom[0x0001], 0xdd);
  assert.equal(m.rom[0x4001], 0xbb);

  // Non-flash mapper never writes ROM.
  const plain = new SegaMapper(base);
  plain.write(0xfffc, 0x80);
  plain.write(0x4000, 0x99);
  assert.equal(plain.read(0x4000), original[0x4000]);
  assert.equal(base[0x4000], original[0x4000]);

  // Flash ROM contents survive save/load state.
  const snap = JSON.parse(JSON.stringify(m.saveState()));
  const m2 = new SegaMapper(base, { flash: true });
  m2.loadState(snap);
  assert.equal(m2.read(0x0001), 0xdd);
  assert.equal(m2.rom[0x4001], 0xbb);
});

test('SMS: Memory Control $3E disables cartridge, work RAM and I/O ranges', () => {
  const sys = new Sms(testRom());
  sys.write8(0xc000, 0x5a);
  assert.equal(sys.read8(0x0100), 0x11);
  assert.equal(sys.read8(0x4000), 0x22);

  // Cartridge disabled (bit 6): ROM and cart RAM windows return $FF.
  sys.write8(0xfffc, 0x08); // enable cart RAM at $8000-$BFFF
  sys.write8(0x8000, 0x33);
  assert.equal(sys.read8(0x8000), 0x33);
  sys.ioWrite(0x3e, 0xab | 0x40);
  assert.equal(sys.read8(0x0100), 0xff);
  assert.equal(sys.read8(0x4000), 0xff);
  assert.equal(sys.read8(0x8000), 0xff);
  sys.write8(0x4000, 0x99);
  assert.equal(sys.read8(0xc000), 0x5a); // work RAM still enabled
  sys.ioWrite(0x3e, 0xab);
  assert.equal(sys.read8(0x0100), 0x11);
  assert.equal(sys.read8(0x8000), 0x33); // write was ignored while disabled

  // Work RAM disabled (bit 4): reads return $FF, writes are ignored.
  sys.ioWrite(0x3e, 0xab | 0x10);
  assert.equal(sys.read8(0xc000), 0xff);
  sys.write8(0xc000, 0x77);
  sys.ioWrite(0x3e, 0xab);
  assert.equal(sys.read8(0xc000), 0x5a);

  // I/O disabled (bit 2): controller ports read $FF, $3F writes ignored.
  sys.setButtons(0, 0x01); // UP -> $DC bit0 low
  assert.equal(sys.ioRead(0xdc) & 0x01, 0);
  sys.ioWrite(0x3e, 0xab | 0x04);
  assert.equal(sys.ioRead(0xdc), 0xff);
  assert.equal(sys.ioRead(0xdd), 0xff);
  sys.ioWrite(0x3f, 0x00);
  assert.equal(sys.ioRead(0x3f), 0x0f); // reset value, write ignored while I/O disabled
  sys.ioWrite(0x3e, 0xab);
  assert.equal(sys.ioRead(0x3f), 0x0f);
  assert.equal(sys.ioRead(0xdc) & 0x01, 0);
});

test('SMS: $FFFC bit 4 maps cartridge RAM over $C000-$FFFF', () => {
  const sys = new Sms(testRom());
  sys.write8(0xfffc, 0x10);
  sys.write8(0xc000, 0x44);
  assert.equal(sys.read8(0xc000), 0x44);
  // Overlay wins over work RAM even when work RAM is disabled via $3E.
  sys.ioWrite(0x3e, 0xab | 0x10);
  assert.equal(sys.read8(0xc000), 0x44);
  sys.write8(0xc001, 0x88);
  assert.equal(sys.read8(0xc001), 0x88);
  // Cart RAM mapped at $8000 is a separate bank/window unless selected;
  // slot 2 bank 2 wraps around the 32 KiB ROM to offset 0 ($18 = JR opcode).
  assert.equal(sys.read8(0x8000), 0x18);
  // Clear overlay and re-enable work RAM: internal RAM is back, overlay data gone.
  sys.write8(0xfffc, 0x00);
  sys.ioWrite(0x3e, 0xab);
  sys.write8(0xc000, 0x12);
  assert.equal(sys.read8(0xc000), 0x12);
  sys.write8(0xfffc, 0x10);
  assert.equal(sys.read8(0xc000), 0x44);
});

test('Mapper: Codemasters auto-detection from header and mapper override', () => {
  const rom = new Uint8Array(0x8000);
  rom.fill(0xff);
  rom[0x7fe0] = 8; // 8 x 16 KiB banks
  const sum = 0x1234;
  rom[0x7fe6] = sum & 0xff;
  rom[0x7fe7] = sum >> 8;
  const comp = (0x10000 - sum) & 0xffff;
  rom[0x7fe8] = comp & 0xff;
  rom[0x7fe9] = comp >> 8;
  for (let i = 0x7fea; i < 0x7ff0; i++) rom[i] = 0;
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = 'TMR SEGA'.charCodeAt(i);
  rom[0x7fff] = 0x4c;
  assert.equal(detectCodemasters(rom), true);
  const cart = parseSmsRom(rom);
  assert.equal(cart.mapper, 'codemasters');
  assert.equal(cart.codemasters, true);
  assert.equal(cart.header.mapper, 'codemasters');
  const forced = parseSmsRom(rom, { mapper: 'sega' });
  assert.equal(forced.mapper, 'sega');
  assert.equal(forced.codemasters, true); // header flag stays truthful

  const sys = new Sms(rom, { mapper: 'codemasters' });
  assert.equal(sys.mapperKind, 'codemasters');
  assert.ok(sys.mapper instanceof CodemastersMapper);
  const sega = new Sms(rom);
  assert.equal(sega.mapperKind, 'codemasters'); // detected automatically

  // Small Codemasters carts (e.g. 32 KiB = 2 banks) are detected too.
  const small = rom.slice();
  small[0x7fe0] = 2;
  assert.equal(detectCodemasters(small), true);
  assert.equal(parseSmsRom(small).mapper, 'codemasters');
  // A random all-$FF region with a large bank byte is rejected.
  const bogus = new Uint8Array(0x8000).fill(0xff);
  assert.equal(detectCodemasters(bogus), false);

  // A normal Sega header is not mistaken for Codemasters.
  const segaRom = testRom();
  for (let i = 0; i < 8; i++) segaRom[0x7ff0 + i] = 'TMR SEGA'.charCodeAt(i);
  segaRom[0x7fff] = 0x4c;
  assert.equal(detectCodemasters(segaRom), false);
  assert.equal(parseSmsRom(segaRom).mapper, 'sega');
});

test('SMS: Game Gear ignores cartridge and I/O disable bits but honors RAM disable', () => {
  const sys = new Sms(testRom(), { model: 'gg' });
  sys.setButtons(0, 0x01); // UP
  sys.ioWrite(0x3e, 0xab | 0x40 | 0x04);
  assert.equal(sys.read8(0x0100), 0x11); // cartridge still enabled
  assert.equal(sys.ioRead(0xdc) & 0x01, 0); // I/O still enabled
  sys.ioWrite(0x3e, 0xab | 0x10);
  assert.equal(sys.read8(0xc000), 0xff); // work RAM disable applies on GG
  sys.ioWrite(0x3e, 0xab);
  sys.write8(0xc000, 0x66);
  assert.equal(sys.read8(0xc000), 0x66);
});
