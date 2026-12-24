import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import {
  Nes,
  NES_PALETTE_RGB,
  NES_SAVE_STATE_BLOCK_VERSION,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  MIXER_MAX_TND_INDEX,
  mixChannels,
  hashNesState,
  validateNesSaveStateBlock,
} from '../../systems/nes/index.js';
import {
  Cpu6502,
  FLAG,
  OPCODES,
  OFFICIAL_OPCODE_COUNT,
  UNOFFICIAL_OPCODE_COUNT,
} from '../../systems/nes/Cpu6502.js';
import { Apu, TRIANGLE_SEQUENCE } from '../../systems/nes/Apu.js';
import {
  ROUND36_ROMS,
  ROUND36_ROM_FILES,
  ROUND36_SUBDOT_CONFIGS,
  ROUND36_SUBDOT_DELAY,
  ROUND36_APU4015_SCHEDULE,
} from '../../scripts/round36-roms.js';
import { assembleAndLoad, bytesEqual, createCpuFixture, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

function makeMmc5Cart({ submapper = 0, prgSize = 32 * 1024, chrSize = 8 * 1024 } = {}) {
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper,
    prgRamShift: 0,
    prg: new Uint8Array(prgSize),
    chr: new Uint8Array(chrSize),
    mirroring: 'horizontal',
  });
  const cartridge = new NesCartridge(parseInes(rom));
  return { cartridge, mapper: new Mapper5(cartridge) };
}

function pixelAt(fb, x, y) {
  const offset = (y * 256 + x) * 4;
  return Array.from(fb.subarray(offset, offset + 3));
}

function paletteRgb(index) {
  return Array.from(NES_PALETTE_RGB.subarray(index * 3, index * 3 + 3));
}

function withBlockPayload(state, payload) {
  const block = { ...state.block, payload };
  block.length = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  return { ...state, block };
}

/* --- 1. Overall build / headers / markers ------------------------------- */

test('Round 36 test ROMs: builders match files, NES 2.0 headers and markers', () => {
  assert.deepEqual(ROUND36_ROM_FILES, [
    'polycore-mmc5-exram-subdot.nes',
    'polycore-cpu-interrupts.nes',
    'polycore-apu-4015.nes',
  ]);
  assert.equal(ROUND36_SUBDOT_CONFIGS.length, 16);
  assert.deepEqual(ROUND36_SUBDOT_CONFIGS.slice(0, 9).map((c) => [c.mode, c.extra]), [
    [0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [2, 0],
  ]);
  assert.equal(ROUND36_SUBDOT_CONFIGS.at(-1).mode, 2);
  assert.equal(ROUND36_SUBDOT_CONFIGS.at(-1).extra, 7);
  assert.deepEqual({ ...ROUND36_SUBDOT_DELAY }, { inner: 200, outer: 6, nops: 594, bitPad: 1 });

  for (const [name, build] of ROUND36_ROMS) {
    const bytes = new Uint8Array(readFileSync(join(ROM_DIR, name)));
    assert.ok(bytesEqual(bytes, build()), `${name}: file matches builder`);
    assert.equal(bytes.length, 16 + 32 * 1024 + 8 * 1024, `${name}: file size`);
    const cartridge = parseInes(bytes);
    assert.equal(cartridge.format, 'NES 2.0', `${name}: NES 2.0`);
    assert.equal(cartridge.mapper, name === 'polycore-mmc5-exram-subdot.nes' ? 5 : 0, `${name}: mapper`);
    assert.equal(cartridge.submapper, 0, `${name}: submapper 0`);
    assert.equal(cartridge.prgRom.length, 32 * 1024, `${name}: 32 KiB PRG`);
    assert.equal(cartridge.chrRom.length, 8 * 1024, `${name}: 8 KiB CHR`);
  }
});

test('Round 36 MMC5 ExRAM sub-dot ROM: 16 dot offsets, mode-0 pixels and mode-2 readback', () => {
  const { sys } = loadRom('polycore-mmc5-exram-subdot.nes', { headless: true, renderPixels: true });
  for (let i = 0; i < 70; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 0x5e, 'magic');
  assert.equal(sys.ram[0x01], 0x01, 'pass');
  assert.equal(sys.ram[0x0f], 0xd0, 'final marker');
  assert.equal(sys.ram[0x02], 3, 'shown config');
  assert.deepEqual(sys.mapper.exramArbitration, { cpuWins: 1, ppuWins: 1 });
  assert.equal(sys.mapper.exramLastConflict.mode, 2);
  assert.equal(sys.mapper.exramLastConflict.address, 0xaa);
  assert.equal(sys.mapper.exramLastConflict.winner, 'ppu');
  assert.ok(sys.mapper.exramLastConflict.dot > 0);

  const results = Array.from(sys.ram.subarray(0x30, 0x40));
  for (let i = 0; i < 8; i++) {
    assert.equal(results[i], 0xff, `mode-0 config ${i} was not mapped to a greened tile`);
  }
  const mode2 = results.slice(8);
  assert.equal(mode2.filter((value) => value === 0).length, 1, 'exactly one same-dot PPU win');
  assert.equal(mode2.filter((value) => value === 0x55).length, 7, 'seven non-same-dot CPU writes read back');
  assert.equal(mode2[3], 0x00, 'config 11 lands on the PPU fetch dot (7-cycle-reset retune)');
  assert.ok(mode2.every((value) => value === 0x00 || value === 0x55));

  const red = paletteRgb(0x16);
  const green = paletteRgb(0x2a);
  const fb = sys.ppu.framebuffer;
  for (let y = 40; y <= 43; y++) {
    for (let x = 0; x < 256; x++) {
      assert.deepEqual(pixelAt(fb, x, y), red, `row ${y} pixel ${x} classic red`);
    }
  }
  for (let y = 44; y <= 47; y++) {
    for (let x = 0; x < 256; x++) {
      const expected = x >= 80 && x <= 87 ? green : red;
      assert.deepEqual(pixelAt(fb, x, y), expected, `row ${y} pixel ${x} split threshold`);
    }
  }
});

test('Round 36 CPU interrupt ROM and APU $4015 ROM: markers, counters and exact read cycles', () => {
  {
    const { sys } = loadRom('polycore-cpu-interrupts.nes', { headless: true });
    for (let i = 0; i < 10; i++) sys.runFrame();
    assert.equal(sys.ram[0x00], 0xfd, 'reset SP');
    assert.equal(sys.ram[0x01], 0xb4, 'reset I/P bits');
    assert.equal(sys.ram[0x02], 0x01, 'illegal combined RMW plus LAX/SAX');
    assert.equal(sys.ram[0x03], 0x42, 'branch taken/not-taken checks');
    assert.equal(sys.ram[0x04], 0x33, 'OAM DMA marker');
    assert.equal(sys.ram[0x05], 10, 'NMI counter after 10 frames');
    assert.equal(sys.ram[0x06], 9, 'IRQ counter after 10 frames');
    assert.equal(sys.ram[0x08], 0x40, 'frame IRQ result');
    assert.equal(sys.ram[0x09], 0x77, 'DMA/RAM check');
    assert.equal(sys.ram[0x0a], 0x5e, 'magic');
    assert.equal(sys.ram[0xfe], 0x00, 'pass');
    assert.equal(sys.ram[0x0f], 0xd0, 'final marker');
    assert.equal(sys.lastOamDmaCycles, 513, 'OAM DMA halt length (513-cycle alignment after the 7-cycle reset)');
  }
  {
    const { sys } = loadRom('polycore-apu-4015.nes', { headless: true });
    const readCycles = [];
    const originalRead8 = sys.cpu.read8.bind(sys.cpu);
    sys.cpu.read8 = (address) => {
      if ((address & 0xffff) === 0x4015) readCycles.push(sys.cpu.currentReadCycle);
      return originalRead8(address);
    };
    for (let i = 0; i < 10; i++) sys.runFrame();
    assert.deepEqual(readCycles, [29829, 29835, 29847]);
    assert.equal(sys.ram[0x00], 0x5e, 'magic');
    assert.equal(sys.ram[0x01], 0x01, 'pass');
    assert.equal(sys.ram[0x0f], 0xd0, 'final marker');
    assert.equal(sys.ram[0x0400], 0x40, 'first read sees the same-cycle frame IRQ');
    assert.equal(sys.ram[0x0401], 0x40, 'second read before clear still sees it');
    assert.equal(sys.ram[0x0402], 0x00, 'third read after clear returns zero');
    assert.deepEqual(sys.apu.frameStatusReads, []);
    assert.equal(ROUND36_APU4015_SCHEDULE.nops > 0, true);
  }
});

/* --- 2. MMC5A pins, strobes, timer and open-bus range ------------------- */

test('Round 36 MMC5A: pin inputs/outputs, function strobes, memoryless $5800-$5BFF and 16-bit timer', () => {
  const { mapper } = makeMmc5Cart({ submapper: 1 });
  mapper.openBus = () => 0x34;
  assert.equal(mapper.mmc5aPortControl, 0xc0, '$5207 reset value');
  assert.equal(mapper.mmc5aPortData, 0x00, '$5208 reset value');
  assert.equal(mapper.mmc5aPinInputCl3, 0);
  assert.equal(mapper.mmc5aPinInputSl3, 0);
  assert.equal(mapper.mmc5aCl3Strobes, 0);
  assert.equal(mapper.mmc5aSl3Strobes, 0);
  assert.equal(mapper.mmc5aLastStrobe, null);

  // Input direction (reset): pin levels appear in bits 6/7, low bits are open bus.
  assert.equal(mapper.cpuRead(0x5208), 0x34);
  mapper.setMmc5aPinInputs(1, 0);
  assert.equal(mapper.cpuRead(0x5208), 0x74);
  mapper.setMmc5aPinInputs(1, 1);
  assert.equal(mapper.cpuRead(0x5208), 0xf4);
  mapper.setMmc5aPinInputs(0, 1);
  assert.equal(mapper.cpuRead(0x5208), 0xb4);
  mapper.setMmc5aPinInputs(0, 0);

  // Output direction: only data bits 7/6 exist; unused bits are masked.
  mapper.cpuWrite(0x5207, 0x00);
  mapper.cpuWrite(0x5208, 0xff);
  assert.equal(mapper.mmc5aPortData, 0xc0);
  assert.equal(mapper.cpuRead(0x5208), 0xf4);
  mapper.cpuWrite(0x5208, 0x80);
  assert.equal(mapper.cpuRead(0x5208), 0xb4);
  mapper.cpuWrite(0x5208, 0x40);
  assert.equal(mapper.cpuRead(0x5208), 0x74);
  mapper.cpuWrite(0x5207, 0xff);
  assert.equal(mapper.mmc5aPortControl, 0xc3, '$5207 keeps only bits 7/6/1/0');
  assert.equal(mapper.cpuRead(0x5207), 0x34, '$5207 is write-only open bus');

  // Function mode: CL3 is strobed on $5800-$5BFF reads, SL3 on writes.
  mapper.cpuWrite(0x5207, 0x01);
  mapper.readCycleProvider = () => 10;
  mapper.cpuCycleProvider = () => 20;
  assert.equal(mapper.cpuRead(0x5800), 0x34, 'peripheral read returns open bus');
  assert.equal(mapper.mmc5aCl3Strobes, 1);
  assert.equal(mapper.mmc5aSl3Strobes, 0);
  assert.deepEqual(mapper.mmc5aLastStrobe, {
    pin: 'CL3', kind: 'read', address: 0x5800, cycle: 10, dot: 32,
  });
  mapper.cpuWrite(0x5800, 0x55);
  assert.equal(mapper.mmc5aSl3Strobes, 0, 'write does not pulse SL3 while function bit 1 is clear');
  assert.equal(mapper.mmc5aLastStrobe.kind, 'read');

  mapper.cpuWrite(0x5207, 0x02);
  assert.equal(mapper.cpuRead(0x5810), 0x34);
  assert.equal(mapper.mmc5aCl3Strobes, 1, 'read does not pulse CL3 while function bit 0 is clear');
  mapper.cpuWrite(0x58ff, 0xaa);
  assert.equal(mapper.mmc5aSl3Strobes, 1);
  assert.deepEqual(mapper.mmc5aLastStrobe, {
    pin: 'SL3', kind: 'write', address: 0x58ff, cycle: 20, dot: 62,
  });

  mapper.cpuWrite(0x5207, 0x03);
  mapper.readCycleProvider = () => 11;
  mapper.cpuCycleProvider = () => 21;
  assert.equal(mapper.cpuRead(0x5bff), 0x34);
  assert.deepEqual(mapper.mmc5aLastStrobe, {
    pin: 'CL3', kind: 'read', address: 0x5bff, cycle: 11, dot: 35,
  });
  mapper.cpuWrite(0x5801, 0x77);
  assert.deepEqual(mapper.mmc5aLastStrobe, {
    pin: 'SL3', kind: 'write', address: 0x5801, cycle: 21, dot: 65,
  });
  assert.equal(mapper.mmc5aCl3Strobes, 2);
  assert.equal(mapper.mmc5aSl3Strobes, 2);
  assert.equal(mapper.cpuRead(0x5208), 0xf4, 'function mode drives both pins high between pulses');

  // Memoryless range in input and function mode.
  {
    const { mapper: range } = makeMmc5Cart({ submapper: 1 });
    range.openBus = () => 0x6c;
    for (const address of [0x5800, 0x5900, 0x5a00, 0x5bff]) {
      range.cpuWrite(address, 0xa5);
      assert.equal(range.cpuRead(address), 0x6c, `$${address.toString(16)} memoryless`);
    }
    assert.equal(range.mmc5aCl3Strobes, 0);
    assert.equal(range.mmc5aSl3Strobes, 0);
    range.cpuWrite(0x5207, 0x03);
    assert.equal(range.cpuRead(0x5900), 0x6c);
    range.cpuWrite(0x5900, 0x5a);
    assert.equal(range.mmc5aCl3Strobes, 1);
    assert.equal(range.mmc5aSl3Strobes, 1);
  }

  // Plain MMC5 (submapper 0) ignores all MMC5A registers and strobes.
  {
    const { mapper: plain } = makeMmc5Cart({ submapper: 0 });
    plain.openBus = () => 0x34;
    plain.cpuWrite(0x5207, 0x03);
    plain.cpuWrite(0x5208, 0xc0);
    plain.cpuWrite(0x5209, 0x02);
    plain.cpuWrite(0x5800, 0xaa);
    assert.equal(plain.cpuRead(0x5800), 0x34);
    assert.equal(plain.cpuRead(0x5808), 0x34);
    assert.equal(plain.cpuRead(0x5207), 0x34);
    assert.equal(plain.cpuRead(0x5208), 0x34);
    assert.equal(plain.cpuRead(0x5209), 0x34);
    assert.equal(plain.mmc5aPortControl, 0xc0);
    assert.equal(plain.mmc5aPortData, 0);
    assert.equal(plain.mmc5aCl3Strobes, 0);
    assert.equal(plain.mmc5aSl3Strobes, 0);
    assert.equal(plain.mmc5aLastStrobe, null);
    assert.equal(plain.mmc5aTimerRunning, false);
  }

  // 16-bit timer: low write starts/stops, high write updates the upper byte.
  {
    const { mapper: timer } = makeMmc5Cart({ submapper: 1 });
    timer.openBus = () => 0x55;
    assert.equal(timer.cpuRead(0x5209), 0x55);
    timer.cpuWrite(0x5209, 3);
    assert.equal(timer.mmc5aTimerValue, 3);
    assert.equal(timer.mmc5aTimerRunning, true);
    timer.advanceCpuCycles(2);
    assert.equal(timer.mmc5aTimerValue, 1);
    assert.equal(timer.mmc5aTimerRunning, true);
    assert.equal(timer.irqLine, false);
    assert.equal(timer.cpuRead(0x5209), 0x55, 'status bit is 0 while the timer runs');
    assert.equal(timer.mmc5aTimerIrqFlag, false);
    timer.advanceCpuCycles(1);
    assert.equal(timer.mmc5aTimerValue, 0);
    assert.equal(timer.mmc5aTimerRunning, false);
    assert.equal(timer.mmc5aTimerIrqFlag, true);
    assert.equal(timer.irqLine, true);
    assert.equal(timer.cpuRead(0x5209), 0xd5, 'status bit 7 plus open bus');
    assert.equal(timer.mmc5aTimerIrqFlag, false, 'status read clears the timer flag');
    assert.equal(timer.irqLine, false);
    assert.equal(timer.cpuRead(0x5209), 0x55);
    assert.equal(timer.cpuRead(0x5209), 0x55);

    timer.cpuWrite(0x5209, 0x02);
    timer.cpuWrite(0x520a, 0x01);
    assert.equal(timer.mmc5aTimerValue, 0x0102);
    assert.equal(timer.mmc5aTimerRunning, true);
    timer.advanceCpuCycles(0x101);
    assert.equal(timer.mmc5aTimerValue, 1);
    assert.equal(timer.mmc5aTimerRunning, true);
    assert.equal(timer.mmc5aTimerIrqFlag, false);
    timer.advanceCpuCycles(1);
    assert.equal(timer.mmc5aTimerIrqFlag, true);
    assert.equal(timer.irqLine, true);
    assert.equal(timer.cpuRead(0x5209), 0xd5);

    // $5204 bit 0 (abnormal M2/A0) is not modelled and stays 0; timer and
    // scanline IRQ flags/line are independent.
    timer.inFrame = true;
    timer.irqPending = true;
    assert.equal(timer.cpuRead(0x5204), 0xc0);
    assert.equal(timer.cpuRead(0x5204), 0x40);
    timer.cpuWrite(0x5209, 1);
    timer.advanceCpuCycles(1);
    assert.equal(timer.mmc5aTimerIrqFlag, true);
    assert.equal(timer.irqLine, true);
    timer.cpuRead(0x5204);
    assert.equal(timer.mmc5aTimerIrqFlag, true, '$5204 read does not clear the timer IRQ flag');
    assert.equal(timer.irqLine, true);
    assert.equal(timer.cpuRead(0x5209), 0xd5);
    assert.equal(timer.irqLine, false);

    timer.setMmc5aPinInputs(1, 1);
    timer.cpuWrite(0x5207, 0x02);
    timer.cpuWrite(0x5208, 0x80);
    timer.reset();
    assert.equal(timer.mmc5aPortControl, 0xc0);
    assert.equal(timer.mmc5aPortData, 0);
    assert.equal(timer.mmc5aPinInputCl3, 0);
    assert.equal(timer.mmc5aPinInputSl3, 0);
    assert.equal(timer.mmc5aCl3Strobes, 0);
    assert.equal(timer.mmc5aSl3Strobes, 0);
    assert.equal(timer.mmc5aLastStrobe, null);
    assert.equal(timer.mmc5aTimerValue, 0);
    assert.equal(timer.mmc5aTimerRunning, false);
    assert.equal(timer.mmc5aTimerIrqFlag, false);
    assert.equal(timer.irqLine, false);
  }
});

/* --- 3. MMC5 ExRAM sub-dot and same-dot arbitration unit tests --------- */

test('Round 36 MMC5 ExRAM: sub-dot view, same-dot CPU/PPU wins, restored chains and nametable path', () => {
  // Mode 0: CPU wins the same-dot conflict and reads the new value.
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 30, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 0x00);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.inFrame = true;
    mapper.exram[0] = 0x11;
    mapper.cpuCycleProvider = () => 10; // dot 32
    mapper.cpuWrite(0x5c00, 0x22);
    mapper.cpuCycleProvider = () => 20; // dot 62
    mapper.cpuWrite(0x5c00, 0x33);
    assert.equal(mapper.exramPendingWrites.length, 2);
    assert.deepEqual(mapper.exramPendingWrites.map((w) => [w.dot, w.value, w.previous]), [
      [32, 0x22, 0x11],
      [62, 0x33, 0x22],
    ]);
    assert.equal(mapper.exram[0], 0x33, 'CPU writes update ExRAM immediately');
    assert.equal(mapper.exramValueAt(0, 30), 0x11, 'before the first future write');
    assert.equal(mapper.exramValueAt(0, 31), 0x11);
    assert.equal(mapper.exramValueAt(0, 32), 0x22);

    mapper.ppu.totalDots = 31;
    assert.equal(mapper.readExramForPpu(0, { rendering: true }), 0x11, 'dot 31 hides the dot-32 write');
    assert.equal(mapper.exramPendingWrites.length, 2, 'no conflict at an earlier dot');

    mapper.ppu.totalDots = 32;
    assert.equal(mapper.readExramForPpu(0, { rendering: true }), 0x22, 'same-dot mode 0 CPU win');
    assert.equal(mapper.exramPendingWrites.length, 1);
    assert.deepEqual(mapper.exramArbitration, { cpuWins: 1, ppuWins: 0 });
    assert.deepEqual(mapper.exramLastConflict, {
      dot: 32, address: 0, mode: 0, winner: 'cpu',
    });
    assert.equal(mapper.exram[0], 0x33);

    mapper.ppu.totalDots = 62;
    assert.equal(mapper.readExramForPpu(0, { rendering: true }), 0x33, 'second same-dot CPU win');
    assert.equal(mapper.exramPendingWrites.length, 0);
    assert.deepEqual(mapper.exramArbitration, { cpuWins: 2, ppuWins: 0 });
  }

  // Mode 2: PPU wins the same-dot conflict, restoring the byte and previous chain.
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 30, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 0x02);
    mapper.inFrame = true;
    mapper.exram[0] = 0x11;
    mapper.cpuCycleProvider = () => 10; // dot 32
    mapper.cpuWrite(0x5c00, 0x22);
    mapper.cpuCycleProvider = () => 20; // dot 62
    mapper.cpuWrite(0x5c00, 0x33);

    mapper.ppu.totalDots = 32;
    assert.equal(mapper.readExramForPpu(0, { rendering: true }), 0x11, 'mode 2 PPU sees old value');
    assert.equal(mapper.exramPendingWrites.length, 1);
    assert.equal(mapper.exramPendingWrites[0].dot, 62);
    assert.equal(mapper.exramPendingWrites[0].previous, 0x11, 'later write starts from restored value');
    assert.equal(mapper.exram[0], 0x33, 'visible byte stays at the later queued write until it resolves');
    assert.deepEqual(mapper.exramArbitration, { cpuWins: 0, ppuWins: 1 });
    assert.deepEqual(mapper.exramLastConflict, {
      dot: 32, address: 0, mode: 2, winner: 'ppu',
    });
    assert.equal(mapper.exramValueAt(0, 32), 0x11);

    mapper.ppu.totalDots = 62;
    assert.equal(mapper.readExramForPpu(0, { rendering: true }), 0x11);
    assert.equal(mapper.exramPendingWrites.length, 0);
    assert.equal(mapper.exram[0], 0x11, 'PPU win restores the pre-write value');
    assert.deepEqual(mapper.exramArbitration, { cpuWins: 0, ppuWins: 2 });
  }

  // PPU nametable path routes through the same sub-dot/same-dot arbitration.
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 31, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 0x00);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.inFrame = true;
    mapper.exram[0] = 0x11;
    mapper.cpuCycleProvider = () => 10; // dot 32
    mapper.cpuWrite(0x5c00, 0x22);
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x11,
    );
    assert.equal(mapper.exramPendingWrites.length, 1);
    mapper.ppu.totalDots = 32;
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x22,
      'mapped mode-0 ExRAM nametable read uses the same-dot CPU win',
    );
    assert.equal(mapper.exramPendingWrites.length, 0);
    assert.equal(mapper.exramArbitration.cpuWins, 1);
  }
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 32, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 0x02);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.exram[0] = 0x11;
    mapper.cpuCycleProvider = () => 10; // dot 32
    mapper.cpuWrite(0x5c00, 0x22);
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x00,
      'mode-2 nametable reads return zero but still arbitrate',
    );
    assert.equal(mapper.exramPendingWrites.length, 0);
    assert.equal(mapper.exram[0], 0x11);
    assert.deepEqual(mapper.exramArbitration, { cpuWins: 0, ppuWins: 1 });
  }
});

/* --- 4. CPU: full opcode table, branch timing, IRQ delay, NMI hijack, reset */

test('Round 36 CPU: 256-opcode table, combined RMW timing/trace and branch timing', () => {
  assert.equal(OPCODES.length, 256);
  assert.equal(OFFICIAL_OPCODE_COUNT, 151);
  assert.equal(UNOFFICIAL_OPCODE_COUNT, 105);
  assert.equal(OFFICIAL_OPCODE_COUNT + UNOFFICIAL_OPCODE_COUNT, 256);
  for (let index = 0; index < 256; index++) {
    const op = OPCODES[index];
    assert.ok(op, `opcode $${index.toString(16).padStart(2, '0')} exists`);
    assert.equal(op.opcode, index);
    assert.equal(typeof op.name, 'string');
    assert.ok(op.name.length > 0);
    assert.equal(typeof op.mode, 'string');
    assert.ok(Number.isInteger(op.cycles) && op.cycles >= 2, `opcode $${index.toString(16)} cycles`);
  }
  const combinedAbsolute = [
    [0x0f, 'SLO'], [0x2f, 'RLA'], [0x4f, 'SRE'],
    [0x6f, 'RRA'], [0xcf, 'DCP'], [0xef, 'ISC'],
  ];
  for (const [opcode, name] of combinedAbsolute) {
    assert.equal(OPCODES[opcode].name, name);
    assert.equal(OPCODES[opcode].mode, 'abs');
    assert.equal(OPCODES[opcode].cycles, 6, `${name} abs takes 6 cycles`);
    assert.equal(Cpu6502.buildBusCyclePattern(name, 'abs', 6), 'RRRRWW');
  }

  const { cpu, ram } = assembleAndLoad('reset:\n  .byte $0f, $00, $03\n');
  ram[0x0300] = 0x81;
  const start = cpu.absoluteCycles;
  assert.equal(cpu.step(), 6);
  const trace = Array.from({ length: 6 }, (_, i) => (cpu.busCycleAt(start + i) === 'write' ? 'W' : 'R')).join('');
  assert.equal(trace, 'RRRRWW', 'six-cycle SLO abs bus pattern');
  assert.equal(ram[0x0300], 0x02, 'memory holds ASL result');
  assert.equal(cpu.a, 0x02, 'A receives the combined ORA result');

  // Branch timing: not taken 2, taken 3, taken page cross 4.
  const fixture = createCpuFixture();
  const { cpu: branch, ram: branchRam } = fixture;
  branchRam[0x8000] = 0xd0; // BNE +$10
  branchRam[0x8001] = 0x10;
  branch.pc = 0x8000;
  branch.p = FLAG.U | FLAG.Z;
  assert.equal(branch.step(), 2);
  assert.equal(branch.pc, 0x8002);
  branch.pc = 0x8000;
  branch.p = FLAG.U;
  assert.equal(branch.step(), 3);
  assert.equal(branch.pc, 0x8012);
  branchRam[0x80f0] = 0xd0;
  branchRam[0x80f1] = 0x20;
  branch.pc = 0x80f0;
  branch.p = FLAG.U;
  assert.equal(branch.step(), 4);
  assert.equal(branch.pc, 0x8112);
});

test('Round 36 CPU: CLI/SEI/PLP IRQ poll delay, NMI hijacking and reset model', () => {
  {
    const { cpu, ram, symbols } = assembleAndLoad(
      'reset:\n' +
      '  LDA #$00\n' +
      '  PHA\n' +
      '  PLP\n' +
      '  NOP\n' +
      '  NOP\n' +
      'irq:\n' +
      '  LDA #$33\n' +
      '  STA $12\n' +
      '  RTI\n',
      { irq: 'IRQ' },
    );
    assert.equal(cpu.step(), 2);
    assert.equal(cpu.step(), 3);
    cpu.setIrq(true);
    assert.equal(cpu.step(), 4, 'PLP executes while I is still set');
    assert.equal(cpu.p & FLAG.I, 0, 'PLP cleared I');
    assert.equal(cpu.irqPollDelayed, true, 'PLP delays the next IRQ poll');
    assert.equal(cpu.step(), 2, 'NOP after PLP runs before the IRQ');
    assert.equal(cpu.irqPollDelayed, false);
    assert.equal(cpu.step(), 7, 'IRQ sequence takes 7 cycles after the delay');
    assert.equal(cpu.pc, symbols.get('IRQ'));
    assert.equal(ram[0x01fb] & FLAG.B, 0);
    assert.equal(cpu.step(), 2);
    assert.equal(cpu.step(), 3);
    assert.equal(ram[0x12], 0x33);
  }
  {
    const { cpu, symbols } = assembleAndLoad('reset:\n  SEI\n  NOP\n  NOP\n');
    cpu.p = 0;
    cpu.setIrq(false);
    assert.equal(cpu.step(), 2);
    assert.ok(cpu.p & FLAG.I);
    assert.equal(cpu.irqPollDelayed, true);
    cpu.p &= ~FLAG.I;
    cpu.setIrq(true);
    assert.equal(cpu.step(), 2, 'SEI delays the poll even with I cleared manually');
    assert.equal(cpu.irqPollDelayed, false);
    assert.equal(cpu.step(), 7, 'the following step takes the pending IRQ');
    assert.equal(cpu.pc, symbols.get('RESET'));
  }
  {
    const { cpu } = assembleAndLoad('reset:\n  NOP\n');
    cpu.irqPollDelayed = true;
    const legacy = cpu.saveState();
    assert.equal(legacy.irqPollDelayed, true);
    const v2 = cpu.saveStateV2();
    assert.equal(v2.irqPollDelayed, true);
    const target = assembleAndLoad('reset:\n  NOP\n');
    target.cpu.loadState(legacy);
    assert.equal(target.cpu.irqPollDelayed, true);
    target.cpu.loadStateV2(null);
    assert.equal(target.cpu.irqPollDelayed, false);
    target.cpu.loadStateV2(v2);
    assert.equal(target.cpu.irqPollDelayed, true);
  }

  // NMI hijacking: a pending NMI at the vector fetch redirects IRQ and BRK
  // to $FFFA while the pushed status keeps the original B flag.
  for (const isBrk of [false, true]) {
    const { cpu, ram, symbols } = assembleAndLoad(
      'reset:\n  BRK\n  NOP\n' +
      'nmi:\n  LDA #$22\n  STA $11\n  RTI\n' +
      'irq:\n  LDA #$33\n  STA $12\n  RTI\n',
      { nmi: 'NMI', irq: 'IRQ' },
    );
    cpu.pc = isBrk ? 0x2345 : 0x1234;
    cpu.sp = 0xfd;
    cpu.p = FLAG.U | FLAG.C;
    cpu.nmiPending = true;
    assert.equal(cpu.interrupt(0xfffe, isBrk), 7);
    assert.equal(cpu.pc, symbols.get('NMI'));
    assert.equal(cpu.nmiPending, false);
    assert.equal(cpu.sp, 0xfa);
    const pushedStatus = ram[0x01fb];
    assert.equal((pushedStatus & FLAG.B) !== 0, isBrk, 'pushed B reflects BRK vs IRQ');
    assert.equal(pushedStatus & FLAG.U, FLAG.U);
    assert.ok(pushedStatus & FLAG.C);
    assert.equal(ram[0x01fc] | (ram[0x01fd] << 8), isBrk ? 0x2345 : 0x1234);
    assert.ok(cpu.p & FLAG.I);
  }

  // Reset model: the 7-cycle sequence is carried in cycleBase; the debugger
  // tick counter restarts at 0, the next opcode starts at absolute cycle 7,
  // SP=$FD, I set, and the sequence reads two dummy PC bytes, three stack
  // bytes and the two vector bytes (no writes).
  {
    const { cpu, ram } = createCpuFixture();
    ram[0xfffc] = 0x34;
    ram[0xfffd] = 0x12;
    cpu.cycles = 777;
    cpu.instructions = 55;
    cpu.sp = 0x20;
    cpu.p = FLAG.C;
    cpu.halted = true;
    cpu.nmiPending = true;
    cpu.pc = 0x0000;
    const reads = [];
    const writes = [];
    const read8 = cpu.read8.bind(cpu);
    const write8 = cpu.write8.bind(cpu);
    cpu.read8 = (address) => {
      reads.push(address & 0xffff);
      return read8(address);
    };
    cpu.write8 = (address, value) => {
      writes.push([address & 0xffff, value]);
      return write8(address, value);
    };
    cpu.reset();
    assert.equal(cpu.cycles, 0, 'debugger tick counter restarts at zero');
    assert.equal(cpu.cycleBase, 7, '7 reset cycles are recorded as the absolute base');
    assert.equal(cpu.absoluteCycles, 7);
    assert.equal(cpu.instructions, 0);
    assert.equal(cpu.sp, 0xfd);
    assert.equal(cpu.p, FLAG.I | FLAG.U);
    assert.equal(cpu.pc, 0x1234);
    assert.equal(cpu.halted, false);
    assert.equal(cpu.nmiPending, false);
    assert.equal(cpu.irqPollDelayed, false);
    assert.deepEqual(reads, [0x0000, 0x0000, 0x0100, 0x01ff, 0x01fe, 0xfffc, 0xfffd]);
    assert.deepEqual(writes, [], 'reset model performs no stack writes');
    assert.deepEqual(cpu.lastResetBusTrace.map((entry) => [entry.cycle, entry.address]), [
      [0, 0x0000],
      [1, 0x0000],
      [2, 0x0100],
      [3, 0x01ff],
      [4, 0x01fe],
      [5, 0xfffc],
      [6, 0xfffd],
    ]);
  }
});

/* --- 5. APU: triangle hold, DMC/TND mix, $4015 conflicts and state ----- */

test('Round 36 APU: held triangle output, DMC/TND non-linear mix and $4015 read conflicts', () => {
  {
    const apu = new Apu({ rcFilter: false });
    assert.equal(apu.triangle.output, TRIANGLE_SEQUENCE[0]);
    assert.equal(apu.triangle.output, 15);
    assert.equal(apu.mix(), mixChannels(0, 0, 15, 0, 0));
    apu.triangle.sequenceIndex = 8;
    assert.equal(apu.triangle.output, TRIANGLE_SEQUENCE[8]);
    assert.equal(apu.triangle.output, 7);
    assert.equal(apu.triangle.enabled, false);
    apu.step(5000);
    assert.equal(apu.triangle.output, 7, 'disabled triangle keeps its last sequencer value');
    apu.writeReg(0x4011, 0x40);
    assert.equal(apu.dmc.outputLevel, 0x40);
    assert.equal(apu.mix(), mixChannels(0, 0, 7, 0, 0x40));
    apu.writeReg(0x4015, 0x04);
    apu.step(1000);
    const held = apu.triangle.output;
    assert.equal(apu.triangle.enabled, true);
    assert.equal(held, TRIANGLE_SEQUENCE[apu.triangle.sequenceIndex]);
    apu.writeReg(0x4015, 0x00);
    assert.equal(apu.triangle.enabled, false);
    assert.equal(apu.triangle.output, held);
    apu.step(1000);
    assert.equal(apu.triangle.output, held);
  }

  // TND table uses 3*triangle + 2*noise + dmc, so DMC and triangle
  // cross-modulate through one shared non-linear table entry.
  assert.ok(MIXER_TND_TABLE.length >= MIXER_MAX_TND_INDEX + 1);
  assert.equal(MIXER_MAX_TND_INDEX, 202);
  for (let triangle = 0; triangle <= 15; triangle++) {
    for (let noise = 0; noise <= 15; noise++) {
      for (const dmc of [0, 1, 63, 126, 127]) {
        assert.equal(
          mixChannels(0, 0, triangle, noise, dmc),
          MIXER_TND_TABLE[3 * triangle + 2 * noise + dmc],
          `TND tri=${triangle} noise=${noise} dmc=${dmc}`,
        );
      }
    }
  }
  assert.equal(mixChannels(0, 0, 15, 15, 127), MIXER_TND_TABLE[202]);
  assert.equal(
    mixChannels(15, 15, 15, 15, 127),
    MIXER_PULSE_TABLE[30] + MIXER_TND_TABLE[202],
  );
  const dmcDeltaAtLowTriangle = mixChannels(0, 0, 1, 0, 127) - mixChannels(0, 0, 1, 0, 0);
  const dmcDeltaAtHighTriangle = mixChannels(0, 0, 15, 0, 127) - mixChannels(0, 0, 15, 0, 0);
  assert.notEqual(dmcDeltaAtLowTriangle, dmcDeltaAtHighTriangle, 'TND mixing is not a linear sum');

  // $4015 boundaries around the power-on frame-IRQ event: pre 29828,
  // event 29829, post 29830, clear-from-29831 onward.
  for (const [cycle, setAtRead, flagAfter] of [
    [29828, true, true],
    [29829, true, true],
    [29830, true, true],
    [29831, false, false],
    [29832, false, false],
  ]) {
    const apu = new Apu({ rcFilter: false });
    apu.step(29827);
    const status = apu.readStatusAt(cycle);
    assert.equal(status & 0x40, 0x40, `${cycle}: frame IRQ bit visible`);
    assert.equal(status & 0xbf, 0, `${cycle}: other status bits clear`);
    assert.deepEqual(apu.frameStatusReads, [{ cycle, setAtRead }]);
    apu.step(1); // 29827 -> 29828
    if (cycle > 29828) {
      assert.equal(apu.frameStatusReads.length, 1, `${cycle}: read still pending`);
      apu.step(cycle - 29828);
    }
    assert.equal(apu.clock.cycles, cycle);
    assert.equal(apu.frameStatusReads.length, 0, `${cycle}: read side effect applied`);
    assert.equal(apu.frameIrq, flagAfter, `${cycle}: frame IRQ flag after read`);
  }

  // Legacy direct readStatus() still clears immediately at the current clock.
  {
    const apu = new Apu({ rcFilter: false });
    apu.step(29829);
    assert.equal(apu.frameIrq, true);
    assert.ok(apu.peekStatus() & 0x40);
    assert.ok(apu.readStatus() & 0x40);
    assert.equal(apu.frameIrq, false);
    assert.deepEqual(apu.frameStatusReads, []);
  }

  // Multiple queued reads: a same-cycle setAtRead keeps the flag, a later
  // non-event read clears it at its own boundary.
  {
    const apu = new Apu({ rcFilter: false });
    apu.step(29827);
    assert.equal(apu.readStatusAt(29829) & 0x40, 0x40);
    assert.equal(apu.readStatusAt(29835) & 0x40, 0x40);
    assert.deepEqual(apu.frameStatusReads, [
      { cycle: 29829, setAtRead: true },
      { cycle: 29835, setAtRead: false },
    ]);
    apu.step(2); // to 29829: pre 29828 + event 29829
    assert.equal(apu.clock.cycles, 29829);
    assert.equal(apu.frameIrq, true, 'same-cycle setAtRead keeps the flag');
    assert.deepEqual(apu.frameStatusReads, [{ cycle: 29835, setAtRead: false }]);
    apu.step(6); // to 29835
    assert.equal(apu.clock.cycles, 29835);
    assert.equal(apu.frameIrq, false);
    assert.deepEqual(apu.frameStatusReads, []);
  }

  // APU state persists the pending read queue in v1, v2 (version 2) and
  // restores old v2 payloads without the field as an empty queue.
  {
    const apu = new Apu({ rcFilter: false });
    apu.step(29827);
    apu.readStatusAt(29835);
    const legacy = JSON.parse(JSON.stringify(apu.saveState()));
    assert.deepEqual(legacy.frameStatusReads, [{ cycle: 29835, setAtRead: false }]);
    const restored = new Apu({ rcFilter: false });
    restored.loadState(legacy);
    assert.deepEqual(restored.frameStatusReads, legacy.frameStatusReads);
    restored.step(8);
    assert.equal(restored.clock.cycles, 29835);
    assert.equal(restored.frameIrq, false);
    assert.deepEqual(restored.frameStatusReads, []);

    const v2 = apu.saveStateV2();
    assert.equal(v2.version, 2);
    assert.deepEqual(v2.sampleBuffer, []);
    assert.deepEqual(v2.frameStatusReads, [{ cycle: 29835, setAtRead: false }]);
    const stripped = { ...v2 };
    delete stripped.frameStatusReads;
    const fresh = new Apu({ rcFilter: false });
    fresh.loadStateV2(stripped);
    assert.deepEqual(fresh.frameStatusReads, []);
    fresh.loadStateV2({ version: 1 });
    assert.deepEqual(fresh.frameStatusReads, []);
    const legacyNoField = { ...legacy };
    delete legacyNoField.frameStatusReads;
    fresh.loadState(legacyNoField);
    assert.deepEqual(fresh.frameStatusReads, []);
  }
});

/* --- 6. Save-state v3 fields, v1/v2 migration and validation ------------ */

test('Round 36 save-state: MMC5 mapper v3 fields, v2/v1 migration, NES2 validation and CPU/APU extras', () => {
  const { mapper } = makeMmc5Cart({ submapper: 1 });
  mapper.ppu = { totalDots: 100, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
  mapper.cpuWrite(0x5104, 0x02);
  mapper.cpuWrite(0x5105, 0x02);
  mapper.cpuWrite(0x5207, 0x03);
  mapper.cpuWrite(0x5208, 0xc0);
  mapper.cpuCycleProvider = () => 40;
  mapper.readCycleProvider = () => 41;
  mapper.inFrame = true;
  mapper.cpuWrite(0x5c00, 0x77); // pending at dot 122 (ppu dot 100)
  mapper.exramArbitration = { cpuWins: 3, ppuWins: 4 };
  mapper.exramLastConflict = { dot: 99, address: 0x3c0, mode: 2, winner: 'ppu' };
  mapper.cpuRead(0x5800); // CL3 read strobe
  mapper.cpuWrite(0x5801, 0xaa); // SL3 write strobe, becomes lastStrobe
  mapper.cpuWrite(0x5207, 0xc0);
  mapper.setMmc5aPinInputs(1, 0);
  mapper.cpuWrite(0x5209, 5); // timer running with value 5

  const v3 = JSON.parse(JSON.stringify(mapper.saveStateV2()));
  assert.equal(v3.name, 'MMC5');
  assert.equal(v3.version, 3);
  for (const key of [
    'mmc5aPinInputCl3', 'mmc5aPinInputSl3', 'mmc5aCl3Strobes',
    'mmc5aSl3Strobes', 'mmc5aLastStrobe',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(v3.state, key), `v3 mapper key ${key}`);
  }
  assert.equal(v3.state.mmc5aPinInputCl3, 1);
  assert.equal(v3.state.mmc5aPinInputSl3, 0);
  assert.equal(v3.state.mmc5aCl3Strobes, 1);
  assert.equal(v3.state.mmc5aSl3Strobes, 1);
  assert.deepEqual(v3.state.mmc5aLastStrobe, {
    pin: 'SL3', kind: 'write', address: 0x5801, cycle: 40, dot: 122,
  });
  assert.equal(v3.state.mmc5aPortControl, 0xc0);
  assert.equal(v3.state.mmc5aPortData, 0xc0);
  assert.equal(v3.state.mmc5aTimerValue, 5);
  assert.equal(v3.state.mmc5aTimerRunning, true);
  assert.equal(v3.state.exramPendingWrites.length, 1);
  assert.deepEqual(v3.state.exramArbitration, { cpuWins: 3, ppuWins: 4 });
  assert.deepEqual(v3.state.exramLastConflict, mapper.exramLastConflict);

  const { mapper: fresh3 } = makeMmc5Cart({ submapper: 1 });
  fresh3.loadStateV2(v3);
  assert.equal(fresh3.mmc5aPinInputCl3, 1);
  assert.equal(fresh3.mmc5aPinInputSl3, 0);
  assert.equal(fresh3.mmc5aCl3Strobes, 1);
  assert.equal(fresh3.mmc5aSl3Strobes, 1);
  assert.deepEqual(fresh3.mmc5aLastStrobe, v3.state.mmc5aLastStrobe);
  assert.equal(fresh3.mmc5aPortControl, 0xc0);
  assert.equal(fresh3.mmc5aPortData, 0xc0);
  assert.equal(fresh3.mmc5aTimerValue, 5);
  assert.equal(fresh3.mmc5aTimerRunning, true);
  assert.equal(fresh3.exramPendingWrites.length, 1);
  assert.equal(fresh3.exramPendingWrites[0].dot, 122);
  assert.deepEqual(fresh3.exramArbitration, { cpuWins: 3, ppuWins: 4 });
  assert.deepEqual(fresh3.exramLastConflict, mapper.exramLastConflict);

  // Version 2 block lacks the five v3 MMC5A fields; they default to zero/null.
  const v2 = { name: 'MMC5', version: 2, state: { ...v3.state } };
  for (const key of [
    'mmc5aPinInputCl3', 'mmc5aPinInputSl3', 'mmc5aCl3Strobes',
    'mmc5aSl3Strobes', 'mmc5aLastStrobe',
  ]) delete v2.state[key];
  const { mapper: fresh2 } = makeMmc5Cart({ submapper: 1 });
  fresh2.loadStateV2(v2);
  assert.equal(fresh2.mmc5aPinInputCl3, 0);
  assert.equal(fresh2.mmc5aPinInputSl3, 0);
  assert.equal(fresh2.mmc5aCl3Strobes, 0);
  assert.equal(fresh2.mmc5aSl3Strobes, 0);
  assert.equal(fresh2.mmc5aLastStrobe, null);
  assert.equal(fresh2.mmc5aPortControl, 0xc0);
  assert.equal(fresh2.mmc5aPortData, 0xc0);
  assert.equal(fresh2.mmc5aTimerValue, 5);
  assert.equal(fresh2.exramPendingWrites.length, 1);
  assert.deepEqual(fresh2.exramArbitration, { cpuWins: 3, ppuWins: 4 });
  assert.deepEqual(fresh2.exramLastConflict, mapper.exramLastConflict);

  // Version 1 block also lacks the v2 arbitration fields; all new fields default.
  const v1 = { name: 'MMC5', version: 1, state: { ...v2.state } };
  delete v1.state.exramArbitration;
  delete v1.state.exramPendingWrites;
  delete v1.state.exramLastConflict;
  const { mapper: fresh1 } = makeMmc5Cart({ submapper: 1 });
  fresh1.loadStateV2(v1);
  assert.deepEqual(fresh1.exramArbitration, { cpuWins: 0, ppuWins: 0 });
  assert.deepEqual(fresh1.exramPendingWrites, []);
  assert.equal(fresh1.exramLastConflict, null);
  assert.equal(fresh1.mmc5aPinInputCl3, 0);
  assert.equal(fresh1.mmc5aPinInputSl3, 0);
  assert.equal(fresh1.mmc5aCl3Strobes, 0);
  assert.equal(fresh1.mmc5aSl3Strobes, 0);
  assert.equal(fresh1.mmc5aLastStrobe, null);
  assert.equal(fresh1.mmc5aTimerValue, 5);
  assert.equal(fresh1.mmc5aPortControl, 0xc0);

  assert.throws(
    () => fresh1.loadStateV2({ ...v3, version: 4 }),
    /unsupported MMC5 mapper state version 4/,
  );

  // Full NES2 block: MMC5 payload v3, version 4 rejected by validation,
  // malformed frameStatusReads rejected, legacy payload without it loads.
  const { sys, bytes } = loadRom('polycore-mmc5a.nes', { headless: true });
  for (let i = 0; i < 3; i++) sys.runFrame();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.version, 2);
  assert.equal(state.block.tag, 'NES2');
  assert.equal(state.block.version, NES_SAVE_STATE_BLOCK_VERSION);
  assert.equal(state.block.version, 1);
  assert.equal(state.block.payload.mapper.name, 'MMC5');
  assert.equal(state.block.payload.mapper.version, 3);
  for (const key of [
    'mmc5aPinInputCl3', 'mmc5aPinInputSl3', 'mmc5aCl3Strobes',
    'mmc5aSl3Strobes', 'mmc5aLastStrobe',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(state.block.payload.mapper.state, key));
  }
  assert.equal(state.block.payload.apu.version, 2);
  assert.ok(Array.isArray(state.block.payload.apu.frameStatusReads));
  assert.equal(state.block.payload.apu.frameStatusReads.length, 0);

  const badVersionPayload = JSON.parse(JSON.stringify(state.block.payload));
  badVersionPayload.mapper.version = 4;
  const badVersionState = withBlockPayload(state, badVersionPayload);
  assert.throws(
    () => validateNesSaveStateBlock(badVersionState.block),
    /unsupported mapper state version 4 \(expected 1, 2 or 3\)/,
  );
  assert.throws(
    () => new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false })
      .deserializeState(badVersionState),
    /unsupported mapper state version 4/,
  );

  const badApuPayload = JSON.parse(JSON.stringify(state.block.payload));
  badApuPayload.apu.frameStatusReads = { cycle: 1 };
  const badApuState = withBlockPayload(state, badApuPayload);
  assert.throws(
    () => validateNesSaveStateBlock(badApuState.block),
    /apu\.frameStatusReads must be an array/,
  );
  assert.throws(
    () => new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false })
      .deserializeState(badApuState),
    /apu\.frameStatusReads must be an array/,
  );

  // Legacy NES2 payload without apu.frameStatusReads loads with an empty queue.
  const legacyPayload = JSON.parse(JSON.stringify(state.block.payload));
  delete legacyPayload.apu.frameStatusReads;
  const legacyState = withBlockPayload(state, legacyPayload);
  const restoredLegacy = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restoredLegacy.deserializeState(legacyState);
  assert.deepEqual(restoredLegacy.apu.frameStatusReads, []);
  assert.equal(restoredLegacy.cpu.irqPollDelayed, false);

  // CPU and APU v2 extras are carried through the full NES2 block.
  const extrasPayload = JSON.parse(JSON.stringify(state.block.payload));
  const futureCycle = sys.apu.clock.cycles + 10;
  extrasPayload.cpu.irqPollDelayed = true;
  extrasPayload.apu.frameStatusReads = [{ cycle: futureCycle, setAtRead: false }];
  const extrasState = withBlockPayload(state, extrasPayload);
  extrasState.cpu = { ...extrasState.cpu, irqPollDelayed: true };
  extrasState.apu = { ...extrasState.apu, frameStatusReads: [{ cycle: futureCycle, setAtRead: false }] };
  const restoredExtras = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restoredExtras.deserializeState(extrasState);
  assert.equal(restoredExtras.cpu.irqPollDelayed, true);
  assert.deepEqual(restoredExtras.apu.frameStatusReads, [{ cycle: futureCycle, setAtRead: false }]);

  // NROM NES2 block keeps exactly cpu/ppu/apu (no mapper payload).
  const nrom = loadRom('polycore-demo.nes', { headless: true });
  for (let i = 0; i < 2; i++) nrom.sys.runFrame();
  const nromState = JSON.parse(JSON.stringify(nrom.sys.serializeState()));
  assert.deepEqual(Object.keys(nromState.block.payload).sort(), ['apu', 'cpu', 'ppu']);
  assert.equal(nromState.block.tag, 'NES2');
  assert.equal(nromState.block.version, 1);
});

/* --- 7. Mid-frame save-state roundtrip: 24 ROMs x 300 frames ----------- */

const ROUND36_ROUNDTRIP_ROMS = Object.freeze([
  'polycore-savestate-midframe.nes',
  'polycore-savestate-dmc.nes',
  'polycore-savestate-irq.nes',
  'polycore-frameirq.nes',
  'polycore-demo.nes',
  'polycore-mmc1-scroll.nes',
  'polycore-bnrom.nes',
  'polycore-gxrom.nes',
  'polycore-mmc4.nes',
  'polycore-mmc5-savestate.nes',
  'polycore-mmc5-irq.nes',
  'polycore-mmc5-exram-subdot.nes',
  'polycore-mmc5a.nes',
  'polycore-vrc1.nes',
  'polycore-vrc4.nes',
  'polycore-vrc6.nes',
  'polycore-vrc7-fm.nes',
  'polycore-fme7.nes',
  'polycore-mapper18.nes',
  'polycore-mapper19-audio.nes',
  'polycore-namco163.nes',
  'polycore-mapper15.nes',
  'polycore-mapper37.nes',
  'polycore-mapper206.nes',
]);

test('Round 36 save-state v2: 24 ROMs round-trip for 300 frames from a visible mid-frame point', () => {
  assert.ok(ROUND36_ROUNDTRIP_ROMS.length >= 20);
  let sawMapperIrq = false;
  let sawFrameIrq = false;
  let sawDmcMidSample = false;
  let sawMmc5V3State = false;
  const saved = [];

  for (const file of ROUND36_ROUNDTRIP_ROMS) {
    const { sys, bytes } = loadRom(file, { headless: true, rewind: false });
    for (let i = 0; i < 2; i++) sys.runFrame();
    let guard = 0;
    let ready = false;
    while (guard < 400000) {
      const scanline = sys.ppu.scanline;
      const dot = sys.ppu.dot;
      const visible = scanline >= 20 && scanline <= 200 && dot >= 50 && dot <= 250;
      if (file === 'polycore-savestate-irq.nes') {
        ready = scanline >= 20 && scanline <= 200 && dot >= 50 && dot <= 250 &&
          sys.mapper.irqPending && sys.cpu.irqLine && (sys.cpu.p & FLAG.I) !== 0;
      } else if (file === 'polycore-savestate-dmc.nes') {
        const dmc = sys.apu.dmc;
        ready = visible && dmc.enabled && dmc.bitsRemaining >= 1 && dmc.bitsRemaining <= 7 &&
          dmc.bytesRemaining > 4 && dmc.bytesRemaining < 61;
      } else if (file === 'polycore-mmc5-irq.nes') {
        ready = scanline >= 40 && scanline <= 120 && dot >= 1 && dot <= 20 && sys.mapper.irqPending;
      } else {
        ready = visible;
      }
      if (ready) break;
      sys.step();
      guard++;
    }
    assert.ok(ready, `${file}: save point reached within 400000 steps`);
    assert.ok(sys.ppu.scanline >= 20 && sys.ppu.scanline <= 200, `${file}: saved in visible frame`);
    if (file === 'polycore-mmc5-irq.nes') {
      assert.ok(sys.ppu.dot >= 1 && sys.ppu.dot <= 20, `${file}: saved on the IRQ scanline (dot ${sys.ppu.dot})`);
      assert.equal(sys.mapper.irqPending, true);
    } else {
      assert.ok(sys.ppu.dot >= 50 && sys.ppu.dot <= 250, `${file}: saved mid-scanline (dot ${sys.ppu.dot})`);
    }

    if (file === 'polycore-savestate-irq.nes') {
      assert.equal(sys.mapper.irqPending, true, 'MMC3 IRQ pending at save');
      assert.equal(sys.cpu.irqLine, true);
      sawMapperIrq = true;
    }
    if (file === 'polycore-mmc5-irq.nes') {
      assert.equal(sys.mapper.irqPending, true, 'MMC5 scanline IRQ pending at save');
      assert.equal(sys.mapper.irqEnabled, true);
      sawMapperIrq = true;
    }
    if (file === 'polycore-savestate-dmc.nes') {
      const dmc = sys.apu.dmc;
      assert.ok(dmc.bitsRemaining >= 1 && dmc.bitsRemaining <= 7, 'DMC saved mid-sample byte');
      assert.ok(dmc.bytesRemaining > 4 && dmc.bytesRemaining < 61);
      sawDmcMidSample = true;
    }
    if (sys.apu.frameIrq) sawFrameIrq = true;
    if (file === 'polycore-mmc5a.nes') {
      assert.equal(sys.mapper.mmc5aCl3Strobes > 0, true, 'MMC5A strobe counter active in snapshot');
      assert.ok(sys.mapper.mmc5aLastStrobe && sys.mapper.mmc5aLastStrobe.pin === 'CL3');
    }

    const startFrame = sys.frameCount;
    sys.apu.drainSamples();
    const state = JSON.parse(JSON.stringify(sys.serializeState()));
    assert.equal(state.version, 2, `${file}: NES save-state version 2`);
    assert.equal(state.block.tag, 'NES2', `${file}: NES2 block`);
    if (state.block.payload.mapper) {
      assert.ok([1, 2, 3].includes(state.block.payload.mapper.version), `${file}: mapper block version`);
      if (file.includes('mmc5')) {
        assert.equal(state.block.payload.mapper.version, 3, `${file}: MMC5 mapper block v3`);
      }
    }
    if (file === 'polycore-mmc5a.nes' || file === 'polycore-mmc5-savestate.nes') {
      const mapperState = state.block.payload.mapper.state;
      for (const key of [
        'mmc5aPinInputCl3', 'mmc5aPinInputSl3', 'mmc5aCl3Strobes', 'mmc5aSl3Strobes',
        'mmc5aLastStrobe', 'exramArbitration', 'exramPendingWrites', 'exramLastConflict',
      ]) {
        assert.ok(Object.prototype.hasOwnProperty.call(mapperState, key), `${file}: mapper snapshot key ${key}`);
      }
      sawMmc5V3State = true;
    }
    if (state.block.payload.apu.frameStatusReads !== undefined) {
      assert.ok(Array.isArray(state.block.payload.apu.frameStatusReads), `${file}: read queue array`);
    }

    saved.push({ file, scanline: sys.ppu.scanline, dot: sys.ppu.dot, frame: sys.frameCount });
    const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
    restored.deserializeState(state);
    assert.equal(
      hashNesState(restored.serializeState()),
      hashNesState(sys.serializeState()),
      `${file}: restored hash matches`,
    );
    assert.equal(restored.ppu.scanline, sys.ppu.scanline);
    assert.equal(restored.ppu.dot, sys.ppu.dot);
    assert.equal(restored.frameCount, sys.frameCount);

    for (let frame = 0; frame < 300; frame++) {
      sys.runFrame();
      restored.runFrame();
      if (frame === 149 || frame === 299) {
        assert.equal(
          hashNesState(restored.serializeState()),
          hashNesState(sys.serializeState()),
          `${file}: state mismatch at checkpoint frame ${frame}`,
        );
      }
    }
    assert.equal(restored.frameCount, sys.frameCount, `${file}: frame counters match after 300 frames`);
    assert.equal(sys.frameCount, startFrame + 300, `${file}: exactly 300 frames advanced`);
    assert.equal(
      hashNesState(restored.serializeState()),
      hashNesState(sys.serializeState()),
      `${file}: final state hash matches`,
    );
  }

  assert.equal(saved.length, 24);
  assert.equal(sawMapperIrq, true, 'at least one snapshot holds a pending mapper IRQ');
  assert.equal(sawFrameIrq, true, 'at least one snapshot holds a pending APU frame IRQ');
  assert.equal(sawDmcMidSample, true, 'at least one snapshot is mid-DMC-sample');
  assert.equal(sawMmc5V3State, true, 'MMC5 v3 state fields covered');
});
