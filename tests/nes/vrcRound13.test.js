import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { createMapper, isMapperSupported, supportedMappers } from '../../systems/nes/Mapper.js';
import { Mapper21 } from '../../systems/nes/Mapper21.js';
import { Mapper23 } from '../../systems/nes/Mapper23.js';
import { Mapper25 } from '../../systems/nes/Mapper25.js';
import { VRC_WIRINGS } from '../../systems/nes/Vrc2.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

/** PRG where each 8 KiB bank starts with distinct values; byte = bank*17 + low offset. */
function makePrg(banks) {
  const prg = new Uint8Array(banks * 8192);
  for (let i = 0; i < prg.length; i++) {
    prg[i] = ((Math.floor(i / 8192) * 17 + (i & 0xff)) & 0xff);
  }
  return prg;
}

/** CHR where each 1 KiB bank is marked with its bank number (low and high byte). */
function makeChr(kib) {
  const chr = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < kib; bank++) {
    const base = bank * 1024;
    chr[base] = bank & 0xff;
    chr[base + 1] = (bank >> 8) & 0xff;
    for (let i = 2; i < 1024; i++) chr[base + i] = (bank * 13 + i) & 0xff;
  }
  return chr;
}

function assertPrgWindow(mapper, address, prg, bank) {
  const offset = address & 0x1fff;
  assert.equal(mapper.cpuRead(address), prg[bank * 8192 + offset], `PRG bank ${bank} at $${address.toString(16)}`);
}

function assertChrWindow(mapper, address, bank) {
  assert.equal(mapper.ppuRead(address), bank & 0xff, `CHR bank ${bank} low byte at $${address.toString(16)}`);
  assert.equal(mapper.ppuRead(address + 1), (bank >> 8) & 0xff, `CHR bank ${bank} high byte`);
}

function testMapperBasic(id, mapperClass, expectedName, prg, chr, mirroring, registerWrites) {
  const cartridge = cartridgeFor({
    mapper: id,
    prg,
    chr,
    mirroring,
    nes2: true,
    submapper: 0,
    prgRamShift: 5, // 2 KiB PRG RAM shift (64 << 5 = 2048), enough for RAM tests
  });
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof mapperClass);
  assert.equal(mapper.id, id);
  assert.equal(mapper.name, expectedName);
  assert.equal(mapper.isVrc2, false);
  assert.equal(mapper.isVrc4, true);
  assert.equal(mapper.mirroring, mirroring, 'header mirroring is the reset state');
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.prgSwap, false);
  assert.equal(mapper.wramEnabled, false);

  // Default PRG layout: reg0 at $8000, reg1 at $A000, fixed -2 at $C000, fixed -1 at $E000.
  assertPrgWindow(mapper, 0x8000, prg, 0);
  assertPrgWindow(mapper, 0xa000, prg, 0);
  assertPrgWindow(mapper, 0xc000, prg, prg.length / 8192 - 2);
  assertPrgWindow(mapper, 0xe000, prg, prg.length / 8192 - 1);

  mapper.cpuWrite(0x8000, 0x03);
  mapper.cpuWrite(0xa000, 0x05);
  // Writes anywhere in the group select the same PRG register.
  mapper.cpuWrite(0x8abc, 0x07);
  assert.equal(mapper.prgReg0, 7, 'group $800x writes select PRG reg 0');
  assert.equal(mapper.prgReg1, 5, 'group $A00x writes select PRG reg 1');
  assertPrgWindow(mapper, 0x8000, prg, 7);
  assertPrgWindow(mapper, 0xa000, prg, 5);
  assertPrgWindow(mapper, 0xc000, prg, prg.length / 8192 - 2);
  assertPrgWindow(mapper, 0xe000, prg, prg.length / 8192 - 1);

  // CHR window 0 and 1 using the variant-specific addresses from registerWrites.
  mapper.cpuWrite(registerWrites.chr0Low, 0x05);
  mapper.cpuWrite(registerWrites.chr0High, 0x02);
  mapper.cpuWrite(registerWrites.chr1Low, 0x03);
  mapper.cpuWrite(registerWrites.chr1High, 0x01);
  assertChrWindow(mapper, 0x0000, 0x25);
  assertChrWindow(mapper, 0x0400, 0x13);
  // Window 7 ($1C00-$1FFF) uses the $E group.
  mapper.cpuWrite(registerWrites.chr7Low, 0x0c);
  mapper.cpuWrite(registerWrites.chr7High, 0x00);
  assertChrWindow(mapper, 0x1c00, 0x0c);

  // Mirroring register in $9000 ($F00x IRQ left untouched).
  const mirrorChanges = [];
  mapper.onMirroring = (mode) => mirrorChanges.push(mode);
  mapper.cpuWrite(0x9000, 0);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0x9000, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0x9000, 2);
  assert.equal(mapper.mirroring, 'single');
  mapper.cpuWrite(0x9000, 3);
  assert.equal(mapper.mirroring, 'single-high');
  assert.deepEqual(mirrorChanges, ['vertical', 'horizontal', 'single', 'single-high']);

  // PRG swap / WRAM control via canonical $9002 address for this variant.
  mapper.cpuWrite(registerWrites.swap, 0x03); // W=1, M=1
  assert.equal(mapper.prgSwap, true);
  assert.equal(mapper.wramEnabled, true);
  assertPrgWindow(mapper, 0x8000, prg, prg.length / 8192 - 2);
  assertPrgWindow(mapper, 0xa000, prg, 5);
  assertPrgWindow(mapper, 0xc000, prg, 7);
  assertPrgWindow(mapper, 0xe000, prg, prg.length / 8192 - 1);
  mapper.cpuWrite(registerWrites.swap, 0x00); // W=0, M=0
  assert.equal(mapper.prgSwap, false);
  assert.equal(mapper.wramEnabled, false);
  assertPrgWindow(mapper, 0x8000, prg, 7);
  assertPrgWindow(mapper, 0xc000, prg, prg.length / 8192 - 2);

  // Save state round-trip includes banks, mirroring, swap/WRAM and arrays.
  mapper.cpuWrite(0x8000, 0x04);
  mapper.cpuWrite(0xa000, 0x06);
  mapper.cpuWrite(registerWrites.swap, 0x01); // W=1, M=0
  mapper.cpuWrite(0x9000, 2); // single
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.variant, expectedName);
  assert.equal(state.mirroring, 'single');
  assert.equal(state.wramEnabled, true);
  assert.deepEqual(state.chrLow.slice(0, 2), [5, 3]);
  assert.deepEqual(state.chrHigh.slice(0, 2), [2, 1]);
  const restored = new mapperClass(cartridge);
  const restoredMirrors = [];
  restored.onMirroring = (mode) => restoredMirrors.push(mode);
  restored.loadState(state);
  assert.equal(restored.mirroring, 'single');
  assert.deepEqual(restoredMirrors, ['single'], 'loadState resyncs the PPU mirroring');
  assert.equal(restored.prgReg0, 4);
  assert.equal(restored.prgReg1, 6);
  assert.equal(restored.wramEnabled, true);
  assert.equal(restored.chrLow[0], 5);
  assert.equal(restored.chrHigh[0], 2);
  assertChrWindow(restored, 0x0000, 0x25);
  assertPrgWindow(restored, 0x8000, prg, 4);
  assertPrgWindow(restored, 0xc000, prg, prg.length / 8192 - 2);

  // Delete/ignore absent optional arrays gracefully.
  const legacy = new mapperClass(cartridge);
  legacy.loadState({ prgReg0: 2, prgReg1: 1, mirroring: 'horizontal' });
  assert.equal(legacy.mirroring, 'horizontal');
  assertPrgWindow(legacy, 0x8000, prg, 2);
  assertPrgWindow(legacy, 0xa000, prg, 1);
  return mapper;
}

test('Round 13 VRC2/VRC4: registration, wiring table and mapper IDs 21/23/25', () => {
  assert.deepEqual(VRC_WIRINGS.VRC4a, [1, 2]);
  assert.deepEqual(VRC_WIRINGS.VRC4c, [6, 7]);
  assert.deepEqual(VRC_WIRINGS.VRC4e, [2, 3]);
  assert.deepEqual(VRC_WIRINGS.VRC4f, [0, 1]);
  assert.deepEqual(VRC_WIRINGS.VRC4b, [1, 0]);
  assert.deepEqual(VRC_WIRINGS.VRC4d, [3, 2]);
  assert.ok(isMapperSupported(21));
  assert.ok(isMapperSupported(23));
  assert.ok(isMapperSupported(25));
  assert.ok(supportedMappers().includes(21));
  assert.ok(supportedMappers().includes(23));
  assert.ok(supportedMappers().includes(25));
  assert.equal(isMapperSupported(8), false, 'unsupported mappers stay unsupported');
  assert.throws(() => createMapper(cartridgeFor({ mapper: 8, prg: makePrg(2), chr: makeChr(8) })), /mapper 8 is not supported/);

  const prg = makePrg(4);
  const chr = makeChr(16);
  const m21 = new Mapper21(cartridgeFor({ mapper: 21, prg, chr }));
  const m23 = new Mapper23(cartridgeFor({ mapper: 23, prg, chr }));
  const m25 = new Mapper25(cartridgeFor({ mapper: 25, prg, chr }));
  assert.equal(m21.name, 'VRC4a/c');
  assert.equal(m23.name, 'VRC4e/f');
  assert.equal(m25.name, 'VRC4b/d');
  assert.deepEqual(m21.wirings, ['VRC4a', 'VRC4c']);
  assert.deepEqual(m23.wirings, ['VRC4f', 'VRC4e']);
  assert.deepEqual(m25.wirings, ['VRC4b', 'VRC4d']);
});

test('Round 13 mapper 21 (VRC4a/c): combined and explicit VRC4a/VRC4c wiring, banking, mirroring and save state', () => {
  const prg = makePrg(16);
  const chr = makeChr(128);
  const combined = testMapperBasic(21, Mapper21, 'VRC4a/c', prg, chr, 'horizontal', {
    chr0Low: 0xb000,
    chr0High: 0xb002, // VRC4a canonical reg 1
    chr1Low: 0xb004, // VRC4a canonical reg 2
    chr1High: 0xb006, // VRC4a canonical reg 3
    chr7Low: 0xe004,
    chr7High: 0xe006,
    swap: 0x9004, // VRC4a canonical reg 2
  });

  // Both wirings work at once in the combined decoder: VRC4c uses A6/A7.
  combined.cpuWrite(0xb040, 0x01); // VRC4c reg 1 -> high CHR nibble bank 0
  assertChrWindow(combined, 0x0000, 0x15);
  combined.cpuWrite(0x9080, 0x02); // VRC4c reg 2 -> swap mode only
  assert.equal(combined.prgSwap, true);
  assert.equal(combined.wramEnabled, false);
  assertPrgWindow(combined, 0x8000, prg, 14);
  assertPrgWindow(combined, 0xc000, prg, 4);
  combined.cpuWrite(0x9004, 0x00); // VRC4a swap mode off through combined decoder
  assert.equal(combined.prgSwap, false);
  assertPrgWindow(combined, 0x8000, prg, 4);

  // Save/restore mirroring change while combined decoder also handles VRC4c.
  combined.cpuWrite(0x9000, 1);
  assert.equal(combined.mirroring, 'horizontal');

  // Explicit submapper 1 (VRC4a): only A1/A2 select the register.
  const vrc4a = new Mapper21(cartridgeFor({ mapper: 21, prg, chr, nes2: true, submapper: 1 }));
  assert.equal(vrc4a.name, 'VRC4a');
  assert.deepEqual(vrc4a.wirings, ['VRC4a']);
  vrc4a.cpuWrite(0x9002, 0x02); // VRC4a reg 1: unused
  assert.equal(vrc4a.prgSwap, false);
  vrc4a.cpuWrite(0x9004, 0x02); // VRC4a reg 2: swap
  assert.equal(vrc4a.prgSwap, true);
  vrc4a.cpuWrite(0x9080, 0x00); // decodes as register 0 on VRC4a, not swap
  assert.equal(vrc4a.prgSwap, true);
  vrc4a.cpuWrite(0x9004, 0x00);
  vrc4a.cpuWrite(0xf000, 0x0c);
  vrc4a.cpuWrite(0xf002, 0x0f); // VRC4a latch high
  vrc4a.cpuWrite(0xf004, 0x06); // VRC4a control
  assert.equal(vrc4a.irqLatch, 0xfc);
  assert.equal(vrc4a.irqEnabled, true);
  vrc4a.advanceCpuCycles(4);
  assert.equal(vrc4a.irqPending, true);
  vrc4a.cpuWrite(0xf006, 0x00); // VRC4a acknowledge
  assert.equal(vrc4a.irqLine, false);
  vrc4a.cpuWrite(0xb000, 0x07);
  vrc4a.cpuWrite(0xb002, 0x01);
  assertChrWindow(vrc4a, 0x0000, 0x17);
  vrc4a.cpuWrite(0xb040, 0x0f); // decodes as register 0 low nibble on VRC4a
  assert.equal(vrc4a.chrHigh[0], 0x01, 'VRC4c high-nibble address did not touch VRC4a high nibble');

  // Explicit submapper 2 (VRC4c): only A6/A7 select the register.
  const vrc4c = new Mapper21(cartridgeFor({ mapper: 21, prg, chr, nes2: true, submapper: 2 }));
  assert.equal(vrc4c.name, 'VRC4c');
  assert.deepEqual(vrc4c.wirings, ['VRC4c']);
  vrc4c.cpuWrite(0x9004, 0x02); // decodes as register 0 on VRC4c, not swap
  assert.equal(vrc4c.prgSwap, false);
  vrc4c.cpuWrite(0x9080, 0x02); // VRC4c reg 2 swap
  assert.equal(vrc4c.prgSwap, true);
  vrc4c.cpuWrite(0x9000, 0x00);
  vrc4c.cpuWrite(0x9004, 0x02); // decodes as register 0 on VRC4c, not swap
  assert.equal(vrc4c.prgSwap, true);
  vrc4c.cpuWrite(0x9080, 0x00);
  vrc4c.cpuWrite(0xf000, 0x0c);
  vrc4c.cpuWrite(0xf040, 0x0f); // VRC4c reg 1 latch high
  vrc4c.cpuWrite(0xf080, 0x06); // VRC4c reg 2 control
  assert.equal(vrc4c.irqLatch, 0xfc);
  vrc4c.advanceCpuCycles(4);
  assert.equal(vrc4c.irqLine, true);
  vrc4c.cpuWrite(0xf0c0, 0x00); // VRC4c reg 3 acknowledge
  assert.equal(vrc4c.irqLine, false);
  vrc4c.cpuWrite(0xb040, 0x06); // VRC4c reg 1: high nibble CHR bank 0
  vrc4c.cpuWrite(0xb000, 0x0a);
  assertChrWindow(vrc4c, 0x0000, 0x6a);
  assert.equal(vrc4c.chrHigh[0], 0x06);
});

test('Round 13 mapper 23 (VRC4e/f): combined and explicit VRC4e/VRC4f wiring, banking, mirroring and save state', () => {
  const prg = makePrg(16);
  const chr = makeChr(64);
  const combined = testMapperBasic(23, Mapper23, 'VRC4e/f', prg, chr, 'horizontal', {
    chr0Low: 0xb000,
    chr0High: 0xb001, // VRC4f reg 1
    chr1Low: 0xb002, // VRC4f reg 2
    chr1High: 0xb003, // VRC4f reg 3
    chr7Low: 0xe002,
    chr7High: 0xe003,
    swap: 0x9002, // VRC4f reg 2
  });

  // VRC4e addresses (A2/A3) also work in the combined decoder.
  combined.cpuWrite(0xb004, 0x01); // VRC4e reg 1: high CHR bank 0
  assertChrWindow(combined, 0x0000, 0x15);
  combined.cpuWrite(0xb008, 0x09); // VRC4e reg 2: low CHR bank 1
  combined.cpuWrite(0xb00c, 0x01); // VRC4e reg 3: high CHR bank 1
  assertChrWindow(combined, 0x0400, 0x19);
  combined.cpuWrite(0x9008, 0x02); // VRC4e reg 2: swap
  assert.equal(combined.prgSwap, true);
  combined.cpuWrite(0x9002, 0x03); // VRC4f reg 2: swap + WRAM
  assert.equal(combined.prgSwap, true);
  assert.equal(combined.wramEnabled, true);
  combined.cpuWrite(0x9002, 0x00);
  assert.equal(combined.prgSwap, false);
  assert.equal(combined.wramEnabled, false);

  // Explicit submapper 1: VRC4f (A0/A1 contiguous registers).
  const vrc4f = new Mapper23(cartridgeFor({ mapper: 23, prg, chr, nes2: true, submapper: 1 }));
  assert.equal(vrc4f.name, 'VRC4f');
  assert.deepEqual(vrc4f.wirings, ['VRC4f']);
  vrc4f.cpuWrite(0x9002, 0x02);
  assert.equal(vrc4f.prgSwap, true);
  vrc4f.cpuWrite(0x9008, 0x00); // decodes as register 0 on VRC4f, not swap
  assert.equal(vrc4f.prgSwap, true);
  vrc4f.cpuWrite(0x9002, 0x00);
  vrc4f.cpuWrite(0xf000, 0x0c);
  vrc4f.cpuWrite(0xf001, 0x0f);
  vrc4f.cpuWrite(0xf002, 0x06);
  assert.equal(vrc4f.irqLatch, 0xfc);
  vrc4f.advanceCpuCycles(4);
  assert.equal(vrc4f.irqLine, true);
  vrc4f.cpuWrite(0xf003, 0x00);
  assert.equal(vrc4f.irqLine, false);
  vrc4f.cpuWrite(0xb000, 0x07);
  vrc4f.cpuWrite(0xb001, 0x01);
  assertChrWindow(vrc4f, 0x0000, 0x17);
  vrc4f.cpuWrite(0xb004, 0x0f); // decodes as register 0 low nibble on VRC4f
  assert.equal(vrc4f.chrHigh[0], 0x01, 'VRC4e high-nibble address did not touch VRC4f high nibble');

  // Explicit submapper 2: VRC4e (A2/A3).
  const vrc4e = new Mapper23(cartridgeFor({ mapper: 23, prg, chr, nes2: true, submapper: 2 }));
  assert.equal(vrc4e.name, 'VRC4e');
  assert.deepEqual(vrc4e.wirings, ['VRC4e']);
  vrc4e.cpuWrite(0x9002, 0x02); // decodes as register 0 on VRC4e, not swap
  assert.equal(vrc4e.prgSwap, false);
  vrc4e.cpuWrite(0x9008, 0x02);
  assert.equal(vrc4e.prgSwap, true);
  vrc4e.cpuWrite(0x9002, 0x00); // decodes as register 0 on VRC4e, not swap
  assert.equal(vrc4e.prgSwap, true);
  vrc4e.cpuWrite(0x9008, 0x00);
  vrc4e.cpuWrite(0xf000, 0x0c);
  vrc4e.cpuWrite(0xf004, 0x0f);
  vrc4e.cpuWrite(0xf008, 0x06);
  assert.equal(vrc4e.irqLatch, 0xfc);
  vrc4e.advanceCpuCycles(4);
  assert.equal(vrc4e.irqLine, true);
  vrc4e.cpuWrite(0xf00c, 0x00);
  assert.equal(vrc4e.irqLine, false);
  vrc4e.cpuWrite(0xb000, 0x05);
  vrc4e.cpuWrite(0xb004, 0x02);
  assertChrWindow(vrc4e, 0x0000, 0x25);
  vrc4e.cpuWrite(0xb001, 0x0f); // decodes as register 0 low nibble on VRC4e
  assert.equal(vrc4e.chrHigh[0], 0x02, 'VRC4f high-nibble address did not touch VRC4e high nibble');
});

test('Round 13 mapper 25 (VRC4b/d): combined and explicit VRC4b/VRC4d wiring, banking, mirroring and save state', () => {
  const prg = makePrg(16);
  const chr = makeChr(64);
  const combined = testMapperBasic(25, Mapper25, 'VRC4b/d', prg, chr, 'horizontal', {
    chr0Low: 0xb000,
    chr0High: 0xb002, // VRC4b reg 1
    chr1Low: 0xb001, // VRC4b reg 2
    chr1High: 0xb003, // VRC4b reg 3
    chr7Low: 0xe001,
    chr7High: 0xe003,
    swap: 0x9001, // VRC4b reg 2
  });

  // VRC4d addresses (A2/A3) also work in the combined decoder.
  combined.cpuWrite(0xb008, 0x01); // VRC4d reg 1: high CHR bank 0
  assertChrWindow(combined, 0x0000, 0x15); // low nibble 5 + high nibble 1
  combined.cpuWrite(0xb004, 0x0a); // VRC4d reg 2: low CHR bank 1
  combined.cpuWrite(0xb00c, 0x01); // VRC4d reg 3: high CHR bank 1
  assertChrWindow(combined, 0x0400, 0x1a);
  combined.cpuWrite(0x9004, 0x02); // VRC4d reg 2 swap
  assert.equal(combined.prgSwap, true);
  combined.cpuWrite(0x9001, 0x03); // VRC4b reg 2 swap + WRAM
  assert.equal(combined.prgSwap, true);
  assert.equal(combined.wramEnabled, true);
  combined.cpuWrite(0x9001, 0x00);
  assert.equal(combined.prgSwap, false);
  assert.equal(combined.wramEnabled, false);

  // Explicit submapper 1: VRC4b (A1/A0 swapped wiring).
  const vrc4b = new Mapper25(cartridgeFor({ mapper: 25, prg, chr, nes2: true, submapper: 1 }));
  assert.equal(vrc4b.name, 'VRC4b');
  assert.deepEqual(vrc4b.wirings, ['VRC4b']);
  vrc4b.cpuWrite(0x9001, 0x02); // VRC4b reg 2 swap
  assert.equal(vrc4b.prgSwap, true);
  vrc4b.cpuWrite(0x9004, 0x00); // VRC4d-only ignored
  assert.equal(vrc4b.prgSwap, true);
  vrc4b.cpuWrite(0x9001, 0x00);
  vrc4b.cpuWrite(0xf000, 0x0c);
  vrc4b.cpuWrite(0xf002, 0x0f); // VRC4b reg 1 latch high
  vrc4b.cpuWrite(0xf001, 0x06); // VRC4b reg 2 control
  assert.equal(vrc4b.irqLatch, 0xfc);
  vrc4b.advanceCpuCycles(4);
  assert.equal(vrc4b.irqLine, true);
  vrc4b.cpuWrite(0xf003, 0x00); // reg 3 ack
  assert.equal(vrc4b.irqLine, false);
  vrc4b.cpuWrite(0xb001, 0x07); // VRC4b reg 2: low CHR bank 1 -> window $0400
  assertChrWindow(vrc4b, 0x0400, 0x07);

  // Explicit submapper 2: VRC4d (A3/A2).
  const vrc4d = new Mapper25(cartridgeFor({ mapper: 25, prg, chr, nes2: true, submapper: 2 }));
  assert.equal(vrc4d.name, 'VRC4d');
  assert.deepEqual(vrc4d.wirings, ['VRC4d']);
  vrc4d.cpuWrite(0x9001, 0x02);
  assert.equal(vrc4d.prgSwap, false);
  vrc4d.cpuWrite(0x9004, 0x02);
  assert.equal(vrc4d.prgSwap, true);
  vrc4d.cpuWrite(0x9001, 0x00);
  assert.equal(vrc4d.prgSwap, true);
  vrc4d.cpuWrite(0x9004, 0x00);
  vrc4d.cpuWrite(0xf000, 0x0c);
  vrc4d.cpuWrite(0xf008, 0x0f); // VRC4d reg 1 latch high
  vrc4d.cpuWrite(0xf004, 0x06); // VRC4d reg 2 control
  assert.equal(vrc4d.irqLatch, 0xfc);
  vrc4d.advanceCpuCycles(4);
  assert.equal(vrc4d.irqLine, true);
  vrc4d.cpuWrite(0xf00c, 0x00); // reg 3 ack
  assert.equal(vrc4d.irqLine, false);
  vrc4d.cpuWrite(0xb004, 0x09); // VRC4d reg 2 low CHR bank 1
  vrc4d.cpuWrite(0xb00c, 0x02); // VRC4d reg 3 high CHR bank 1
  assertChrWindow(vrc4d, 0x0400, 0x29);
  vrc4d.cpuWrite(0xb001, 0x0f); // decodes as register 0 low nibble on VRC4d
  assertChrWindow(vrc4d, 0x0400, 0x29);
});

test('Round 13 VRC2b/VRC2c (NES 2.0 submapper 3): latch, PRG RAM, CHR mask, mirroring only, no swap/IRQ', () => {
  const prg = makePrg(16);
  const chr = makeChr(256); // 256 KiB = 256 x 1 KiB banks

  // Mapper 23 submapper 3 = VRC2b with 1-bit Microwire latch at $6000-$6FFF.
  const vrc2b = new Mapper23(cartridgeFor({ mapper: 23, prg, chr, nes2: true, submapper: 3 }));
  assert.equal(vrc2b.name, 'VRC2b');
  assert.equal(vrc2b.isVrc2, true);
  assert.equal(vrc2b.isVrc4, false);
  assert.deepEqual(vrc2b.wirings, ['VRC2b']);
  assert.equal(vrc2b.vrc2Ram, false);
  assertPrgWindow(vrc2b, 0x8000, prg, 0);
  vrc2b.cpuWrite(0x8000, 0x03);
  vrc2b.cpuWrite(0xa000, 0x05);
  assertPrgWindow(vrc2b, 0x8000, prg, 3);
  assertPrgWindow(vrc2b, 0xa000, prg, 5);
  assertPrgWindow(vrc2b, 0xc000, prg, 14);
  assertPrgWindow(vrc2b, 0xe000, prg, 15);

  vrc2b.openBus = () => 0xa4;
  vrc2b.cpuWrite(0x6000, 0x01);
  assert.equal(vrc2b.vrc2Latch, 1);
  assert.equal(vrc2b.cpuRead(0x6000), 0xa5, 'latch bit + open-bus upper bits');
  assert.equal(vrc2b.cpuRead(0x6fff), 0xa5);
  assert.equal(vrc2b.cpuRead(0x7000), 0xa4, '$7000-$7FFF is plain open bus');
  vrc2b.cpuWrite(0x7000, 0x00);
  assert.equal(vrc2b.cpuRead(0x6000), 0xa5, 'writes at $7000 do not change latch');
  vrc2b.cpuWrite(0x6123, 0x02);
  assert.equal(vrc2b.vrc2Latch, 0);
  assert.equal(vrc2b.cpuRead(0x6000), 0xa4);

  // VRC2 ignores bit 4 of the CHR high nibble: max bank is 8-bit.
  vrc2b.cpuWrite(0xb000, 0x07);
  vrc2b.cpuWrite(0xb001, 0x12); // bit 4 ignored -> high nibble 2
  assertChrWindow(vrc2b, 0x0000, 0x27);
  vrc2b.cpuWrite(0xb001, 0x1f); // -> high nibble $0F -> bank $F7
  assertChrWindow(vrc2b, 0x0000, 0xf7);
  assert.ok(vrc2b.chrHigh[0] <= 0x0f);

  // VRC2 mirroring: only bit 0, bit 1 ignored (including $FF writes).
  vrc2b.cpuWrite(0x9000, 0x02);
  assert.equal(vrc2b.mirroring, 'vertical');
  vrc2b.cpuWrite(0x9000, 0x03);
  assert.equal(vrc2b.mirroring, 'horizontal');
  vrc2b.cpuWrite(0x9000, 0xff);
  assert.equal(vrc2b.mirroring, 'horizontal');
  // $9002 is another mirroring address, not VRC4 swap/WRAM control.
  vrc2b.cpuWrite(0x9002, 0x02);
  assert.equal(vrc2b.mirroring, 'vertical');
  assert.equal(vrc2b.prgSwap, false);
  assert.equal(vrc2b.wramEnabled, false);

  // No IRQ device and no PRG swap mode.
  vrc2b.cpuWrite(0xf000, 0x0c);
  vrc2b.cpuWrite(0xf001, 0x0f);
  vrc2b.cpuWrite(0xf002, 0x07);
  vrc2b.cpuWrite(0xf003, 0x00);
  vrc2b.advanceCpuCycles(1000);
  assert.equal(vrc2b.irqLatch, 0);
  assert.equal(vrc2b.irqCounter, 0);
  assert.equal(vrc2b.irqEnabled, false);
  assert.equal(vrc2b.irqLine, false);

  // Save state keeps latch and mirroring.
  vrc2b.cpuWrite(0x6000, 0x01);
  const state = JSON.parse(JSON.stringify(vrc2b.saveState()));
  const vrc2bRestored = new Mapper23(cartridgeFor({ mapper: 23, prg, chr, nes2: true, submapper: 3 }));
  vrc2bRestored.openBus = () => 0x5c;
  vrc2bRestored.loadState(state);
  assert.equal(vrc2bRestored.vrc2Latch, 1);
  assert.equal(vrc2bRestored.mirroring, 'vertical');
  assert.equal(vrc2bRestored.cpuRead(0x6000), 0x5d);
  assert.equal(vrc2bRestored.ppuRead(0x0000), 0xf7);

  // Mapper 25 submapper 3 = VRC2c with 8 KiB PRG RAM at $6000-$7FFF.
  const vrc2c = new Mapper25(cartridgeFor({ mapper: 25, prg, chr, nes2: true, submapper: 3 }));
  assert.equal(vrc2c.name, 'VRC2c');
  assert.equal(vrc2c.isVrc2, true);
  assert.equal(vrc2c.vrc2Ram, true);
  assert.deepEqual(vrc2c.wirings, ['VRC2c']);
  vrc2c.cpuWrite(0x6000, 0x11);
  vrc2c.cpuWrite(0x7fff, 0x22);
  vrc2c.cpuWrite(0x6123, 0x33);
  assert.equal(vrc2c.cpuRead(0x6000), 0x11);
  assert.equal(vrc2c.cpuRead(0x6123), 0x33);
  assert.equal(vrc2c.cpuRead(0x7fff), 0x22);
  // Mirroring and banking use VRC2c wiring (A1/A0 swapped), no VRC4 features.
  vrc2c.cpuWrite(0x9000, 0x03);
  assert.equal(vrc2c.mirroring, 'horizontal');
  vrc2c.cpuWrite(0x9000, 0x02);
  assert.equal(vrc2c.mirroring, 'vertical');
  vrc2c.cpuWrite(0xf001, 0x06); // VRC4b control address, ignored in VRC2
  vrc2c.advanceCpuCycles(500);
  assert.equal(vrc2c.irqLine, false);
  assert.equal(vrc2c.irqEnabled, false);
  vrc2c.cpuWrite(0xb002, 0x03); // VRC4b reg 1 (high CHR bank 0)
  vrc2c.cpuWrite(0xb000, 0x06);
  assertChrWindow(vrc2c, 0x0000, 0x36);
});

test('Round 13 VRC4: WRAM enable/open bus and CHR RAM banking', () => {
  const prg = makePrg(16);
  const cartridge = cartridgeFor({
    mapper: 23,
    prg,
    chr: new Uint8Array(0), // CHR RAM
    mirroring: 'horizontal',
    nes2: true,
    submapper: 1, // VRC4f contiguous registers
    prgRamShift: 5,
  });
  const mapper = new Mapper23(cartridge);
  assert.equal(cartridge.hasChrRam, true);
  mapper.openBus = () => 0x5a;

  // Reset: WRAM disabled ($6000 open bus), writes ignored.
  assert.equal(mapper.wramEnabled, false);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  mapper.cpuWrite(0x6000, 0x99);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);

  // W=1 enables the 8 KiB PRG RAM window.
  mapper.cpuWrite(0x9002, 0x01);
  assert.equal(mapper.wramEnabled, true);
  assert.equal(mapper.prgSwap, false);
  mapper.cpuWrite(0x6000, 0x99);
  mapper.cpuWrite(0x7fff, 0x77);
  mapper.cpuWrite(0x6123, 0x55);
  assert.equal(mapper.cpuRead(0x6000), 0x99);
  assert.equal(mapper.cpuRead(0x7fff), 0x77);
  assert.equal(mapper.cpuRead(0x6123), 0x55);

  // Swap mode can be set together with W (bits M/W in $9002).
  mapper.cpuWrite(0x8000, 0x04);
  mapper.cpuWrite(0xa000, 0x06);
  mapper.cpuWrite(0x9002, 0x03);
  assert.equal(mapper.prgSwap, true);
  assert.equal(mapper.wramEnabled, true);
  assertPrgWindow(mapper, 0x8000, prg, 14);
  assertPrgWindow(mapper, 0xa000, prg, 6);
  assertPrgWindow(mapper, 0xc000, prg, 4);
  assertPrgWindow(mapper, 0xe000, prg, 15);
  // W=0 disables RAM but keeps swap mode; contents survive until re-enabled.
  mapper.cpuWrite(0x9002, 0x02);
  assert.equal(mapper.wramEnabled, false);
  assert.equal(mapper.prgSwap, true);
  mapper.openBus = () => 0xc3;
  assert.equal(mapper.cpuRead(0x6000), 0xc3);
  mapper.cpuWrite(0x6000, 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0xc3);
  mapper.cpuWrite(0x9002, 0x01);
  assert.equal(mapper.cpuRead(0x6000), 0x99, 'PRG RAM contents remain in the cartridge');

  // Save state keeps swap/WRAM flags.
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  const restored = new Mapper23(cartridge);
  restored.loadState(state);
  assert.equal(restored.prgSwap, false);
  assert.equal(restored.wramEnabled, true);
  assertPrgWindow(restored, 0x8000, prg, 4);
  assertPrgWindow(restored, 0xc000, prg, 14);

  // CHR RAM banking: 8 KiB = eight 1 KiB windows, writes use the same mapping.
  const ramMapper = new Mapper23(
    cartridgeFor({ mapper: 23, prg, chr: new Uint8Array(0), nes2: true, submapper: 1 }),
  );
  assert.equal(ramMapper.chrBanks, 8);
  ramMapper.cpuWrite(0xb000, 0x03); // window 0 -> CHR RAM bank 3
  ramMapper.cpuWrite(0xb001, 0x00);
  ramMapper.ppuWrite(0x0000, 0xab);
  ramMapper.ppuWrite(0x03ff, 0xcd);
  assert.equal(ramMapper.ppuRead(0x0000), 0xab);
  assert.equal(ramMapper.ppuRead(0x03ff), 0xcd);
  ramMapper.cpuWrite(0xb000, 0x05); // window 0 -> bank 5
  assert.notEqual(ramMapper.ppuRead(0x0000), 0xab);
  assert.equal(ramMapper.ppuRead(0x03ff), 0x00, 'bank 5 is a fresh CHR RAM bank');
  ramMapper.ppuWrite(0x0000, 0xef);
  ramMapper.cpuWrite(0xb000, 0x03);
  assert.equal(ramMapper.ppuRead(0x0000), 0xab, 'bank 3 data preserved');
  ramMapper.cpuWrite(0xb002, 0x06); // window 1 -> bank 6
  ramMapper.cpuWrite(0xb003, 0x00);
  ramMapper.ppuWrite(0x0400, 0x12);
  assert.equal(ramMapper.ppuRead(0x0400), 0x12);
  // Bank numbers wrap modulo available CHR RAM banks (8).
  ramMapper.cpuWrite(0xb000, 0x0b); // 11 % 8 = 3
  ramMapper.cpuWrite(0xb001, 0x00);
  assert.equal(ramMapper.ppuRead(0x0000), 0xab);
});

test('Round 13 VRC4 IRQ: latch/control/ack, cycle mode, scanline prescaler and A bit', () => {
  const prg = makePrg(16);
  const chr = makeChr(16);
  const mapper = new Mapper21(cartridgeFor({ mapper: 21, prg, chr }));
  // VRC4a canonical addresses in the combined mapper 21 decoder ($F000/$F002/$F004/$F006).
  const latchLow = 0xf000;
  const latchHigh = 0xf002;
  const control = 0xf004;
  const ack = 0xf006;

  // Latch is split across two nibble registers.
  mapper.cpuWrite(latchLow, 0xfa); // only low nibble $A
  mapper.cpuWrite(latchHigh, 0xfb); // high nibble $B
  assert.equal(mapper.irqLatch, 0xba);
  mapper.cpuWrite(latchLow, 0x0c);
  mapper.cpuWrite(latchHigh, 0x0f);
  assert.equal(mapper.irqLatch, 0xfc);

  // Cycle mode: control = M=1 (bit 2), E=1 (bit 1), A=0.
  mapper.cpuWrite(control, 0x06);
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqEnabledAfterAck, false);
  assert.equal(mapper.irqCycleMode, true);
  assert.equal(mapper.irqCounter, 0xfc, 'E=1 reloads the counter from the latch');
  assert.equal(mapper.irqPrescaler, 341, 'control write resets the prescaler');
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqCounter, 0xff);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xfc, 'wrap from $FF reloads the latch');
  assert.equal(mapper.irqLine, true, 'wrap raises the IRQ line');
  mapper.cpuWrite(ack, 0);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnabled, false, 'A=0 disables after acknowledge');
  assert.equal(mapper.irqCounter, 0xfc, 'ack does not reload the counter');
  mapper.advanceCpuCycles(10);
  assert.equal(mapper.irqCounter, 0xfc, 'disabled IRQ counter does not advance');

  // A=1 keeps the IRQ enabled after acknowledge and retriggers after a full wrap.
  mapper.cpuWrite(control, 0x07); // M=1, E=1, A=1
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(ack, 0);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnabled, true);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqLine, true, 'repeated IRQ after acknowledge with A=1');
  // Control write with E=0 acknowledges and disables without reloading counter.
  const counterBefore = mapper.irqCounter;
  mapper.cpuWrite(control, 0x00);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqEnabledAfterAck, false);
  assert.equal(mapper.irqCounter, counterBefore);
  mapper.advanceCpuCycles(100);
  assert.equal(mapper.irqCounter, counterBefore);

  // A bit without E: control write clears pending; acknowledge enables without
  // reloading the counter or prescaler.
  mapper.cpuWrite(control, 0x06);
  mapper.advanceCpuCycles(4); // trip; counter=fc, pending
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(control, 0x05); // M=1, E=0, A=1
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqEnabledAfterAck, true);
  assert.equal(mapper.irqLine, false);
  const preservedCounter = mapper.irqCounter;
  assert.equal(preservedCounter, 0xfc);
  mapper.cpuWrite(ack, 0);
  assert.equal(mapper.irqEnabled, true, 'ack copies A into E');
  assert.equal(mapper.irqCounter, 0xfc);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqLine, true);

  // Scanline mode: prescaler starts at 341 and subtracts 3 per CPU cycle;
  // first clock after 114 cycles, then 114, then 113 (341/3).
  const scan = new Mapper21(cartridgeFor({ mapper: 21, prg, chr }));
  scan.cpuWrite(latchLow, 0x0e);
  scan.cpuWrite(latchHigh, 0x0f); // latch $FE: first clock FE->FF, second wraps
  scan.cpuWrite(control, 0x02); // M=0, E=1, A=0
  assert.equal(scan.irqCounter, 0xfe);
  assert.equal(scan.irqPrescaler, 341);
  scan.advanceCpuCycles(113);
  assert.equal(scan.irqCounter, 0xfe, 'no clock before 114th CPU cycle');
  assert.equal(scan.irqPrescaler, 2);
  scan.advanceCpuCycles(1); // 114th cycle
  assert.equal(scan.irqCounter, 0xff, 'first prescaler clock at 114 cycles');
  assert.equal(scan.irqPrescaler, 340);
  assert.equal(scan.irqLine, false);
  scan.advanceCpuCycles(114); // 228th cycle
  assert.equal(scan.irqLine, true, 'second clock at 114 more cycles wraps and trips');
  assert.equal(scan.irqCounter, 0xfe);
  assert.equal(scan.irqPrescaler, 339);
  scan.advanceCpuCycles(113); // 341st cycle
  assert.equal(scan.irqPrescaler, 341, 'third interval is 113 cycles (340 - 3*113 = 0)');
  assert.equal(scan.irqCounter, 0xff);
  scan.cpuWrite(ack, 0);
  assert.equal(scan.irqLine, false);
  assert.equal(scan.irqEnabled, false);

  // IRQ line and counter state survive save/load mid-scanline.
  scan.cpuWrite(control, 0x02); // enable, latch $FE, counter FE, prescaler 341
  scan.advanceCpuCycles(114); // counter FF, prescaler 340
  const saved = JSON.parse(JSON.stringify(scan.saveState()));
  assert.equal(saved.irqCounter, 0xff);
  assert.equal(saved.irqPrescaler, 340);
  assert.equal(saved.irqEnabled, true);
  const loaded = new Mapper21(cartridgeFor({ mapper: 21, prg, chr }));
  loaded.loadState(saved);
  assert.equal(loaded.irqLine, false);
  assert.equal(loaded.irqCounter, 0xff);
  assert.equal(loaded.irqPrescaler, 340);
  loaded.advanceCpuCycles(113);
  assert.equal(loaded.irqLine, false);
  loaded.advanceCpuCycles(1);
  assert.equal(loaded.irqLine, true, 'restored prescaler reaches the same trip cycle');
  assert.equal(loaded.irqCounter, 0xfe);
});

test('Round 13 VRC4 IRQ works on mapper 23 and 25 wiring variants too', () => {
  const prg = makePrg(16);
  const chr = makeChr(16);

  const m23 = new Mapper23(cartridgeFor({ mapper: 23, prg, chr })); // VRC4f default addresses
  m23.cpuWrite(0xf000, 0x0c);
  m23.cpuWrite(0xf001, 0x0f);
  m23.cpuWrite(0xf002, 0x06);
  assert.equal(m23.irqLatch, 0xfc);
  m23.advanceCpuCycles(4);
  assert.equal(m23.irqLine, true);
  m23.cpuWrite(0xf003, 0x00);
  assert.equal(m23.irqLine, false);

  const m25 = new Mapper25(cartridgeFor({ mapper: 25, prg, chr })); // VRC4d default addresses
  m25.cpuWrite(0xf000, 0x0c);
  m25.cpuWrite(0xf008, 0x0f); // VRC4d reg 1 latch high
  m25.cpuWrite(0xf004, 0x06); // VRC4d reg 2 control
  assert.equal(m25.irqLatch, 0xfc);
  m25.advanceCpuCycles(4);
  assert.equal(m25.irqLine, true);
  m25.cpuWrite(0xf00c, 0x00); // VRC4d reg 3 ack
  assert.equal(m25.irqLine, false);

  // VRC4b submapper 1 on mapper 25 uses the swapped low addressing.
  const m25b = new Mapper25(cartridgeFor({ mapper: 25, prg, chr, nes2: true, submapper: 1 }));
  m25b.cpuWrite(0xf000, 0x0e);
  m25b.cpuWrite(0xf002, 0x0f); // reg 1 high
  m25b.cpuWrite(0xf001, 0x06); // reg 2 control
  assert.equal(m25b.irqLatch, 0xfe);
  m25b.advanceCpuCycles(2); // FE -> FF
  m25b.advanceCpuCycles(2); // FF -> FE, pending
  assert.equal(m25b.irqLine, true);
  m25b.cpuWrite(0xf003, 0x00);
  assert.equal(m25b.irqLine, false);

  // VRC4e submapper 2 on mapper 23.
  const m23e = new Mapper23(cartridgeFor({ mapper: 23, prg, chr, nes2: true, submapper: 2 }));
  m23e.cpuWrite(0xf000, 0x0f);
  m23e.cpuWrite(0xf004, 0x0f);
  m23e.cpuWrite(0xf008, 0x06);
  assert.equal(m23e.irqLatch, 0xff);
  m23e.cpuWrite(0xf008, 0x07); // A=1, E=1, M=1, reloads $FF
  m23e.advanceCpuCycles(1); // counter $FF -> reload $FF + pending
  assert.equal(m23e.irqLine, true);
  m23e.cpuWrite(0xf00c, 0x00);
  assert.equal(m23e.irqLine, false);
  m23e.advanceCpuCycles(1);
  assert.equal(m23e.irqLine, true);
});

test('Round 13 VRC2/VRC4 constructor validates PRG and CHR sizes with clear errors', () => {
  const basePrg = makePrg(4);
  const baseChr = makeChr(16);
  const vrc4Cart = cartridgeFor({ mapper: 21, prg: basePrg, chr: baseChr });
  const vrc2Cart = cartridgeFor({ mapper: 23, prg: basePrg, chr: makeChr(256), nes2: true, submapper: 3 });

  const tooSmallPrg = cartridgeFor({ mapper: 21, prg: basePrg, chr: baseChr });
  tooSmallPrg.prgRom = new Uint8Array(8192);
  assert.throws(() => new Mapper21(tooSmallPrg), /at least 16 KiB of PRG ROM/);

  const misalignedPrg = cartridgeFor({ mapper: 21, prg: basePrg, chr: baseChr });
  misalignedPrg.prgRom = new Uint8Array(8192 + 512);
  assert.throws(() => new Mapper21(misalignedPrg), /8 KiB banks/);

  const oversizedPrg = cartridgeFor({ mapper: 21, prg: basePrg, chr: baseChr });
  oversizedPrg.prgRom = new Uint8Array(0x40000 + 8192);
  assert.throws(() => new Mapper21(oversizedPrg), /at most 256 KiB PRG ROM/);

  const misalignedChr = cartridgeFor({ mapper: 21, prg: basePrg, chr: baseChr });
  misalignedChr.chrRom = new Uint8Array(2048 + 512);
  assert.throws(() => new Mapper21(misalignedChr), /1 KiB banks/);

  const vrc2OversizedChr = cartridgeFor({ mapper: 23, prg: basePrg, chr: makeChr(256), nes2: true, submapper: 3 });
  vrc2OversizedChr.chrRom = new Uint8Array(0x40000 + 1024);
  assert.throws(() => new Mapper23(vrc2OversizedChr), /at most 256 KiB CHR ROM/);

  const vrc4OversizedChr = cartridgeFor({ mapper: 25, prg: basePrg, chr: baseChr });
  vrc4OversizedChr.chrRom = new Uint8Array(0x80000 + 1024);
  assert.throws(() => new Mapper25(vrc4OversizedChr), /at most 512 KiB CHR ROM/);

  // VRC4 allows a full 512 KiB CHR ROM and 9-bit CHR banks.
  const bigCart = cartridgeFor({
    mapper: 23,
    prg: makePrg(4),
    chr: makeChr(512),
    nes2: true,
    submapper: 1,
  });
  const bigMapper = new Mapper23(bigCart);
  assert.equal(bigMapper.chrBanks, 512);
  bigMapper.cpuWrite(0xb000, 0x05);
  bigMapper.cpuWrite(0xb001, 0x10); // bank $105 = 261
  assertChrWindow(bigMapper, 0x0000, 0x105);

  // VRC2/VRC4 need valid CHR ROM or CHR RAM; empty non-RAM CHR is rejected.
  const emptyChr = cartridgeFor({ mapper: 21, prg: basePrg, chr: baseChr });
  emptyChr.hasChrRam = false;
  emptyChr.chrRom = new Uint8Array(0);
  assert.throws(() => new Mapper21(emptyChr), /CHR ROM in 1 KiB banks or CHR RAM/);
  assert.ok(vrc4Cart && vrc2Cart);
});
