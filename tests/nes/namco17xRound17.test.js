import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper215,
  UNL8237_DATA_LUTS,
  SUGAR_SOFTEC_OUTER_RESET,
  SUGAR_SOFTEC_LEGACY_ALIASES,
} from '../../systems/nes/Mapper215.js';
import { makeInesRom } from '../helpers/fixtures.js';

function patternPrg(banks) {
  const prg = new Uint8Array(banks * 0x2000);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 0x2000;
    for (let i = 0; i < 0x2000; i++) prg[base + i] = (bank + (i & 0x0f)) & 0xff;
    prg[base] = bank & 0xff;
    prg[base + 1] = (bank >> 8) & 0xff;
  }
  return prg;
}

function patternChr(banks) {
  const chr = new Uint8Array(banks * 0x400);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 0x400;
    for (let i = 0; i < 0x400; i++) chr[base + i] = (bank * 3 + i) & 0xff;
    chr[base] = bank & 0xff;
    chr[base + 1] = (bank >> 8) & 0xff;
  }
  return chr;
}

function cartridgeFor({
  mapper = 215,
  submapper = 0,
  nes2 = false,
  prg = patternPrg(64),
  chr = patternChr(512),
  mirroring = 'vertical',
  battery = false,
  prgRamShift = 0,
} = {}) {
  const rom = makeInesRom({
    mapper,
    submapper,
    nes2,
    prg,
    chr,
    mirroring,
    battery,
    prgRamShift,
  });
  return new NesCartridge(parseInes(rom));
}

function expectPrgBank(mapper, prg, address, bank) {
  assert.equal(
    mapper.cpuRead(address),
    prg[bank * 0x2000 + (address & 0x1fff)],
    `PRG $${address.toString(16)} -> bank ${bank}`,
  );
}

function expectChrBank(mapper, chr, address, bank) {
  assert.equal(
    mapper.ppuRead(address),
    chr[bank * 0x400 + (address & 0x3ff)],
    `CHR $${address.toString(16)} -> bank ${bank}`,
  );
}

test('Mapper 215: legacy $6000/$6001/$6007 aliases are writes-only and exact', () => {
  assert.deepEqual(SUGAR_SOFTEC_LEGACY_ALIASES, { 0x6000: 0, 0x6001: 1, 0x6007: 2 });

  const cart = cartridgeFor();
  const mapper = new Mapper215(cart);

  // Reads at $6000-$7FFF stay ordinary PRG-RAM reads, not register readback.
  mapper.cpuWrite(0x5000, 0x12);
  mapper.cpuWrite(0x5001, 0x34);
  assert.equal(Array.from(mapper.exRegs).join(','), '18,52,0');
  assert.equal(mapper.cpuRead(0x6000), 0x00);
  assert.equal(mapper.cpuRead(0x6001), 0x00);
  assert.equal(mapper.cpuRead(0x6007), 0x00);

  // Only exact legacy addresses alias $5000/$5001/$5007.
  mapper.cpuWrite(0x6002, 0x5a);
  mapper.cpuWrite(0x6008, 0x8f);
  mapper.cpuWrite(0x6800, 0x71);
  assert.deepEqual(Array.from(mapper.exRegs), [0x12, 0x34, 0]);
  assert.equal(mapper.cpuRead(0x6002), 0x5a);
  assert.equal(mapper.cpuRead(0x6008), 0x8f);
  assert.equal(mapper.cpuRead(0x6800), 0x71);

  // Writes to the legacy addresses update the shared $5000/$5001/$5007 state.
  mapper.cpuWrite(0x6000, 0x8f);
  assert.deepEqual(Array.from(mapper.exRegs), [0x8f, 0x34, 0]);
  mapper.cpuWrite(0x6001, 0x2a);
  assert.deepEqual(Array.from(mapper.exRegs), [0x8f, 0x2a, 0]);
  mapper.cpuWrite(0x6007, 0xf4); // low three bits stored; PRG RAM gets raw $F4
  assert.deepEqual(Array.from(mapper.exRegs), [0x8f, 0x2a, 4]);
  // Existing PRG-RAM pass-through is preserved for aliased writes (BizHawk).
  assert.equal(mapper.cpuRead(0x6000), 0x8f);
  assert.equal(mapper.cpuRead(0x6001), 0x2a);
  assert.equal(mapper.cpuRead(0x6007), 0xf4);

  // The moved registers and legacy registers share one latch in both directions.
  mapper.cpuWrite(0x5000, 0x40);
  mapper.cpuWrite(0x5001, 0x11);
  mapper.cpuWrite(0x5007, 1);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x6001, 0x01);
  mapper.cpuWrite(0x6007, 0);
  assert.deepEqual(Array.from(mapper.exRegs), [0x00, 0x01, 0]);
  mapper.reset();
  assert.deepEqual(Array.from(mapper.exRegs), [0, SUGAR_SOFTEC_OUTER_RESET, 0]);

  // NES 2.0 with PRG-RAM disabled still decodes the register aliases.
  const nes2 = new Mapper215(cartridgeFor({ nes2: true }));
  nes2.openBus = () => 0xa5;
  nes2.cpuWrite(0x6000, 0x80 | 0x02);
  nes2.cpuWrite(0x6001, 0x01);
  assert.deepEqual(Array.from(nes2.exRegs), [0x82, 0x01, 0]);
  assert.equal(nes2.cpuRead(0x6000), 0xa5, 'disabled PRG RAM reads open bus');
});

test('Mapper 215: $6000/$6001/$6007 aliases drive PRG/CHR outer banking and scrambling', () => {
  const prg = patternPrg(64); // 512 KiB = 64 x 8 KiB banks
  const chr = patternChr(512); // 512 KiB = 512 x 1 KiB banks

  // $6001 -> $5001 outer PRG bank (256 KiB units), MMC3 inner R6 unchanged.
  const m = new Mapper215(cartridgeFor({ prg, chr }));
  m.cpuWrite(0x6001, 0x01);
  m.cpuWrite(0x8000, 0x06);
  m.cpuWrite(0x8001, 2);
  expectPrgBank(m, prg, 0x8000, 32 + 2);
  expectPrgBank(m, prg, 0xe000, 32 + 31);

  // $6001 also drives outer CHR A18-A19.
  m.cpuWrite(0x6001, 0x04);
  m.cpuWrite(0x8000, 0x02);
  m.cpuWrite(0x8001, 2);
  expectChrBank(m, chr, 0x1000, 256 + 2);

  // $6000 -> $5000 mode: M=1 NROM-128 bank 2 with PP=1 -> base (1<<4|2)<<1.
  const nrom = new Mapper215(cartridgeFor({ prg, chr }));
  nrom.cpuWrite(0x6001, 0x01);
  nrom.cpuWrite(0x6000, 0x80 | 0x02);
  const base = (((1 << 4) | 2) << 1) & 0x3f;
  expectPrgBank(nrom, prg, 0x8000, base);
  expectPrgBank(nrom, prg, 0xa000, base + 1);
  expectPrgBank(nrom, prg, 0xc000, base);
  expectPrgBank(nrom, prg, 0xe000, base + 1);

  // $6007 -> $5007 scramble mode 1: written $A000 is real $8000, $C000 is
  // real $8001. Data LUT maps the low bits to MMC3 register R6.
  const scrambled = new Mapper215(cartridgeFor({ prg, chr }));
  scrambled.cpuWrite(0x6001, 0x00); // clear outer bank so raw R6 bank is visible
  scrambled.cpuWrite(0x6007, 1);
  assert.equal(scrambled.exRegs[2], 1);
  const dataForR6 = UNL8237_DATA_LUTS[1].indexOf(6);
  scrambled.cpuWrite(0xa000, 0xc0 | dataForR6);
  assert.equal(scrambled.bankSelect & 7, 6);
  scrambled.cpuWrite(0xc000, 5);
  assert.equal(scrambled.bankRegs[6], 5);
  // bit 6 of bankSelect swaps R6 to $C000.
  expectPrgBank(scrambled, prg, 0xc000, 5);

  // Legacy aliases compose with UNL-8237A submapper 1 overlapping bits.
  const prg2 = patternPrg(256); // 2 MiB
  const chr2 = patternChr(2048); // 2 MiB
  const a = new Mapper215(cartridgeFor({ prg: prg2, chr: chr2, nes2: true, submapper: 1 }));
  assert.equal(a.is8237A, true);
  a.cpuWrite(0x6001, 0x0a);
  a.cpuWrite(0x8000, 0x06);
  a.cpuWrite(0x8001, 5);
  const prgBase = ((0x0a & 0x03) << 5) | ((0x0a & 0x08) << 4);
  expectPrgBank(a, prg2, 0x8000, prgBase + 5);
  a.cpuWrite(0x8000, 0x02);
  a.cpuWrite(0x8001, 3);
  const chrBase = (0x0a & 0x0e) << 7;
  expectChrBank(a, chr2, 0x1000, chrBase + 3);
});

test('Mapper 215: legacy alias state roundtrips through existing save-state fields', () => {
  const prg = patternPrg(64);
  const chr = patternChr(512);
  const cart = cartridgeFor({ prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper215(cart);

  // Configure entirely through legacy $6xxx aliases, with mode 1 scrambling.
  mapper.cpuWrite(0x6000, 0x40); // C=1
  mapper.cpuWrite(0x6001, 0x11); // PP=1, p=1 -> 128 KiB outer base 48
  mapper.cpuWrite(0x6007, 1);
  const dataForR6 = UNL8237_DATA_LUTS[1].indexOf(6);
  mapper.cpuWrite(0xa000, dataForR6);
  mapper.cpuWrite(0xc000, 7);
  expectPrgBank(mapper, prg, 0x8000, 48 + 7);
  mapper.cpuWrite(0x8001, 1); // mode 1: written $8001 maps to real $A000
  assert.equal(mapper.mirroring, 'horizontal');

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.deepEqual(state.exRegs, [0x40, 0x11, 1]);
  assert.equal(state.mirroring, 'horizontal');
  // Aliases share the original three exRegs entries; no extra save-state keys.
  assert.equal('legacyAliases' in state, false);

  // Mutate every latch through the $5xxx registers, then restore.
  mapper.cpuWrite(0x5000, 0);
  mapper.cpuWrite(0x5001, 0x02);
  mapper.cpuWrite(0x5007, 0);
  mapper.cpuWrite(0xa001, 0); // mode 0: $A001 selects mirroring
  assert.notDeepEqual(mapper.saveState().exRegs, state.exRegs);

  const restored = new Mapper215(cart);
  const mirrors = [];
  restored.onMirroring = (value) => mirrors.push(value);
  restored.loadState(state);
  assert.deepEqual(Array.from(restored.exRegs), [0x40, 0x11, 1]);
  assert.equal(restored.mirroring, 'horizontal');
  assert.deepEqual(mirrors, ['horizontal']);
  expectPrgBank(restored, prg, 0x8000, 48 + 7);
  assert.deepEqual(restored.saveState(), state);

  // Legacy writes still update the restored registers.
  restored.cpuWrite(0x6001, 0x01);
  restored.cpuWrite(0x6007, 0);
  assert.deepEqual(Array.from(restored.exRegs), [0x40, 0x01, 0]);
  restored.cpuWrite(0x8000, 0x06);
  restored.cpuWrite(0x8001, 2);
  // $6001 = $01: PP=1, p=0 -> outer base 32, C=1 keeps A13-A16 -> bank 34.
  expectPrgBank(restored, prg, 0x8000, 32 + 2);

  // Old R16-style state (exactly the same three exRegs fields) still loads.
  const oldState = JSON.parse(JSON.stringify(restored.saveState()));
  oldState.exRegs = [0x00, 0x00, 0];
  const oldRestored = new Mapper215(cart);
  oldRestored.loadState(oldState);
  assert.deepEqual(Array.from(oldRestored.exRegs), [0, 0, 0]);
  expectPrgBank(oldRestored, prg, 0xe000, 31);
});
