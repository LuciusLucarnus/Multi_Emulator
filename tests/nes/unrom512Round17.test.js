import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import {
  Mapper30,
  UNROM512_FLASH_TIMING,
  UNROM512_FLASH_MODES,
} from '../../systems/nes/Mapper30.js';
import { makeInesRom } from '../helpers/fixtures.js';

const PROGRAM = UNROM512_FLASH_TIMING.PROGRAM_CYCLES;
const SECTOR = UNROM512_FLASH_TIMING.SECTOR_ERASE_CYCLES;
const CHIP = UNROM512_FLASH_TIMING.CHIP_ERASE_CYCLES;

function makeMapper({ battery = true, prg } = {}) {
  const flash = prg ?? new Uint8Array(512 * 1024).fill(0xff);
  const rom = makeInesRom({
    mapper: 30,
    prg: flash,
    chr: new Uint8Array(0),
    battery,
    mirroring: 'horizontal',
  });
  return new Mapper30(new NesCartridge(parseInes(rom)));
}

/** Write the SST unlock prefix with bank latch 1 for $5555 and latch 0 for $2AAA. */
function unlockFlash(mapper, command) {
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, command);
}

/** Start a byte program at flash address (bank latch/bank offset via CPU address). */
function startProgram(mapper, bankLatch, cpuAddress, value) {
  unlockFlash(mapper, 0xa0);
  mapper.cpuWrite(0xc000, bankLatch);
  mapper.cpuWrite(cpuAddress, value);
}

/** Start a 4 KiB sector erase at flash address via bank latch + CPU address. */
function startSectorErase(mapper, bankLatch, cpuAddress) {
  unlockFlash(mapper, 0x80);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, bankLatch);
  mapper.cpuWrite(cpuAddress, 0x30);
}

function startChipErase(mapper) {
  unlockFlash(mapper, 0x80);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0x10);
}

test('Round 17 UNROM 512 flash busy timing constants are realistic and ordered', () => {
  assert.equal(PROGRAM, 36, 'byte program ~20 us at 1.79 MHz');
  assert.equal(SECTOR, 53693, 'sector erase ~30 ms');
  assert.equal(CHIP, 178977, 'chip erase ~100 ms');
  assert.ok(PROGRAM < SECTOR && SECTOR < CHIP);
  const mapper = makeMapper();
  assert.equal(mapper.flashBusy, false);
  assert.equal(mapper.flashBusyCycles, 0);
  assert.equal(mapper.flashOperation, null);
});

test('UNROM 512 byte program stays busy with DQ7/DQ6 status until PROGRAM_CYCLES', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const mapper = makeMapper({ prg });
  startProgram(mapper, 0x01, 0xa000, 0x5a);
  assert.equal(mapper.flashMode, UNROM512_FLASH_MODES.IDLE, 'command state resets when busy starts');
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flashBusyCycles, PROGRAM);
  assert.equal(mapper.flashOperation.type, 'program');
  assert.equal(mapper.flashOperation.address, 0x6000);
  assert.equal(mapper.flashOperation.data, 0x5a);
  assert.equal(mapper.flash[0x6000], 0xff, 'array cell changes only after the busy cycle');

  // DQ7 is the complement of the programmed bit ($5A bit 7 = 0 -> DQ7 = 1).
  // DQ6 toggles on every busy read; low data bits must not alias the value.
  const status1 = mapper.cpuRead(0xa000);
  const status2 = mapper.cpuRead(0xa000);
  const status3 = mapper.cpuRead(0xa000);
  assert.equal(status1 & 0x80, 0x80);
  assert.equal(status2 & 0x80, 0x80);
  assert.equal(status1 & 0x40, 0x00);
  assert.equal(status2 & 0x40, 0x40);
  assert.equal(status3 & 0x40, 0x00);
  assert.notEqual(status1, 0x5a);
  assert.notEqual(status2, 0x5a);
  assert.notEqual(status3, 0x5a);
  // Busy status applies through the fixed $C000-$FFFF window too.
  assert.equal(mapper.cpuRead(0xc000) & 0x80, 0x80);

  // Partial progress keeps the operation pending.
  mapper.advanceCpuCycles(PROGRAM - 1);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flashBusyCycles, 1);
  assert.equal(mapper.flash[0x6000], 0xff);

  mapper.advanceCpuCycles(1);
  assert.equal(mapper.flashBusy, false);
  assert.equal(mapper.flashBusyCycles, 0);
  assert.equal(mapper.flashOperation, null);
  assert.equal(mapper.flash[0x6000], 0x5a);
  assert.equal(mapper.cpuRead(0xa000), 0x5a);

  // Programmed ones can only be cleared again (AND semantics).
  startProgram(mapper, 0x01, 0xa000, 0x0f);
  mapper.advanceCpuCycles(PROGRAM);
  assert.equal(mapper.flash[0x6000], 0x0a);
  assert.equal(mapper.cpuRead(0xa000), 0x0a);
});

test('UNROM 512 program status handles data bit 7 = 1 (DQ7 complement = 0)', () => {
  const mapper = makeMapper();
  startProgram(mapper, 0x00, 0x8100, 0x80);
  assert.equal(mapper.flashBusy, true);
  const status = mapper.cpuRead(0x8100);
  assert.equal(status & 0x80, 0x00, 'programming $80 shows DQ7=0 while busy');
  assert.equal(status & 0x40, 0x00, 'first busy read has DQ6=0');
  assert.equal(mapper.cpuRead(0x8100) & 0x40, 0x40, 'second busy read toggles DQ6');
  mapper.advanceCpuCycles(PROGRAM);
  assert.equal(mapper.cpuRead(0x8100), 0x80);
});

test('UNROM 512 sector erase is busy, returns DQ7=0/DQ6 toggling and ignores commands while busy', () => {
  const mapper = makeMapper();
  mapper.flash.fill(0x12, 0x8fff, 0x9000);
  mapper.flash.fill(0x34, 0x9000, 0xa000);
  mapper.flash.fill(0x56, 0xa000, 0xb000);

  startSectorErase(mapper, 0x02, 0x9000);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flashBusyCycles, SECTOR);
  assert.equal(mapper.flashOperation.type, 'sector-erase');
  assert.equal(mapper.flashOperation.address, 0x9000);
  assert.equal(mapper.flashOperation.data, 0);
  assert.equal(mapper.flash[0x9000], 0x34, 'sector data remains until erase completes');

  // Erase status: DQ7 = 0 until complete; DQ6 toggles each read.
  const status1 = mapper.cpuRead(0x9000); // bank latch 2 maps CPU $9000 -> flash $9000
  const status2 = mapper.cpuRead(0x9000);
  assert.equal(status1 & 0x80, 0x00);
  assert.equal(status2 & 0x80, 0x00);
  assert.equal(status1 & 0x40, 0x00);
  assert.equal(status2 & 0x40, 0x40);

  // Any command written while busy is ignored; the pending erase is unchanged.
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xaa);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xaaaa, 0x55);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0x9555, 0xa0);
  mapper.cpuWrite(0xc000, 0x01);
  mapper.cpuWrite(0xa000, 0x00);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flashBusyCycles, SECTOR);
  assert.deepEqual(mapper.flashOperation.type, 'sector-erase');
  assert.equal(mapper.flash[0x6000], 0xff, 'ignored program command did not touch flash');

  // Register writes ($C000-$FFFF) still work while the flash is busy.
  mapper.cpuWrite(0xc000, 0x21);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 1);

  mapper.advanceCpuCycles(SECTOR - 1);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flash[0x9000], 0x34, 'erase still pending one cycle before completion');
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.flashBusy, false);
  assert.ok(mapper.flash.subarray(0x9000, 0xa000).every((byte) => byte === 0xff));
  assert.equal(mapper.flash[0x8fff], 0x12, 'previous sector untouched');
  assert.equal(mapper.flash[0xa000], 0x56, 'following sector untouched');

  // Bank/CPU mapping of the completed sector reads erased $FF.
  mapper.cpuWrite(0xc000, 0x02);
  assert.equal(mapper.cpuRead(0x9000), 0xff);
});

test('UNROM 512 chip erase is busy for CHIP_ERASE_CYCLES and then clears all flash', () => {
  const mapper = makeMapper();
  mapper.flash.fill(0x78, 0x100, 0x200);
  mapper.flash[0x7ffff] = 0x11;
  startChipErase(mapper);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flashBusyCycles, CHIP);
  assert.equal(mapper.flashOperation.type, 'chip-erase');
  assert.equal(mapper.cpuRead(0x8000) & 0x80, 0x00, 'erase status DQ7 = 0');
  assert.equal(mapper.flash[0x100], 0x78, 'chip data intact while busy');

  mapper.advanceCpuCycles(CHIP - 1);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flash[0x7ffff], 0x11);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.flashBusy, false);
  assert.ok(mapper.flash.every((byte) => byte === 0xff), 'chip erase clears all flash');
});

test('UNROM 512 software ID is immediate and busy reads prioritize status over array data', () => {
  const mapper = makeMapper();
  unlockFlash(mapper, 0x90);
  assert.equal(mapper.flashSoftwareId, true);
  assert.equal(mapper.flashBusy, false, 'software ID entry starts no busy cycle');
  assert.equal(mapper.cpuRead(0x8000), 0xbf);
  assert.equal(mapper.cpuRead(0x8001), 0xb7);
  assert.equal(mapper.cpuRead(0x8002), 0xff);
  mapper.cpuWrite(0x8000, 0xf0);
  assert.equal(mapper.flashSoftwareId, false);

  // While busy, even a software-ID flag left set does not hide status reads.
  startProgram(mapper, 0x01, 0xa000, 0x00);
  mapper.flashSoftwareId = true;
  assert.equal(mapper.cpuRead(0xa000) & 0x80, 0x80, 'busy data polling wins over ID read');
  assert.equal(mapper.cpuRead(0x8000) & 0x80, 0x80);
  mapper.advanceCpuCycles(PROGRAM);
  assert.equal(mapper.flashSoftwareId, true, 'busy completion keeps software ID flag');
  assert.equal(mapper.cpuRead(0x8000), 0xbf);
});

test('UNROM 512 save state preserves a pending busy operation and resumes its remaining cycles', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const mapper = makeMapper({ prg });
  startProgram(mapper, 0x01, 0xa000, 0x42);
  // Start a sector erase after the program finishes to test a long pending op.
  mapper.advanceCpuCycles(PROGRAM);
  assert.equal(mapper.flash[0x6000], 0x42);

  mapper.flash.fill(0x34, 0x9000, 0xa000);
  startSectorErase(mapper, 0x02, 0x9000);
  mapper.advanceCpuCycles(5000);
  assert.equal(mapper.flashBusy, true);
  assert.equal(mapper.flashBusyCycles, SECTOR - 5000);
  const statusBefore = mapper.cpuRead(0x9000);
  assert.equal(statusBefore & 0x40, 0x00);
  assert.equal(mapper.flash[0x9000], 0x34, 'pending sector still holds old data');

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.flashBusy, true);
  assert.equal(state.flashBusyCycles, SECTOR - 5000);
  assert.equal(state.flashOperation.type, 'sector-erase');
  assert.equal(state.flashStatusToggle, 1);
  assert.equal(state.flash.length, 512 * 1024);

  const restored = makeMapper({ prg });
  restored.flash.fill(0x00, 0x9000, 0xa000); // differs from saved array
  restored.loadState(state);
  assert.equal(restored.flashBusy, true);
  assert.equal(restored.flashBusyCycles, SECTOR - 5000);
  assert.equal(restored.flashOperation.type, 'sector-erase');
  assert.equal(restored.flashStatusToggle, 1);
  assert.equal(restored.flash[0x6000], 0x42, 'completed program survives save state');
  assert.equal(restored.flash[0x9000], 0x34, 'pending sector data is restored as saved');

  // First busy read after load has DQ6=1 (saved toggle state was 1).
  const resumedStatus = restored.cpuRead(0x9000);
  assert.equal(resumedStatus & 0x40, 0x40);
  assert.equal(resumedStatus & 0x80, 0x00);
  restored.advanceCpuCycles(SECTOR - 5000 - 1);
  assert.equal(restored.flashBusy, true);
  assert.equal(restored.flash[0x9000], 0x34);
  restored.advanceCpuCycles(1);
  assert.equal(restored.flashBusy, false);
  assert.equal(restored.flashOperation, null);
  assert.equal(restored.flash[0x9000], 0xff);
});

test('UNROM 512 save state preserves a pending program operation and old save states load idle', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const mapper = makeMapper({ prg });
  startProgram(mapper, 0x01, 0xa000, 0x5a);
  mapper.advanceCpuCycles(10);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.flashBusy, true);
  assert.equal(state.flashBusyCycles, PROGRAM - 10);
  const restored = makeMapper({ prg });
  restored.loadState(state);
  assert.equal(restored.flashBusy, true);
  assert.equal(restored.flashBusyCycles, PROGRAM - 10);
  assert.equal(restored.flash[0x6000], 0xff);
  restored.advanceCpuCycles(PROGRAM - 10);
  assert.equal(restored.flash[0x6000], 0x5a);

  // Legacy R16 save states have no busy fields and load as idle.
  const legacy = { ...state };
  delete legacy.flashBusy;
  delete legacy.flashBusyCycles;
  delete legacy.flashOperation;
  delete legacy.flashStatusToggle;
  const old = makeMapper({ prg });
  old.loadState(legacy);
  assert.equal(old.flashBusy, false);
  assert.equal(old.flashBusyCycles, 0);
  assert.equal(old.flashOperation, null);
});

test('UNROM 512 Nes.advanceTiming counts down the mapper flash busy timer', () => {
  const prg = new Uint8Array(512 * 1024).fill(0xff);
  const rom = makeInesRom({
    mapper: 30,
    prg,
    chr: new Uint8Array(0),
    battery: true,
    mirroring: 'horizontal',
  });
  const sys = new Nes(new NesCartridge(parseInes(rom)));
  startProgram(sys.mapper, 0x01, 0xa000, 0x5a);
  assert.equal(sys.mapper.flashBusy, true);
  sys.advanceTiming(PROGRAM - 1);
  assert.equal(sys.mapper.flashBusy, true);
  sys.advanceTiming(1);
  assert.equal(sys.mapper.flashBusy, false);
  assert.equal(sys.mapper.flash[0x6000], 0x5a);
  assert.equal(sys.mapper.cpuRead(0xa000), 0x5a);
});

test('UNROM 512 reset clears pending flash busy state without changing the array', () => {
  const mapper = makeMapper();
  startProgram(mapper, 0x01, 0xa000, 0x5a);
  assert.equal(mapper.flashBusy, true);
  mapper.reset();
  assert.equal(mapper.flashBusy, false);
  assert.equal(mapper.flashBusyCycles, 0);
  assert.equal(mapper.flashOperation, null);
  assert.equal(mapper.flash[0x6000], 0xff, 'reset aborts the pending program');
});
