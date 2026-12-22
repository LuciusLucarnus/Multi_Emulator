import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper4, createMapper } from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

function mmc6Cartridge(extra = {}) {
  return cartridgeFor({
    mapper: 4,
    submapper: 1,
    nes2: true,
    prg: new Uint8Array(65536),
    chr: new Uint8Array(16384),
    ...extra,
  });
}

test('MMC6 detection: only NES 2.0 mapper 4 submapper 1 selects MMC6; other headers stay MMC3', () => {
  const mmc6 = createMapper(mmc6Cartridge());
  assert.ok(mmc6 instanceof Mapper4);
  assert.equal(mmc6.isMmc6, true);
  assert.equal(mmc6.name, 'MMC6');
  assert.equal(mmc6.mmc6Ram.length, 1024);

  const plain = createMapper(cartridgeFor({
    mapper: 4,
    prg: new Uint8Array(65536),
    chr: new Uint8Array(16384),
  }));
  assert.equal(plain instanceof Mapper4, true);
  assert.equal(plain.isMmc6, false);
  assert.equal(plain.name, 'MMC3');
  assert.equal(plain.mmc6Ram, null);

  for (const submapper of [0, 2, 3, 4]) {
    const other = new Mapper4(cartridgeFor({
      mapper: 4,
      submapper,
      nes2: true,
      prg: new Uint8Array(65536),
      chr: new Uint8Array(16384),
    }));
    assert.equal(other.isMmc6, false, `submapper ${submapper} is not MMC6`);
    assert.equal(other.name, 'MMC3');
  }
  // A plain iNES header cannot signal MMC6 (submapper is not encoded).
  const misleading = new Mapper4(cartridgeFor({
    mapper: 4,
    submapper: 1,
    nes2: false,
    prg: new Uint8Array(65536),
    chr: new Uint8Array(16384),
  }));
  assert.equal(misleading.isMmc6, false);
  assert.equal(misleading.name, 'MMC3');
});

test('MMC6 PRG RAM: 1 KiB mirrored at $7000-$7FFF, $6000-$6FFF open bus, protection bits and enable bit', () => {
  const mapper = new Mapper4(mmc6Cartridge({ mirroring: 'vertical' }));
  mapper.openBus = () => 0xa5;

  // Reset: PRG RAM disabled via $8000 bit 5; all reads open bus, writes ignored.
  assert.equal(mapper.cpuRead(0x6000), 0xa5, '$6000-$6FFF is open bus');
  assert.equal(mapper.cpuRead(0x7000), 0xa5, '$7000 open bus while disabled');
  mapper.cpuWrite(0x6000, 0x99);
  mapper.cpuWrite(0x7000, 0x99);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  assert.equal(mapper.cpuRead(0x7000), 0xa5);

  // Enable PRG RAM via $8000 bit 5; protection bits still 0 -> open bus.
  mapper.cpuWrite(0x8000, 0x20);
  assert.equal(mapper.mmc6RamEnabled(), true);
  assert.equal(mapper.cpuRead(0x7000), 0xa5, 'no bank readable -> open bus');

  // $A001 bit 5/4 = bank 0 read/write; bits 7/6 = bank 1 read/write.
  mapper.cpuWrite(0xa001, 0x30); // bank 0 readable+writable, bank 1 disabled
  mapper.cpuWrite(0x7000, 0x11);
  mapper.cpuWrite(0x71ff, 0x22);
  mapper.cpuWrite(0x7400, 0x33); // mirror of bank 0 offset 0 (overwrites 0x11)
  mapper.cpuWrite(0x7200, 0x44); // bank 1 disabled: ignored
  assert.equal(mapper.cpuRead(0x7000), 0x33, 'write through the $7400 mirror lands in bank 0');
  assert.equal(mapper.cpuRead(0x71ff), 0x22);
  assert.equal(mapper.cpuRead(0x7400), 0x33);
  assert.equal(mapper.cpuRead(0x7800), 0x33, 'bank 0 mirrors every 1 KiB');
  assert.equal(mapper.cpuRead(0x7c00), 0x33);
  assert.equal(mapper.cpuRead(0x7200), 0x00, 'disabled bank reads 0 when only the other is readable');
  assert.equal(mapper.cpuRead(0x7600), 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0xa5, '$6000-$6FFF stays open bus');
  mapper.cpuWrite(0x6000, 0x99);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);

  // Bank 1 readable+writable, bank 0 readable only (write-protected).
  mapper.cpuWrite(0xa001, 0xe0);
  mapper.cpuWrite(0x7000, 0x55); // bank 0 write-protected: ignored
  mapper.cpuWrite(0x7210, 0x66); // bank 1 writable
  assert.equal(mapper.cpuRead(0x7000), 0x33, 'bank 0 write was ignored');
  assert.equal(mapper.cpuRead(0x7210), 0x66);
  assert.equal(mapper.cpuRead(0x7610), 0x66, 'bank 1 mirrors every 1 KiB');
  assert.equal(mapper.cpuRead(0x7a10), 0x66);
  assert.equal(mapper.cpuRead(0x7e10), 0x66);
  assert.equal(mapper.cpuRead(0x7200), 0x00);

  // Both readable but neither writable.
  mapper.cpuWrite(0xa001, 0xa0);
  mapper.cpuWrite(0x7010, 0x88);
  mapper.cpuWrite(0x7210, 0x88);
  assert.equal(mapper.cpuRead(0x7010), 0x00);
  assert.equal(mapper.cpuRead(0x7210), 0x66);

  // Write bits without read bits do not enable writes or reads.
  mapper.cpuWrite(0xa001, 0x50); // write-enable bits only
  assert.equal(mapper.cpuRead(0x7000), 0xa5, 'no read bank enabled -> open bus');
  mapper.cpuWrite(0x7000, 0x99);
  mapper.cpuWrite(0x7210, 0x99);
  assert.equal(mapper.cpuRead(0x7000), 0xa5);

  // All access enabled: both banks readable and writable simultaneously.
  mapper.cpuWrite(0xa001, 0xf0);
  mapper.cpuWrite(0x7000, 0xde);
  mapper.cpuWrite(0x7200, 0xad);
  assert.equal(mapper.cpuRead(0x7000), 0xde);
  assert.equal(mapper.cpuRead(0x7200), 0xad);

  // $A001 writes are ignored while disabled; disabling clears the protect bits.
  mapper.cpuWrite(0x8000, 0x00); // bit 5 clear -> PRG RAM disabled
  assert.equal(mapper.mmc6Protect, 0, 'disabling clears $A001');
  assert.equal(mapper.cpuRead(0x7000), 0xa5);
  mapper.cpuWrite(0xa001, 0xf0);
  assert.equal(mapper.mmc6Protect, 0, '$A001 writes ignored while disabled');
  mapper.cpuWrite(0x8000, 0x20); // re-enable: protection stays cleared
  assert.equal(mapper.cpuRead(0x7000), 0xa5, 'must write $A001 again after re-enable');
  mapper.cpuWrite(0xa001, 0xf0);
  assert.equal(mapper.cpuRead(0x7000), 0xde);
  // Bank-select changes with bit 5 still set preserve protection bits.
  mapper.cpuWrite(0x8000, 0x26);
  assert.equal(mapper.mmc6Protect, 0xf0);
  assert.equal(mapper.cpuRead(0x7200), 0xad);
});

test('MMC6 save state: protection bits, bank select and internal 1 KiB RAM roundtrip', () => {
  const cartridge = mmc6Cartridge();
  const mapper = new Mapper4(cartridge);
  mapper.openBus = () => 0x5a;
  mapper.cpuWrite(0x8000, 0x20);
  mapper.cpuWrite(0xa001, 0xf0);
  mapper.cpuWrite(0x7000, 0x12);
  mapper.cpuWrite(0x71ff, 0x34);
  mapper.cpuWrite(0x7200, 0x56);
  mapper.cpuWrite(0x73ff, 0x78);
  mapper.cpuWrite(0x8000, 0x66); // bit 5 still set, PRG swap mode, register 6
  mapper.cpuWrite(0x8001, 0x03);
  const state = mapper.saveState();
  assert.equal(state.mmc6Protect, 0xf0);
  assert.equal(state.mmc6Ram.length, 1024);

  const fresh = new Mapper4(cartridge);
  fresh.openBus = () => 0x5a;
  fresh.loadState(state);
  assert.equal(fresh.name, 'MMC6');
  assert.equal(fresh.mmc6Protect, 0xf0);
  assert.equal(fresh.bankSelect, 0x66);
  assert.equal(fresh.bankRegs[6], 0x03);
  assert.equal(fresh.cpuRead(0x7000), 0x12);
  assert.equal(fresh.cpuRead(0x71ff), 0x34);
  assert.equal(fresh.cpuRead(0x7200), 0x56);
  assert.equal(fresh.cpuRead(0x73ff), 0x78);
  assert.deepEqual(fresh.saveState(), state);

  // A legacy/empty MMC6 state defaults protection to 0 and clears RAM.
  fresh.loadState({ bankSelect: 0x20, bankRegs: new Array(8).fill(0), mirroring: 'vertical' });
  assert.equal(fresh.mmc6Protect, 0);
  assert.equal(fresh.cpuRead(0x7000), 0x5a);
});

test('MMC6 shares MMC3 banking, mirroring and IRQ behavior; plain MMC3 RAM stays unprotected', () => {
  const prg = new Uint8Array(65536);
  for (let i = 0; i < prg.length; i++) prg[i] = (Math.floor(i / 0x2000) * 0x10 + (i & 0xff)) & 0xff;
  const chr = new Uint8Array(16384);
  for (let bank = 0; bank < 16; bank++) chr.fill(0x20 + bank, bank * 1024, (bank + 1) * 1024);
  const mapper = new Mapper4(mmc6Cartridge({ prg, chr, mirroring: 'vertical' }));
  mapper.openBus = () => 0xa5;
  // Enable WRAM so the bank-select writes keep bit 5 set.
  mapper.cpuWrite(0x8000, 0x20 | 0x06);
  mapper.cpuWrite(0x8001, 0x02);
  assert.equal(mapper.prgBankFor(0x8000), 2);
  assert.equal(mapper.cpuRead(0x8000), prg[2 * 0x2000]);
  mapper.cpuWrite(0x8000, 0x20 | 0x40 | 0x06);
  assert.equal(mapper.prgBankFor(0x8000), 6, 'swapped mode fixes $8000 to second-last bank');
  assert.equal(mapper.prgBankFor(0xc000), 2);
  assert.equal(mapper.prgBankFor(0xe000), 7, 'last PRG bank fixed');
  mapper.cpuWrite(0x8000, 0x20 | 0x80 | 0x02);
  mapper.cpuWrite(0x8001, 0x03);
  mapper.cpuWrite(0x8000, 0x20 | 0x80 | 0x03);
  mapper.cpuWrite(0x8001, 0x05);
  assert.equal(mapper.ppuRead(0x0000), 0x23, 'inverted CHR mode uses R2 at $0000');
  assert.equal(mapper.ppuRead(0x1000), 0x20, 'R0 selects 2 KiB pair at $1000');

  const mirrorChanges = [];
  mapper.onMirroring = (value) => mirrorChanges.push(value);
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa000, 0);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(mirrorChanges, ['horizontal', 'vertical']);

  // A12 rising edges clock the shared MMC3 IRQ counter and acknowledge via $E000/$E001.
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  mapper.ppuRead(0x0000); // A12 low
  mapper.ppuRead(0x1000); // rise 1 -> reload 2 -> 2
  assert.equal(mapper.irqLine, false);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000); // rise 2 -> 1
  assert.equal(mapper.irqLine, false);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000); // rise 3 -> 0 -> IRQ
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqLine, false);

  // Plain iNES mapper 4 keeps the existing MMC3 8 KiB PRG-RAM behavior; its
  // $A001 register is not the MMC6 HhLl protection word.
  const mmc3 = new Mapper4(cartridgeFor({
    mapper: 4,
    prg: new Uint8Array(65536),
    chr: new Uint8Array(16384),
    mirroring: 'vertical',
  }));
  mmc3.cpuWrite(0x6000, 0x11);
  mmc3.cpuWrite(0x7fff, 0x22);
  assert.equal(mmc3.cpuRead(0x6000), 0x11);
  assert.equal(mmc3.cpuRead(0x7fff), 0x22);
  mmc3.cpuWrite(0xa001, 0x00); // would disable/clear MMC6 RAM, ignored on MMC3
  assert.equal(mmc3.cpuRead(0x6000), 0x11);
  assert.equal(mmc3.cpuRead(0x7fff), 0x22);
  assert.equal('mmc6Ram' in mmc3.saveState(), false);
  assert.equal('mmc6Protect' in mmc3.saveState(), false);
});
