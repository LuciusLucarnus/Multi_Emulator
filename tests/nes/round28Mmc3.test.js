import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { Mapper4 } from '../../systems/nes/Mapper4.js';
import { Mapper37 } from '../../systems/nes/Mapper37.js';
import { Mapper47 } from '../../systems/nes/Mapper47.js';
import { Mapper118 } from '../../systems/nes/Mapper118.js';
import { Mapper119 } from '../../systems/nes/Mapper119.js';
import { Mapper245 } from '../../systems/nes/Mapper245.js';
import { Mapper249 } from '../../systems/nes/Mapper249.js';
import { Mapper250 } from '../../systems/nes/Mapper250.js';
import { Mapper251 } from '../../systems/nes/Mapper251.js';
import { Mapper254 } from '../../systems/nes/Mapper254.js';
import {
  ROUND28_MMC3_ROMS,
  buildMapper37Rom,
  buildMapper47Rom,
  buildMapper118Rom,
  buildMapper119Rom,
  buildMapper245Rom,
  buildMapper249Rom,
  buildMapper250Rom,
  buildMapper251Rom,
  buildMapper254Rom,
} from '../../scripts/round28-mmc3-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

function cartFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

/** PRG with a signature byte ((base + bank) & 0xff) at each 8 KiB bank start. */
function signaturePrg(bankCount, base = 0x40) {
  const prg = new Uint8Array(bankCount * 0x2000).fill(0xff);
  for (let bank = 0; bank < bankCount; bank++) {
    prg[bank * 0x2000] = (base + bank) & 0xff;
  }
  return prg;
}

/** CHR with every 1 KiB page filled with ((base + page) & 0xff). */
function signatureChr(pageCount, base = 0x00) {
  const chr = new Uint8Array(pageCount * 0x400);
  for (let page = 0; page < pageCount; page++) {
    chr.fill((base + page) & 0xff, page * 0x400, (page + 1) * 0x400);
  }
  return chr;
}

/** Standard MMC3 scanline IRQ check shared by all MMC3 subclasses. */
function assertMmc3Irq(mapper) {
  mapper.cpuWrite(0xc000, 1); // latch 1
  mapper.cpuWrite(0xc001, 0); // reload flag
  mapper.cpuWrite(0xe001, 0); // enable
  assert.equal(mapper.irqLine, false, 'no IRQ before clocking');
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000); // first A12 rise: reload to 1
  assert.equal(mapper.irqLine, false, 'reload does not fire yet');
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000); // second A12 rise: 1 -> 0 fires
  assert.equal(mapper.irqLine, true, 'counter reaching zero asserts IRQ');
  mapper.cpuWrite(0xe000, 0); // disable + acknowledge
  assert.equal(mapper.irqLine, false, 'IRQ acknowledge clears the line');
}

function assertStateRoundTrip(MapperClass, cartridge, mapper) {
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  const fresh = new MapperClass(cartridge);
  fresh.loadState(state);
  assert.deepEqual(
    JSON.parse(JSON.stringify(fresh.saveState())),
    state,
    'save state round trip keeps every mapper field',
  );
  return fresh;
}

function bootRom(build) {
  const bytes = build();
  const parsed = parseInes(bytes);
  const sys = new Nes(new NesCartridge(parsed), { headless: true, rewind: false });
  for (let frame = 0; frame < 8; frame++) sys.runFrame();
  return { bytes, parsed, sys };
}

/* ------------------------------------------------------------------ */
/* Mapper 37                                                           */
/* ------------------------------------------------------------------ */

test('Mapper 37: Q/B outer register selects PRG/CHR windows, no PRG RAM, MMC3 IRQ and save state', () => {
  const cartridge = cartFor({
    mapper: 37,
    prg: signaturePrg(32),
    chr: signatureChr(256),
  });
  const mapper = new Mapper37(cartridge);
  assert.equal(mapper.name, 'MMC3 Multicart (mapper 37)');
  assert.equal(mapper.id, 37);

  // R6=1 selects bank 1 inside the outer mapping.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  // B=1/2 with Q=0 keep the same 64 KiB window.
  for (const b of [1, 2]) {
    mapper.cpuWrite(0x6000, b);
    assert.equal(mapper.cpuRead(0x8000), 0x41, `B=${b} stays in $00000-$0FFFF`);
  }
  // B=3 forces A16 high: 64 KiB window $10000-$1FFFF -> bank 8+1 = 9.
  mapper.cpuWrite(0x6000, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x49);
  // Q=1 selects the upper 128 KiB window: bank 16+1 = 17, regardless of B.
  for (const value of [4, 5, 6]) {
    mapper.cpuWrite(0x6000, value);
    assert.equal(mapper.cpuRead(0x8000), 0x51, `outer ${value} uses $20000-$3FFFF`);
  }
  mapper.cpuWrite(0x6000, 7);
  assert.equal(mapper.cpuRead(0x8000), 0x59, 'B=3, Q=1 selects $30000-$3FFFF');

  // Fixed last PRG bank (raw bank 31) follows the outer window too.
  mapper.cpuWrite(0x6000, 0);
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 7);
  mapper.cpuWrite(0x6000, 3);
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 15);
  mapper.cpuWrite(0x6000, 4);
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 31);

  // CHR: Q drives A17. R0=0 selects CHR bank 0 / bank 128; R0=2 adds 2.
  mapper.cpuWrite(0x6000, 0);
  assert.equal(mapper.ppuRead(0x0000), 0x00);
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.ppuRead(0x0000), 2);
  mapper.cpuWrite(0x6000, 4);
  assert.equal(mapper.ppuRead(0x0000), 130);

  // PRG RAM is absent: $6000-$7FFF reads open bus and writes are outer register writes.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 3);
  assert.equal(mapper.cpuRead(0x6000), 0xab);
  assert.equal(mapper.outerRegister, 3);

  assertMmc3Irq(mapper);
  mapper.cpuWrite(0x6000, 4);
  const restored = assertStateRoundTrip(Mapper37, cartridge, mapper);
  assert.equal(restored.outerRegister, 4);
  assert.equal(restored.cpuRead(0x8000), 0x51);

  const rom = bootRom(buildMapper37Rom);
  assert.equal(rom.parsed.mapper, 37);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 47                                                           */
/* ------------------------------------------------------------------ */

test('Mapper 47: block register selects 128 KiB PRG/CHR blocks, MMC3 IRQ and save state', () => {
  const cartridge = cartFor({
    mapper: 47,
    prg: signaturePrg(32),
    chr: signatureChr(256),
  });
  const mapper = new Mapper47(cartridge);
  assert.equal(mapper.name, 'MMC3 Multicart (mapper 47)');
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);

  // Block 0: bank 1 at $8000, fixed last bank 15 at $E000.
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  assert.equal(mapper.cpuRead(0xe000), 0x4f);
  assert.equal(mapper.ppuRead(0x0000), 0);
  // Block 1: bank 16+1 = 17, fixed last bank 31, CHR bank 128+raw.
  mapper.cpuWrite(0x6000, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x51);
  assert.equal(mapper.cpuRead(0xe000), 0x5f);
  assert.equal(mapper.ppuRead(0x0000), 128);
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.ppuRead(0x0000), 130, 'block 1 adds 128 to the inner CHR bank');

  // The block write only takes effect while MMC3 WRAM is enabled/writable.
  const nes2Cart = cartFor({
    mapper: 47,
    prg: signaturePrg(32),
    chr: signatureChr(256),
    nes2: true,
  });
  const nes2 = new Mapper47(nes2Cart);
  nes2.cpuWrite(0x6000, 1);
  assert.equal(nes2.block, 0, 'NES 2.0 WRAM disabled at reset blocks the write');
  nes2.cpuWrite(0xa001, 0x80); // enable WRAM
  nes2.cpuWrite(0x6000, 1);
  assert.equal(nes2.block, 1);
  nes2.cpuWrite(0xa001, 0xc0); // enable + write-protect
  nes2.cpuWrite(0x6000, 0);
  assert.equal(nes2.block, 1, 'write-protected WRAM blocks the block write');

  mapper.openBus = () => 0xcd;
  mapper.cpuWrite(0x6000, 1);
  assert.equal(mapper.cpuRead(0x6000), 0xcd, 'no PRG RAM at $6000');

  assertMmc3Irq(mapper);
  mapper.cpuWrite(0x6000, 1);
  const restored = assertStateRoundTrip(Mapper47, cartridge, mapper);
  assert.equal(restored.block, 1);
  assert.equal(restored.cpuRead(0x8000), 0x51);

  const rom = bootRom(buildMapper47Rom);
  assert.equal(rom.parsed.mapper, 47);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 118                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 118: CHR A17 drives CIRAM A10 in 2 KiB and 1 KiB CHR modes and $A000 is ignored', () => {
  const cartridge = cartFor({
    mapper: 118,
    prg: signaturePrg(16),
    chr: signatureChr(128),
    battery: true,
    mirroring: 'vertical',
  });
  const mapper = new Mapper118(cartridge);
  assert.equal(mapper.name, 'TxSROM/TLSROM (mapper 118)');

  // Standard MMC3 PRG banking and PRG RAM.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);

  // $A000 mirroring writes have no effect.
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xa000, 0);
  assert.equal(mapper.mirroring, 'vertical');

  // 2 KiB CHR mode (bankSelect bit 7 = 0):
  // R0 bit 7 selects the CIRAM page for $2000-$27FF (tables 0 and 1),
  // R1 bit 7 for $2800-$2FFF (tables 2 and 3).
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x80); // R0: M=1, CHR 2K bank 0
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8001, 0x00); // R1: M=0, CHR 2K bank 0
  mapper.ppuWriteNametable(0x2005, 0x11); // table 0, page 1
  mapper.ppuWriteNametable(0x2406, 0x12); // table 1, page 1
  mapper.ppuWriteNametable(0x2805, 0x22); // table 2, page 0
  mapper.ppuWriteNametable(0x2c07, 0x23); // table 3, page 0
  assert.equal(mapper.ciram[0x405], 0x11, '$2005 uses CIRAM page 1');
  assert.equal(mapper.ciram[0x406], 0x12, '$2406 uses CIRAM page 1');
  assert.equal(mapper.ciram[0x005], 0x22, '$2805 uses CIRAM page 0');
  assert.equal(mapper.ciram[0x007], 0x23, '$2C07 uses CIRAM page 0');
  assert.equal(mapper.ppuReadNametable(0x2005), 0x11);
  assert.equal(mapper.ppuReadNametable(0x2805), 0x22);

  // Changing R0 M to 0 moves $2000-$27FF to page 0; $2005 now reads 0x22.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x00);
  assert.equal(mapper.ppuReadNametable(0x2005), 0x22);
  // Changing R1 M to 1 moves $2800-$2FFF to page 1; $2805 now reads 0x11.
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8001, 0x80);
  assert.equal(mapper.ppuReadNametable(0x2805), 0x11);
  // R3's M bit is ignored while R3 is mapped to $1000-$1FFF (2 KiB mode).
  mapper.cpuWrite(0x8000, 3);
  mapper.cpuWrite(0x8001, 0x80);
  assert.equal(mapper.ppuReadNametable(0x2005), 0x22, 'R3.M does not affect $2000-$27FF in 2K mode');

  // CHR bank uses bits 6..0; bit 7 is the mirroring bit.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x82); // CHR 2K bank 2 (bit 7 = M=1)
  assert.equal(mapper.ppuRead(0x0000), 2);
  assert.equal(mapper.ppuRead(0x0400), 3, 'both 1 KiB halves of the 2 KiB R0 bank');
  // R1=0x82 selects 1 KiB banks 2 and 3 at $0800/$0C00; M does not change
  // the CHR bank number.
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8001, 0x82);
  assert.equal(mapper.ppuRead(0x0800), 2);
  assert.equal(mapper.ppuRead(0x0c00), 3);

  // 1 KiB CHR mode (bankSelect bit 7 = 1): R2..R5 M bits select the four
  // 1 KiB nametable pages.
  mapper.cpuWrite(0x8000, 0x82); // inverted, R2=2
  mapper.cpuWrite(0x8001, 0x03); // M=0, CHR 1K bank 3
  mapper.cpuWrite(0x8000, 0x83);
  mapper.cpuWrite(0x8001, 0x00); // R3 M=0
  mapper.cpuWrite(0x8000, 0x84);
  mapper.cpuWrite(0x8001, 0x00); // R4 M=0
  mapper.cpuWrite(0x8000, 0x85);
  mapper.cpuWrite(0x8001, 0x80); // R5 M=1
  mapper.cpuWrite(0x8000, 0x82);
  mapper.cpuWrite(0x8001, 0x83); // R2 M=1, CHR 1K bank 3
  assert.equal(mapper.ppuRead(0x0000), 3, 'R2 selects CHR 1K bank 3');
  mapper.ciram.fill(0);
  mapper.ppuWriteNametable(0x2005, 0x31);
  mapper.ppuWriteNametable(0x2406, 0x32);
  mapper.ppuWriteNametable(0x2807, 0x33);
  mapper.ppuWriteNametable(0x2c08, 0x34);
  assert.equal(mapper.ciram[0x405], 0x31, 'R2.M=1 -> $2000 table uses page 1');
  assert.equal(mapper.ciram[0x006], 0x32, 'R3.M=0 -> $2400 table uses page 0');
  assert.equal(mapper.ciram[0x007], 0x33, 'R4.M=0 -> $2800 table uses page 0');
  assert.equal(mapper.ciram[0x408], 0x34, 'R5.M=1 -> $2C00 table uses page 1');
  assert.equal(mapper.ppuReadNametable(0x2005), 0x31);
  assert.equal(mapper.ppuReadNametable(0x2406), 0x32);
  assert.equal(mapper.ppuReadNametable(0x2807), 0x33);
  assert.equal(mapper.ppuReadNametable(0x2c08), 0x34);

  assertMmc3Irq(mapper);
  const restored = assertStateRoundTrip(Mapper118, cartridge, mapper);
  assert.equal(restored.ppuReadNametable(0x2005), 0x31);
  assert.equal(restored.ppuRead(0x0000), 3);

  const rom = bootRom(buildMapper118Rom);
  assert.equal(rom.parsed.mapper, 118);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 6)), [0x5e, 1, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 119                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 119: CHR bit 6 selects CHR ROM or internal 8 KiB CHR RAM per bank', () => {
  const cartridge = cartFor({
    mapper: 119,
    prg: signaturePrg(8),
    chr: signatureChr(16, 0x80),
    battery: true,
  });
  const mapper = new Mapper119(cartridge);
  assert.equal(mapper.name, 'TQROM (mapper 119)');
  assert.ok(mapper.chrRam instanceof Uint8Array);
  assert.equal(mapper.chrRam.length, 8192);

  // PRG banking and PRG RAM are standard MMC3.
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);

  // Default R0=0: CHR ROM bank 0 (page value 0x80).
  assert.equal(mapper.ppuRead(0x0000), 0x80);
  // Writes to CHR ROM banks are ignored.
  mapper.ppuWrite(0x0000, 0x99);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // R0=$40: CHR RAM bank 0. Write/read and check bank isolation.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x00);
  mapper.ppuWrite(0x0000, 0x5a);
  assert.equal(mapper.ppuRead(0x0000), 0x5a);
  // R0=$42: CHR RAM 2 KiB bank 2 (1 KiB banks 2+3, bit 0 ignored).
  mapper.cpuWrite(0x8001, 0x42);
  assert.equal(mapper.ppuRead(0x0000), 0x00);
  mapper.ppuWrite(0x0000, 0x33);
  assert.equal(mapper.ppuRead(0x0000), 0x33);
  mapper.cpuWrite(0x8001, 0x43);
  assert.equal(mapper.ppuRead(0x0000), 0x33, 'bit 0 of a 2 KiB bank is ignored');
  // Back to RAM bank 0: $5A still there; then back to CHR ROM bank 0.
  mapper.cpuWrite(0x8001, 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x5a);
  mapper.cpuWrite(0x8001, 0x00);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // Inverted 1 KiB mode: R2=$43 uses CHR RAM bank 3, R2=$03 uses ROM bank 3.
  mapper.cpuWrite(0x8000, 0x82);
  mapper.cpuWrite(0x8001, 0x03);
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  mapper.cpuWrite(0x8001, 0x43);
  mapper.ppuWrite(0x0000, 0x77);
  assert.equal(mapper.ppuRead(0x0000), 0x77);
  // 2 KiB mode ignores CHR bit 6 when checking ROM/RAM? No: bit 6 is chip
  // select in both modes; R0=$00 returns to CHR ROM bank 0.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x00);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  assertMmc3Irq(mapper);
  const restored = assertStateRoundTrip(Mapper119, cartridge, mapper);
  mapper.cpuWrite(0x8001, 0x40);
  const restored2 = assertStateRoundTrip(Mapper119, cartridge, mapper);
  assert.equal(restored2.ppuRead(0x0000), 0x5a);
  assert.equal(restored.ppuRead(0x0000), 0x80);

  const rom = bootRom(buildMapper119Rom);
  assert.equal(rom.parsed.mapper, 119);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 6)), [0x5e, 1, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 245                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 245: active MMC3 CHR register bit 1 selects the 512 KiB PRG half; CHR RAM unbanked', () => {
  const cartridge = cartFor({
    mapper: 245,
    prg: signaturePrg(128),
    chr: new Uint8Array(0),
    battery: true,
  });
  const mapper = new Mapper245(cartridge);
  assert.equal(mapper.name, 'Waixing F003 (mapper 245)');

  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 63);

  // R0 = $02: bit 1 = 1 selects the upper 512 KiB half. A PPU fetch from
  // the first pattern table (slot 0, non-inverted -> register 0) updates
  // the active outer bank.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 0x02);
  mapper.ppuRead(0x0000);
  assert.equal(mapper.activeOuter, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x81, 'inner bank 1 + outer 64 = 65');
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 127, 'fixed last bank in outer 1 is 127');

  // Pattern tables are unbanked 8 KiB CHR RAM even though R0 selects 2K bank 1.
  mapper.ppuWrite(0x0123, 0x5a);
  assert.equal(mapper.ppuRead(0x0123), 0x5a);
  mapper.ppuWrite(0x1fff, 0xa5);
  assert.equal(mapper.ppuRead(0x1fff), 0xa5);
  mapper.cpuWrite(0x8001, 0x00);
  assert.equal(mapper.ppuRead(0x0123), 0x5a, 'changing R0 does not drive CHR addresses');

  // Inverted mode: R2..R5 serve the first pattern table. R2 bit 1 = 1.
  mapper.cpuWrite(0x8000, 0x82);
  mapper.cpuWrite(0x8001, 0x02);
  mapper.ppuRead(0x0000); // slot 0 -> R2
  assert.equal(mapper.activeOuter, 1);
  mapper.cpuWrite(0x8001, 0x00);
  mapper.ppuRead(0x0000);
  assert.equal(mapper.activeOuter, 0);
  assert.equal(mapper.cpuRead(0x8000), 0x41);

  // PRG RAM (battery-backed) works as on MMC3.
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);

  assertMmc3Irq(mapper);
  mapper.cpuWrite(0x8000, 0x82);
  mapper.cpuWrite(0x8001, 0x02);
  mapper.ppuRead(0x0000);
  const restored = assertStateRoundTrip(Mapper245, cartridge, mapper);
  assert.equal(restored.activeOuter, 1);
  assert.equal(restored.cpuRead(0x8000), 0x81);

  const rom = bootRom(buildMapper245Rom);
  assert.equal(rom.parsed.mapper, 245);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 7)), [0x5e, 1, 1, 1, 1, 1, 0xd0]);

  assert.throws(
    () => new Mapper245(cartFor({ mapper: 245, prg: new Uint8Array(0x108000), chr: new Uint8Array(0) })),
    /supports at most 1 MiB PRG ROM/,
  );
});

/* ------------------------------------------------------------------ */
/* Mapper 249                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 249: T9552 $00 bank order (pattern 0 identity) and mapper 4.5 $02 order unchanged', () => {
  const cartridge = cartFor({
    mapper: 249,
    prg: signaturePrg(16),
    chr: signatureChr(64),
  });
  const mapper = new Mapper249(cartridge);
  assert.equal(mapper.name, 'T9552 (mapper 249)');
  assert.equal(mapper.t9552Order00, true);

  // Pattern 0 is the identity for both PRG and CHR.
  mapper.cpuWrite(0x5000, 0);
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  // 1 KiB CHR mode (inverted): R2=5 -> CHR page 5.
  mapper.cpuWrite(0x8000, 0x82);
  mapper.cpuWrite(0x8001, 5);
  assert.equal(mapper.ppuRead(0x0000), 5);

  // PRG pattern 1: R6=2 -> bank U1(2) = 4.
  mapper.cpuWrite(0x5000, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x44);
  // CHR pattern 1: 1K bank 5 -> U1_chr(5) = 129, wrapped modulo 64 -> page 1.
  assert.equal(mapper.ppuRead(0x0000), 1);
  // Pattern 3: PRG bank 2 -> 16 % 16 = 0; CHR bank 5 -> 65 % 64 = 1.
  mapper.cpuWrite(0x5abc, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 1);
  // Pattern 2: PRG bank 2 -> 8; CHR bank 5 -> 33.
  mapper.cpuWrite(0x5000, 2);
  assert.equal(mapper.cpuRead(0x8000), 0x48);
  assert.equal(mapper.ppuRead(0x0000), 33);

  // PRG RAM, IRQ and save state (including the T9552 pattern register).
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assertMmc3Irq(mapper);
  mapper.cpuWrite(0x5000, 3);
  const restored = assertStateRoundTrip(Mapper249, cartridge, mapper);
  assert.equal(restored.t9552Register, 3);
  assert.equal(restored.cpuRead(0x8000), 0x40);

  // Mapper 4 submapper 5 still uses the $02 bank order (pattern 2 identity).
  const sub5Cart = cartFor({
    mapper: 4,
    prg: signaturePrg(16),
    chr: signatureChr(64),
    nes2: true,
    submapper: 5,
  });
  const sub5 = new Mapper4(sub5Cart);
  sub5.cpuWrite(0x5000, 2);
  sub5.cpuWrite(0x8000, 6);
  sub5.cpuWrite(0x8001, 2);
  assert.equal(sub5.cpuRead(0x8000), 0x42, 'submapper 5 pattern 2 is identity');
  sub5.cpuWrite(0x5000, 0);
  assert.equal(sub5.cpuRead(0x8000), 0x40, 'submapper 5 pattern 0 keeps the old scramble');
  assert.equal(sub5.t9552Order00, false);
  assert.equal(sub5.name, 'MMC3');

  const rom = bootRom(buildMapper249Rom);
  assert.equal(rom.parsed.mapper, 249);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 6)), [0x5e, 1, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 250                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 250: A10 selects register parity, address low byte is the value, mirroring and save state', () => {
  const cartridge = cartFor({
    mapper: 250,
    prg: signaturePrg(16),
    chr: signatureChr(64),
  });
  const mapper = new Mapper250(cartridge);
  assert.equal(mapper.name, 'Nitra MMC3 (mapper 250)');

  // $8006: A10=0 (even) and low byte 6 -> bank select = 6. Data byte ignored.
  mapper.cpuWrite(0x8006, 0xaa);
  assert.equal(mapper.bankSelect, 6);
  // $8401: A10=1 (odd) and low byte 1 -> bank data 1 for R6.
  mapper.cpuWrite(0x8401, 0x55);
  assert.equal(mapper.bankRegs[6], 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);

  // Mirroring register: $A001 has A10=0 (even) and low byte 1 -> value 1.
  mapper.cpuWrite(0xa001, 0xff);
  assert.equal(mapper.mirroringRegister, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa000, 0xff);
  assert.equal(mapper.mirroringRegister, 0);
  assert.equal(mapper.mirroring, 'vertical');
  // Odd A10 is the MMC3 PRG-RAM protect register ($A400 -> value 0).
  mapper.cpuWrite(0xa400, 0x00);
  assert.equal(mapper.mirroringRegister, 0, '$A400 writes the odd register, not mirroring');

  // PRG RAM and CHR banking stay standard MMC3.
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  mapper.cpuWrite(0x8000, 0); // bank select 0 (low byte 0, A10=0)
  mapper.cpuWrite(0x8402, 0); // low byte 2 -> R0 = 2 (CHR 2K bank 1)
  assert.equal(mapper.ppuRead(0x0000), 2);
  assert.equal(mapper.ppuRead(0x0400), 3);

  // Mapper 250 writes MMC3 registers through address lines, not data: the
  // value is the address low byte and A10 selects even/odd.
  mapper.cpuWrite(0xc001, 0); // A10=0 even, low byte 1 -> IRQ latch = 1
  assert.equal(mapper.irqLatch, 1);
  mapper.cpuWrite(0xc400, 0); // A10=1 odd -> IRQ reload flag
  mapper.cpuWrite(0xe400, 0); // A10=1 odd -> IRQ enable
  assert.equal(mapper.irqEnabled, true);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqLine, false, 'reload does not fire yet');
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqLine, true, 'counter reaching zero asserts IRQ');
  mapper.cpuWrite(0xe000, 0); // A10=0 even -> disable + acknowledge
  assert.equal(mapper.irqLine, false);

  const restored = assertStateRoundTrip(Mapper250, cartridge, mapper);
  assert.equal(restored.bankSelect, 0);
  assert.equal(restored.bankRegs[0], 2);
  assert.equal(restored.ppuRead(0x0000), 2);

  const rom = bootRom(buildMapper250Rom);
  assert.equal(rom.parsed.mapper, 250);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 251                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 251: four sequential GA23C outer registers, lock, soft reset and bank masking', () => {
  const cartridge = cartFor({
    mapper: 251,
    prg: signaturePrg(32),
    chr: signatureChr(512),
  });
  const mapper = new Mapper251(cartridge);
  assert.equal(mapper.name, 'GA23C (mapper 251)');

  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);

  // Write four registers in order: r0=$20 (CHR OR), r1=$12 (PRG OR),
  // r2=$1F (CHR A18 + 8 bits from MMC3), r3=$30 (PRG mask = ~$30 & $3f = $0f).
  mapper.cpuWrite(0x6000, 0x20);
  mapper.cpuWrite(0x6000, 0x12);
  mapper.cpuWrite(0x6000, 0x1f);
  mapper.cpuWrite(0x6000, 0x30);
  assert.deepEqual(Array.from(mapper.outerRegs), [0x20, 0x12, 0x1f, 0x30]);
  assert.equal(mapper.outerPointer, 0);
  // PRG: raw R6=1 & mask $0f = 1, OR r1=$12 -> bank 19.
  assert.equal(mapper.cpuRead(0x8000), 0x40 + 19);
  // Fixed last bank raw 63 & $0f = 15, OR $12 -> 31 -> $ff % 32 = 31.
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 31);
  // CHR: raw 1K bank 2 (R0=2) masked to 8 bits, OR r0=$20 | (1<<8) = $120+2.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.chrBankFor(0x0000), (0x120 + 2) % 512);

  // Mask count cccc=8 -> 1 bit from MMC3: raw bank 2 & 1 = 0; raw 3 & 1 = 1.
  mapper.cpuWrite(0x6000, 0x20);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x6000, 0x08);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.chrMask(), 0x01);
  assert.equal(mapper.chrBankFor(0x0000), 0x20);
  // The second 1 KiB half of the 2 KiB R0 bank has raw bank 3; masked to
  // one bit it becomes 1, so the physical bank is $20 | 1 = $21.
  assert.equal(mapper.chrBankFor(0x0400), 0x21);

  // Lock bit r3.6: further outer writes are ignored.
  mapper.cpuWrite(0x6000, 0x00); // r0
  mapper.cpuWrite(0x6000, 0x00); // r1
  mapper.cpuWrite(0x6000, 0x0f); // r2
  mapper.cpuWrite(0x6000, 0x40); // r3: lock, PRG mask all bits
  assert.equal(mapper.outerLocked, true);
  mapper.cpuWrite(0x6000, 0xff); // ignored
  assert.deepEqual(Array.from(mapper.outerRegs), [0x00, 0x00, 0x0f, 0x40]);
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 2);
  assert.equal(mapper.cpuRead(0x8000), 0x42, 'locked outer registers keep R6=2 at bank 2');

  // $6001 soft-resets the outer registers and releases the lock.
  mapper.cpuWrite(0x6001, 0x00);
  assert.deepEqual(Array.from(mapper.outerRegs), [0, 0, 0, 0]);
  assert.equal(mapper.outerLocked, false);
  assert.equal(mapper.outerPointer, 0);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x6000, 0x10);
  mapper.cpuWrite(0x6000, 0x0f);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x51, 'outer OR works again after soft reset');

  // Outer registers overlay PRG RAM at $6000-$6FFF: writes do not reach RAM.
  mapper.cpuWrite(0x7000, 0x5a);
  assert.equal(mapper.cpuRead(0x7000), 0x5a);
  mapper.cpuWrite(0x6000, 0xaa);
  assert.equal(cartridge.prgRam[0], 0x00, 'outer register write did not modify PRG RAM');
  assert.equal(mapper.cpuRead(0x6000), 0x00, '$6000 reads PRG RAM, not the outer register');

  assertMmc3Irq(mapper);
  const restored = assertStateRoundTrip(Mapper251, cartridge, mapper);
  assert.deepEqual(Array.from(restored.outerRegs), Array.from(mapper.outerRegs));
  assert.equal(restored.outerPointer, mapper.outerPointer);
  assert.equal(restored.cpuRead(0x8000), mapper.cpuRead(0x8000));

  const rom = bootRom(buildMapper251Rom);
  assert.equal(rom.parsed.mapper, 251);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 8)), [0x5e, 1, 1, 1, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* Mapper 254                                                          */
/* ------------------------------------------------------------------ */

test('Mapper 254: PRG-RAM reads XOR with the $A001 mask until the first $8000 write', () => {
  const cartridge = cartFor({
    mapper: 254,
    prg: signaturePrg(8),
    chr: new Uint8Array(0),
    battery: true,
  });
  const mapper = new Mapper254(cartridge);
  assert.equal(mapper.name, 'Pikachu Y2K (mapper 254)');

  mapper.cpuWrite(0x6000, 0x33);
  assert.equal(mapper.cpuRead(0x6000), 0x33, 'no mask yet');
  mapper.cpuWrite(0xa001, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x33 ^ 0x5a, 'reads are XORed before any $8000 write');
  // Writes are not XORed: writing $11 stores $11.
  mapper.cpuWrite(0x6000, 0x11);
  assert.equal(cartridge.prgRam[0], 0x11);
  assert.equal(mapper.cpuRead(0x6000), 0x11 ^ 0x5a);
  // Changing the mask affects reads immediately.
  mapper.cpuWrite(0xa001, 0xff);
  assert.equal(mapper.cpuRead(0x6000), 0x11 ^ 0xff);

  // First even $8000 write (normal bank select) disables the XOR and keeps
  // the normal MMC3 bank selection.
  mapper.cpuWrite(0x8000, 6);
  assert.equal(mapper.xorDisabled, true);
  assert.equal(mapper.bankSelect, 6);
  assert.equal(mapper.cpuRead(0x6000), 0x11);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  mapper.cpuWrite(0xa001, 0xaa);
  assert.equal(mapper.cpuRead(0x6000), 0x11, 'mask changes no longer affect reads');

  // Standard MMC3 CHR RAM banking and IRQ.
  mapper.cpuWrite(0x8000, 0);
  mapper.cpuWrite(0x8001, 2);
  mapper.ppuWrite(0x0000, 0x3c);
  assert.equal(mapper.ppuRead(0x0000), 0x3c);
  assertMmc3Irq(mapper);

  // Save/load preserves mask and reset-detection flag (including an active mask).
  const activeCart = cartFor({ mapper: 254, prg: signaturePrg(8), chr: new Uint8Array(0), battery: true });
  const active = new Mapper254(activeCart);
  active.cpuWrite(0x6000, 0x42);
  active.cpuWrite(0xa001, 0x0f);
  const restored = assertStateRoundTrip(Mapper254, activeCart, active);
  assert.equal(restored.xorMask, 0x0f);
  assert.equal(restored.xorDisabled, false);
  assert.equal(restored.cpuRead(0x6000), 0x42 ^ 0x0f);

  const rom = bootRom(buildMapper254Rom);
  assert.equal(rom.parsed.mapper, 254);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 6)), [0x5e, 1, 1, 1, 1, 0xd0]);
});

/* ------------------------------------------------------------------ */
/* All Round 28 MMC3 ROMs                                              */
/* ------------------------------------------------------------------ */

test('Round 28 MMC3 test ROMs: all nine builders produce byte-identical, bootable ROMs with passing markers', () => {
  const expectedCounts = {
    'polycore-mapper37.nes': [5, buildMapper37Rom],
    'polycore-mapper47.nes': [5, buildMapper47Rom],
    'polycore-mapper118.nes': [6, buildMapper118Rom],
    'polycore-mapper119.nes': [6, buildMapper119Rom],
    'polycore-mapper245.nes': [7, buildMapper245Rom],
    'polycore-mapper249.nes': [6, buildMapper249Rom],
    'polycore-mapper250.nes': [5, buildMapper250Rom],
    'polycore-mapper251.nes': [8, buildMapper251Rom],
    'polycore-mapper254.nes': [6, buildMapper254Rom],
  };
  assert.equal(ROUND28_MMC3_ROMS.length, 9);
  for (const [name, build] of ROUND28_MMC3_ROMS) {
    const [count, expectedBuilder] = expectedCounts[name];
    assert.equal(build, expectedBuilder, `${name} is exported from ROUND28_MMC3_ROMS`);
    const first = build();
    const second = build();
    assert.equal(bytesEqual(first, second), true, `${name} builder is deterministic`);
    const { parsed, sys } = bootRom(build);
    const expected = [0x5e, ...new Array(count - 2).fill(1), 0xd0];
    assert.equal(parsed.mapper, Number(name.match(/mapper(\d+)/)[1]));
    assert.deepEqual(Array.from(sys.ram.subarray(0, count)), expected, name);
  }
});
