import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper4, Nes, createMapper } from '../../systems/nes/index.js';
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

function mapperFor(options = {}) {
  return new Mapper4(cartridgeFor(options));
}

test('Mapper 4 NES 2.0 submitters 0-4 are accepted with their documented variants', () => {
  const expected = [
    [0, 'sharp', 'MMC3'],
    [1, 'mmc6', 'MMC6'],
    [2, 'hardwired', 'MMC3'],
    [3, 'mc-acc', 'MMC3'],
    [4, 'nec', 'MMC3'],
  ];
  for (const [submapper, variant, name] of expected) {
    const cart = cartridgeFor({ nes2: true, submapper });
    const mapper = createMapper(cart);
    assert.ok(mapper instanceof Mapper4, `submapper ${submapper} uses Mapper4`);
    assert.equal(mapper.name, name, `submapper ${submapper} name`);
    assert.equal(mapper.mmc3Variant, variant, `submapper ${submapper} variant`);
    assert.equal(mapper.submapper, submapper);
    assert.equal(mapper.isMmc6, submapper === 1);
  }
  // Other NES 2.0 submitters (e.g. 5 T9552 scrambling) fall back safely to
  // standard MMC3 behavior without rejecting the ROM.
  const fallback = createMapper(cartridgeFor({ nes2: true, submapper: 5 }));
  assert.equal(fallback.name, 'MMC3');
  assert.equal(fallback.mmc3Variant, 'standard');
});

test('Mapper 4 submapper 2: hard-wired mirroring ignores $A000 (including bit 3) and header four-screen', () => {
  const vertical = mapperFor({ nes2: true, submapper: 2, mirroring: 'vertical' });
  const changes = [];
  vertical.onMirroring = (value) => changes.push(value);
  assert.equal(vertical.mirroring, 'vertical');
  for (const value of [1, 0, 8, 9, 0xff]) vertical.cpuWrite(0xa000, value);
  assert.equal(vertical.mirroring, 'vertical', 'hard-wired vertical stays vertical');
  assert.deepEqual(changes, [], 'ignored writes do not notify the PPU');

  const horizontal = mapperFor({ nes2: true, submapper: 2, mirroring: 'horizontal' });
  horizontal.cpuWrite(0xa000, 0);
  horizontal.cpuWrite(0xa000, 8);
  assert.equal(horizontal.mirroring, 'horizontal');

  const four = mapperFor({ nes2: true, submapper: 2, fourScreen: true });
  assert.equal(four.mirroring, 'four');
  four.cpuWrite(0xa000, 0);
  four.cpuWrite(0xa000, 1);
  four.cpuWrite(0xa000, 8);
  assert.equal(four.mirroring, 'four', 'header four-screen board remains four-screen');
});

test('Mapper 4 $A000 bit 3 selects 4-screen mirroring and returns to bit-0 H/V', () => {
  const mapper = mapperFor({ nes2: true, submapper: 0, mirroring: 'vertical' });
  const changes = [];
  mapper.onMirroring = (value) => changes.push(value);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xa000, 0x08);
  assert.equal(mapper.mirroring, 'four');
  mapper.cpuWrite(0xa000, 0x09);
  assert.equal(mapper.mirroring, 'four', 'bit 0 is ignored while bit 3 is set');
  mapper.cpuWrite(0xa000, 0x01);
  assert.equal(mapper.mirroring, 'horizontal', 'clearing bit 3 uses bit 0');
  mapper.cpuWrite(0xa000, 0x00);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xa000, 0x08);
  assert.equal(mapper.mirroring, 'four');
  assert.deepEqual(changes, ['four', 'horizontal', 'vertical', 'four']);

  // Header four-screen cartridges stay four-screen and ignore $A000 writes.
  const headerFour = mapperFor({ nes2: true, submapper: 0, fourScreen: true });
  headerFour.cpuWrite(0xa000, 1);
  headerFour.cpuWrite(0xa000, 0);
  assert.equal(headerFour.mirroring, 'four');

  // Mirroring changes propagate through Nes to the PPU (4 KiB VRAM mode).
  const sys = new Nes(cartridgeFor({ nes2: true, submapper: 0, mirroring: 'vertical' }));
  assert.equal(sys.ppu.mirroring, 'vertical');
  sys.bus.write8(0xa000, 0x08);
  assert.equal(sys.mapper.mirroring, 'four');
  assert.equal(sys.ppu.mirroring, 'four');
  sys.bus.write8(0xa000, 0x01);
  assert.equal(sys.ppu.mirroring, 'horizontal');
  sys.bus.write8(0xa000, 0x00);
  assert.equal(sys.ppu.mirroring, 'vertical');
});

test('Mapper 4 submapper 3 (MC-ACC): A12 falling edges clock through the 8-step prescaler', () => {
  const mapper = mapperFor({ nes2: true, submapper: 3 });
  const high = () => mapper.ppuRead(0x1000);
  const low = () => mapper.ppuRead(0x0000);
  const fall = () => {
    high();
    low();
  };
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);

  high();
  assert.equal(mapper.mcAccPrescaler, 0, 'A12 high alone does not clock MC-ACC');
  low();
  assert.equal(mapper.mcAccPrescaler, 1);
  assert.equal(mapper.irqCounter, 2, 'first falling edge reloads');
  assert.equal(mapper.irqLine, false);

  for (let i = 0; i < 7; i++) fall();
  assert.equal(mapper.mcAccPrescaler, 0, 'eighth falling edge resets the prescaler');
  assert.equal(mapper.irqCounter, 2, 'no IRQ counter clock between prescaler pulses');
  for (let i = 0; i < 7; i++) fall();
  assert.equal(mapper.mcAccPrescaler, 7);
  assert.equal(mapper.irqCounter, 1);
  assert.equal(mapper.irqLine, false);
  fall(); // eighth falling edge resets prescaler
  assert.equal(mapper.mcAccPrescaler, 0);
  fall(); // next pulse clocks the counter 1 -> 0
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true, 'MC-ACC raises IRQ on a falling-edge pulse');
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqLine, false);

  // $C001 resets the pulse prescaler immediately (Mesen/NESdev MC-ACC rule).
  const resetMapper = mapperFor({ nes2: true, submapper: 3 });
  const rHigh = () => resetMapper.ppuRead(0x1000);
  const rLow = () => resetMapper.ppuRead(0x0000);
  resetMapper.cpuWrite(0xc000, 1);
  resetMapper.cpuWrite(0xc001, 0);
  resetMapper.cpuWrite(0xe001, 0);
  rHigh();
  rLow();
  assert.equal(resetMapper.mcAccPrescaler, 1);
  assert.equal(resetMapper.irqCounter, 1);
  rHigh();
  rLow();
  resetMapper.cpuWrite(0xc001, 0);
  assert.equal(resetMapper.mcAccPrescaler, 0, '$C001 resets the prescaler');
  assert.equal(resetMapper.irqReload, true);
  rHigh();
  rLow(); // first falling edge after reset reloads again
  assert.equal(resetMapper.mcAccPrescaler, 1);
  assert.equal(resetMapper.irqCounter, 1);
  assert.equal(resetMapper.irqLine, false);

  // MC-ACC uses new-style (Sharp-like) IRQs on latch 0.
  const zero = mapperFor({ nes2: true, submapper: 3 });
  zero.cpuWrite(0xc000, 0);
  zero.cpuWrite(0xc001, 0);
  zero.cpuWrite(0xe001, 0);
  zero.ppuRead(0x1000);
  zero.ppuRead(0x0000);
  assert.equal(zero.irqLine, true, 'latch 0 fires after the first prescaler pulse');
  zero.cpuWrite(0xe000, 0);
  zero.cpuWrite(0xe001, 0);
  for (let i = 0; i < 8; i++) {
    zero.ppuRead(0x1000);
    zero.ppuRead(0x0000);
  }
  assert.equal(zero.irqLine, true, 'latch 0 fires again after eight more falling edges');
});

test('Mapper 4 submapper 4 (NEC): old-style IRQ fires only on transition to zero', () => {
  const mapper = mapperFor({ nes2: true, submapper: 4 });
  const rise = () => {
    mapper.ppuRead(0x0000);
    mapper.ppuRead(0x1000);
  };
  mapper.cpuWrite(0xc000, 0);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  rise();
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true, 'manual reload to 0 produces one IRQ');
  mapper.cpuWrite(0xe000, 0);
  mapper.cpuWrite(0xe001, 0);
  // One clock clears the reload-flag lockout; the automatic 0 -> 0 reload
  // does not re-fire on old-style NEC MMC3.
  rise();
  assert.equal(mapper.irqLine, false, 'automatic 0 -> 0 reload does not re-fire on NEC MMC3');
  mapper.cpuWrite(0xc001, 0);
  rise();
  assert.equal(mapper.irqLine, true, '$C001 reload to 0 counts as a transition');
  mapper.cpuWrite(0xe000, 0);
  rise(); // clears the reload-flag lockout while IRQs are disabled

  // Decrementing from a non-zero counter still fires once at zero, then a
  // subsequent automatic reload of latch 2 returns to 2 without IRQ.
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  rise(); // reload 2
  assert.equal(mapper.irqCounter, 2);
  assert.equal(mapper.irqLine, false);
  rise(); // 2 -> 1
  assert.equal(mapper.irqCounter, 1);
  rise(); // 1 -> 0 -> IRQ
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xe000, 0);
  mapper.cpuWrite(0xe001, 0);
  rise(); // counter 0 -> reload 2
  assert.equal(mapper.irqCounter, 2);
  assert.equal(mapper.irqLine, false);

  // Contrast: Sharp MMC3 submapper 0 re-fires on every scanline with latch 0.
  const sharp = mapperFor({ nes2: true, submapper: 0 });
  const sharpRise = () => {
    sharp.ppuRead(0x0000);
    sharp.ppuRead(0x1000);
  };
  sharp.cpuWrite(0xc000, 0);
  sharp.cpuWrite(0xc001, 0);
  sharp.cpuWrite(0xe001, 0);
  sharpRise();
  assert.equal(sharp.irqLine, true);
  sharp.cpuWrite(0xe000, 0);
  sharp.cpuWrite(0xe001, 0);
  sharpRise();
  assert.equal(sharp.irqLine, true, 'Sharp MMC3 repeats the latch-0 IRQ');
});

test('Mapper 4 NES 2.0 non-MMC6 submitters implement PRG RAM enable and write protection', () => {
  for (const submapper of [0, 2, 3, 4]) {
    const mapper = mapperFor({ nes2: true, submapper });
    mapper.openBus = () => 0xa5;
    assert.equal(mapper.cpuRead(0x6000), 0xa5, `submapper ${submapper}: reset disabled -> open bus`);
    mapper.cpuWrite(0x6000, 0x11);
    assert.equal(mapper.cpuRead(0x6000), 0xa5, `submapper ${submapper}: disabled writes ignored`);

    mapper.cpuWrite(0xa001, 0x80); // enable, writes allowed
    mapper.cpuWrite(0x6000, 0x11);
    mapper.cpuWrite(0x7fff, 0x22);
    assert.equal(mapper.cpuRead(0x6000), 0x11);
    assert.equal(mapper.cpuRead(0x7fff), 0x22);

    mapper.cpuWrite(0xa001, 0xc0); // enable, deny writes
    mapper.cpuWrite(0x6000, 0x99);
    assert.equal(mapper.cpuRead(0x6000), 0x11, 'write-protected RAM keeps old value');
    assert.equal(mapper.cpuRead(0x7fff), 0x22);

    mapper.cpuWrite(0xa001, 0x00); // disable
    assert.equal(mapper.cpuRead(0x6000), 0xa5);
    mapper.cpuWrite(0x6000, 0x77);
    assert.equal(mapper.cpuRead(0x6000), 0xa5);

    mapper.cpuWrite(0xa001, 0x80);
    assert.equal(mapper.cpuRead(0x6000), 0x11, 'RAM contents survive disable/re-enable');
  }

  // Plain iNES keeps historically always-enabled/writable PRG RAM.
  const legacy = mapperFor({ nes2: false });
  legacy.openBus = () => 0xa5;
  legacy.cpuWrite(0x6000, 0x33);
  assert.equal(legacy.cpuRead(0x6000), 0x33);
  legacy.cpuWrite(0xa001, 0x00);
  assert.equal(legacy.cpuRead(0x6000), 0x33);
});

test('Mapper 4 save/load preserves submapper state, bit-3 four-screen and MC-ACC prescaler', () => {
  const normalCart = cartridgeFor({ nes2: true, submapper: 0, mirroring: 'vertical' });
  const mapper = new Mapper4(normalCart);
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xa001, 0x80);
  mapper.cpuWrite(0x6000, 0x42);
  mapper.cpuWrite(0xa000, 0x08);
  assert.equal(mapper.mirroring, 'four');
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.mirroringRegister, 0x08);
  assert.equal(state.mirroring, 'four');

  const restored = new Mapper4(normalCart);
  const changes = [];
  restored.onMirroring = (value) => changes.push(value);
  restored.loadState(state);
  assert.equal(restored.mirroring, 'four');
  assert.equal(restored.mirroringRegister, 0x08);
  assert.equal(restored.cpuRead(0x6000), 0x42);
  assert.deepEqual(changes, ['four'], 'loadState resyncs the PPU mirroring');
  restored.cpuWrite(0xa000, 0x01);
  assert.equal(restored.mirroring, 'horizontal', 'bit 0 works after restoring bit-3 four-screen');

  // Forged state cannot break hard-wired submapper 2 mirroring.
  const hardCart = cartridgeFor({ nes2: true, submapper: 2, mirroring: 'vertical' });
  const hard = new Mapper4(hardCart);
  const hardChanges = [];
  hard.onMirroring = (value) => hardChanges.push(value);
  hard.loadState({ ...state, mirroring: 'horizontal' });
  assert.equal(hard.mirroring, 'vertical');
  assert.deepEqual(hardChanges, ['vertical']);

  // Header four-screen stays four-screen on load even with a forged state.
  const fourCart = cartridgeFor({ nes2: true, submapper: 0, fourScreen: true });
  const headerFour = new Mapper4(fourCart);
  headerFour.loadState({ ...state, mirroring: 'horizontal' });
  assert.equal(headerFour.mirroring, 'four');

  // MC-ACC prescaler and falling-edge detector survive save/load.
  const mcCart = cartridgeFor({ nes2: true, submapper: 3 });
  const mc = new Mapper4(mcCart);
  mc.cpuWrite(0xc000, 1);
  mc.cpuWrite(0xc001, 0);
  mc.cpuWrite(0xe001, 0);
  for (let i = 0; i < 3; i++) {
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000);
  }
  assert.equal(mc.mcAccPrescaler, 3);
  assert.equal(mc.irqCounter, 1);
  const mcState = JSON.parse(JSON.stringify(mc.saveState()));
  const mcRestored = new Mapper4(mcCart);
  mcRestored.loadState(mcState);
  assert.equal(mcRestored.mcAccPrescaler, 3);
  assert.equal(mcRestored.lastA12, mc.lastA12);
  assert.deepEqual(mcRestored.saveState(), mc.saveState());
  // Continuing from the restored prescaler reaches the IRQ at the same edge.
  const mcExpected = new Mapper4(mcCart);
  mcExpected.loadState(mcState);
  for (let i = 0; i < 14; i++) {
    mc.ppuRead(0x1000);
    mc.ppuRead(0x0000);
    mcRestored.ppuRead(0x1000);
    mcRestored.ppuRead(0x0000);
  }
  assert.equal(mcRestored.irqLine, mc.irqLine);
});
