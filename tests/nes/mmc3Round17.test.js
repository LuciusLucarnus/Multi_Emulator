import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper4, createMapper } from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor({
  mapper = 4,
  submapper = 0,
  nes2 = false,
  prg = new Uint8Array(65536),
  chr = new Uint8Array(16384),
  mirroring = 'vertical',
  fourScreen = false,
  battery = false,
} = {}) {
  return new NesCartridge(parseInes(makeInesRom({
    mapper,
    submapper,
    nes2,
    prg,
    chr,
    mirroring,
    fourScreen,
    battery,
  })));
}

// 256 KiB PRG (32 x 8 KiB) and 256 KiB CHR (256 x 1 KiB). Every bank is
// filled with its own file bank number so reads reveal the physical bank.
function t9552Cartridge(options = {}) {
  const prgSize = 0x40000;
  const chrSize = 0x40000;
  const prg = new Uint8Array(prgSize);
  for (let bank = 0; bank < prgSize / 0x2000; bank++) {
    prg.fill(bank & 0xff, bank * 0x2000, (bank + 1) * 0x2000);
  }
  const chr = new Uint8Array(chrSize);
  for (let bank = 0; bank < chrSize / 0x400; bank++) {
    chr.fill(bank & 0xff, bank * 0x400, (bank + 1) * 0x400);
  }
  return cartridgeFor({
    nes2: true,
    submapper: 5,
    prg,
    chr,
    ...options,
  });
}

function mapperFor(options = {}) {
  return new Mapper4(cartridgeFor(options));
}

// NESdev T9552 tables for submapper 5 files ($02 bank order): for each $5000
// pattern, the list maps MMC3 output lines (PRG A14-A17 / CHR A12-A17) to
// ROM file address lines. Pattern 2 is the identity; PRG pattern 6 aliases 2.
// These output->file mappings are the inverse of the wiki's file-order
// columns and match MAME's bitswap implementation for the T9552 board.
const PRG_LINES = [
  [17, 16, 14, 15], // pattern 0/4
  [16, 17, 15, 14], // pattern 1/5
  [14, 15, 16, 17], // pattern 2/6
  [15, 14, 17, 16], // pattern 3/7
];
const CHR_LINES = [
  [13, 17, 16, 12, 14, 15], // pattern 0
  [15, 14, 12, 13, 17, 16], // pattern 1
  [12, 13, 14, 15, 16, 17], // pattern 2
  [14, 15, 13, 17, 12, 16], // pattern 3
  [16, 13, 17, 12, 15, 14], // pattern 4
  [13, 17, 12, 14, 15, 16], // pattern 5
  [16, 12, 14, 15, 13, 17], // pattern 6
  [12, 16, 17, 13, 14, 15], // pattern 7
];

function selectPrgBank(mapper, bank) {
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, bank);
}

function selectChrBank(mapper, bank) {
  // R2 with CHR inversion clear maps 1 KiB at PPU $1000-$13FF.
  mapper.cpuWrite(0x8000, 2);
  mapper.cpuWrite(0x8001, bank);
}

test('Mapper 4 submapper 5 is accepted as MMC3 + T9552; other submitters are unchanged', () => {
  const cart = t9552Cartridge();
  const mapper = createMapper(cart);
  assert.ok(mapper instanceof Mapper4);
  assert.equal(mapper.name, 'MMC3');
  assert.equal(mapper.submapper, 5);
  // The MMC3 core stays standard Sharp (new-style IRQ); T9552 is an add-on.
  assert.equal(mapper.mmc3Variant, 'standard');
  assert.equal(mapper.isMmc6, false);
  assert.equal(mapper.isT9552, true);
  assert.equal(mapper.t9552Register, 0, 'T9552 powers on with pattern 0');

  for (const submapper of [0, 1, 2, 3, 4]) {
    const other = createMapper(cartridgeFor({ nes2: true, submapper }));
    assert.equal(other.isT9552, false, `submapper ${submapper} has no T9552`);
  }
  // Unknown NES 2.0 submitters still fall back to standard MMC3 without T9552.
  for (const submapper of [6, 15]) {
    const fallback = createMapper(cartridgeFor({ nes2: true, submapper }));
    assert.ok(fallback instanceof Mapper4);
    assert.equal(fallback.name, 'MMC3');
    assert.equal(fallback.mmc3Variant, 'standard');
    assert.equal(fallback.isT9552, false);
  }
  // Plain iNES has no submapper; $5000 must remain unused.
  assert.equal(mapperFor({ nes2: false }).isT9552, false);
});

test('Mapper 4 submapper 5: $5000 (mirrored through $5FFF) selects the pattern with 3 data bits', () => {
  const mapper = mapperFor({ nes2: true, submapper: 5 });
  mapper.cpuWrite(0x5000, 0x02);
  assert.equal(mapper.t9552Register, 2);
  mapper.cpuWrite(0x5fff, 0xff);
  assert.equal(mapper.t9552Register, 7, 'only D0-D2 are connected and mirrored');
  mapper.cpuWrite(0x5123, 0xfa);
  assert.equal(mapper.t9552Register, 2, 'high data bits are ignored');
  mapper.cpuWrite(0x5000, 0x06);
  assert.equal(mapper.t9552Register, 6);

  // Addresses outside $5000-$5FFF do not touch the T9552 register.
  mapper.cpuWrite(0x4fff, 0x01);
  mapper.cpuWrite(0x6000, 0x01);
  mapper.cpuWrite(0x8000, 0x01);
  assert.equal(mapper.t9552Register, 6);

  // Reset restores the power-on pattern 0 and clears MMC3 banking.
  selectPrgBank(mapper, 2);
  mapper.reset();
  assert.equal(mapper.t9552Register, 0);
  assert.equal(mapper.bankSelect, 0);
  assert.equal(mapper.bankRegs[6], 0);
  mapper.cpuWrite(0x5000, 0x02);
  assert.equal(mapper.t9552Register, 2);

  // Other submitters ignore $5000 completely.
  const sharp = mapperFor({ nes2: true, submapper: 0 });
  sharp.cpuWrite(0x5000, 0x02);
  assert.equal(sharp.t9552Register, 0);
  assert.equal(sharp.isT9552, false);
});

test('Mapper 4 submapper 5: PRG A14-A17 scrambling follows all four T9552 patterns', () => {
  const mapper = new Mapper4(t9552Cartridge());
  for (let pattern = 0; pattern < 4; pattern++) {
    mapper.cpuWrite(0x5000, pattern);
    assert.equal(mapper.t9552Register & 0x03, pattern);
    for (let i = 0; i < 4; i++) {
      const outputBank = 1 << (i + 1); // output line A14+i in 8 KiB bank units
      const expectedBank = 1 << (PRG_LINES[pattern][i] - 13);
      selectPrgBank(mapper, outputBank);
      assert.equal(
        mapper.prgBankFor(0x8000),
        expectedBank,
        `pattern ${pattern}, output line PRG A${14 + i}`,
      );
      assert.equal(
        mapper.cpuRead(0x8000),
        expectedBank,
        `pattern ${pattern}, CPU read uses the scrambled file bank`,
      );
    }
  }

  // $02 is the canonical file order and therefore the identity for PRG.
  mapper.cpuWrite(0x5000, 0x02);
  for (let i = 0; i < 4; i++) {
    const outputBank = 1 << (i + 1);
    selectPrgBank(mapper, outputBank);
    assert.equal(mapper.prgBankFor(0x8000), outputBank);
    assert.equal(mapper.cpuRead(0x8000), outputBank);
  }

  // Bit 2 only affects CHR: $06 keeps PRG pattern 2 (identity) and selects
  // CHR pattern 6.
  mapper.cpuWrite(0x5000, 0x06);
  selectPrgBank(mapper, 0x02);
  assert.equal(mapper.prgBankFor(0x8000), 0x02);

  // Both 8 KiB PRG modes use the scrambled register bank; fixed banks stay
  // fixed when all their address bits are set (256 KiB board).
  mapper.cpuWrite(0x5000, 0x00);
  selectPrgBank(mapper, 0x02);
  assert.equal(mapper.prgBankFor(0x8000), 0x10);
  mapper.cpuWrite(0x8000, 0x46); // mode swap, R6 selected
  assert.equal(mapper.prgBankFor(0x8000), 30, 'fixed second-to-last bank');
  assert.equal(mapper.prgBankFor(0xc000), 0x10, 'switched R6 bank is scrambled');
  assert.equal(mapper.cpuRead(0xc000), 0x10);
  // R7 is also scrambled and ignores the PRG mode bit.
  mapper.cpuWrite(0x8000, 0x07);
  mapper.cpuWrite(0x8001, 0x04); // output A15 -> pattern 0 file A16 (0x08)
  assert.equal(mapper.prgBankFor(0xa000), 0x08);
  assert.equal(mapper.cpuRead(0xa000), 0x08);
});

test('Mapper 4 submapper 5: CHR A12-A17 scrambling follows all eight T9552 patterns', () => {
  const mapper = new Mapper4(t9552Cartridge());
  for (let pattern = 0; pattern < 8; pattern++) {
    mapper.cpuWrite(0x5000, pattern);
    for (let i = 0; i < 6; i++) {
      const outputBank = 1 << (i + 2); // output line A12+i in 1 KiB bank units
      const expectedBank = 1 << (CHR_LINES[pattern][i] - 10);
      selectChrBank(mapper, outputBank);
      assert.equal(
        mapper.chrBankFor(0x1000),
        expectedBank,
        `pattern ${pattern}, output line CHR A${12 + i}`,
      );
      assert.equal(
        mapper.ppuRead(0x1000),
        expectedBank,
        `pattern ${pattern}, PPU read uses the scrambled file bank`,
      );
    }
  }

  // $02 is the canonical file order and therefore the identity for CHR.
  mapper.cpuWrite(0x5000, 0x02);
  for (let i = 0; i < 6; i++) {
    const outputBank = 1 << (i + 2);
    selectChrBank(mapper, outputBank);
    assert.equal(mapper.chrBankFor(0x1000), outputBank);
    assert.equal(mapper.ppuRead(0x1000), outputBank);
  }

  // CHR A10/A11 (bank bits 0-1) are not wired through the T9552.
  mapper.cpuWrite(0x5000, 0x00); // CHR A12 -> file A13 (bank bit 3)
  selectChrBank(mapper, 0x05); // bits 0 and 2 set
  assert.equal(mapper.chrBankFor(0x1000), 0x09);
  assert.equal(mapper.ppuRead(0x1000), 0x09);

  // Pattern 6 aliases PRG pattern 2 but scrambles CHR: A12 -> A16 (bit 6).
  mapper.cpuWrite(0x5000, 0x06);
  selectChrBank(mapper, 0x04);
  assert.equal(mapper.chrBankFor(0x1000), 0x40);
  assert.equal(mapper.ppuRead(0x1000), 0x40);

  // The selected CHR bank also applies to the upper/other CHR mode region.
  mapper.cpuWrite(0x8000, 0x80 | 2); // CHR inversion set, R2 at $0000-$03FF
  mapper.cpuWrite(0x8001, 0x04);
  assert.equal(mapper.chrBankFor(0x0000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x40);
});

test('Mapper 4 submapper 5 keeps standard MMC3 mirroring, IRQ and PRG RAM protection', () => {
  const mapper = new Mapper4(t9552Cartridge({ mirroring: 'vertical', battery: true }));
  mapper.openBus = () => 0xa5;

  // NES 2.0 non-MMC6 PRG RAM: reset disabled, $A001 enable/write-protect.
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  mapper.cpuWrite(0x6000, 0x11);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  mapper.cpuWrite(0xa001, 0x80);
  mapper.cpuWrite(0x6000, 0x11);
  mapper.cpuWrite(0x7fff, 0x22);
  assert.equal(mapper.cpuRead(0x6000), 0x11);
  assert.equal(mapper.cpuRead(0x7fff), 0x22);
  mapper.cpuWrite(0xa001, 0xc0);
  mapper.cpuWrite(0x6000, 0x99);
  assert.equal(mapper.cpuRead(0x6000), 0x11);

  // Mirroring register and $A000 bit 3 four-screen still work normally.
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xa000, 0x01);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa000, 0x08);
  assert.equal(mapper.mirroring, 'four');
  mapper.cpuWrite(0xa000, 0x00);
  assert.equal(mapper.mirroring, 'vertical');

  // Standard Sharp new-style IRQ: latch 0 re-fires on every A12 rising edge.
  const rise = () => {
    mapper.ppuRead(0x0000);
    mapper.ppuRead(0x1000);
  };
  mapper.cpuWrite(0xc000, 0);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  rise();
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqLine, false);
  mapper.cpuWrite(0xe001, 0);
  rise();
  assert.equal(mapper.irqLine, true, 'latch 0 repeats unlike NEC submapper 4');
  mapper.cpuWrite(0xe000, 0);

  // IRQ counter works independently of the current T9552 pattern.
  mapper.cpuWrite(0x5000, 0x07);
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  rise();
  assert.equal(mapper.irqCounter, 2);
  assert.equal(mapper.irqLine, false);
  rise();
  assert.equal(mapper.irqCounter, 1);
  rise();
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true);
});

test('Mapper 4 submapper 5 save/load preserves the T9552 pattern and resumed banking', () => {
  const mapper = new Mapper4(t9552Cartridge());
  mapper.cpuWrite(0x5000, 0x05); // PRG pattern 1, CHR pattern 5
  selectPrgBank(mapper, 0x02); // A14 -> file A16 (0x08) in PRG pattern 1
  selectChrBank(mapper, 0x04); // A12 -> file A13 (0x08) in CHR pattern 5
  mapper.cpuWrite(0xa001, 0x80);
  mapper.cpuWrite(0x6000, 0x42);
  assert.equal(mapper.prgBankFor(0x8000), 0x08);
  assert.equal(mapper.cpuRead(0x8000), 0x08);
  assert.equal(mapper.chrBankFor(0x1000), 0x08);
  assert.equal(mapper.ppuRead(0x1000), 0x08);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.t9552Register, 0x05);

  const restored = new Mapper4(mapper.cartridge);
  restored.loadState(state);
  assert.equal(restored.t9552Register, 0x05);
  assert.equal(restored.prgBankFor(0x8000), 0x08);
  assert.equal(restored.cpuRead(0x8000), 0x08);
  assert.equal(restored.chrBankFor(0x1000), 0x08);
  assert.equal(restored.ppuRead(0x1000), 0x08);
  assert.equal(restored.cpuRead(0x6000), 0x42);
  assert.deepEqual(restored.saveState(), mapper.saveState());

  // Missing/forged T9552 fields fall back to pattern 0 and mask to 3 bits.
  const legacy = new Mapper4(t9552Cartridge());
  const legacyState = { ...state };
  delete legacyState.t9552Register;
  legacy.loadState(legacyState);
  assert.equal(legacy.t9552Register, 0);
  assert.equal(legacy.prgBankFor(0x8000), 0x10, 'pattern 0 resumes scrambled');
  const forged = new Mapper4(t9552Cartridge());
  forged.loadState({ ...state, t9552Register: 0xff });
  assert.equal(forged.t9552Register, 7);

  // Non-T9552 states do not grow a T9552 field.
  const sharp = mapperFor({ nes2: true, submapper: 0 });
  assert.equal('t9552Register' in sharp.saveState(), false);
});
