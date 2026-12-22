import test from 'node:test';
import assert from 'node:assert/strict';
import { SegaMapper, CodemastersMapper } from '../../systems/sms/Mapper.js';
import { Sms, parseSmsRom, detectBattery } from '../../systems/sms/Sms.js';

function bankedRom() {
  const rom = new Uint8Array(0x10000); // 4 x 16 KiB banks
  for (let bank = 0; bank < 4; bank++) {
    for (let off = 0; off < 0x4000; off++) {
      rom[bank * 0x4000 + off] = ((bank << 4) | (off & 0x0f)) & 0xff;
    }
  }
  return rom;
}

function romWithProduct(code, regionByte = 0x4c) {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = 'TMR SEGA'.charCodeAt(i);
  rom[0x7ffa] = 0x34; rom[0x7ffb] = 0x12;
  const digits = String(code).padStart(4, '0');
  rom[0x7ffc] = ((digits.charCodeAt(0) - 48) << 4) | (digits.charCodeAt(1) - 48);
  rom[0x7ffd] = ((digits.charCodeAt(2) - 48) << 4) | (digits.charCodeAt(3) - 48);
  rom[0x7ffe] = 0x00;
  rom[0x7fff] = regionByte;
  return rom;
}

test('SMS: battery detection follows the header product code', () => {
  assert.equal(detectBattery(5500), true);
  assert.equal(detectBattery(7501), true);
  assert.equal(detectBattery(9500), true);
  assert.equal(detectBattery(4500), false);
  assert.equal(detectBattery(5123), false);
  assert.equal(detectBattery(2005), false);
  assert.equal(detectBattery(0), false);

  const withBattery = parseSmsRom(romWithProduct(5500));
  assert.equal(withBattery.header.productCode, 5500);
  assert.equal(withBattery.header.battery, true);
  assert.equal(withBattery.battery, true);

  const noBattery = parseSmsRom(romWithProduct(4500));
  assert.equal(noBattery.header.productCode, 4500);
  assert.equal(noBattery.header.battery, false);
  assert.equal(noBattery.battery, false);

  // Explicit overrides win at runtime while the header stays truthful.
  const forcedOn = parseSmsRom(romWithProduct(4500), { battery: true });
  assert.equal(forcedOn.header.battery, false);
  assert.equal(forcedOn.battery, true);
  const forcedOff = parseSmsRom(romWithProduct(5500), { battery: false });
  assert.equal(forcedOff.header.battery, true);
  assert.equal(forcedOff.battery, false);

  const sysOn = new Sms(romWithProduct(7501));
  assert.equal(sysOn.battery, true);
  assert.equal(sysOn.mapper.battery, true);
  const sysOff = new Sms(romWithProduct(5500), { battery: false });
  assert.equal(sysOff.battery, false);
  assert.equal(sysOff.mapper.battery, false);
  const sysForced = new Sms(romWithProduct(4500), { battery: true });
  assert.equal(sysForced.battery, true);
  assert.equal(sysForced.mapper.battery, true);
});

test('Mapper: battery flag preserves cartridge RAM across reset()', () => {
  const rom = bankedRom();

  // Sega mapper, RAM window at $8000 and overlay at $C000.
  const sega = new SegaMapper(rom, { battery: true });
  sega.write(0xfffc, 0x08);
  sega.write(0x8000, 0xaa);
  sega.write(0xfffc, 0x10);
  sega.write(0xc001, 0x55); // offset 1, so offset 0 keeps 0xaa
  sega.reset();
  assert.equal(sega.read(0x8000), 0x20); // registers reset, ROM bank 2 mapped
  sega.write(0xfffc, 0x08);
  assert.equal(sega.read(0x8000), 0xaa);
  sega.write(0xfffc, 0x10);
  assert.equal(sega.read(0xc001), 0x55);

  const segaPlain = new SegaMapper(rom);
  segaPlain.write(0xfffc, 0x08);
  segaPlain.write(0x8000, 0xaa);
  segaPlain.reset();
  segaPlain.write(0xfffc, 0x08);
  assert.equal(segaPlain.read(0x8000), 0x00);

  // Codemasters mapper (Ernie Els RAM window via slot 1 bit 7).
  const cm = new CodemastersMapper(rom, { battery: true });
  cm.write(0x4000, 0x82);
  cm.write(0xa000, 0x66);
  cm.reset();
  assert.deepEqual(cm.banks, [0, 1, 0]);
  cm.write(0x4000, 0x82);
  assert.equal(cm.read(0xa000), 0x66);

  const cmPlain = new CodemastersMapper(rom);
  cmPlain.write(0x4000, 0x82);
  cmPlain.write(0xa000, 0x66);
  cmPlain.reset();
  cmPlain.write(0x4000, 0x82);
  assert.equal(cmPlain.read(0xa000), 0x00);

  // System reset routes through the mapper and keeps battery RAM when set.
  const romBatt = romWithProduct(5500);
  const sys = new Sms(romBatt);
  sys.write8(0xfffc, 0x08);
  sys.write8(0x8000, 0x77);
  sys.reset();
  sys.write8(0xfffc, 0x08);
  assert.equal(sys.read8(0x8000), 0x77);
  const sysPlain = new Sms(romWithProduct(4500));
  sysPlain.write8(0xfffc, 0x08);
  sysPlain.write8(0x8000, 0x77);
  sysPlain.reset();
  sysPlain.write8(0xfffc, 0x08);
  assert.equal(sysPlain.read8(0x8000), 0x00);
});

test('Mapper: Codemasters flash write enable is slot-0 register bit 7', () => {
  const base = bankedRom();
  const original = base.slice();
  const m = new CodemastersMapper(base, { flash: true });
  assert.deepEqual(m.banks, [0, 1, 0]);
  assert.equal(m.flashWriteEnabled(), false);
  assert.equal(m.read(0x4000), 0x10); // slot 1 bank 1

  // Without write enable, writes change banks and never touch ROM.
  m.write(0x4000, 0x02);
  assert.equal(m.banks[1], 2);
  assert.equal(m.read(0x4000), 0x20);
  assert.deepEqual(Array.from(m.rom), Array.from(original));
  m.write(0x4000, 0x01);

  // Slot-0 write with bit 7 set latches flash write enable and selects bank 2.
  m.write(0x0000, 0x82);
  assert.equal(m.flashWriteEnabled(), true);
  assert.deepEqual(m.banks, [0x82, 1, 0]);
  assert.equal(m.read(0x0000), 0x20); // bank 0 & $3F -> 2
  assert.equal(base[0], original[0]); // source ROM untouched

  // Writes to $4000-$BFFF program the mapped flash instead of the bank registers.
  m.write(0x4000, 0xaa);
  m.write(0x7fff, 0xbb);
  m.write(0x8000, 0xcc);
  assert.deepEqual(m.banks, [0x82, 1, 0]); // bank registers unchanged
  assert.equal(m.read(0x4000), 0xaa);
  assert.equal(m.read(0x7fff), 0xbb);
  assert.equal(m.read(0x8000), 0xcc);
  assert.equal(m.rom[0x4000], 0xaa);
  assert.equal(m.rom[0x7fff], 0xbb);
  assert.equal(m.rom[0x0000], 0xcc);
  assert.equal(base[0x4000], original[0x4000]);

  // Slot-0 write with bit 7 clear disables flash programming again.
  m.write(0x1234, 0x03);
  assert.equal(m.flashWriteEnabled(), false);
  assert.equal(m.banks[0], 3);
  assert.equal(m.read(0x0000), 0x30);
  m.write(0x4000, 0x02); // bank register write again
  assert.equal(m.banks[1], 2);
  assert.equal(m.rom[0x4000], 0xaa); // flash content kept, not overwritten
  assert.equal(m.read(0x7fff), 0x2f); // bank 2 offset $3fff = original pattern

  // Non-flash mapper ignores the write-enable bit and keeps normal banking.
  const plain = new CodemastersMapper(original, { flash: false });
  plain.write(0x0000, 0x82);
  assert.equal(plain.flashWriteEnabled(), false);
  plain.write(0x4000, 0x03);
  assert.equal(plain.banks[1], 3);
  assert.equal(plain.read(0x4000), 0x30);
  assert.deepEqual(Array.from(plain.rom), Array.from(original));

  // Slot-1 bit 7 stays the Ernie Els RAM window even while flash writes are on.
  m.write(0x0000, 0x00); // disable flash WE
  m.write(0x4000, 0x82); // slot 1: bank 2 + RAM enable
  m.write(0x0000, 0x80); // re-enable flash WE, slot 0 bank 0
  assert.equal(m.flashWriteEnabled(), true);
  m.write(0xa000, 0x77);
  assert.equal(m.read(0xa000), 0x77);
  assert.equal(m.read(0xbfff), 0x00);
  m.write(0x8000, 0x99); // still flash programming in slot 2 ($0000 of bank 0)
  assert.equal(m.read(0x8000), 0x99);
  assert.equal(m.banks[1], 0x82); // slot 1 register untouched
  assert.equal(m.read(0xa000), 0x77);

  // Flash ROM contents and the write-enable latch survive save/load state.
  const snap = JSON.parse(JSON.stringify(m.saveState()));
  const m2 = new CodemastersMapper(original, { flash: true });
  m2.loadState(snap);
  assert.equal(m2.flashWriteEnabled(), true);
  assert.deepEqual(m2.banks, m.banks);
  assert.equal(m2.rom[0x4000], 0xaa);
  assert.equal(m2.rom[0x7fff], 0xbb);
  assert.equal(m2.read(0x0000), 0x99);
  assert.equal(m2.read(0x4000), 0x20); // slot 1 bank 2, offset $0000 = $20
  assert.equal(m2.read(0x8000), 0x99);
  assert.equal(m2.read(0xa000), 0x77);
  m2.write(0x4000, 0x11); // latched WE still active after load
  assert.equal(m2.read(0x4000), 0x11);
  assert.equal(m2.banks[1], 0x82); // still no bank register change
});

test('SMS/GG: port $3E bits model expansion, card and BIOS (active low)', () => {
  const rom = romWithProduct(4500);
  const sys = new Sms(rom);
  // Reset value $AB: expansion and card disabled, BIOS disabled, cart/RAM/IO on.
  assert.deepEqual(sys.port3EState(), {
    expansionEnabled: false, cartridgeEnabled: true, cardEnabled: false,
    ramEnabled: true, biosEnabled: false, ioEnabled: true
  });

  // Clear expansion bit 7 -> enabled; bit 5 -> card enabled; bit 3 -> BIOS enabled.
  sys.ioWrite(0x3e, 0x2b);
  assert.equal(sys.expansionEnabled(), true);
  assert.equal(sys.cardEnabled(), false);
  assert.equal(sys.biosEnabled(), false);
  sys.ioWrite(0x3e, 0x8b);
  assert.equal(sys.expansionEnabled(), false);
  assert.equal(sys.cardEnabled(), true);
  sys.ioWrite(0x3e, 0xa3);
  assert.equal(sys.biosEnabled(), true);
  assert.equal(sys.ramEnabled(), true);

  // Without BIOS/card/expansion media the bits are state-only: the cartridge
  // stays mapped and I/O keeps working even with expansion/card/BIOS enabled.
  sys.ioWrite(0x3e, 0x00);
  assert.deepEqual(sys.port3EState(), {
    expansionEnabled: true, cartridgeEnabled: true, cardEnabled: true,
    ramEnabled: true, biosEnabled: true, ioEnabled: true
  });
  assert.equal(sys.read8(0x0000), 0x00); // cartridge ROM, not a BIOS
  sys.write8(0xc000, 0x42);
  assert.equal(sys.read8(0xc000), 0x42);
  sys.setButtons(0, 0x01);
  assert.equal(sys.ioRead(0xdc) & 0x01, 0);

  // Active-low disable bits still gate cartridge, RAM and I/O.
  sys.ioWrite(0x3e, 0xab | 0x40);
  assert.equal(sys.cartridgeEnabled(), false);
  assert.equal(sys.read8(0x0000), 0xff);
  sys.ioWrite(0x3e, 0xab | 0x10);
  assert.equal(sys.ramEnabled(), false);
  assert.equal(sys.read8(0xc000), 0xff);
  sys.ioWrite(0x3e, 0xab | 0x04);
  assert.equal(sys.ioEnabled(), false);
  assert.equal(sys.ioRead(0xdc), 0xff);

  // Game Gear ignores expansion/card/cart/I/O bits, keeps raw BIOS state and RAM.
  const gg = new Sms(rom, { model: 'gg' });
  assert.deepEqual(gg.port3EState(), {
    expansionEnabled: false, cartridgeEnabled: true, cardEnabled: false,
    ramEnabled: true, biosEnabled: false, ioEnabled: true
  });
  gg.ioWrite(0x3e, 0xeb); // expansion=0? 0xeb = 1110 1011: bit7=1 off, bit5=1 off, bit3=1 off, bit2=0 on
  assert.equal(gg.expansionEnabled(), false);
  assert.equal(gg.cardEnabled(), false);
  gg.ioWrite(0x3e, 0x40 | 0x04); // bit 3 clear (BIOS on), bit 6/2 set
  assert.equal(gg.expansionEnabled(), false);
  assert.equal(gg.cardEnabled(), false);
  assert.equal(gg.biosEnabled(), true);
  assert.equal(gg.cartridgeEnabled(), true);
  assert.equal(gg.ioEnabled(), true);
  assert.equal(gg.read8(0x0000), 0x00);
  gg.ioWrite(0x3e, 0xab | 0x10);
  assert.equal(gg.ramEnabled(), false);
  assert.equal(gg.read8(0xc000), 0xff);
});
