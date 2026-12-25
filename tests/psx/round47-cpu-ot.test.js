import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND47_LOG_BASE,
  ROUND47_MARKER_VALUE,
} from '../../systems/psx/tools/psx-round47-test-bins.js';
import { GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const DBG_CPUOT_HASH = '518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf';

function runCpuOt() {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, 'dbg-cpuot.hex'), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  const steps = sys.runUntilHalt(200000);
  const log = (offset) => sys.bus.read32(ROUND47_LOG_BASE + offset) >>> 0;
  return { sys, steps, log };
}

function countNonBackground(fb) {
  let count = 0;
  for (let i = 0; i < fb.length; i += 3) {
    if (fb[i] !== 0x10 || fb[i + 1] !== 0x10 || fb[i + 2] !== 0x10) count += 1;
  }
  return count;
}

test('Round 47 dbg-cpuot.hex golden: CPU-only OT reports source cpu, base 14000h, slots [7,11], 500/400 pixels, 0 DMA blocks', () => {
  const { sys, steps, log } = runCpuOt();
  assert.ok(sys.isSelfJump(), 'dbg-cpuot halts');
  assert.equal(sys.cpu.lastException, null);
  assert.equal(log(0x00), 1, 'pass word');
  assert.equal(log(0x04), ROUND47_MARKER_VALUE, 'marker 600Dh');

  const ot = sys.dma.getOrderingTable();
  assert.deepEqual(ot, { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' });
  assert.equal(sys.dma.getCounters().dmaBlocks, 0, 'no DMA block was started');
  assert.equal(sys.dma.chcr[2] & 0x01000000, 0, 'GPU DMA channel idle');
  assert.equal(sys.dma.chcr[6] & 0x01000000, 0, 'OTC DMA channel idle');

  const debug = sys.getDebugSnapshot();
  assert.equal(debug.total.pixelsDrawn, 500, 'written pixels: 20x20 red (400) + 10x10 green (100)');
  assert.equal(debug.total.polygonsDrawn, 0);
  assert.equal(debug.total.dmaBlocks, 0);
  const fb = sys.gpu.getFramebuffer();
  assert.equal(countNonBackground(fb), 400, 'visible non-background pixels: green 100 overlaps red 400');
  assert.equal(sys.getFrameHash(), DBG_CPUOT_HASH, 'same visible image as dbg-ot.hex');
  assert.equal(sys.gpu.unsupportedCommands.size, 0);
  assert.equal(steps, 512, 'golden instruction count');

  // The OT block in save-state v5 carries the CPU source and used slots too.
  const saved = sys.saveState();
  assert.equal(saved.version, 5);
  assert.equal(saved.blocks.ot.state.base, 0x14000);
  assert.equal(saved.blocks.ot.state.slotCount, 16);
  assert.deepEqual(saved.blocks.ot.state.usedSlots, [7, 11]);
  assert.equal(saved.blocks.ot.state.source, 'cpu');
  assert.equal(saved.blocks.ot.state.entries.length, 16);
  const restored = new PsxSystem({ rewind: false });
  assert.equal(restored.loadState(saved), true);
  assert.deepEqual(restored.dma.getOrderingTable(), ot);
  assert.equal(restored.getFrameHash(), DBG_CPUOT_HASH);
});

test('Round 47 CPU OT tracker: direct CPU stores grow/refresh the OT, DMA/legacy writes do not trigger the hook', () => {
  const sys = new PsxSystem({ rewind: false });
  const cpuWrite = (address, value) => sys.bus.writePhysical32(address, value >>> 0, { source: 'cpu' });
  const dmaWrite = (address, value) => sys.bus.writePhysical32(address, value >>> 0, { source: 'dma' });

  // Legacy/debug RAM writes and DMA-marked bus writes are not CPU writes.
  sys.bus.writeRam32(0x14000, 0x00ffffff);
  sys.bus.writePhysical32(0x14004, 0x00014000);
  assert.equal(sys.dma.cpuRamWrites.size, 0);
  assert.deepEqual(sys.dma.getOrderingTable(), { base: null, slotCount: 0, usedSlots: [], source: null });

  // CPU builds the reverse-linked chain one store at a time.
  sys.bus.ram.fill(0);
  cpuWrite(0x14000, 0x00ffffff);
  cpuWrite(0x14004, 0x00014000);
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 2, usedSlots: [], source: 'cpu' });
  cpuWrite(0x14008, 0x00014004);
  cpuWrite(0x1400c, 0x00014008);
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 4, usedSlots: [], source: 'cpu' });

  // External packet header (DC=3) referenced from slot 2 marks slot 2 as used.
  cpuWrite(0x14100, 0x03000000);
  cpuWrite(0x14008, 0x00014100);
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 4, usedSlots: [2], source: 'cpu' });

  // Direct packet header in slot 3 marks slot 3 as used; partial writes are ignored.
  sys.bus.writePhysical16(0x1400c, 0x0000, { source: 'cpu' });
  assert.deepEqual(sys.dma.getOrderingTable().usedSlots, [2], '16-bit CPU store does not change the tracker');
  cpuWrite(0x1400c, 0x03000000);
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 4, usedSlots: [2, 3], source: 'cpu' });

  // DMA-marked writes do not call the CPU hook: no new history entry and the
  // CPU-derived OT stays as long as the RAM contents are unchanged.
  const before = JSON.stringify(sys.dma.getOrderingTable());
  dmaWrite(0x14010, 0x03000000);
  assert.equal(sys.dma.cpuRamWrites.has(0x14010), false, 'DMA-marked write is not recorded as CPU write');
  assert.equal(JSON.stringify(sys.dma.getOrderingTable()), before);
  assert.equal(sys.dma.cpuRamWrites.has(0x1400c), true, 'CPU history remains the last CPU-written word');

  // beginFrame/resetFrameOt clears history and tracker for the next frame.
  sys.beginFrame();
  assert.equal(sys.dma.cpuRamWrites.size, 0);
  assert.deepEqual(sys.dma.getOrderingTable(), { base: null, slotCount: 0, usedSlots: [], source: null });
});

test('Round 47 CPU writes into a DMA-created OT update used slots without changing source dma6/dma2', () => {
  const sys = new PsxSystem({ rewind: false });
  sys.dma.setOrderingTable({ base: 0x14000, slotCount: 4, usedSlots: [], source: 'dma6' });
  sys.bus.writeRam32(0x14008, 0); // slot 2 empty
  sys.bus.writePhysical32(0x14008, 0x03000000, { source: 'cpu' });
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 4, usedSlots: [2], source: 'dma6' });
  sys.bus.writePhysical32(0x14008, 0x00000000, { source: 'cpu' });
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 4, usedSlots: [], source: 'dma6' });

  sys.dma.resetFrameOt();
  sys.dma.setOrderingTable({ base: 0x14000, slotCount: 4, usedSlots: [1], source: 'dma2' });
  sys.bus.writePhysical32(0x14004, 0x03000000, { source: 'cpu' });
  assert.deepEqual(sys.dma.getOrderingTable(), { base: 0x14000, slotCount: 4, usedSlots: [1], source: 'dma2' });
});
