import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper64 } from '../../systems/nes/Mapper64.js';
import { createMapper, isMapperSupported, supportedMappers } from '../../systems/nes/Mapper.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

function ramboCartridge(mapper = 64, extra = {}) {
  return cartridgeFor({
    mapper,
    prg: new Uint8Array(65536),
    chr: new Uint8Array(65536),
    mirroring: 'vertical',
    ...extra,
  });
}

function patternPrg(size) {
  const prg = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    prg[i] = (Math.floor(i / 0x2000) * 0x20 + (i & 0xff)) & 0xff;
  }
  return prg;
}

function patternChr(size) {
  const chr = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    chr[i] = (Math.floor(i / 0x400) * 0x10 + 3 + (i % 13)) & 0xff;
  }
  return chr;
}

function selectBank(mapper, register, value) {
  mapper.cpuWrite(0x8000, register & 0x0f);
  mapper.cpuWrite(0x8001, value);
}

test('RAMBO-1 mappers 64 and 158 register, validate sizes and expose names', () => {
  assert.equal(isMapperSupported(64), true);
  assert.equal(isMapperSupported(158), true);
  assert.ok(supportedMappers().includes(64));
  assert.ok(supportedMappers().includes(158));
  const m64 = createMapper(ramboCartridge(64));
  assert.ok(m64 instanceof Mapper64);
  assert.equal(m64.variant, 64);
  assert.equal(m64.isMapper158, false);
  assert.equal(m64.name, 'Tengen RAMBO-1');
  const m158 = createMapper(ramboCartridge(158));
  assert.ok(m158 instanceof Mapper64);
  assert.equal(m158.variant, 158);
  assert.equal(m158.isMapper158, true);
  assert.equal(m158.name, 'Tengen RAMBO-1');

  const badPrg = parseInes(makeInesRom({ mapper: 64, prg: new Uint8Array(16384), chr: new Uint8Array(8192) }));
  badPrg.prgRom = new Uint8Array(4096);
  assert.throws(
    () => new Mapper64(new NesCartridge(badPrg)),
    /Tengen RAMBO-1 needs PRG ROM in 8 KiB banks/,
  );
  const badChr = parseInes(makeInesRom({ mapper: 64, prg: new Uint8Array(32768), chr: new Uint8Array(8192) }));
  badChr.chrRom = new Uint8Array(1536);
  assert.throws(
    () => new Mapper64(new NesCartridge(badChr)),
    /Tengen RAMBO-1 needs CHR ROM in 1 KiB banks or CHR RAM/,
  );
  // RAMBO-1 has no PRG RAM; $6000-$7FFF reads open bus and ignores writes.
  const noRam = new Mapper64(ramboCartridge(64));
  noRam.openBus = () => 0xa5;
  noRam.cpuWrite(0x6000, 0x11);
  assert.equal(noRam.cpuRead(0x6000), 0xa5);
  assert.equal(noRam.cpuRead(0x7fff), 0xa5);
});

test('RAMBO-1 PRG banking: R6/R7/RF, fixed last bank, P swap and bus decoding', () => {
  const prg = patternPrg(65536);
  const chr = patternChr(65536);
  const mapper = new Mapper64(cartridgeFor({ mapper: 64, prg, chr }));
  // Reset: all bank registers 0, $E000 fixed to bank 7.
  assert.equal(mapper.prgBankFor(0xe000), 7);
  assert.equal(mapper.cpuRead(0xe000), prg[7 * 0x2000]);
  selectBank(mapper, 6, 2);
  selectBank(mapper, 7, 3);
  selectBank(mapper, 15, 5);
  assert.equal(mapper.prgBankFor(0x8000), 2);
  assert.equal(mapper.prgBankFor(0xa000), 3);
  assert.equal(mapper.prgBankFor(0xc000), 5);
  assert.equal(mapper.prgBankFor(0xe000), 7);
  assert.equal(mapper.cpuRead(0x8000), prg[2 * 0x2000]);
  assert.equal(mapper.cpuRead(0xa123), prg[3 * 0x2000 + 0x123]);
  assert.equal(mapper.cpuRead(0xcfff), prg[5 * 0x2000 + 0xfff]);

  // P bit swaps R6 and RF, R7 stays at $A000.
  mapper.cpuWrite(0x8000, 0x40 | 15);
  mapper.cpuWrite(0x8001, 6);
  assert.equal(mapper.prgBankFor(0x8000), 6);
  assert.equal(mapper.prgBankFor(0xa000), 3);
  assert.equal(mapper.prgBankFor(0xc000), 2);
  assert.equal(mapper.prgBankFor(0xe000), 7);

  // Register writes are decoded across $8000-$FFFF with mask $E001; unused
  // register indices (10-14) do not touch any PRG/CHR bank.
  mapper.cpuWrite(0x9ffe, 15);
  mapper.cpuWrite(0x9fff, 4);
  assert.equal(mapper.prgBankFor(0xc000), 4);
  mapper.cpuWrite(0x8000, 10);
  const before = Array.from(mapper.bankRegs);
  mapper.cpuWrite(0x8001, 0xff);
  assert.deepEqual(Array.from(mapper.bankRegs), before);
});

test('RAMBO-1 CHR banking: 2 KiB mode, full 1 KiB K mode and CHR A12 inversion', () => {
  const chr = patternChr(65536);
  const mapper = new Mapper64(cartridgeFor({ mapper: 64, prg: new Uint8Array(32768), chr }));
  const chrBankAt = (address) => {
    const value = mapper.ppuRead(address);
    for (let bank = 0; bank < 64; bank++) {
      if (chr[bank * 0x400 + (address & 0x3ff)] === value) {
        // Verify low offset too so the match is unique.
        return bank;
      }
    }
    return -1;
  };

  // K=0, C=0: R0 and R1 are 2 KiB banks (low bit ignored, PPU A10 passes).
  selectBank(mapper, 0, 0x04); // even -> banks 4/5
  selectBank(mapper, 1, 0x08); // even -> banks 8/9
  selectBank(mapper, 2, 0x0a);
  selectBank(mapper, 3, 0x0b);
  selectBank(mapper, 4, 0x0c);
  selectBank(mapper, 5, 0x0d);
  assert.equal(mapper.chrBankFor(0x0000), 4);
  assert.equal(mapper.chrBankFor(0x0400), 5);
  assert.equal(mapper.chrBankFor(0x0800), 8);
  assert.equal(mapper.chrBankFor(0x0c00), 9);
  assert.equal(mapper.chrBankFor(0x1000), 0x0a);
  assert.equal(mapper.chrBankFor(0x1400), 0x0b);
  assert.equal(mapper.chrBankFor(0x1800), 0x0c);
  assert.equal(mapper.chrBankFor(0x1c00), 0x0d);
  assert.equal(chrBankAt(0x0000), 4);
  assert.equal(chrBankAt(0x1c00), 0x0d);
  // Low bit of a 2 KiB bank register is ignored.
  selectBank(mapper, 0, 0x05);
  assert.equal(mapper.chrBankFor(0x0000), 4);
  assert.equal(mapper.chrBankFor(0x0400), 5);
  selectBank(mapper, 0, 0x04);

  // C=1 swaps the two 4 KiB halves.
  mapper.cpuWrite(0x8000, 0x80 | 0);
  assert.equal(mapper.chrBankFor(0x0000), 0x0a);
  assert.equal(mapper.chrBankFor(0x0400), 0x0b);
  assert.equal(mapper.chrBankFor(0x1000), 4);
  assert.equal(mapper.chrBankFor(0x1400), 5);
  assert.equal(mapper.chrBankFor(0x1c00), 9);

  // K=1 exposes four independent 1 KiB banks using R8/R9.
  selectBank(mapper, 8, 0x12);
  selectBank(mapper, 9, 0x13);
  mapper.cpuWrite(0x8000, 0x20); // K=1, C=0
  assert.equal(mapper.chrBankFor(0x0000), 4);
  assert.equal(mapper.chrBankFor(0x0400), 0x12);
  assert.equal(mapper.chrBankFor(0x0800), 8);
  assert.equal(mapper.chrBankFor(0x0c00), 0x13);
  assert.equal(mapper.chrBankFor(0x1000), 0x0a);
  assert.equal(mapper.chrBankFor(0x1c00), 0x0d);

  // K=1, C=1: $0000-$0FFF uses R2-R5, $1000-$1FFF uses R0/R8/R1/R9.
  mapper.cpuWrite(0x8000, 0x80 | 0x20);
  assert.equal(mapper.chrBankFor(0x0000), 0x0a);
  assert.equal(mapper.chrBankFor(0x0400), 0x0b);
  assert.equal(mapper.chrBankFor(0x0800), 0x0c);
  assert.equal(mapper.chrBankFor(0x0c00), 0x0d);
  assert.equal(mapper.chrBankFor(0x1000), 4);
  assert.equal(mapper.chrBankFor(0x1400), 0x12);
  assert.equal(mapper.chrBankFor(0x1800), 8);
  assert.equal(mapper.chrBankFor(0x1c00), 0x13);

  // CHR RAM uses the same mapping and is writable.
  const ram = new Mapper64(
    cartridgeFor({ mapper: 64, prg: new Uint8Array(32768), chr: new Uint8Array(0) }),
  );
  ram.ppuWrite(0x0410, 0x77);
  assert.equal(ram.ppuRead(0x0410), 0x77);
});

test('RAMBO-1 mirroring: mapper 64 $A000 controls vertical/horizontal; 158 ignores it', () => {
  const m64 = new Mapper64(ramboCartridge(64, { mirroring: 'vertical' }));
  const changes = [];
  m64.onMirroring = (value) => changes.push(value);
  m64.cpuWrite(0xa000, 0x01);
  assert.equal(m64.mirroring, 'horizontal');
  m64.cpuWrite(0xa000, 0x00);
  assert.equal(m64.mirroring, 'vertical');
  m64.cpuWrite(0xa123, 0x01); // odd/mirrored address: $A000 register is even-only
  assert.equal(m64.mirroring, 'vertical');
  m64.cpuWrite(0xaffe, 0x01);
  assert.equal(m64.mirroring, 'horizontal');
  assert.deepEqual(changes, ['horizontal', 'vertical', 'horizontal']);

  const m158 = new Mapper64(ramboCartridge(158, { mirroring: 'vertical' }));
  const changes158 = [];
  m158.onMirroring = (value) => changes158.push(value);
  m158.cpuWrite(0xa000, 0x01);
  assert.equal(m158.mirroring, 'vertical', 'mapper 158 does not connect the $A000 mirroring bit');
  assert.equal(m158.mirroringLatch, 1, 'the register still latches internally');
  m158.cpuWrite(0xa000, 0x00);
  assert.equal(m158.mirroring, 'vertical');
  assert.deepEqual(changes158, []);
});

test('mapper 158: CHR A17 drives CIRAM A10 nametable pages for 2 KiB, 1 KiB and inverted modes', () => {
  const m158 = new Mapper64(ramboCartridge(158));
  // K=0: NT0/NT1 follow R0 bit7, NT2/NT3 follow R1 bit7.
  selectBank(m158, 0, 0x81); // R0 bit7=1; CHR bank low bits 1/0 (2KiB ignores low bit -> 0x80)
  selectBank(m158, 1, 0x02); // R1 bit7=0
  assert.equal(m158.nametablePageFor(0x2000), 1);
  assert.equal(m158.nametablePageFor(0x2400), 1);
  assert.equal(m158.nametablePageFor(0x2800), 0);
  assert.equal(m158.nametablePageFor(0x2c00), 0);

  m158.ppuWriteNametable(0x2000, 0x11);
  m158.ppuWriteNametable(0x2800, 0x22);
  // Page 1 is selected at $2000, page 0 at $2800, so they are distinct.
  assert.equal(m158.ppuReadNametable(0x2000), 0x11);
  assert.equal(m158.ppuReadNametable(0x2800), 0x22);
  // $2000 and $2400 share page 1 and same offset -> same byte.
  assert.equal(m158.ppuReadNametable(0x2400), 0x11);

  // PPU $3000-$3EFF uses the upper 1 KiB slots (R2-R5 when C=0).
  selectBank(m158, 2, 0x83); // slot 4 = R2 bit7=1
  selectBank(m158, 3, 0x04); // slot 5 = R3 bit7=0
  assert.equal(m158.nametablePageFor(0x3000), 1);
  assert.equal(m158.nametablePageFor(0x3400), 0);

  // Inverted C=1: $2000-$2FFF uses R2-R5.
  m158.cpuWrite(0x8000, 0x80);
  assert.equal(m158.nametablePageFor(0x2000), 1); // R2 bit7
  assert.equal(m158.nametablePageFor(0x2400), 0); // R3 bit7
  // K=1: R0/R8/R1/R9 drive the four slots when C=0.
  selectBank(m158, 8, 0x85);
  selectBank(m158, 9, 0x06);
  m158.cpuWrite(0x8000, 0x20);
  assert.equal(m158.nametablePageFor(0x2000), 1); // R0 bit7
  assert.equal(m158.nametablePageFor(0x2400), 1); // R8 bit7
  assert.equal(m158.nametablePageFor(0x2800), 0); // R1 bit7
  assert.equal(m158.nametablePageFor(0x2c00), 0); // R9 bit7

  // CHR ROM sees bits 0-6 only on mapper 158.
  assert.equal(m158.chrBankFor(0x0000), 0x01, 'R0=0x81 masked to 0x01');
  // On plain mapper 64, bit 7 is part of the CHR bank and no CIRAM hook exists.
  const m64 = new Mapper64(ramboCartridge(64));
  assert.equal(m64.ppuReadNametable, undefined);
  const m64BigChr = new Mapper64(ramboCartridge(64, { chr: new Uint8Array(262144) }));
  selectBank(m64BigChr, 0, 0x81);
  assert.equal(m64BigChr.chrBankFor(0x0000), 0x80, 'mapper 64 uses CHR bit 7');
});

test('RAMBO-1 IRQ cycle mode: four-stage prescaler, reload odd kick, delay, ack/disable/enable', () => {
  const mapper = new Mapper64(ramboCartridge(64));
  mapper.cpuWrite(0xe001, 0); // enable IRQ (no pending yet)
  mapper.cpuWrite(0xc000, 0); // latch = 0
  // $C001: cycle mode, clears counter/reloads, resets prescaler to 0.
  mapper.cpuWrite(0xc001, 1);
  assert.equal(mapper.irqMode, true);
  assert.equal(mapper.irqReload, true);
  assert.equal(mapper.irqPrescaler, 0);

  // Four-stage prescaler: first clock happens after exactly 4 CPU cycles.
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqCounter, 0, 'no clock before the fourth cycle');
  assert.equal(mapper.irqDelay, 0);
  mapper.advanceCpuCycles(1); // tick 1: reload latch 0 -> fires, delay 4
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqDelay, 4);
  assert.equal(mapper.irqLine, false, 'IRQ waits four CPU cycles');
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqDelay, 0);
  assert.equal(mapper.irqLine, true, 'IRQ asserts after the 4-cycle delay');

  // $E000 acknowledges and disables; $E001 re-enables without acknowledging
  // an already pending IRQ (write E001 first while E000 cleared it, then set
  // pending and verify E001 leaves the line asserted).
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqLine, false);
  mapper.cpuWrite(0xe001, 0);
  mapper.irqPending = true;
  mapper.cpuWrite(0xe001, 0);
  assert.equal(mapper.irqLine, true, '$E001 does not acknowledge a pending IRQ');
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqLine, false);

  // Non-zero latch with $C001 gets the odd kick (latch|1); latch=2 gives 3
  // on the reload clock, then decrements 3->2->1->0 over subsequent clocks.
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 1);
  mapper.cpuWrite(0xe001, 0);
  mapper.advanceCpuCycles(4); // reload: counter = 2|1 = 3
  assert.equal(mapper.irqCounter, 3);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqCounter, 2);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqCounter, 1);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(4); // 1 -> 0, schedule after 4 more cycles
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqDelay, 4);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xe000, 0);

  // Latch=5 first reload ORs to 5 (odd stays 5), then 5->4->3->2->1->0 over
  // five more clocks. A zero counter without $C001 reloads latch silently.
  mapper.cpuWrite(0xc000, 5);
  mapper.cpuWrite(0xc001, 1);
  mapper.cpuWrite(0xe001, 0);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqCounter, 5);
  for (const expected of [4, 3, 2, 1]) {
    mapper.advanceCpuCycles(4);
    assert.equal(mapper.irqCounter, expected);
  }
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqCounter, 0);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqLine, true);
  assert.equal(mapper.irqCounter, 5, 'cycle mode reloaded latch 5 silently while the delay elapsed');
  mapper.cpuWrite(0xe000, 0);
  mapper.cpuWrite(0xe001, 0);
  mapper.advanceCpuCycles(4); // counter 5 -> 4
  assert.equal(mapper.irqCounter, 4);
  assert.equal(mapper.irqDelay, 0);
  assert.equal(mapper.irqLine, false);

  // Disabled counter still reloads/decrements but schedules no IRQ.
  mapper.cpuWrite(0xe000, 0);
  mapper.cpuWrite(0xc000, 0);
  mapper.cpuWrite(0xc001, 1);
  mapper.advanceCpuCycles(8);
  assert.equal(mapper.irqDelay, 0);
  assert.equal(mapper.irqLine, false);
  // $E000 cancels a scheduled delay before it becomes visible.
  mapper.cpuWrite(0xe001, 0);
  mapper.cpuWrite(0xc000, 0);
  mapper.cpuWrite(0xc001, 1);
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqDelay, 4);
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqDelay, 0);
  mapper.advanceCpuCycles(8);
  assert.equal(mapper.irqLine, false);
});

test('RAMBO-1 IRQ scanline mode uses the 16-M2-low filter and ignores A12 in cycle mode', () => {
  const mapper = new Mapper64(ramboCartridge(64));
  const low = () => mapper.ppuRead(0x0000);
  const high = () => mapper.ppuRead(0x1000);
  // A low-A12 read followed by 16 CPU cycles fills the 4-bit filter; the next
  // CPU cycle with A12 high clocks the IRQ counter.
  const lowPhase = () => {
    low();
    mapper.advanceCpuCycles(16);
  };
  const highPhase = () => {
    high();
    mapper.advanceCpuCycles(1);
  };
  mapper.cpuWrite(0xe001, 0);
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0); // scanline mode
  assert.equal(mapper.irqMode, false);

  lowPhase();
  highPhase(); // A12 rise 1: reload 2|1=3
  assert.equal(mapper.irqCounter, 3);
  assert.equal(mapper.irqLine, false);
  lowPhase();
  highPhase(); // 2
  assert.equal(mapper.irqCounter, 2);
  lowPhase();
  highPhase(); // 1
  assert.equal(mapper.irqCounter, 1);
  lowPhase();
  highPhase(); // 0 -> delay 4 CPU cycles
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqDelay, 4);
  assert.equal(mapper.irqLine, false);
  // Repeated high reads without a fresh low phase do not clock again.
  high();
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0);
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true, 'scanline IRQ also waits four CPU cycles');
  mapper.cpuWrite(0xe000, 0);

  // Filter boundary: 15 low M2 cycles are not enough, the 16th fills it.
  mapper.cpuWrite(0xc000, 5);
  mapper.cpuWrite(0xc001, 0); // clears counter and requests reload
  mapper.cpuWrite(0xe001, 0);
  low();
  mapper.advanceCpuCycles(15);
  assert.equal(mapper.m2Filter, 15);
  high();
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqReload, true, '15 low cycles must not clock');
  low();
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.m2Filter, 16);
  high();
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqReload, false, '16 low cycles clock the counter');
  assert.equal(mapper.irqCounter, 5);
  // While A12 stays high the filter resets to 0 and does not re-clock.
  mapper.advanceCpuCycles(20);
  assert.equal(mapper.irqCounter, 5);
  assert.equal(mapper.m2Filter, 0);
  mapper.cpuWrite(0xe000, 0);

  // In cycle mode A12 edges are ignored.
  mapper.cpuWrite(0xc000, 1);
  mapper.cpuWrite(0xc001, 1); // cycle mode, reload
  mapper.cpuWrite(0xe001, 0);
  low();
  high();
  low();
  high();
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqReload, true, 'A12 edges did not clock while in cycle mode');
  assert.equal(mapper.irqCounter, 0);
});

test('RAMBO-1 save state: banks, mirroring, IRQ prescaler/delay/mode and mapper-158 CIRAM', () => {
  const prg = patternPrg(65536);
  const chr = patternChr(65536);
  const cartridge = cartridgeFor({ mapper: 64, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper64(cartridge);
  mapper.cpuWrite(0x8000, 0x60 | 6);
  mapper.cpuWrite(0x8001, 2);
  mapper.cpuWrite(0x8000, 0x60 | 7);
  mapper.cpuWrite(0x8001, 3);
  mapper.cpuWrite(0x8000, 0x60 | 15);
  mapper.cpuWrite(0x8001, 5);
  mapper.cpuWrite(0xa000, 1);
  mapper.cpuWrite(0xc000, 7);
  mapper.cpuWrite(0xc001, 1);
  mapper.cpuWrite(0xe001, 0);
  mapper.advanceCpuCycles(5); // prescaler 1, counter 7 after one clock
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.bankSelect, 0x6f);
  assert.equal(state.bankRegs.length, 16);
  assert.equal(state.irqMode, true);
  assert.equal(state.irqPrescaler, 1);
  assert.equal(state.irqCounter, 7);
  assert.equal(state.mirroring, 'horizontal');

  const restored = new Mapper64(cartridge);
  const changes = [];
  restored.onMirroring = (value) => changes.push(value);
  restored.loadState(state);
  assert.equal(restored.bankSelect, 0x6f);
  assert.equal(restored.prgBankFor(0x8000), 5, 'P=1 swaps R6 and RF');
  assert.equal(restored.prgBankFor(0xa000), 3);
  assert.equal(restored.prgBankFor(0xc000), 2);
  assert.equal(restored.mirroring, 'horizontal');
  assert.deepEqual(changes, ['horizontal']);
  assert.equal(restored.irqLatch, 7);
  assert.equal(restored.irqCounter, 7);
  assert.equal(restored.irqPrescaler, 1);
  assert.equal(restored.irqMode, true);
  assert.equal(restored.irqEnabled, true);
  restored.advanceCpuCycles(3);
  assert.equal(restored.irqPrescaler, 0);
  assert.equal(restored.irqCounter, 6);

  // Mapper 158 state includes the 2 KiB CIRAM and restores nametable pages.
  const m158 = new Mapper64(ramboCartridge(158));
  selectBank(m158, 0, 0x80); // page 1 for NT0/NT1
  m158.ppuWriteNametable(0x2100, 0x5a);
  const state158 = JSON.parse(JSON.stringify(m158.saveState()));
  assert.equal(state158.ciram.length, 2048);
  assert.equal(state158.ciram[0x400 + 0x100], 0x5a);
  const restored158 = new Mapper64(ramboCartridge(158));
  restored158.loadState(state158);
  assert.equal(restored158.ppuReadNametable(0x2100), 0x5a);
  assert.equal(restored158.nametablePageFor(0x2100), 1);
  // Loading a state without new fields stays safe (legacy state tolerance).
  restored158.loadState({});
  assert.equal(restored158.irqLine, false);
});
