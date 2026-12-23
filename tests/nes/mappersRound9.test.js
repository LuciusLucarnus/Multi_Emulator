import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper4,
  Mapper6,
  Mapper7,
  Mapper9,
  createMapper,
  isMapperSupported,
  supportedMappers,
} from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

function patternPrg(size, unit = 0x2000) {
  const prg = new Uint8Array(size);
  for (let i = 0; i < size; i++) prg[i] = ((Math.floor(i / unit) * 17 + (i % unit) * 3) & 0xff);
  return prg;
}

function patternChr(size, unit = 0x1000) {
  const chr = new Uint8Array(size);
  for (let i = 0; i < size; i++) chr[i] = ((Math.floor(i / unit) * 37 + (i % unit) * 5 + 11) & 0xff);
  return chr;
}

test('mappers 6 (MMC3 clone), 7 (AxROM) and 9 (MMC2) are registered and exported', () => {
  assert.deepEqual(supportedMappers(), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]);
  for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255]) assert.equal(isMapperSupported(id), true);
  assert.equal(isMapperSupported(8), false);
  assert.equal(isMapperSupported(12), false);

  const cart6 = cartridgeFor({ mapper: 6, prg: patternPrg(65536), chr: patternChr(16384) });
  const m6 = createMapper(cart6);
  assert.ok(m6 instanceof Mapper6);
  assert.ok(m6 instanceof Mapper4);
  assert.equal(m6.name, 'MMC3 clone');

  const cart7 = cartridgeFor({ mapper: 7, prg: patternPrg(65536), chr: new Uint8Array(0) });
  const m7 = createMapper(cart7);
  assert.ok(m7 instanceof Mapper7);
  assert.equal(m7.name, 'AxROM');

  const cart9 = cartridgeFor({ mapper: 9, prg: patternPrg(65536), chr: patternChr(16384) });
  const m9 = createMapper(cart9);
  assert.ok(m9 instanceof Mapper9);
  assert.equal(m9.name, 'MMC2');
});

// --- Mapper 6 --------------------------------------------------------------

test('MMC3 clone (mapper 6): PRG/CHR banking, mirroring, IRQ and save state match MMC3', () => {
  const prg = patternPrg(65536); // 8 x 8 KiB banks
  const chr = patternChr(16384); // 16 x 1 KiB banks
  const cartridge = cartridgeFor({ mapper: 6, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper6(cartridge);
  const mirroringChanges = [];
  mapper.onMirroring = (m) => mirroringChanges.push(m);

  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xa000), 0);
  assert.equal(mapper.prgBankFor(0xc000), 6, 'second-last bank fixed at $C000');
  assert.equal(mapper.prgBankFor(0xe000), 7, 'last bank fixed at $E000');

  // R6/R7 and PRG mode inversion.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 3);
  mapper.cpuWrite(0x8000, 7);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), prg[(3 * 0x2000) % prg.length]);
  assert.equal(mapper.cpuRead(0xa000), prg[(1 * 0x2000) % prg.length]);
  assert.equal(mapper.cpuRead(0xc000), prg[(6 * 0x2000) % prg.length]);
  assert.equal(mapper.cpuRead(0xe000), prg[(7 * 0x2000) % prg.length]);
  mapper.cpuWrite(0x8000, 0x40 | 6);
  assert.equal(mapper.prgBankFor(0x8000), 6, 'mode bit swaps fixed bank to $8000');
  assert.equal(mapper.prgBankFor(0xc000), 3, 'R6 moves to $C000');
  mapper.cpuWrite(0x8000, 0x40 | 7);

  // CHR banks R0/R1 (2 KiB) and R2-R5 (1 KiB).
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 4); // R0 -> 2 KiB bank 2
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8001, 8); // R1 -> 2 KiB bank 4
  mapper.cpuWrite(0x8000, 2);
  mapper.cpuWrite(0x8001, 3); // R2 -> 1 KiB bank 3 at $1000
  assert.equal(mapper.chrBankFor(0x0000), 4);
  assert.equal(mapper.chrBankFor(0x0400), 5, 'second 1 KiB half of R0 pair');
  assert.equal(mapper.chrBankFor(0x0800), 8, 'R1 selects the second 2 KiB bank');
  assert.equal(mapper.chrBankFor(0x1000), 3);
  assert.equal(mapper.ppuRead(0x1000), chr[3 * 0x400]);
  mapper.cpuWrite(0x8000, 0x80 | 2);
  assert.equal(mapper.chrBankFor(0x0000), 3, 'CHR inversion puts R2-R5 at $0000');
  assert.equal(mapper.chrBankFor(0x1000), 4, 'CHR inversion puts R0 at $1000');

  // Mirroring control via $A000 (even address).
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(mirroringChanges, ['horizontal']);
  mapper.cpuWrite(0xa000, 0);
  assert.equal(mapper.mirroring, 'vertical');

  // A12 scanline IRQ.
  mapper.cpuWrite(0xc000, 2); // latch = 2
  mapper.cpuWrite(0xc001, 0); // reload flag
  mapper.cpuWrite(0xe001, 0); // enable + acknowledge
  assert.equal(mapper.irqLine, false);
  // Low A12, then rising edges: first rising reloads to 2; second decrements to 1;
  // third decrements to 0 and asserts IRQ.
  for (let line = 0; line < 3; line++) {
    mapper.ppuRead(0x0000);
    mapper.ppuRead(0x1000);
    if (line < 2) assert.equal(mapper.irqLine, false);
  }
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xe000, 0); // disable + acknowledge
  assert.equal(mapper.irqLine, false);

  // Save state roundtrip.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 2);
  mapper.cpuWrite(0xa000, 1);
  mapper.cpuWrite(0xc000, 9);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  const state = mapper.saveState();
  const fresh = new Mapper6(cartridge);
  fresh.loadState(state);
  assert.equal(fresh.bankSelect, mapper.bankSelect);
  assert.deepEqual(Array.from(fresh.bankRegs), Array.from(mapper.bankRegs));
  assert.equal(fresh.irqLatch, 9);
  assert.equal(fresh.irqReload, true);
  assert.equal(fresh.irqEnabled, true);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.prgBankFor(0x8000), 2);
});

// --- Mapper 7 --------------------------------------------------------------

test('AxROM (mapper 7): 32 KiB PRG banking, one-screen nametable select and CHR RAM', () => {
  const prg = patternPrg(131072, 0x8000); // 4 x 32 KiB banks
  const cartridge = cartridgeFor({ mapper: 7, prg, chr: new Uint8Array(0), mirroring: 'vertical' });
  assert.equal(cartridge.hasChrRam, true);
  const mapper = new Mapper7(cartridge);
  const mirroringChanges = [];
  mapper.onMirroring = (m) => mirroringChanges.push(m);

  assert.equal(mapper.mirroring, 'single', 'AxROM starts on the lower 1 KiB nametable page');
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.nametablePage, 0);
  assert.equal(mapper.cpuRead(0x8000), prg[0]);
  assert.equal(mapper.cpuRead(0xffff), prg[0x7fff]);
  mapper.cpuWrite(0x8000, 0x02);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.nametablePage, 0);
  assert.equal(mapper.mirroring, 'single');
  assert.equal(mapper.cpuRead(0x8000), prg[2 * 0x8000]);
  assert.equal(mapper.cpuRead(0xffff), prg[3 * 0x8000 - 1]);

  // Bit 4 selects the upper 1 KiB page; bits 0-2 still choose the PRG bank.
  mapper.cpuWrite(0xc000, 0x13);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.nametablePage, 1);
  assert.equal(mapper.mirroring, 'single-high');
  assert.deepEqual(mirroringChanges, ['single-high']);
  assert.equal(mapper.cpuRead(0x8000), prg[3 * 0x8000]);
  mapper.cpuWrite(0xffff, 0x00);
  assert.equal(mapper.mirroring, 'single');
  assert.deepEqual(mirroringChanges, ['single-high', 'single']);

  // Higher register bits are ignored; bank numbers wrap modulo the ROM size.
  mapper.cpuWrite(0x8000, 0xef);
  assert.equal(mapper.prgBank, 7 % 4);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.nametablePage, 0);

  // No PRG RAM on AxROM.
  mapper.cpuWrite(0x6000, 0xaa);
  assert.equal(mapper.cpuRead(0x6000), 0);
  assert.equal(mapper.cpuRead(0x7fff), 0);

  // CHR RAM is 8 KiB, not bankswitched.
  mapper.ppuWrite(0x0010, 0xde);
  mapper.ppuWrite(0x1fff, 0xad);
  assert.equal(mapper.ppuRead(0x0010), 0xde);
  assert.equal(mapper.ppuRead(0x1fff), 0xad);
  assert.equal(mapper.ppuRead(0x2010), 0xde, 'PPU address is masked to 8 KiB');

  // Save state restores bank, nametable page and mirroring.
  mapper.cpuWrite(0x8000, 0x11);
  const state = mapper.saveState();
  const fresh = new Mapper7(cartridge);
  const freshChanges = [];
  fresh.onMirroring = (m) => freshChanges.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 1);
  assert.equal(fresh.nametablePage, 1);
  assert.equal(fresh.mirroring, 'single-high');
  assert.deepEqual(freshChanges, ['single-high']);
});

test('AxROM (mapper 7): fixed CHR ROM works and invalid PRG sizes are rejected', () => {
  const chr = patternChr(8192, 0x2000);
  const cartridge = cartridgeFor({ mapper: 7, prg: patternPrg(32768, 0x8000), chr });
  const mapper = new Mapper7(cartridge);
  assert.equal(mapper.ppuRead(0x0123), chr[0x0123]);
  mapper.ppuWrite(0x0123, 0x55);
  assert.equal(mapper.ppuRead(0x0123), chr[0x0123], 'CHR ROM ignores writes');

  assert.throws(
    () => new Mapper7(cartridgeFor({ mapper: 7, prg: new Uint8Array(16384), chr: new Uint8Array(0) })),
    /AxROM needs PRG ROM in 32 KiB banks/,
  );
});

// --- Mapper 9 --------------------------------------------------------------

test('MMC2 (mapper 9): switchable 8 KiB PRG bank, last three banks fixed, PRG RAM helper', () => {
  const prg = patternPrg(131072, 0x2000); // 16 x 8 KiB banks
  const chr = patternChr(32768, 0x1000); // 8 x 4 KiB banks
  const cartridge = cartridgeFor({ mapper: 9, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper9(cartridge);

  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.prgBankFor(0x8000), 0);
  assert.equal(mapper.prgBankFor(0xa000), 13);
  assert.equal(mapper.prgBankFor(0xc000), 14);
  assert.equal(mapper.prgBankFor(0xe000), 15);
  assert.equal(mapper.cpuRead(0x8000), prg[0]);
  assert.equal(mapper.cpuRead(0x9fff), prg[0x1fff]);
  assert.equal(mapper.cpuRead(0xa000), prg[13 * 0x2000]);
  assert.equal(mapper.cpuRead(0xbfff), prg[13 * 0x2000 + 0x1fff]);
  assert.equal(mapper.cpuRead(0xc000), prg[14 * 0x2000]);
  assert.equal(mapper.cpuRead(0xe000), prg[15 * 0x2000]);

  mapper.cpuWrite(0xa000, 5);
  assert.equal(mapper.prgBank, 5);
  assert.equal(mapper.cpuRead(0x8000), prg[5 * 0x2000]);
  assert.equal(mapper.cpuRead(0x9fff), prg[5 * 0x2000 + 0x1fff]);
  assert.equal(mapper.cpuRead(0xa000), prg[13 * 0x2000], 'fixed area does not change');
  mapper.cpuWrite(0xafff, 0x0f);
  assert.equal(mapper.cpuRead(0x8000), prg[15 * 0x2000], 'only bits 0-3 are decoded');
  mapper.cpuWrite(0xa123, 0xf3);
  assert.equal(mapper.prgBank, 3, 'mirror of $A000-$AFFF');

  // PRG RAM helper ($6000-$7FFF).
  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0x7fff, 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assert.equal(mapper.cpuRead(0x7fff), 0xa5);
});

test('MMC2 (mapper 9): CHR latches trigger on $0FD8/$0FE8 and $1FD8-$1FDF/$1FE8-$1FEF after the read', () => {
  const prg = patternPrg(131072, 0x2000);
  const chr = patternChr(32768, 0x1000);
  const cartridge = cartridgeFor({ mapper: 9, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper9(cartridge);

  // Reset: both latches are $FE (index 1); bank registers start at 0.
  assert.equal(mapper.leftLatch, 1);
  assert.equal(mapper.rightLatch, 1);
  mapper.cpuWrite(0xb000, 2); // left $FD
  mapper.cpuWrite(0xc000, 3); // left $FE
  mapper.cpuWrite(0xd000, 4); // right $FD
  mapper.cpuWrite(0xe000, 5); // right $FE

  const byteInBank = (bank, address) => chr[(bank * 0x1000 + (address & 0x0fff)) % chr.length];
  assert.equal(mapper.ppuRead(0x0000), byteInBank(3, 0x0000), 'left reset latch uses $FE bank');
  assert.equal(mapper.ppuRead(0x1000), byteInBank(5, 0x1000), 'right reset latch uses $FE bank');

  // Left latch: only exact $0FD8 / $0FE8 trigger, after returning the old bank byte.
  mapper.ppuRead(0x0fd0);
  mapper.ppuRead(0x0fd9);
  assert.equal(mapper.leftLatch, 1, '$0FD0/$0FD9 do not trigger latch 0');
  const triggerFd = mapper.ppuRead(0x0fd8);
  assert.equal(triggerFd, byteInBank(3, 0x0fd8), 'triggering read uses old $FE bank');
  assert.equal(mapper.leftLatch, 0, '$0FD8 switches latch 0 to $FD');
  assert.equal(mapper.ppuRead(0x0000), byteInBank(2, 0x0000), 'subsequent left reads use $FD bank');
  const triggerFe = mapper.ppuRead(0x0fe8);
  assert.equal(triggerFe, byteInBank(2, 0x0fe8), 'second trigger still uses old $FD bank');
  assert.equal(mapper.leftLatch, 1, '$0FE8 switches latch 0 back to $FE');
  assert.equal(mapper.ppuRead(0x0000), byteInBank(3, 0x0000));

  // Right latch: $1FD8-$1FDF and $1FE8-$1FEF ranges trigger.
  mapper.ppuRead(0x1fd0);
  mapper.ppuRead(0x1fe0);
  assert.equal(mapper.rightLatch, 1, 'addresses outside the ranges do not trigger latch 1');
  const rightTrigger = mapper.ppuRead(0x1fd8);
  assert.equal(rightTrigger, byteInBank(5, 0x1fd8), 'right trigger read uses old bank');
  assert.equal(mapper.rightLatch, 0);
  assert.equal(mapper.ppuRead(0x1fff), byteInBank(4, 0x1fff));
  mapper.ppuRead(0x1fdf);
  assert.equal(mapper.rightLatch, 0, '$1FDF keeps latch 1 at $FD');
  const rightBack = mapper.ppuRead(0x1fe8);
  assert.equal(rightBack, byteInBank(4, 0x1fe8));
  assert.equal(mapper.rightLatch, 1);
  assert.equal(mapper.ppuRead(0x1fff), byteInBank(5, 0x1fff));
  mapper.ppuRead(0x1fef);
  assert.equal(mapper.rightLatch, 1, '$1FEF keeps latch 1 at $FE');
  mapper.ppuRead(0x1fe8);
  assert.equal(mapper.rightLatch, 1);
  // Left table triggers must not change the right latch and vice versa.
  mapper.ppuRead(0x0fd8);
  assert.equal(mapper.leftLatch, 0);
  assert.equal(mapper.rightLatch, 1);
  mapper.ppuRead(0x1fd8);
  assert.equal(mapper.rightLatch, 0);
  assert.equal(mapper.leftLatch, 0);
});

test('MMC2 (mapper 9): mirroring register, four-screen override, CHR RAM mapping and save state', () => {
  const prg = patternPrg(65536, 0x2000);
  const chr = patternChr(16384, 0x1000);
  const cartridge = cartridgeFor({ mapper: 9, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper9(cartridge);
  const changes = [];
  mapper.onMirroring = (m) => changes.push(m);

  mapper.cpuWrite(0xf000, 0x01);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xffff, 0x00);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, ['horizontal', 'vertical']);

  // Four-screen header layout stays until the first $F000 write overrides it.
  const fourCart = cartridgeFor({ mapper: 9, prg, chr, fourScreen: true, mirroring: 'horizontal' });
  assert.equal(fourCart.mirroring, 'four');
  const fourMapper = new Mapper9(fourCart);
  assert.equal(fourMapper.mirroring, 'four');
  fourMapper.cpuWrite(0xf000, 0x01);
  assert.equal(fourMapper.mirroring, 'horizontal');

  // Save state roundtrip.
  mapper.cpuWrite(0xa000, 7);
  mapper.cpuWrite(0xb000, 1);
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xd000, 3);
  mapper.cpuWrite(0xe000, 4);
  mapper.ppuRead(0x0fd8); // leftLatch = 0
  mapper.ppuRead(0x1fe8); // rightLatch = 1
  mapper.cpuWrite(0xf000, 0);
  const state = mapper.saveState();
  const fresh = new Mapper9(cartridge);
  const freshChanges = [];
  fresh.onMirroring = (m) => freshChanges.push(m);
  fresh.loadState(state);
  assert.equal(fresh.prgBank, 7);
  assert.deepEqual(Array.from(fresh.leftBanks), [1, 2]);
  assert.deepEqual(Array.from(fresh.rightBanks), [3, 4]);
  assert.equal(fresh.leftLatch, 0);
  assert.equal(fresh.rightLatch, 1);
  assert.equal(fresh.mirroring, 'vertical');
  assert.deepEqual(freshChanges, ['vertical']);
  assert.equal(fresh.cpuRead(0x8000), prg[7 * 0x2000]);
  const byteInBank = (bank, address) => chr[(bank * 0x1000 + (address & 0x0fff)) % chr.length];
  assert.equal(fresh.ppuRead(0x0000), byteInBank(1, 0x0000));
  assert.equal(fresh.ppuRead(0x1000), byteInBank(4, 0x1000));

  // CHR RAM uses the same latched 4 KiB bank windows; writes do not touch latches.
  const ramCart = cartridgeFor({ mapper: 9, prg, chr: new Uint8Array(0), mirroring: 'vertical' });
  assert.equal(ramCart.hasChrRam, true);
  const ramMapper = new Mapper9(ramCart);
  ramMapper.cpuWrite(0xb000, 0);
  ramMapper.cpuWrite(0xc000, 1);
  ramMapper.cpuWrite(0xd000, 2);
  ramMapper.cpuWrite(0xe000, 3);
  assert.equal(ramMapper.leftLatch, 1);
  ramMapper.ppuWrite(0x0010, 0xab);
  assert.equal(ramMapper.ppuRead(0x0010), 0xab);
  assert.equal(ramCart.chrRam[0x1000 + 0x10], 0xab, 'written through the $FE left bank');
  ramMapper.ppuRead(0x0fd8); // switch latch 0 to $FD after reading
  assert.equal(ramMapper.leftLatch, 0);
  ramMapper.ppuWrite(0x0010, 0xcd);
  assert.equal(ramCart.chrRam[0x10], 0xcd);
  assert.equal(ramMapper.ppuRead(0x0010), 0xcd);
  assert.equal(ramMapper.rightLatch, 1, 'writes never trigger the right latch');

  // Invalid PRG/CHR sizes are rejected.
  assert.throws(
    () => new Mapper9(cartridgeFor({ mapper: 9, prg: new Uint8Array(16384), chr: new Uint8Array(16384) })),
    /MMC2 needs at least 32 KiB PRG ROM in 8 KiB banks/,
  );
  const parsed = parseInes(makeInesRom({ mapper: 9, prg, chr: new Uint8Array(8192) }));
  parsed.chrRom = new Uint8Array(2048);
  parsed.chrRomSize = 2048;
  assert.throws(() => new Mapper9(new NesCartridge(parsed)), /MMC2 needs CHR ROM in 4 KiB banks or CHR RAM/);
});
