import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { DigitalPad } from '../../systems/psx/Pads.js';
import { GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND40_TEST_SOURCES,
  ROUND40_OUT_DIR,
  buildRound40TestBinaries,
} from '../../systems/psx/tools/psx-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = 0x8001f000;

// SHA-256 over the 320x240 RGB888 framebuffer produced by each hex program.
const GOLDEN_HASHES = {
  'timer-compare-irq.hex': '135789050f9932f32c94604eeff184f5911bf9f70e1307b5f489aae462952aec',
  'timer-repeat-off.hex': 'afe39a8ce22101e2b62f9944c3c17ac689604b52eb9baf5cdadbbbdb4ce92b4f',
  'intc-ack.hex': '50ba84dcb4dd7481c5f4c3b7b2e81c21308d6e48555eead61784ea4d72fa9954',
  'pad-query.hex': 'dfa1bb2a373ad8d4072640f0ad4228f211d6ed72f1dd56b8c37799d563afaeb0',
};

const MARKER_OFFSET = {
  'timer-compare-irq.hex': 0x10,
  'timer-repeat-off.hex': 0x10,
  'intc-ack.hex': 0x1c,
  'pad-query.hex': 0x28,
};

function runProgram(file, options = {}) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const sys = new PsxSystem();
  if (options.detachPad) {
    sys.pads.detach(0);
  } else {
    sys.pads.attach(0, new DigitalPad({ buttons: options.buttons ?? 0xfffe }));
  }
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  while (steps < 200000 && !sys.isSelfJump()) {
    sys.step();
    steps++;
  }
  assert.ok(sys.isSelfJump(), `${file} must reach its halt loop`);
  const exc = sys.cpu.lastException;
  assert.ok(exc === null || exc.code === 0, `${file} must not raise a non-interrupt CPU exception: ${JSON.stringify(exc)}`);
  if (exc) assert.equal(exc.vector, 0x80000080, `${file} uses the general exception vector`);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  assert.equal(framebuffer.length, GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3);
  return { sys, steps, bin, framebuffer, exc };
}

function rgb(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function hexColor(fb, x, y) {
  return rgb(fb, x, y).toString(16).padStart(6, '0');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset);
}

test('Round 40 PSX test programs: four checked-in hex files match the generator; R39 files stay', () => {
  assert.equal(ROUND40_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(ROUND40_TEST_SOURCES).sort();
  assert.deepEqual(expected, Object.keys(GOLDEN_HASHES).sort());
  assert.deepEqual(expected, ['intc-ack.hex', 'pad-query.hex', 'timer-compare-irq.hex', 'timer-repeat-off.hex']);
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')).sort();
  for (const name of expected) assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  for (const r39 of ['gpu-fill.hex', 'gpu-line.hex', 'gpu-rect.hex', 'gpu-tri-flat.hex',
    'gpu-tri-gouraud.hex', 'gpu-sprite-textured.hex', 'gpu-mask.hex', 'dma-block.hex', 'dma-linked-list.hex']) {
    assert.ok(present.includes(r39), `${r39} from round 39 remains`);
  }
  const built = buildRound40TestBinaries();
  assert.deepEqual(Object.keys(built).sort(), expected);
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-test-bins.js)`,
    );
  }
  // Existing R38/R39 binaries stay untouched.
  assert.equal(readdirSync(join(HERE, 'bins')).filter((name) => name.endsWith('.hex')).length, 5);
});

test('Round 40 PSX golden hashes: four programs match the recorded SHA-256 of the 320x240 RGB888 image', () => {
  for (const [file, expected] of Object.entries(GOLDEN_HASHES)) {
    const r = runProgram(file);
    assert.equal(log32(r.sys, MARKER_OFFSET[file]), 0x600d, `${file} marker 600Dh`);
    assert.equal(r.sys.gpu.pending, null, `${file} no incomplete GP0 command`);
    assert.equal(r.sys.gpu.unsupportedCommands.size, 0, `${file} no unsupported GPU command`);
    assert.equal(r.sys.gpu.noOpCommands, 0, `${file} no stray no-op GP0 words`);
    assert.equal(r.sys.gpu.cpuWrite, null, `${file} upload finished`);
    assert.equal(r.sys.gpu.vramRead, null, `${file} no active readback`);
    assert.equal(r.sys.dma.stubTransfers, 0, `${file} no DMA stub hit`);
    assert.equal(r.sys.dma.busErrors, 0, `${file} no DMA bus error`);
    assert.ok(r.exc && r.exc.code === 0, `${file} interrupts reached the handler`);
    assert.equal(r.sys.cpu.cop0[12], 0x0401, `${file} RFE restored Status.IEc/IM2`);
    const hash = createHash('sha256').update(r.framebuffer).digest('hex');
    assert.equal(hash, expected, `${file} golden hash`);
  }
});

test('Round 40 PSX program timer-compare-irq: three compare IRQs, EQUF before/after MODE read', () => {
  const r = runProgram('timer-compare-irq.hex');
  const { sys, framebuffer } = r;
  assert.equal(log32(sys, 0x00), 3, 'handler ran 3 times');
  assert.equal(log32(sys, 0x04), 0x0c58, 'MODE read: ZRET|CMP|REPT + INTF(1) + EQUF, counter at TARGET');
  assert.equal(log32(sys, 0x08), 0x0458, 'second MODE read: EQUF cleared, INTF back to 1');
  assert.equal(log32(sys, 0x0c), 0x24, 'counter snapshot after third event');
  assert.equal(log32(sys, 0x10), 0x600d);
  assert.equal(hexColor(framebuffer, 0, 0), '315a5a');
  assert.equal(hexColor(framebuffer, 319, 239), '315a5a');
  assert.equal(sys.intc.irqEdges, 3, 'three Timer2 IRQ edges reached the INTC/CPU');
  assert.equal(sys.cpu.lastException.code, 0);
  assert.equal(sys.cpu.lastException.vector, 0x80000080);
  assert.ok(sys.cpu.cop0[14] >= 0x80000200 && sys.cpu.cop0[14] < 0x8001f000, 'EPC points into main');
  // Negative: EQUF was set on the first read and not on the second; exactly 3 IRQs, not repeat-free.
  assert.notEqual(log32(sys, 0x04) & 0x800, 0);
  assert.equal(log32(sys, 0x08) & 0x800, 0);
  assert.notEqual(log32(sys, 0x00), 2);
});

test('Round 40 PSX program timer-repeat-off: one-shot stays at 1, MODE re-arm gives a second IRQ, then silence', () => {
  const r = runProgram('timer-repeat-off.hex');
  const { sys, framebuffer } = r;
  assert.equal(log32(sys, 0x00), 2, 'final live irqCount (two total events after re-arm)');
  assert.equal(log32(sys, 0x04), 1, 'countAfterWait after ~200 cycles with Repeat=0: still 1');
  assert.equal(log32(sys, 0x08), 2, 'countAfterRearm after second MODE write: 2');
  assert.equal(log32(sys, 0x0c), 2, 'countAfterWait2 after another ~200 cycles: still 2');
  assert.equal(log32(sys, 0x14), 1, 'first event count');
  assert.equal(log32(sys, 0x10), 0x600d);
  assert.equal(hexColor(framebuffer, 0, 0), '102121');
  assert.equal(sys.intc.irqEdges, 2, 'only two IRQ edges over many target periods');
  assert.equal(sys.cpu.lastException.code, 0);
  // Negative: without Repeat=0 the first wait would have seen many more than 1 IRQ.
  assert.notEqual(log32(sys, 0x04), 0);
  assert.equal(log32(sys, 0x04), 1);
});

test('Round 40 PSX program intc-ack: write-1/0 semantics on I_STAT/I_MASK and handler acknowledge', () => {
  const r = runProgram('intc-ack.hex');
  const { sys, framebuffer } = r;
  assert.equal(log32(sys, 0x00), 0x40, 'I_STAT bit6 set by Timer2 (poll with IEc=0)');
  assert.equal(log32(sys, 0x04), 0x40, 'writing all ones to I_STAT leaves bit6 unchanged (no clear, no set)');
  assert.equal(log32(sys, 0x08), 0, 'writing 0 at bit6 clears it');
  assert.equal(log32(sys, 0x0c), 0, 'writing 1 at the cleared bit does not set it');
  assert.equal(log32(sys, 0x10), 0x7ff, 'I_MASK write ones enables bits 0-10, bits 11-15 zero');
  assert.equal(log32(sys, 0x14), 0x40, 'I_MASK write 0x40 leaves only bit6 enabled');
  assert.equal(log32(sys, 0x18), 2, 'two Timer2 IRQs acknowledged by the handler');
  assert.equal(log32(sys, 0x1c), 0x600d);
  assert.equal(hexColor(framebuffer, 0, 0), '4221ff');
  assert.equal(sys.intc.irqEdges, 3, 'one unmasked poll edge + two handler IRQ edges');
  assert.equal(sys.intc.iMask, 0, 'program cleared I_MASK to stop further CPU IRQs');
  assert.equal(sys.cpu.lastException.code, 0);
  // Negative: the same bit position behaves differently in I_STAT (write 1 = no change) and I_MASK (write 1 = enable).
  assert.notEqual(log32(sys, 0x04), log32(sys, 0x08));
  assert.equal(log32(sys, 0x0c), 0);
});

test('Round 40 PSX program pad-query: fixed answer bytes FF 41 5A FE FF, four ACK IRQs, Select gate', () => {
  const r = runProgram('pad-query.hex');
  const { sys, framebuffer } = r;
  assert.equal(log32(sys, 0x00), 4, 'pad IRQ handler ran 4 times (one per ACKed byte, not the last)');
  assert.equal(log32(sys, 0x04), 0xff, 'response to address 01h is Hi-Z/FFh');
  assert.equal(log32(sys, 0x08), 0x41, 'digital pad ID low');
  assert.equal(log32(sys, 0x0c), 0x5a, 'digital pad ID high (ID 5A41h)');
  assert.equal(log32(sys, 0x10), 0xfe, 'buttons low: Select pressed = active-low 0xFE');
  assert.equal(log32(sys, 0x14), 0xff, 'buttons high: no other button pressed');
  assert.equal(log32(sys, 0x18), 0, 'DR write with Select off ignored: RXRDY stays 0');
  assert.equal(log32(sys, 0x1c), 0x0088, 'JOY_BAUD readback');
  assert.equal(log32(sys, 0x20), 0x000d, 'JOY_MODE readback');
  assert.equal(log32(sys, 0x24), 0x1001, 'JOY_CTRL readback after Select off (stored bits)');
  assert.equal(log32(sys, 0x28), 0x600d);
  assert.equal(hexColor(framebuffer, 0, 0), '42ff42');
  assert.equal(sys.intc.irqEdges, 4, '4 ACK edges on the pad IRQ line');
  assert.equal(sys.intc.iStat & 0x80, 0, 'handler cleared I_STAT.7 each time');
  assert.equal(sys.sio.irqFlag, false, 'handler cleared JOY_STAT.9 via CTRL.4');
  assert.equal(sys.sio.transfers, 5, 'five bytes sent while Select was active');
  assert.equal(sys.sio.acks, 4);
  assert.match(sys.sio.lastMessage, /ignored: Select \(CTRL\.1\) is not active/);
  assert.equal(sys.cpu.lastException.code, 0);
  assert.equal(sys.cpu.cop0[12], 0x0401, 'RFE restored Status.IEc/IM2 after the last pad IRQ');
  // Negative: the last byte (buttons high) has no ACK/IRQ; only 4 IRQs, not 5.
  assert.notEqual(log32(sys, 0x00), 5);
});

test('Round 40 PSX program pad-query negatives: other buttons give fixed FF high byte; detached pad gives no IRQ', () => {
  // Select + Start pressed -> active-low buttons 0xFFF6 -> bytes FF 41 5A F6 FF, still 4 ACK IRQs.
  const other = runProgram('pad-query.hex', { buttons: 0xfff6 });
  assert.equal(log32(other.sys, 0x00), 4);
  assert.equal(log32(other.sys, 0x08), 0x41);
  assert.equal(log32(other.sys, 0x0c), 0x5a);
  assert.equal(log32(other.sys, 0x10), 0xf6);
  assert.equal(log32(other.sys, 0x14), 0xff);
  assert.equal(hexColor(other.framebuffer, 0, 0), '42f742');
  assert.equal(other.sys.intc.irqEdges, 4);
  // Detached pad -> every transfer returns FF, no ACK, no IRQ7; program still halts.
  const detached = runProgram('pad-query.hex', { detachPad: true });
  assert.equal(log32(detached.sys, 0x00), 0, 'no pad IRQs without a device');
  for (const offset of [0x04, 0x08, 0x0c, 0x10, 0x14]) {
    assert.equal(log32(detached.sys, offset), 0xff, `empty port response at +0x${offset.toString(16)} is FFh`);
  }
  assert.equal(log32(detached.sys, 0x18), 0);
  assert.equal(log32(detached.sys, 0x28), 0x600d);
  assert.equal(hexColor(detached.framebuffer, 0, 0), 'ffff00');
  assert.equal(detached.sys.intc.irqEdges, 0);
  assert.equal(detached.sys.sio.acks, 0);
  assert.equal(detached.sys.sio.transfers, 5);
  assert.equal(detached.exc, null, 'no interrupt exception without an ACK');
  const otherHash = createHash('sha256').update(other.framebuffer).digest('hex');
  const detachedHash = createHash('sha256').update(detached.framebuffer).digest('hex');
  assert.notEqual(otherHash, GOLDEN_HASHES['pad-query.hex']);
  assert.notEqual(detachedHash, GOLDEN_HASHES['pad-query.hex']);
  assert.notEqual(detachedHash, otherHash);
});
