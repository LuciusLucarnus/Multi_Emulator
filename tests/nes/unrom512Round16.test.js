import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import {
  Mapper30,
  UNROM512_CHR_RAM_SIZE,
  UNROM512_FLASH_MODES,
  UNROM512_FLASH_TIMING,
} from '../../systems/nes/Mapper30.js';
import { createMapper, isMapperSupported } from '../../systems/nes/Mapper.js';
import { makeInesRom } from '../helpers/fixtures.js';

function patternPrg(banks = 32) {
  const prg = new Uint8Array(banks * 0x4000);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 0x4000;
    prg.fill((0x10 + bank) & 0xff, base, base + 0x4000);
    prg[base + 4] = (0xa0 + bank) & 0xff;
  }
  return prg;
}

function cartridgeFor({
  mapper = 30,
  prg = patternPrg(4),
  chr = new Uint8Array(0),
  mirroring = 'horizontal',
  battery = false,
  fourScreen = false,
  nes2 = false,
  submapper = 0,
} = {}) {
  const rom = makeInesRom({
    mapper,
    prg,
    chr,
    mirroring,
    battery,
    fourScreen,
    nes2,
    submapper,
  });
  return new NesCartridge(parseInes(rom));
}

function makeMapper(options = {}) {
  return new Mapper30(cartridgeFor(options));
}

/**
 * Issue the JEDEC/SST unlock prefix through the battery-backed UNROM 512
 * register/flash windows:
 *   $C000:$01, $9555:$AA  (flash $5555:$AA)
 *   $C000:$00, $AAAA:$55  (flash $2AAA:$55)
 *   $C000:$01, $9555:cmd  (flash $5555:cmd)
 */
function unlockFlash(mapper, command) {
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, command);
}

test('mapper 30 registration, name, validation and memory sizes', () => {
  assert.equal(isMapperSupported(30), true);
  const cartridge = cartridgeFor({ prg: patternPrg(32), battery: true });
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof Mapper30);
  assert.equal(mapper.name, 'UNROM 512');
  assert.equal(mapper.irqLine, false, 'UNROM 512 has no IRQ');
  assert.equal('audioMix' in mapper, false, 'UNROM 512 has no expansion audio');
  assert.equal(mapper.flash.length, 512 * 1024, '512 KiB flash backing');
  assert.equal(mapper.chrRam.length, UNROM512_CHR_RAM_SIZE);
  assert.equal(mapper.chrBank, 0);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.mirroring, 'horizontal');

  assert.throws(
    () => new Mapper30(cartridgeFor({ prg: new Uint8Array(16384) })),
    /UNROM 512 needs PRG ROM in 16 KiB banks/,
  );
  const unaligned = cartridgeFor({ prg: new Uint8Array(32768) });
  unaligned.prgRom = new Uint8Array(24576);
  assert.throws(() => new Mapper30(unaligned), /UNROM 512 needs PRG ROM in 16 KiB banks/);
  assert.throws(
    () => new Mapper30(cartridgeFor({ prg: new Uint8Array(0x84000) })),
    /UNROM 512 supports at most 512 KiB PRG ROM/,
  );

  // Flash data API returns copies; setFlashData replaces the full image.
  const flash = mapper.getFlashData();
  flash[0] ^= 0xff;
  assert.equal(mapper.flash[0], cartridge.prgRom[0], 'getFlashData returns a copy');
  const replacement = new Uint8Array(mapper.flash.length).fill(0x5a);
  assert.equal(mapper.setFlashData(replacement), true);
  assert.equal(mapper.flash[0], 0x5a);
  assert.equal(mapper.flash[mapper.flash.length - 1], 0x5a);
  assert.equal(mapper.setFlashData(null), false);
});

test('UNROM 512 PRG 16 KiB banking, fixed last bank, CHR RAM banking and no PRG RAM', () => {
  const prg = patternPrg(32);
  const mapper = makeMapper({ prg, battery: true });
  mapper.openBus = () => 0x5a;

  assert.equal(mapper.cpuRead(0x8004), 0xa0, 'reset bank 0 at $8000');
  assert.equal(mapper.cpuRead(0xc004), 0xbf, 'last bank fixed at $C000');
  mapper.cpuWrite(0xc000, 0x01);
  assert.equal(mapper.cpuRead(0x8004), 0xa1);
  assert.equal(mapper.cpuRead(0xc004), 0xbf, 'fixed bank ignores register');
  mapper.cpuWrite(0xc000, 0x02);
  assert.equal(mapper.cpuRead(0x8004), 0xa2);
  mapper.cpuWrite(0xc000, 0x1f);
  assert.equal(mapper.cpuRead(0x8004), 0xbf);
  mapper.cpuWrite(0xffff, 0x05); // register range mirrors through $FFFF
  assert.equal(mapper.prgBank, 5);
  assert.equal(mapper.cpuRead(0x8004), 0xa5);
  mapper.cpuWrite(0xc000, 0x20); // PRG bank 0, CHR bank 1
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.chrBank, 1);

  // Four 8 KiB CHR RAM banks selected by register bits 5-6.
  const writes = [
    [0x00, 0x44],
    [0x20, 0x11],
    [0x40, 0x22],
    [0x60, 0x33],
  ];
  for (const [value, byte] of writes) {
    mapper.cpuWrite(0xc000, value);
    mapper.ppuWrite(0x0000, byte);
    mapper.ppuWrite(0x1fff, byte ^ 0xff);
  }
  for (const [value, byte] of writes) {
    mapper.cpuWrite(0xc000, value);
    assert.equal(mapper.ppuRead(0x0000), byte, `CHR bank value $${value.toString(16)}`);
    assert.equal(mapper.ppuRead(0x1fff), byte ^ 0xff);
  }
  assert.equal(mapper.chrRam[0x2000], 0x11, 'CHR bank 1 lives at offset $2000');
  assert.equal(mapper.chrRam[0x4000], 0x22, 'CHR bank 2 lives at offset $4000');
  assert.equal(mapper.chrRam[0x6000], 0x33, 'CHR bank 3 lives at offset $6000');
  assert.equal(mapper.chrRam[0x0000], 0x44, 'CHR bank 0 lives at offset $0000');

  // No PRG RAM on UNROM 512: $6000-$7FFF is open bus, writes are ignored.
  mapper.cpuWrite(0x6000, 0x99);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assert.equal(mapper.cpuRead(0x7fff), 0x5a);
});

test('UNROM 512 submapper register ranges, bus conflicts and battery flash gating', () => {
  const busPrg = patternPrg(4);
  busPrg[0x0000] = 0x02; // bank 0 byte at $8000
  busPrg[0x4000] = 0x01; // bank 1 byte at $8000
  busPrg[0x8000] = 0x04; // bank 2 byte at $8000
  busPrg[0xc000] = 0x03; // last bank byte at $C000

  // iNES mappers use submapper 0: without battery, bus conflicts are present
  // and the register answers throughout $8000-$FFFF.
  const iNes = makeMapper({ prg: busPrg, battery: false });
  assert.equal(iNes.submapper, 0);
  assert.equal(iNes.hasBusConflicts, true);
  assert.equal(iNes.highRegisterOnly, false);
  assert.equal(iNes.flashSaveEnabled, false);
  // 0xFF AND ROM[$8000] ($02) = $02 -> PRG bank 2.
  iNes.cpuWrite(0x8000, 0xff);
  assert.equal(iNes.prgBank, 2);
  assert.equal(iNes.bankLatch, 0x02);
  assert.equal(iNes.cpuRead(0x8004), 0xa2);
  // Fixed-bank byte at $C000 is $03: $FF AND $03 = $03 -> bank 3.
  iNes.cpuWrite(0xc000, 0xff);
  assert.equal(iNes.prgBank, 3);
  assert.equal(iNes.cpuRead(0x8004), 0xa3);

  // NES 2.0 submapper 2 also has bus conflicts throughout $8000-$FFFF.
  const sub2 = new Mapper30(
    cartridgeFor({ prg: busPrg, battery: false, nes2: true, submapper: 2 }),
  );
  assert.equal(sub2.submapper, 2);
  assert.equal(sub2.hasBusConflicts, true);
  assert.equal(sub2.highRegisterOnly, false);
  assert.equal(sub2.flashSaveEnabled, false);
  // ROM byte at $C000 is $03, so $FE AND $03 = $02 -> bank 2.
  sub2.cpuWrite(0xc000, 0xfe);
  assert.equal(sub2.prgBank, 2);

  // NES 2.0 submapper 0 with battery: register only at $C000-$FFFF, no bus
  // conflicts, and $8000-$BFFF writes reach the flash command state machine.
  const sub0Battery = new Mapper30(
    cartridgeFor({ prg: busPrg, battery: true, nes2: true, submapper: 0 }),
  );
  assert.equal(sub0Battery.hasBusConflicts, false);
  assert.equal(sub0Battery.highRegisterOnly, true);
  assert.equal(sub0Battery.flashSaveEnabled, true);
  sub0Battery.cpuWrite(0xc000, 0x03);
  assert.equal(sub0Battery.prgBank, 3, 'register ignores bus conflicts with battery');
  sub0Battery.cpuWrite(0x8000, 0x55); // flash write, not a register write
  assert.equal(sub0Battery.prgBank, 3, '$8000-$BFFF does not change the bank with battery');
  assert.equal(sub0Battery.flash[0x0000], busPrg[0x0000], 'idle flash write leaves data intact');
  sub0Battery.cpuWrite(0xc001, 0x01); // register mirrors through $C000-$FFFF
  assert.equal(sub0Battery.prgBank, 1);

  // Submapper 1 never uses bus conflicts; register is at $C000-$FFFF. Flash
  // saves require the battery bit.
  const sub1 = new Mapper30(
    cartridgeFor({ prg: busPrg, battery: false, nes2: true, submapper: 1 }),
  );
  assert.equal(sub1.hasBusConflicts, false);
  assert.equal(sub1.highRegisterOnly, true);
  assert.equal(sub1.flashSaveEnabled, false);
  sub1.cpuWrite(0x8000, 0x02);
  assert.equal(sub1.prgBank, 0, '$8000-$BFFF is ignored on submapper 1 without battery');
  sub1.cpuWrite(0xc000, 0x02);
  assert.equal(sub1.prgBank, 2);

  // Submapper 4 LED register at $8000-$BFFF, bank register at $C000-$FFFF;
  // LED bits are stored as written (bit clear = lit on hardware).
  const sub4 = new Mapper30(
    cartridgeFor({ prg: busPrg, battery: false, nes2: true, submapper: 4 }),
  );
  assert.equal(sub4.hasBusConflicts, false);
  assert.equal(sub4.highRegisterOnly, true);
  assert.equal(sub4.flashSaveEnabled, false);
  sub4.cpuWrite(0x8000, 0x5a);
  assert.equal(sub4.ledState, 0x5a);
  assert.equal(sub4.prgBank, 0, 'LED write does not alter the bank');
  sub4.cpuWrite(0xc000, 0x03);
  assert.equal(sub4.prgBank, 3);
  assert.equal(sub4.ledState, 0x5a, 'register write does not clear LEDs');
  sub4.cpuWrite(0xbfff, 0xa5);
  assert.equal(sub4.ledState, 0xa5);
});

test('UNROM 512 header nametable configurations, one-screen bit and four-screen CHR-RAM nametables', () => {
  // Standard horizontal/vertical header bits; bit 7 is ignored without
  // one-screen or submapper 3.
  const horizontal = makeMapper({ prg: patternPrg(4), battery: true, mirroring: 'horizontal' });
  assert.equal(horizontal.mirroring, 'horizontal');
  horizontal.cpuWrite(0xc000, 0x80);
  assert.equal(horizontal.mirroring, 'horizontal');
  const vertical = makeMapper({ prg: patternPrg(4), battery: true, mirroring: 'vertical' });
  assert.equal(vertical.mirroring, 'vertical');
  vertical.cpuWrite(0xc000, 0x80);
  assert.equal(vertical.mirroring, 'vertical');

  // Header bits 3=1, bit0=0 select switchable one-screen mirroring: register
  // bit 7 selects the lower or upper CIRAM page.
  const oneScreenCart = cartridgeFor({
    prg: patternPrg(4),
    battery: true,
    fourScreen: true,
    mirroring: 'horizontal',
  });
  assert.equal(oneScreenCart.header.rawHeader[6] & 0x09, 0x08);
  const oneScreen = new Mapper30(oneScreenCart);
  const changes = [];
  oneScreen.onMirroring = (value) => changes.push(value);
  assert.equal(oneScreen.mirroring, 'single', 'reset selects lower one-screen page');
  oneScreen.cpuWrite(0xc000, 0x80);
  assert.equal(oneScreen.mirroring, 'single-high');
  oneScreen.cpuWrite(0xc000, 0x02); // bit 7 clear, PRG bank 2
  assert.equal(oneScreen.mirroring, 'single');
  oneScreen.cpuWrite(0xc000, 0x82); // bit 7 set, PRG bank 2
  assert.equal(oneScreen.mirroring, 'single-high');
  assert.deepEqual(changes, ['single-high', 'single', 'single-high']);

  // Header bits 3=1, bit0=1 select four-screen using the last 8 KiB of CHR
  // RAM ($2000-$3EFF mapped to CHR RAM offsets $6000-$7EFF).
  const fourCart = cartridgeFor({
    prg: patternPrg(4),
    battery: true,
    fourScreen: true,
    mirroring: 'vertical',
  });
  assert.equal(fourCart.header.rawHeader[6] & 0x09, 0x09);
  const four = new Mapper30(fourCart);
  assert.equal(four.mirroring, 'four');
  assert.equal(typeof four.ppuReadNametable, 'function');
  assert.equal(typeof four.ppuWriteNametable, 'function');
  const addresses = [0x2000, 0x2400, 0x2800, 0x2c00, 0x3000];
  const values = [0x11, 0x22, 0x33, 0x44, 0x55];
  addresses.forEach((address, i) => four.ppuWriteNametable(address, values[i]));
  addresses.forEach((address, i) => assert.equal(four.ppuReadNametable(address), values[i]));
  assert.equal(four.chrRam[0x6000], 0x11);
  assert.equal(four.chrRam[0x6400], 0x22);
  assert.equal(four.chrRam[0x6800], 0x33);
  assert.equal(four.chrRam[0x6c00], 0x44);
  assert.equal(four.chrRam[0x7000], 0x55);
  four.cpuWrite(0xc000, 0x80);
  assert.equal(four.mirroring, 'four', 'four-screen is fixed by the header');

  // NES 2.0 submapper 3 ignores the header and selects H/V from register bit 7.
  const sub3 = new Mapper30(
    cartridgeFor({
      prg: patternPrg(4),
      battery: true,
      nes2: true,
      submapper: 3,
      mirroring: 'vertical',
    }),
  );
  assert.equal(sub3.enableMirroringBit, true);
  assert.equal(sub3.mirroring, 'horizontal');
  sub3.cpuWrite(0xc000, 0x80);
  assert.equal(sub3.mirroring, 'vertical');
  sub3.cpuWrite(0xc000, 0x00);
  assert.equal(sub3.mirroring, 'horizontal');
});

test('UNROM 512 flash byte program, software ID, invalid command reset and AND semantics', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const mapper = makeMapper({ prg, battery: true });

  // Program $42 into flash offset $6000 through bank latch 1 / CPU $A000.
  assert.equal(mapper.flash[0x6000], 0xff);
  unlockFlash(mapper, 0xa0);
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.WRITE);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0xa000, 0x42);
  assert.equal(mapper.flashBusy, true, 'byte program starts a busy cycle');
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  assert.equal(mapper.flash[0x6000], 0x42);
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.IDLE, 'program finishes after busy time');
  assert.equal(mapper.cpuRead(0xa000), 0x42, 'programmed flash is visible through PRG reads');

  // Programming again ANDs with the old value: $42 & $0F = $02.
  unlockFlash(mapper, 0xa0);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0xa000, 0x0f);
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  assert.equal(mapper.flash[0x6000], 0x02);
  assert.equal(mapper.cpuRead(0xa000), 0x02);

  // Program a byte in bank 0 via bank latch 0 / CPU $8100 -> flash $0100.
  unlockFlash(mapper, 0xa0);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0x8100, 0x99);
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  assert.equal(mapper.flash[0x0100], 0x99);
  assert.equal(mapper.cpuRead(0x8100), 0x99);

  // Software ID mode: $8000=$BF, $8001=$B7, other offsets $FF.
  unlockFlash(mapper, 0x90);
  assert.equal(mapper.flashSoftwareId, true);
  assert.equal(mapper.cpuRead(0x8000), 0xbf);
  assert.equal(mapper.cpuRead(0x8001), 0xb7);
  assert.equal(mapper.cpuRead(0x8002), 0xff);
  assert.equal(mapper.cpuRead(0x8202), 0xff);
  // Exit software ID via $F0 written to the flash window.
  mapper.cpuWrite(0x8000, 0xf0);
  assert.equal(mapper.flashSoftwareId, false);
  assert.equal(mapper.cpuRead(0x8000), 0xff, 'normal flash read resumed');

  // An invalid unlock sequence resets the command state and programs nothing.
  const before = mapper.flash[0x2000];
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x00); // wrong second unlock byte
  assert.equal(mapper.flashCycle, 0);
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.IDLE);
  mapper.cpuWrite(0x8000, 0x42);
  assert.equal(mapper.flash[0x4000], before);
});

test('UNROM 512 flash 4 KiB sector erase, chip erase and sector isolation', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const mapper = makeMapper({ prg, battery: true });
  mapper.flash.fill(0x12, 0x8fff, 0x9000);
  mapper.flash.fill(0x34, 0x9000, 0xa000);
  mapper.flash.fill(0x56, 0xa000, 0xb000);

  // Sector erase: $C000:$01,$9555:$AA; $C000:$00,$AAAA:$55;
  //               $C000:$01,$9555:$80; $C000:$01,$9555:$AA;
  //               $C000:$00,$AAAA:$55; $C000:$02,$9000:$30
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0x80);
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.ERASE);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x02);
  mapper.cpuWrite(0x9000, 0x30);
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.IDLE);
  assert.equal(mapper.flashBusy, true, 'sector erase starts a busy cycle');
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.SECTOR_ERASE_CYCLES);
  assert.ok(mapper.flash.subarray(0x9000, 0xa000).every((byte) => byte === 0xff));
  assert.equal(mapper.flash[0x8fff], 0x12, 'previous sector untouched');
  assert.equal(mapper.flash[0xa000], 0x56, 'following sector untouched');
  assert.equal(mapper.flash[0xa123], 0x56);

  // Chip erase: final write $5555:$10 (bank latch 1, CPU $9555).
  mapper.flash.fill(0x78, 0x100, 0x200);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0x80);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 1);
  mapper.cpuWrite(0x9555, 0x10);
  assert.equal(mapper.flashBusy, true, 'chip erase starts a busy cycle');
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.CHIP_ERASE_CYCLES);
  assert.equal(mapper.flash[0x100], 0xff);
  assert.equal(mapper.flash[0x9000], 0xff);
  assert.ok(mapper.flash.every((byte) => byte === 0xff), 'chip erase clears all flash');
});

test('UNROM 512 save state preserves full flash, CHR RAM, banks, mirroring and flash command state', () => {
  const prg = new Uint8Array(256 * 1024).fill(0xff);
  const mapper = makeMapper({ prg, battery: true, mirroring: 'vertical' });
  unlockFlash(mapper, 0xa0);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0xa000, 0x42); // flash[$6000]
  mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  mapper.cpuWrite(0xc000, 0x21); // PRG bank 1, CHR bank 1
  mapper.ppuWrite(0x0000, 0x77);
  mapper.ppuWrite(0x1fff, 0x88);
  // Leave a second program command armed but not yet written to flash.
  unlockFlash(mapper, 0xa0);
  mapper.cpuWrite(0xc000, 0x21); // keep PRG bank 1 / CHR bank 1 in the state
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.WRITE);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(Array.isArray(state.flash), true);
  assert.equal(state.flash.length, 256 * 1024);
  assert.equal(state.flash[0x6000], 0x42);
  assert.equal(state.chrRam.length, UNROM512_CHR_RAM_SIZE);
  assert.equal(state.chrRam[0x2000], 0x77);
  assert.equal(state.flashMode, UNROM512_FLASH_MODES.WRITE);
  assert.equal(state.prgBank, 1);
  assert.equal(state.chrBank, 1);
  assert.equal(state.mirroring, 'vertical');

  // Mutate the live mapper, then restore from the JSON round trip.
  mapper.flash[0x6000] = 0x00;
  mapper.chrRam[0x2000] = 0x00;
  mapper.cpuWrite(0xc000, 0x20);
  mapper.cpuWrite(0xc000, 0x80); // vertical mirroring unaffected here, bank 0/CHR 0
  unlockFlash(mapper, 0x90); // software ID active
  const restored = makeMapper({ prg, battery: true, mirroring: 'vertical' });
  restored.loadState(state);
  assert.equal(restored.flash[0x6000], 0x42);
  assert.equal(restored.chrRam[0x2000], 0x77);
  assert.equal(restored.chrRam[0x3fff], 0x88);
  assert.equal(restored.prgBank, 1);
  assert.equal(restored.chrBank, 1);
  assert.equal(restored.mirroring, 'vertical');
  assert.equal(restored.flashMode, UNROM512_FLASH_MODES.WRITE);
  assert.equal(restored.flashSoftwareId, false);
  // Finish the armed byte-program command after loading.
  restored.cpuWrite(0xc000, 0x01);
  restored.cpuWrite(0xa001, 0x66); // flash[$6001]
  restored.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  assert.equal(restored.flash[0x6001], 0x66);

  // A saved software-ID mode is also restored (reads still return BF/B7).
  mapper.resetFlashState();
  unlockFlash(mapper, 0x90);
  const idState = JSON.parse(JSON.stringify(mapper.saveState()));
  const idRestored = makeMapper({ prg, battery: true, mirroring: 'vertical' });
  idRestored.loadState(idState);
  assert.equal(idRestored.flashSoftwareId, true);
  assert.equal(idRestored.cpuRead(0x8000), 0xbf);
  assert.equal(idRestored.cpuRead(0x8001), 0xb7);
});

test('UNROM 512 full Nes save-state round trip keeps flash and CHR RAM modifications', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const rom = makeInesRom({
    mapper: 30,
    prg,
    chr: new Uint8Array(0),
    battery: true,
    mirroring: 'horizontal',
  });
  const sys = new Nes(new NesCartridge(parseInes(rom)));
  assert.equal(sys.mapper.name, 'UNROM 512');
  assert.equal(sys.mapper.flash.length, 512 * 1024);

  // Program a byte through the mapper register/flash windows.
  unlockFlash(sys.mapper, 0xa0);
  sys.mapper.cpuWrite(0xc000, 0x01);
  sys.mapper.cpuWrite(0xa000, 0x42);
  sys.mapper.advanceCpuCycles(UNROM512_FLASH_TIMING.PROGRAM_CYCLES);
  sys.mapper.cpuWrite(0xc000, 0x21); // PRG bank 1, CHR bank 1
  sys.ppu.ppuBusWrite(0x0000, 0xab);

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(Array.isArray(state.mapper.flash), true);
  assert.equal(state.mapper.flash.length, 512 * 1024);
  assert.equal(state.mapper.flash[0x6000], 0x42);
  assert.equal(state.mapper.chrRam[0x2000], 0xab);

  const restored = new Nes(new NesCartridge(parseInes(rom)));
  restored.deserializeState(state);
  assert.equal(restored.mapper.flash[0x6000], 0x42);
  assert.equal(restored.mapper.cpuRead(0xa000), 0x42);
  assert.equal(restored.mapper.chrRam[0x2000], 0xab);
  assert.equal(restored.ppu.ppuBusRead(0x0000), 0xab);
  assert.equal(restored.mapper.prgBank, 1);
  assert.equal(restored.mapper.chrBank, 1);
});
