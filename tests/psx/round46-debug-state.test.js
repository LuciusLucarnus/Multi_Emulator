import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem, PSX_SAVE_STATE_VERSION, PSX_RAM_STATE_PAGE_SIZE } from '../../systems/psx/System.js';
import {
  Gpu,
  GPU_VRAM_WIDTH,
  GPU_VRAM_HEIGHT,
  GPU_VRAM_HALFWORDS,
  GPU_VRAM_BYTES,
  GPU_FRAMEBUFFER_WIDTH,
  GPU_FRAMEBUFFER_HEIGHT,
  GPU_FRAMEBUFFER_BYTES,
  GPU_DEBUG_COUNTERS,
  GPU_SAVE_STATE_SYSTEM,
  GPU_SAVE_STATE_BLOCK,
  GPU_SAVE_STATE_VERSION,
} from '../../systems/psx/Gpu.js';
import {
  PsxDma,
  DMA_CHANNEL,
  DMA_DPCR_RESET,
  DMA_SAVE_STATE_SYSTEM,
  DMA_SAVE_STATE_BLOCK,
  DMA_SAVE_STATE_VERSION,
} from '../../systems/psx/Dma.js';
import { sha256Hex } from '../../systems/psx/Sha256.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND46_TEST_SOURCES,
  ROUND46_OUT_DIR,
  ROUND46_LOG_BASE,
  ROUND46_ORDER_OT_ADDR,
  ROUND46_PACKET_A_ADDR,
  ROUND46_PACKET_B_ADDR,
  buildRound46TestBinaries,
} from '../../systems/psx/tools/psx-debug-test-bins.js';
import { PSX_DEBUG_CATALOG, PSX_DEBUG_R47_CATALOG } from '../../systems/psx/tools/debug-catalog.js';
import { PSX_CD_AUDIO_CATALOG } from '../../systems/psx/tools/cd-audio-catalog.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = 0x8001f000;
const MARKER_ADDR = ROUND46_LOG_BASE + 4;
const EMPTY_FRAME_HASH = sha256Hex(new Uint8Array(GPU_FRAMEBUFFER_BYTES));

const CUBE_FRAME_HASHES = [
  '78bb02953cfea6666bdee5f70f0ecf9cd0ec05500b9f2f68fadfbacdc3215eae',
  '02f94ef80052f4b4bdd677d1b161f7a41db1a26a5ad676cbca9ed5138d65e242',
  'aa26d9ad0fe07e129b65ee6bc095bd22f50b164c1ebe08682404260255a4382a',
  '490f5d6b3d10e4986ab64149b974dfce1d77f3285093952b535078677f29107e',
  '002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71',
];

const CUBE_FRAME_COUNTERS = [
  { polygonsDrawn: 4, trianglesDrawn: 4, backfacesRejected: 8, clippedPrimitives: 0, pixelsDrawn: 8160, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8326, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8874, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8879, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8318, dmaBlocks: 0 },
];

const EXPECTED_OT_ENTRIES = [
  0x00ffffff, 0x00014000, 0x00014004, 0x00014008,
  0x0001400c, 0x00014010, 0x00014014, 0x00014120,
  0x0001401c, 0x00014020, 0x00014024, 0x00014100,
  0x0001402c, 0x00014030, 0x00014034, 0x00014038,
];

function nodeSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readLog(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset) >>> 0;
}

function loadProgram(file) {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, file), 'utf8'));
  const sys = new PsxSystem();
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  return sys;
}

function runProgram(file) {
  const sys = loadProgram(file);
  const steps = sys.runUntilHalt(200000);
  return { sys, steps };
}

function countNonBackground(fb) {
  let count = 0;
  for (let i = 0; i < fb.length; i += 3) {
    if (fb[i] !== 0x10 || fb[i + 1] !== 0x10 || fb[i + 2] !== 0x10) count += 1;
  }
  return count;
}

function pixelHex(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return Buffer.from(fb.subarray(i, i + 3)).toString('hex');
}

function vramBytes(vram) {
  const bytes = Buffer.alloc(GPU_VRAM_BYTES);
  for (let i = 0; i < vram.length; i++) bytes.writeUInt16LE(vram[i], i * 2);
  return bytes;
}

function denseRamFromBlock(memoryBlock) {
  const { ramSize, pageSize, pages } = memoryBlock.state;
  assert.equal(ramSize, 2 * 1024 * 1024);
  assert.equal(pageSize, PSX_RAM_STATE_PAGE_SIZE);
  const ram = Buffer.alloc(ramSize);
  for (const [pageIndex, text] of pages) {
    const page = Buffer.from(text, 'base64');
    assert.equal(page.length, pageSize, `memory page ${pageIndex} has pageSize bytes`);
    page.copy(ram, pageIndex * pageSize);
  }
  return ram;
}

function runCube(endFrameEveryMarker = true) {
  const sys = loadProgram('3d-cube.hex');
  const hashes = [];
  const frames = [];
  let lastMarker = 0;
  let steps = 0;
  while (steps < 200000 && !sys.isSelfJump()) {
    sys.step();
    steps += 1;
    const marker = sys.bus.read32(0x8001f100) >>> 0;
    if (marker !== lastMarker) {
      lastMarker = marker;
      if (endFrameEveryMarker) frames.push(sys.endFrame());
      else hashes.push(nodeSha256(sys.gpu.getFramebuffer()));
    }
  }
  return { sys, steps, lastMarker, frames, hashes };
}

test('Round 46 SHA-256: FIPS vectors and a 230400-byte frame match node:crypto', () => {
  assert.equal(sha256Hex(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  const bytes = new Uint8Array(GPU_FRAMEBUFFER_BYTES);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) & 0xff;
  assert.equal(sha256Hex(bytes), nodeSha256(bytes), 'pure JS SHA-256 matches Node over 320x240x3 bytes');
  assert.equal(GPU_DEBUG_COUNTERS.join(','), 'polygonsDrawn,trianglesDrawn,clippedPrimitives,pixelsDrawn');
});

test('Round 46 debug programs: three dbg-*.hex fixtures exist and match the generator', () => {
  assert.deepEqual(Object.keys(ROUND46_TEST_SOURCES), ['dbg-pixels.hex', 'dbg-clip.hex', 'dbg-ot.hex']);
  const built = buildRound46TestBinaries();
  assert.deepEqual(Object.keys(built), Object.keys(ROUND46_TEST_SOURCES));
  assert.equal(ROUND46_OUT_DIR, PROGRAMS_DIR);
  for (const [file, binary] of Object.entries(built)) {
    const target = join(PROGRAMS_DIR, file);
    assert.ok(existsSync(target), `${file} exists`);
    assert.equal(readFileSync(target, 'utf8'), binary.hex, `${file} is up to date (run node systems/psx/tools/psx-debug-test-bins.js)`);
  }
  assert.equal(readdirSync(PROGRAMS_DIR).filter((name) => name.startsWith('dbg-') && name.endsWith('.hex')).length, 5);
  assert.equal(readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')).length, 107, '91 earlier programs + 3 R46 + 2 R47 debug + 3 R48 audio/DMA4 + 5 R49 data-path + 3 R50 video/timing/io programs');
});

test('Round 46 frame hash and pixel counters: dbg-pixels gives exact counts, stable over runs, changes with the image', () => {
  const first = runProgram('dbg-pixels.hex');
  const sys = first.sys;
  assert.ok(sys.isSelfJump(), 'dbg-pixels halts');
  assert.equal(sys.cpu.lastException, null);
  assert.equal(readLog(sys, 0), 1, 'pass word');
  assert.equal(readLog(sys, 4), 0x600d, 'marker 600Dh');
  assert.equal(sys.gpu.unsupportedCommands.size, 0);
  assert.equal(sys.dma.busErrors, 0);

  const fbBefore = sys.gpu.getFramebuffer();
  const nodeHash = nodeSha256(fbBefore);
  const live = sys.getDebugSnapshot();
  assert.equal(live.frame, 0);
  assert.equal(live.frameHash, nodeHash, 'live frame hash matches node:crypto over the framebuffer');
  assert.deepEqual(live.frameHashInfo, {
    algorithm: 'sha256',
    width: GPU_FRAMEBUFFER_WIDTH,
    height: GPU_FRAMEBUFFER_HEIGHT,
    bytes: GPU_FRAMEBUFFER_BYTES,
  });
  assert.equal(live.lastFrame, null);
  assert.deepEqual(live.orderingTable, { base: null, slotCount: 0, usedSlots: [], source: null });
  const expectedCounters = {
    polygonsDrawn: 2,
    trianglesDrawn: 3,
    backfacesRejected: 0,
    clippedPrimitives: 0,
    pixelsDrawn: 106,
    dmaBlocks: 0,
  };
  assert.deepEqual(live.counters, expectedCounters, 'live counters before endFrame');
  assert.deepEqual(live.total, expectedCounters);
  assert.equal(countNonBackground(fbBefore), 106, '106 non-background pixels (55 + 16 + 20 + 15)');
  assert.equal(pixelHex(fbBefore, 0, 0), 'ff0000', 'triangle pixel');
  assert.equal(pixelHex(fbBefore, 20, 20), '00ff00', 'quad pixel');
  assert.equal(pixelHex(fbBefore, 59, 40), 'ff0000', 'line endpoint included');
  assert.equal(pixelHex(fbBefore, 74, 32), 'ff0000', 'rectangle corner');

  const frame = sys.endFrame();
  assert.equal(frame.frame, 1);
  assert.equal(frame.frameHash, nodeHash);
  assert.deepEqual(frame.counters, expectedCounters, 'per-frame counters');
  assert.deepEqual(frame.orderingTable, { base: null, slotCount: 0, usedSlots: [], source: null });
  assert.equal(sys.frameNumber, 1);
  assert.deepEqual(sys.getDebugSnapshot().counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 0, dmaBlocks: 0,
  }, 'per-frame counters reset after endFrame');
  assert.deepEqual(sys.getDebugSnapshot().total, expectedCounters, 'cumulative counters keep their values');
  assert.deepEqual(sys.getDebugSnapshot().lastFrame, frame);

  const second = runProgram('dbg-pixels.hex');
  const secondFrame = second.sys.endFrame();
  assert.equal(secondFrame.frameHash, frame.frameHash, 'same program twice -> identical frame hash');
  assert.deepEqual(secondFrame.counters, expectedCounters, 'same program twice -> identical counters');

  // Changing the image changes the hash (one new 1x1 GP0 pixel after the program).
  const gpu = sys.gpu;
  gpu.writeGp0(0xe1000000);
  gpu.writeGp0(0x600000ff);
  gpu.writeGp0(0x009600c8); // (200,150), previously background
  gpu.writeGp0(0x00010001);
  const changedHash = sys.getFrameHash();
  assert.notEqual(changedHash, frame.frameHash, 'hash changes when one 1x1 pixel changes');
  assert.equal(changedHash, nodeSha256(sys.gpu.getFramebuffer()));
  const changedFrame = sys.endFrame();
  assert.equal(changedFrame.frame, 2);
  assert.equal(changedFrame.frameHash, changedHash);
  assert.notEqual(changedHash, EMPTY_FRAME_HASH);

  const other = runProgram('dbg-clip.hex');
  assert.notEqual(other.sys.endFrame().frameHash, frame.frameHash, 'different reference program -> different hash');
});

test('Round 46 clipping/backface counters: dbg-clip gives 155 pixels, 2 clipped primitives and 1 rejected backface', () => {
  const { sys } = runProgram('dbg-clip.hex');
  assert.ok(sys.isSelfJump());
  assert.equal(sys.cpu.lastException, null);
  assert.equal(readLog(sys, 4), 0x600d);
  assert.equal(sys.gte.readDataRegister(24) >>> 0, 0xffffd120, 'NCLIP MAC0 is -12000');
  assert.deepEqual(sys.gte.getNclipCounters(), {
    nclipCommands: 1,
    backfacesRejected: 1,
    nclipZero: 0,
    nclipKept: 0,
  });
  const fb = sys.gpu.getFramebuffer();
  const frame = sys.endFrame();
  const expected = {
    polygonsDrawn: 1,
    trianglesDrawn: 1,
    backfacesRejected: 1,
    clippedPrimitives: 2,
    pixelsDrawn: 155,
    dmaBlocks: 0,
  };
  assert.deepEqual(frame.counters, expected);
  assert.equal(frame.frameHash, nodeSha256(fb));
  assert.equal(countNonBackground(fb), 155, 'inside triangle 55 + clipped rectangle 100');
  assert.equal(pixelHex(fb, 100, 100), '00ff00', 'inside triangle pixel');
  assert.equal(pixelHex(fb, 310, 230), 'ff0000', 'clipped rectangle first visible pixel');
  assert.equal(pixelHex(fb, 319, 239), 'ff0000', 'clipped rectangle last visible pixel');
  assert.equal(pixelHex(fb, 315, 235), 'ff0000');
  assert.equal(pixelHex(fb, 0, 235), '101010', 'clipped rectangle is truncated at x=319 and does not wrap to x=0');
  // Offscreen triangle and degenerate triangle draw nothing; the clipped
  // rectangle is truncated at the draw area instead of wrapping.
  assert.equal(sys.gpu.unsupportedCommands.size, 0);
});

test('Round 46 OT/DMA counters: dbg-ot reports base 14000h, slots [7,11], 500 written / 400 visible pixels and 2 DMA blocks', () => {
  const { sys } = runProgram('dbg-ot.hex');
  assert.ok(sys.isSelfJump());
  assert.equal(sys.cpu.lastException, null);
  assert.equal(readLog(sys, 4), 0x600d);
  assert.equal(sys.dma.busErrors, 0);
  assert.equal(sys.gpu.unsupportedCommands.size, 0);
  assert.equal(sys.dma.read32(0x20), 0xffffff, 'DMA2 MADR ends at the 00FFFFFFh marker');

  const live = sys.getDebugSnapshot();
  assert.equal(live.lastFrame, null);
  assert.deepEqual(live.orderingTable, {
    base: ROUND46_ORDER_OT_ADDR & 0xffffff,
    slotCount: 16,
    usedSlots: [7, 11],
    source: 'dma6',
  }, 'live OT before endFrame');
  assert.deepEqual(live.liveOrderingTable, live.orderingTable);

  const fb = sys.gpu.getFramebuffer();
  const frame = sys.endFrame();
  assert.equal(frame.frame, 1);
  assert.equal(frame.frameHash, nodeSha256(fb));
  assert.deepEqual(frame.counters, {
    polygonsDrawn: 0,
    trianglesDrawn: 0,
    backfacesRejected: 0,
    clippedPrimitives: 0,
    pixelsDrawn: 500,
    dmaBlocks: 2,
  });
  assert.deepEqual(frame.orderingTable, {
    base: ROUND46_ORDER_OT_ADDR & 0xffffff,
    slotCount: 16,
    usedSlots: [7, 11],
    source: 'dma6',
  });
  assert.equal(countNonBackground(fb), 400, 'B (100 px) overlays A (400 px), so 400 visible pixels remain');
  assert.equal(pixelHex(fb, 50, 50), 'ff0000');
  assert.equal(pixelHex(fb, 60, 60), '00ff00');
  assert.equal(pixelHex(fb, 69, 69), '00ff00');
  assert.equal(pixelHex(fb, 70, 70), '101010');
  for (const slot of [0, 15]) {
    assert.ok(!frame.orderingTable.usedSlots.includes(slot), `slot ${slot} is not used`);
  }
  const otWords = [0, 4, 8, 12].map((offset) => sys.bus.read32(ROUND46_ORDER_OT_ADDR + offset) >>> 0);
  assert.deepEqual(otWords, [0x00ffffff, 0x00014000, 0x00014004, 0x00014008], 'OTC reverse list in RAM');
  assert.deepEqual(
    [0, 4, 8, 12].map((offset) => sys.bus.read32(ROUND46_PACKET_A_ADDR + offset) >>> 0),
    [0x03014028, 0x600000ff, 0x00320032, 0x00140014],
    'packet A: DC=3, next slot 10, red 20x20 rect',
  );
  assert.deepEqual(
    [0, 4, 8, 12].map((offset) => sys.bus.read32(ROUND46_PACKET_B_ADDR + offset) >>> 0),
    [0x03014018, 0x6000ff00, 0x003c003c, 0x000a000a],
    'packet B: DC=3, next slot 6, green 10x10 rect',
  );
  assert.deepEqual(sys.getDebugSnapshot().liveOrderingTable, frame.orderingTable, 'live OT keeps the last frame until beginFrame()');
  sys.beginFrame();
  assert.deepEqual(sys.getDebugSnapshot().liveOrderingTable, {
    base: null, slotCount: 0, usedSlots: [], source: null,
  }, 'beginFrame() resets the live OT tracker');
  assert.deepEqual(sys.getDebugSnapshot().counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 0, dmaBlocks: 0,
  }, 'beginFrame() resets the per-frame counter baseline');
});

test('Round 46 reference checks: existing DMA/OT/3D programs report the matching block and pixel counters', () => {
  const dmaBlock = runProgram('dma-block.hex');
  assert.deepEqual(dmaBlock.sys.endFrame().counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 6000, dmaBlocks: 1,
  }, 'DMA2 block mode: one block, 100x60 rectangle = 6000 pixels');
  const dmaList = runProgram('dma-linked-list.hex');
  assert.deepEqual(dmaList.sys.endFrame().counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 6000, dmaBlocks: 2,
  }, 'DMA2 linked list: two data nodes');
  const orderOt = runProgram('3d-order-ot.hex');
  assert.equal(orderOt.sys.cpu.lastException, null);
  const orderFrame = orderOt.sys.endFrame();
  assert.deepEqual(orderFrame.counters, {
    polygonsDrawn: 2, trianglesDrawn: 2, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 19360, dmaBlocks: 2,
  });
  assert.deepEqual(orderFrame.orderingTable, {
    base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'dma6',
  });
  assert.equal(orderFrame.frameHash, 'eaff208fc11bd379d28469706dc7b14047934c20cfbf13cda294bb657c1d21f8');
});

test('Round 46 cube frames: per-frame hashes and GPU/GTE counters match, two runs are identical', () => {
  const first = runCube();
  assert.ok(first.sys.isSelfJump());
  assert.equal(first.lastMarker, 5);
  assert.deepEqual(first.frames.map((frame) => frame.frameHash), CUBE_FRAME_HASHES);
  assert.deepEqual(first.frames.map((frame) => frame.counters), CUBE_FRAME_COUNTERS);
  assert.deepEqual(first.frames.map((frame) => frame.frame), [1, 2, 3, 4, 5]);
  for (const frame of first.frames) {
    assert.deepEqual(frame.orderingTable, { base: null, slotCount: 0, usedSlots: [], source: null });
  }
  assert.deepEqual(first.sys.gte.getNclipCounters(), {
    nclipCommands: 60,
    backfacesRejected: 32,
    nclipZero: 0,
    nclipKept: 28,
  }, '5 frames x 12 NCLIP: 32 backfaces rejected, 28 kept');
  assert.equal(first.sys.getFrameHash(), CUBE_FRAME_HASHES[4]);
  assert.equal(first.sys.getDebugSnapshot().counters.pixelsDrawn, 0, 'endFrame at every marker leaves no open-frame counts');

  const second = runCube();
  assert.deepEqual(second.frames.map((frame) => frame.frameHash), first.frames.map((frame) => frame.frameHash), 'second cube run hashes identical');
  assert.deepEqual(second.frames.map((frame) => frame.counters), first.frames.map((frame) => frame.counters), 'second cube run counters identical');
  assert.deepEqual(second.sys.saveState(), first.sys.saveState(), 'second cube run final save state identical');

  const noEndFrame = runCube(false);
  assert.deepEqual(noEndFrame.hashes, CUBE_FRAME_HASHES, 'golden node:crypto hashes match independent marker capture');
});

test('Round 46/V5 save state: dbg-ot round-trips VRAM, OT content, DMA, GPU, RAM, debug and v5 hardware values', () => {
  const { sys } = runProgram('dbg-ot.hex');
  const frame = sys.endFrame();
  const saved = sys.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5);
  assert.equal(saved.version, PSX_SAVE_STATE_VERSION);
  assert.deepEqual(Object.keys(saved.blocks).sort(), ['cache', 'cdrom', 'cpu', 'debug', 'dma', 'gpu', 'gte', 'intc', 'memory', 'ot', 'pads', 'sio', 'spu', 'timers', 'tlb']);
  for (const name of ['timers', 'intc', 'pads', 'sio', 'cdrom']) {
    assert.equal(saved.blocks[name].block, name);
    assert.equal(saved.blocks[name].version, 1);
  }

  // GPU block: 1024x512x16 VRAM, draw area/offset/masks, display, counters.
  const gpuBlock = saved.blocks.gpu;
  assert.equal(gpuBlock.system, GPU_SAVE_STATE_SYSTEM);
  assert.equal(gpuBlock.block, GPU_SAVE_STATE_BLOCK);
  assert.equal(gpuBlock.version, GPU_SAVE_STATE_VERSION);
  assert.equal(GPU_VRAM_WIDTH, 1024);
  assert.equal(GPU_VRAM_HEIGHT, 512);
  assert.equal(GPU_VRAM_HALFWORDS, 524288);
  assert.equal(typeof gpuBlock.state.vram, 'string');
  const vramRaw = Buffer.from(gpuBlock.state.vram, 'base64');
  assert.equal(vramRaw.length, GPU_VRAM_BYTES, 'VRAM block is 1024x512x16 = 1,048,576 bytes');
  assert.ok(vramRaw.equals(vramBytes(sys.gpu.vram)), 'saved VRAM bytes equal GPU VRAM');
  assert.equal(gpuBlock.state.vram.length, Math.ceil(GPU_VRAM_BYTES / 3) * 4, 'VRAM base64 covers all bytes');
  assert.equal(gpuBlock.state.drawAreaX1, 0);
  assert.equal(gpuBlock.state.drawAreaY1, 0);
  assert.equal(gpuBlock.state.drawAreaX2, 319);
  assert.equal(gpuBlock.state.drawAreaY2, 239);
  assert.equal(gpuBlock.state.drawOffsetX, 0);
  assert.equal(gpuBlock.state.drawOffsetY, 0);
  assert.equal(gpuBlock.state.maskSettings, 0);
  assert.equal(gpuBlock.state.drawMode, 0);
  assert.equal(gpuBlock.state.displayDisabled, false);
  assert.equal(gpuBlock.state.displayMode, 1);
  assert.equal(gpuBlock.state.dmaDirection, 2);
  assert.equal(gpuBlock.state.pending, null);
  assert.equal(gpuBlock.state.cpuWrite, null);
  assert.equal(gpuBlock.state.vramRead, null);
  assert.deepEqual(gpuBlock.state.counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, clippedPrimitives: 0, pixelsDrawn: 500,
  });
  assert.deepEqual(gpuBlock.state.unsupportedCommands, []);

  // DMA block: all channel registers, DICR/IRQ, counters and OT tracker.
  const dmaBlock = saved.blocks.dma;
  assert.equal(dmaBlock.system, DMA_SAVE_STATE_SYSTEM);
  assert.equal(dmaBlock.block, DMA_SAVE_STATE_BLOCK);
  assert.equal(dmaBlock.version, DMA_SAVE_STATE_VERSION);
  assert.deepEqual(dmaBlock.state.madr, Array.from(sys.dma.madr, (value) => value >>> 0));
  assert.deepEqual(dmaBlock.state.bcr, Array.from(sys.dma.bcr, (value) => value >>> 0));
  assert.deepEqual(dmaBlock.state.chcr, Array.from(sys.dma.chcr, (value) => value >>> 0));
  assert.equal(dmaBlock.state.madr[DMA_CHANNEL.GPU], 0x00ffffff);
  assert.equal(dmaBlock.state.chcr[DMA_CHANNEL.GPU], 0x00000401);
  assert.equal(dmaBlock.state.madr[DMA_CHANNEL.OTC], (ROUND46_ORDER_OT_ADDR + 60) & 0xffffff, 'OTC MADR keeps the start address (slot 15)');
  assert.equal(dmaBlock.state.bcr[DMA_CHANNEL.OTC], 16);
  assert.equal(dmaBlock.state.dpcr, 0x0f654b21);
  assert.equal(dmaBlock.state.dicr, sys.dma.dicr >>> 0);
  assert.deepEqual(dmaBlock.state.counters, { gpuBlocks: 2, spuWords: 0, spuBlocks: 0, spuTransfers: 0, spuBusConflicts: 0, spuCycles: 0, cdromWords: 0, cdromBlocks: 0, cdromTransfers: 0, mdecInWords: 0, mdecInBlocks: 0, mdecInTransfers: 0, mdecOutWords: 0, mdecOutBlocks: 0, mdecOutTransfers: 0 });
  assert.deepEqual(dmaBlock.state.orderingTable, {
    base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'dma6',
  });

  // OT block: base, slots, source and all 16 RAM entries.
  const otBlock = saved.blocks.ot;
  assert.equal(otBlock.block, 'ot');
  assert.equal(otBlock.version, 1);
  assert.equal(otBlock.state.base, 0x14000);
  assert.equal(otBlock.state.slotCount, 16);
  assert.deepEqual(otBlock.state.usedSlots, [7, 11]);
  assert.equal(otBlock.state.source, 'dma6');
  assert.deepEqual(otBlock.state.entries, EXPECTED_OT_ENTRIES);
  for (let slot = 0; slot < 16; slot++) {
    assert.equal(otBlock.state.entries[slot], sys.bus.read32(ROUND46_ORDER_OT_ADDR + slot * 4) >>> 0);
  }

  // Memory block: sparse 4 KiB base64 pages reconstruct the full 2 MiB RAM.
  const memoryBlock = saved.blocks.memory;
  assert.equal(memoryBlock.block, 'memory');
  assert.equal(memoryBlock.version, 1);
  assert.equal(memoryBlock.state.ramSize, 2 * 1024 * 1024);
  assert.equal(memoryBlock.state.pageSize, PSX_RAM_STATE_PAGE_SIZE);
  assert.deepEqual(memoryBlock.state.pages.map(([index]) => index), [0, 20, 31], 'only the 3 non-zero pages are stored');
  assert.ok(memoryBlock.state.pages.length < 512, 'sparse RAM block stays far below full 2 MiB');
  assert.ok(denseRamFromBlock(memoryBlock).equals(Buffer.from(sys.bus.ram)), 'sparse pages rebuild exact RAM');
  assert.ok(JSON.stringify(memoryBlock).length < 20000, 'sparse RAM block stays small');

  // Debug block: frame number, last frame record, counter baseline, NCLIP stats.
  const debugBlock = saved.blocks.debug;
  assert.equal(debugBlock.block, 'debug');
  assert.equal(debugBlock.version, 1);
  assert.equal(debugBlock.state.frameNumber, 1);
  assert.deepEqual(debugBlock.state.lastFrame, frame);
  assert.deepEqual(debugBlock.state.baseline, sys.getDebugSnapshot().total);
  assert.deepEqual(debugBlock.state.gteNclip, {
    nclipCommands: 0, backfacesRejected: 0, nclipZero: 0, nclipKept: 0,
  });

  // JSON round-trip plus dirty target: every block is restored.
  const parsed = JSON.parse(JSON.stringify(saved));
  assert.ok(JSON.stringify(parsed).length > 1000000, 'v4 JSON includes full VRAM base64');
  const restored = new PsxSystem();
  restored.gpu.writeVram(5, 7, 0x7c1f);
  restored.gpu.drawAreaX2 = 10;
  restored.bus.ram.fill(0xaa);
  restored.dma.madr[DMA_CHANNEL.GPU] = 0x1234;
  restored.dma.setOrderingTable({ base: 0x14000, slotCount: 16, usedSlots: [3], source: 'dma2' });
  assert.equal(restored.loadState(parsed), true);
  assert.deepEqual(restored.saveState(), saved, 'saveState after loadState is identical');
  assert.deepEqual(Array.from(restored.gpu.vram), Array.from(sys.gpu.vram), 'VRAM restored exactly');
  assert.ok(Buffer.from(restored.bus.ram).equals(Buffer.from(sys.bus.ram)), 'RAM restored exactly');
  assert.deepEqual(restored.dma.getOrderingTable(), sys.dma.getOrderingTable());
  assert.equal(restored.gpu.readVram(5, 7), sys.gpu.readVram(5, 7));
  assert.equal(restored.getFrameHash(), sys.getFrameHash());
  assert.equal(restored.getFrameHash(), frame.frameHash);
  assert.deepEqual(restored.getDebugSnapshot(), sys.getDebugSnapshot(), 'debug snapshot identical after load');

  // Unsupported block versions and wrong block names are readable errors.
  assert.throws(() => new Gpu().loadState({ block: 'dma', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => new Gpu().loadState({ block: 'gpu', version: 2, state: {} }), /Unsupported GPU save-state version 2 \(max 1\)/);
  assert.throws(() => new PsxDma().loadState({ block: 'gpu', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => new PsxDma().loadState({ block: 'dma', version: 2, state: {} }), /Unsupported DMA save-state version 2 \(max 1\)/);
});

test('Round 46 v3 migration: v3 loads, missing blocks reset to power-on, next saveState is v5', () => {
  const { sys } = runProgram('dbg-clip.hex');
  const saved = sys.saveState();
  const v3 = {
    system: 'PSX',
    version: 3,
    blocks: {
      cpu: saved.blocks.cpu,
      tlb: saved.blocks.tlb,
      cache: saved.blocks.cache,
      gte: saved.blocks.gte,
      spu: saved.blocks.spu,
    },
  };
  const dirty = new PsxSystem();
  dirty.gpu.writeVram(10, 20, 0x7c00);
  dirty.gpu.writeGp0(0xe1000000);
  dirty.gpu.writeGp0(0xe403bd3f);
  dirty.gpu.writeGp0(0xe6000003);
  dirty.gpu.writeGp0(0x02000000);
  dirty.gpu.writeGp0(0);
  dirty.gpu.writeGp0(0x00010001);
  dirty.gpu.writeGp0(0x600000ff);
  dirty.gpu.writeGp0(0);
  dirty.gpu.writeGp0(0x00040004);
  dirty.bus.writeRam32(0x1000, 0xdeadbeef);
  dirty.bus.writeRam32(0, 0x12345678);
  dirty.dma.madr[DMA_CHANNEL.GPU] = 0x14000;
  dirty.dma.dpcr = 0;
  dirty.dma.setOrderingTable({ base: 0x14000, slotCount: 4, usedSlots: [1, 3], source: 'dma2' });
  dirty.gte.setNclipCounters({ nclipCommands: 5, backfacesRejected: 3, nclipZero: 1, nclipKept: 1 });
  dirty.frameNumber = 9;
  dirty.lastFrame = { frame: 9, frameHash: 'deadbeef', counters: {}, orderingTable: {} };

  assert.equal(dirty.loadState(v3), true, 'version 3 state loads');
  // Restored v3 blocks: CPU and GTE state survive; RAM is a power-on reset in v3.
  assert.equal(dirty.cpu.pc, sys.cpu.pc);
  assert.equal(dirty.gte.readDataRegister(24) >>> 0, 0xffffd120);
  assert.equal(dirty.bus.readRam32(0x1000), 0);
  assert.equal(dirty.bus.readRam32(0), 0);
  assert.ok(Buffer.from(dirty.bus.ram).equals(Buffer.alloc(dirty.bus.ram.length)), 'RAM reset to zero when memory block is missing');
  // GPU power-on: VRAM zero, registers/counters reset, framebuffer black.
  assert.equal(dirty.gpu.vram.every((value) => value === 0), true, 'VRAM reset to zero for v3 migration');
  assert.equal(dirty.gpu.drawAreaX1, 0);
  assert.equal(dirty.gpu.drawAreaY1, 0);
  assert.equal(dirty.gpu.drawAreaX2, 0);
  assert.equal(dirty.gpu.drawAreaY2, 0);
  assert.equal(dirty.gpu.drawOffsetX, 0);
  assert.equal(dirty.gpu.drawOffsetY, 0);
  assert.equal(dirty.gpu.maskSettings, 0);
  assert.equal(dirty.gpu.displayDisabled, true);
  assert.deepEqual(dirty.gpu.getCounters(), {
    polygonsDrawn: 0, trianglesDrawn: 0, clippedPrimitives: 0, pixelsDrawn: 0,
  });
  assert.equal(dirty.getFrameHash(), EMPTY_FRAME_HASH);
  // DMA power-on: registers, counters and OT tracker reset.
  assert.equal(dirty.dma.dpcr, DMA_DPCR_RESET);
  assert.equal(dirty.dma.madr[DMA_CHANNEL.GPU], 0);
  assert.equal(dirty.dma.chcr[DMA_CHANNEL.OTC], 2);
  assert.deepEqual(dirty.dma.getCounters(), { dmaBlocks: 0 });
  assert.deepEqual(dirty.dma.getOrderingTable(), { base: null, slotCount: 0, usedSlots: [], source: null });
  assert.deepEqual(dirty.gte.getNclipCounters(), {
    nclipCommands: 0, backfacesRejected: 0, nclipZero: 0, nclipKept: 0,
  });
  // Debug state power-on.
  const migratedSnapshot = dirty.getDebugSnapshot();
  assert.equal(migratedSnapshot.frame, 0);
  assert.equal(migratedSnapshot.lastFrame, null);
  assert.deepEqual(migratedSnapshot.counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 0, dmaBlocks: 0,
  });
  assert.deepEqual(migratedSnapshot.total, migratedSnapshot.counters);
  assert.deepEqual(migratedSnapshot.orderingTable, { base: null, slotCount: 0, usedSlots: [], source: null });

  // Next saveState writes full v5 with the reset blocks and loads again.
  const migrated = dirty.saveState();
  assert.equal(migrated.version, 5, 'v3 state migrates to version 5 on save');
  assert.deepEqual(Object.keys(migrated.blocks).sort(), ['cache', 'cdrom', 'cpu', 'debug', 'dma', 'gpu', 'gte', 'intc', 'memory', 'ot', 'pads', 'sio', 'spu', 'timers', 'tlb']);
  for (const name of ['timers', 'intc', 'pads', 'sio', 'cdrom']) {
    assert.equal(typeof migrated.blocks[name].state, 'object');
  }
  assert.deepEqual(migrated.blocks.gpu.state.counters, {
    polygonsDrawn: 0, trianglesDrawn: 0, clippedPrimitives: 0, pixelsDrawn: 0,
  });
  assert.equal(migrated.blocks.ot.state.base, null);
  assert.deepEqual(migrated.blocks.ot.state.entries, []);
  assert.deepEqual(migrated.blocks.memory.state.pages, [], 'empty RAM saves no pages');
  assert.equal(migrated.blocks.debug.state.frameNumber, 0);
  assert.equal(migrated.blocks.debug.state.lastFrame, null);
  assert.ok(Buffer.from(migrated.blocks.gpu.state.vram, 'base64').equals(Buffer.alloc(GPU_VRAM_BYTES)));
  const reloaded = new PsxSystem();
  assert.equal(reloaded.loadState(JSON.parse(JSON.stringify(migrated))), true);
  assert.deepEqual(reloaded.saveState(), migrated, 'migrated v5 state round-trips');
  assert.equal(reloaded.getFrameHash(), EMPTY_FRAME_HASH);

  // Unsupported system version is rejected with a readable error.
  assert.throws(
    () => new PsxSystem().loadState({ system: 'PSX', version: 6, blocks: { cpu: saved.blocks.cpu } }),
    /Unsupported PSX save-state version 6 \(max 5\)/,
  );
  assert.throws(
    () => new PsxSystem().loadState({ system: 'PSX', version: 4, blocks: { gpu: { block: 'gpu', version: 2, state: {} } } }),
    /Unsupported GPU save-state version 2 \(max 1\)/,
  );
  assert.throws(
    () => new PsxSystem().loadState({ system: 'PSX', version: 4, blocks: { memory: { block: 'memory', version: 2, state: {} } } }),
    /Unsupported memory save-state version 2 \(max 1\)/,
  );
  assert.throws(
    () => new PsxSystem().loadState({ system: 'PSX', version: 4, blocks: { ot: { block: 'ot', version: 2, state: {} } } }),
    /Unsupported OT save-state version 2 \(max 1\)/,
  );
  assert.throws(
    () => new PsxSystem().loadState({ system: 'PSX', version: 4, blocks: { debug: { block: 'debug', version: 2, state: {} } } }),
    /Unsupported debug save-state version 2 \(max 1\)/,
  );

  // Raw legacy CPU snapshot also resets the new R46 hardware blocks.
  const raw = new PsxSystem();
  raw.gpu.writeVram(1, 1, 0x7c00);
  raw.bus.writeRam32(0x00001000, 0xdeadbeef);
  raw.dma.dpcr = 0;
  assert.equal(raw.loadState(saved.blocks.cpu), true);
  assert.equal(raw.gpu.readVram(1, 1), 0);
  assert.equal(raw.bus.readRam32(0x00001000), 0);
  assert.equal(raw.dma.dpcr, DMA_DPCR_RESET);
  assert.equal(raw.saveState().version, 5);
});

test('Round 46 mid-scene snapshot: load during a 3D frame with pending GP0 command, frame hashes continue identically', () => {
  const original = loadProgram('3d-cube.hex');
  const earlyHashes = [];
  let lastMarker = 0;
  while (lastMarker < 2 && !original.isSelfJump()) {
    original.step();
    const marker = original.bus.read32(0x8001f100) >>> 0;
    if (marker !== lastMarker) {
      lastMarker = marker;
      earlyHashes.push(original.endFrame().frameHash);
    }
  }
  assert.equal(lastMarker, 2);
  assert.deepEqual(earlyHashes, CUBE_FRAME_HASHES.slice(0, 2));
  // Move 100 instructions into frame 3: middle of the scene, with an
  // incomplete GP0 polygon command sitting in the GPU parameter buffer.
  for (let i = 0; i < 100; i++) original.step();
  assert.equal(original.bus.read32(0x8001f100) >>> 0, 2, 'still inside frame 3');
  assert.equal(original.gpu.pending?.type, 'poly', 'snapshot lands between GP0 triangle parameter words');
  const pendingWordCount = original.gpu.pending.words.length;
  assert.ok(pendingWordCount >= 1 && pendingWordCount < original.gpu.pending.needed, `pending GP0 command has ${pendingWordCount}/${original.gpu.pending.needed} words`);

  const saved = JSON.parse(JSON.stringify(original.saveState()));
  assert.equal(saved.version, 5);
  assert.equal(saved.blocks.gpu.state.pending.type, 'poly');
  assert.equal(saved.blocks.gpu.state.pending.words.length, pendingWordCount);
  assert.equal(saved.blocks.debug.state.frameNumber, 2);
  assert.equal(saved.blocks.debug.state.lastFrame.frameHash, CUBE_FRAME_HASHES[1]);
  assert.deepEqual(saved.blocks.gpu.state.counters, original.gpu.getCounters());
  assert.ok(saved.blocks.gpu.state.counters.pixelsDrawn >= 8160 + 8326, 'frames 1-2 pixels are in the cumulative GPU counter');
  assert.equal(saved.blocks.ot.state.base, null);

  const restored = loadProgram('3d-cube.hex');
  // Dirty target state that the snapshot must overwrite.
  restored.bus.ram.fill(0xaa);
  restored.gpu.writeVram(3, 4, 0x7c1f);
  restored.gpu.drawAreaX2 = 12;
  restored.dma.madr[DMA_CHANNEL.GPU] = 0x14000;
  restored.dma.setOrderingTable({ base: 0x14000, slotCount: 4, usedSlots: [2], source: 'dma2' });
  restored.gpu.writeGp0(0xe1000200); // dirty pending parser state
  assert.equal(restored.loadState(saved), true);

  assert.equal(restored.cpu.pc, original.cpu.pc);
  assert.equal(restored.gpu.pending?.type, 'poly');
  assert.deepEqual(restored.gpu.pending, original.gpu.pending);
  assert.deepEqual(restored.saveState(), saved, 'saveState after mid-scene load is identical');
  assert.ok(Buffer.from(restored.bus.ram).equals(Buffer.from(original.bus.ram)), 'code, stack and counters in RAM restored');
  assert.deepEqual(Array.from(restored.gpu.vram), Array.from(original.gpu.vram), 'half-drawn frame VRAM restored');
  assert.deepEqual(restored.getDebugSnapshot(), original.getDebugSnapshot(), 'debug values restored before continuation');

  // Continue both systems in lockstep. At each new frame marker both must
  // produce the same frame hash, counters and OT record.
  const continuedFrames = [];
  let guard = 0;
  while (!original.isSelfJump() && guard < 10000) {
    original.step();
    restored.step();
    guard += 1;
    assert.equal(restored.cpu.pc, original.cpu.pc, `PC lockstep at step ${guard}`);
    const marker = original.bus.read32(0x8001f100) >>> 0;
    assert.equal(restored.bus.read32(0x8001f100) >>> 0, marker);
    if (marker !== lastMarker && marker !== 0) {
      lastMarker = marker;
      const originalFrame = original.endFrame();
      const restoredFrame = restored.endFrame();
      assert.deepEqual(restoredFrame, originalFrame, `frame ${marker} record identical after mid-scene load`);
      assert.equal(restoredFrame.frameHash, nodeSha256(restored.gpu.getFramebuffer()));
      assert.deepEqual(restored.getDebugSnapshot(), original.getDebugSnapshot(), `debug snapshot identical after frame ${marker}`);
      continuedFrames.push(restoredFrame);
    }
  }
  assert.ok(original.isSelfJump(), 'original cube halts');
  assert.ok(restored.isSelfJump(), 'restored cube halts');
  assert.equal(guard, 2568, 'same remaining instruction count after the snapshot');
  assert.deepEqual(continuedFrames.map((frame) => frame.frame), [3, 4, 5]);
  assert.deepEqual(continuedFrames.map((frame) => frame.frameHash), CUBE_FRAME_HASHES.slice(2), 'frames 3-5 hashes identical to golden');
  assert.deepEqual(continuedFrames.map((frame) => frame.counters), CUBE_FRAME_COUNTERS.slice(2));
  assert.equal(restored.getFrameHash(), CUBE_FRAME_HASHES[4]);
  assert.equal(original.getFrameHash(), CUBE_FRAME_HASHES[4]);
  assert.deepEqual(restored.saveState(), original.saveState(), 'final state identical after continuing from snapshot');
  assert.deepEqual(restored.getDebugSnapshot(), original.getDebugSnapshot());
});

test('Round 46/47/48/50 debug+audio catalog and checker: frontend-compatible 318/99, CLI attaches R47+R48+R50 (331/112), default hides dbg-*.hex and R48/R50 (315/96)', () => {
  assert.equal(PSX_DEBUG_CATALOG.length, 3, 'R46 catalog stays unchanged for the frontend import');
  assert.equal(PSX_DEBUG_R47_CATALOG.length, 2, 'R47 catalog is attached only by the CLI check');
  const allDebug = [...PSX_DEBUG_CATALOG, ...PSX_DEBUG_R47_CATALOG];
  const debugFiles = allDebug.map((entry) => entry.file).sort();
  assert.deepEqual(debugFiles, ['dbg-clip.hex', 'dbg-cpuot.hex', 'dbg-irq.hex', 'dbg-ot.hex', 'dbg-pixels.hex']);
  for (const file of Object.keys(ROUND46_TEST_SOURCES)) assert.ok(debugFiles.includes(file), `R46 ${file} stays catalogued`);
  for (const entry of allDebug) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(entry.file.startsWith('dbg-') && entry.file.endsWith('.hex'));
    assert.ok(existsSync(join(ROOT, 'tests', entry.path)));
    assert.match(entry.de, /^PSX · Debug · /);
    assert.match(entry.en, /^PSX · Debug · /);
    assert.match(entry.keywords, /round 46/);
    assert.match(entry.keywords, /r46/);
    assert.equal(typeof entry.summary?.de, 'string');
    assert.equal(typeof entry.summary?.en, 'string');
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.equal(entry.topic, 'debug');
  }
  for (const entry of PSX_DEBUG_R47_CATALOG) {
    assert.match(entry.keywords, /round 47/);
    assert.match(entry.keywords, /r47/);
  }
  assert.equal(PSX_CD_AUDIO_CATALOG.length, 3, 'R48 CD-audio catalog is attached only by the CLI check');
  assert.deepEqual(PSX_CD_AUDIO_CATALOG.map((entry) => entry.file).sort(), ['cd-cdda.hex', 'cd-xa.hex', 'dma4.hex']);
  for (const entry of PSX_CD_AUDIO_CATALOG) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(existsSync(join(ROOT, 'tests', entry.path)));
    assert.match(entry.de, /^PSX · /);
    assert.match(entry.en, /^PSX · /);
    assert.match(entry.keywords, /round 48/);
    assert.match(entry.keywords, /r48/);
    assert.equal(typeof entry.summary?.de, 'string');
    assert.equal(typeof entry.summary?.en, 'string');
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.ok(entry.topic === 'audio' || entry.topic === 'dma');
  }

  const base = checkRomCatalog();
  assert.equal(base.ok, true, JSON.stringify({ missing: base.missing, extra: base.extra, duplicates: base.duplicates }));
  assert.equal(base.files.length, 315);
  assert.equal(base.listed.length, 315);
  assert.deepEqual(base.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.equal(base.files.filter((file) => file.startsWith('psx/programs/dbg-')).length, 0, 'default check hides debug programs for unchanged frontend');

  const frontendDebug = checkRomCatalog({ includeDebug: true });
  assert.equal(frontendDebug.ok, true, JSON.stringify({ missing: frontendDebug.missing, extra: frontendDebug.extra, duplicates: frontendDebug.duplicates }));
  assert.equal(frontendDebug.files.length, 318);
  assert.equal(frontendDebug.listed.length, 318);
  assert.deepEqual(frontendDebug.counts, { nes: 113, gb: 83, sms: 23, psx: 99 });
  assert.equal(frontendDebug.files.filter((file) => file.startsWith('psx/programs/dbg-')).length, 3);
  for (const entry of PSX_DEBUG_CATALOG) {
    assert.ok(frontendDebug.files.includes(entry.path), `${entry.path} checked by frontend-compatible includeDebug`);
    assert.ok(frontendDebug.listed.includes(entry.path), `${entry.path} listed by frontend-compatible includeDebug`);
  }
  for (const entry of PSX_DEBUG_R47_CATALOG) {
    assert.equal(frontendDebug.files.includes(entry.path), false, `${entry.path} stays hidden without includeRound47Debug`);
  }

  const withDebug = checkRomCatalog({ includeDebug: true, includeRound47Debug: true });
  assert.equal(withDebug.ok, true, JSON.stringify({ missing: withDebug.missing, extra: withDebug.extra, duplicates: withDebug.duplicates }));
  assert.equal(withDebug.files.length, 320);
  assert.equal(withDebug.listed.length, 320);
  assert.deepEqual(withDebug.counts, { nes: 113, gb: 83, sms: 23, psx: 101 });
  assert.equal(withDebug.files.filter((file) => file.startsWith('psx/programs/dbg-')).length, 5);
  for (const entry of allDebug) {
    assert.ok(withDebug.files.includes(entry.path), `${entry.path} checked by CLI includeDebug`);
    assert.ok(withDebug.listed.includes(entry.path), `${entry.path} listed by CLI includeDebug`);
  }
  for (const entry of PSX_CD_AUDIO_CATALOG) {
    assert.equal(withDebug.files.includes(entry.path), false, `${entry.path} stays hidden without includeRound48Audio`);
  }

  const withAudio = checkRomCatalog({ includeDebug: true, includeRound47Debug: true, includeRound48Audio: true });
  assert.equal(withAudio.ok, true, JSON.stringify({ missing: withAudio.missing, extra: withAudio.extra, duplicates: withAudio.duplicates }));
  assert.equal(withAudio.files.length, 323);
  assert.equal(withAudio.listed.length, 323);
  assert.deepEqual(withAudio.counts, { nes: 113, gb: 83, sms: 23, psx: 104 });
  for (const entry of PSX_CD_AUDIO_CATALOG) {
    assert.ok(withAudio.files.includes(entry.path), `${entry.path} checked by CLI includeRound48Audio`);
    assert.ok(withAudio.listed.includes(entry.path), `${entry.path} listed by CLI includeRound48Audio`);
  }

  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-rom-catalog.mjs')], { encoding: 'utf8' });
  assert.match(output, /ROM catalog OK: 331 files in tests\/roms\/ \+ tests\/psx\/bins\/ \+ tests\/psx\/programs\/ = 331 catalog entries \(113 NES, 83 GB, 23 SMS\/GG, 112 PSX\), 0 missing, 0 extra\./);
});
