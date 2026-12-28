import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Apu, Nes, NesCartridge, Ppu, parseInes } from '../../systems/nes/index.js';
import {
  createPpuFixture,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';
import {
  ROUND56_ROM_FILES,
  ROUND56_ROMS,
  writeRound56Roms,
} from '../../scripts/round56-roms.js';
import {
  checkRomState,
  runStateCheckFolder,
} from '../../scripts/statecheck.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');
const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;
const GREEN = 0x2a;

function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false }), bytes };
}

function makeEvalScene({ sprites, mask = 0x1e } = {}) {
  const chr = new Uint8Array(0x2000);
  const mapper = {
    ppuRead: (address) => chr[address & 0x1fff],
    ppuWrite: (address, value) => { chr[address & 0x1fff] = value & 0xff; },
  };
  const ppu = new Ppu({ mapper, mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0x00)); // opaque BG
  writeChrTile(chr, 3, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque sprite
  writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
  writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.oam.fill(0xff);
  for (const [index, tile, attr, x] of sprites) {
    ppu.oam.set([9, tile, attr, x], index * 4); // Y=9 -> active on scanline 10
  }
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, mask);
  // One full frame, then line 9 dot 60 (evaluation of line 10 starts at dot 65).
  ppu.stepDots(341 * 262 + 9 * 341 + 60);
  assert.equal(ppu.scanline, 9);
  assert.equal(ppu.dot, 60);
  return ppu;
}

function makeDmc({ loop = false, irq = true, frameInhibit = true } = {}) {
  const apu = new Apu();
  const reads = [];
  apu.readMemory = (address) => {
    reads.push([address, apu.clock.cycles]);
    return 0xff;
  };
  apu.writeReg(0x4017, frameInhibit ? 0x40 : 0x00);
  apu.writeReg(0x4011, 0x00);
  apu.writeReg(0x4012, 0x00); // $C000
  apu.writeReg(0x4013, 0x00); // 1 byte
  apu.writeReg(0x4010, (irq ? 0x80 : 0) | (loop ? 0x40 : 0) | 0x0f);
  apu.writeReg(0x4015, 0x10);
  return { apu, reads };
}

/* ------------------------------------------------------------------ */
/* NES PPU: dot-exact sprite evaluation over the visible line          */
/* ------------------------------------------------------------------ */

test('Round 56 NES PPU: secondary OAM fills over the line and overflow sets at dot 129', () => {
  const ppu = makeEvalScene({
    sprites: Array.from({ length: 9 }, (_, i) => [i, 3, 0, 16 + i * 16]),
  });
  assert.equal(ppu._secCount, 0, 'no secondary OAM before dot 65');
  assert.equal(ppu.evalByte, 0);

  ppu.stepDots(6); // processes dots 60..65, leaves dot 66 pending
  assert.equal(ppu.dot, 66);
  assert.equal(ppu.secondary.length, 1, 'slot 0 allocated on the Y tick at dot 65');
  assert.equal(ppu.secondary[0].y, 9);
  assert.equal(ppu.secondary[0].tile, 0, 'tile still pending');
  assert.equal(ppu.secondary[0].attr, 0);
  assert.equal(ppu.secondary[0].x, 0);
  assert.equal(ppu.evalByte, 1);
  assert.equal(ppu.evalSlots, 0);

  ppu.stepDots(6); // dots 66..71: tile (67), attr (69), X (71)
  assert.equal(ppu.dot, 72);
  assert.equal(ppu.evalSlots, 1);
  assert.equal(ppu.evalByte, 0);
  assert.equal(ppu.evalIndex, 1);
  assert.deepEqual(
    { ...ppu.secondary[0] },
    { index: 0, y: 9, tile: 3, attr: 0, x: 16, row: 0 },
  );
  assert.equal(ppu.evalOamAddr, 3, 'last copied byte was X at offset 3');

  ppu.stepDots(56); // dots 72..127: seven more complete sprites
  assert.equal(ppu.dot, 128);
  assert.equal(ppu.secondary.length, 8, 'eight sprites complete by dot 127');
  assert.equal(ppu.evalSlots, 8);
  assert.equal(ppu.evalIndex, 8);
  assert.equal(ppu.evalM, 0);
  assert.equal(ppu.evalByte, 0);
  assert.equal(ppu.status & 0x20, 0, 'eight in-range sprites do not overflow');
  assert.equal(ppu.evalOverflow, false);

  ppu.stepDots(1); // dot 128 is idle
  assert.equal(ppu.dot, 129);
  assert.equal(ppu.status & 0x20, 0, 'overflow still clear before dot 129');

  ppu.stepDots(1); // dot 129: 9th sprite Y is in range
  assert.equal(ppu.dot, 130);
  assert.ok(ppu.status & 0x20, 'overflow flag sets mid-line at dot 129');
  assert.equal(ppu.evalOverflow, true);
  assert.equal(ppu.evalOverflowRemaining, 3, 'three continuation bytes follow');
  assert.equal(ppu.evalM, 1);
  assert.equal(ppu.evalIndex, 8);
  assert.equal(ppu.secondary.length, 8, 'ninth sprite is not copied to secondary OAM');

  ppu.stepDots(6); // dots 130..135: three continuation ticks (131, 133, 135)
  assert.equal(ppu.evalDone, true);
  assert.equal(ppu.evalIndex, 9, 'diagonal realignment advances to the next OAM row');
  assert.equal(ppu.evalM, 0);
});

test('Round 56 NES PPU: sprite-0 hit belongs to slot 0 with OAM index 0 only', () => {
  for (const headless of [false, true]) {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.headless = headless;
    ppu.mask = 0x1e;
    ppu.bgShiftLow = 0xffff;
    ppu.bgShiftHigh = 0;
    ppu.atShiftLow = 0;
    ppu.atShiftHigh = 0;
    ppu.x = 0;
    ppu.lineSprites = [
      { index: 2, x: 20, attr: 0, low: 0xff, high: 0 },
      { index: 0, x: 20, attr: 0, low: 0xff, high: 0 },
    ];
    if (headless) {
      ppu.checkSprite0Hit(20);
      assert.equal(ppu.status & 0x40, 0, `headless=${headless}: sprite 0 in slot 1 does not hit`);
    } else {
      ppu.evaluatePixel(20);
      assert.equal(ppu.status & 0x40, 0, `headless=${headless}: sprite 0 in slot 1 does not hit`);
    }
  }
});

test('Round 56 NES PPU: overflow test ROM sets overflow mid-line on line 49 dot 129', () => {
  const { sys } = loadRom('polycore-r56-ppu-overflow.nes');
  const edges = [];
  const origTick = sys.ppu.tick.bind(sys.ppu);
  sys.ppu.tick = (...args) => {
    const before = sys.ppu.status;
    origTick(...args);
    if (sys.ppu.scanline === 49 && !(before & 0x20) && (sys.ppu.status & 0x20)) {
      edges.push({ line: 49, dotProcessed: sys.ppu.dot - 1 });
    }
  };
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.deepEqual(edges, [{ line: 49, dotProcessed: 129 }], 'overflow flag edge at line 49 dot 129');
  assert.equal(sys.ram[0x30f], 0xa5, 'ROM NMI saw overflow and wrote its marker');
  assert.ok(sys.ram[0x300] & 0x20, 'NMI snapshot of $2002 contains sprite overflow');
  assert.equal(
    fnv1a(Uint8Array.from(sys.ppu.framebuffer.integer ?? sys.ppu.framebuffer)),
    '706945c5',
    'R56 overflow ROM frame 5 golden framebuffer',
  );
});

test('Round 56 NES PPU: late sprite-0 test ROM hits at x=100 only on processed dot 101', () => {
  const { sys } = loadRom('polycore-r56-ppu-sprite0-late.nes');
  const hits = [];
  const origTick = sys.ppu.tick.bind(sys.ppu);
  sys.ppu.tick = (...args) => {
    const before = sys.ppu.status;
    origTick(...args);
    if (sys.ppu.scanline === 10 && !(before & 0x40) && (sys.ppu.status & 0x40)) {
      hits.push({
        line: 10,
        dotProcessed: sys.ppu.dot - 1,
        hitLine: sys.ppu.sprite0HitLine,
        hitDot: sys.ppu.sprite0HitDot,
      });
    }
  };
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.ok(hits.length >= 1, 'sprite-0 hit happened');
  assert.deepEqual(hits[0], { line: 10, dotProcessed: 101, hitLine: 10, hitDot: 100 });
  assert.equal(sys.ram[0x30f], 0x5a, 'ROM NMI saw sprite-0 hit and wrote its marker');
  assert.ok(sys.ram[0x300] & 0x40, 'NMI snapshot of $2002 contains sprite-0 hit');
  assert.equal(
    fnv1a(Uint8Array.from(sys.ppu.framebuffer.integer ?? sys.ppu.framebuffer)),
    'a5cafac5',
    'R56 late sprite-0 ROM frame 5 golden framebuffer',
  );
});

/* ------------------------------------------------------------------ */
/* NES APU: DMC IRQ edges and frame-counter interaction                */
/* ------------------------------------------------------------------ */

test('Round 56 NES APU: DMC IRQ flag sets only at last fetch, never on loop reload', () => {
  const end = makeDmc();
  end.apu.step(5);
  assert.equal(end.reads.length, 0);
  assert.equal(end.apu.dmc.irqFlag, false);
  end.apu.step(1); // cycle 6: single-byte sample end fetch
  assert.equal(end.reads.length, 1);
  assert.equal(end.reads[0][1], 6);
  assert.equal(end.apu.dmc.irqFlag, true, 'IRQ flag sets at the end-address fetch');
  assert.equal(end.apu.dmc.bytesRemaining, 0);
  assert.equal(end.apu.peekStatus() & 0x80, 0x80);
  assert.equal(end.apu.irqLine, true);

  const loop = makeDmc({ loop: true });
  let guard = 0;
  while (loop.reads.length < 3 && guard++ < 5000) loop.apu.step(1);
  assert.equal(loop.reads.length, 3, 'looping sample fetches at least three bytes');
  assert.equal(loop.reads[0][0], 0xc000);
  assert.equal(loop.reads[1][0], 0xc000, 'loop restart uses the sample start address');
  assert.equal(loop.reads[2][0], 0xc000);
  assert.equal(loop.apu.dmc.irqFlag, false, 'loop reload never sets the IRQ flag');
  assert.equal(loop.apu.irqLine, false);
});

test('Round 56 NES APU: $4010 disable and $4015 write/read clear the DMC IRQ flag correctly', () => {
  // $4010 bit 7 clear clears the pending flag and drops the IRQ line.
  {
    const { apu } = makeDmc();
    apu.step(20);
    assert.equal(apu.dmc.irqFlag, true);
    assert.equal(apu.irqLine, true);
    apu.writeReg(0x4010, 0x0f);
    assert.equal(apu.dmc.irqFlag, false, '$4010 bit 7=0 clears the flag immediately');
    assert.equal(apu.irqLine, false);
    assert.equal(apu.peekStatus() & 0x80, 0);
  }
  // Reading $4015 returns the flag but leaves it set; writing $4015 clears it.
  {
    const { apu } = makeDmc();
    apu.step(20);
    assert.equal(apu.dmc.irqFlag, true);
    const status = apu.readStatus();
    assert.equal(status & 0x80, 0x80, '$4015 read reports the DMC IRQ flag');
    assert.equal(apu.dmc.irqFlag, true, '$4015 read does not clear the DMC flag');
    assert.equal(apu.irqLine, true);
    apu.writeReg(0x4015, 0x10);
    assert.equal(apu.dmc.irqFlag, false, 'every $4015 write clears the DMC flag');
    assert.equal(apu.irqLine, false);
    assert.equal(apu.peekStatus() & 0x80, 0);
  }
});

test('Round 56 NES APU: frame and DMC IRQ flags coexist and clear independently on the shared line', () => {
  function bothPending() {
    const apu = new Apu();
    apu.readMemory = () => 0xff;
    apu.writeReg(0x4017, 0x00);
    apu.step(29840);
    assert.equal(apu.frameIrq, true, 'first 4-step frame IRQ pending');
    assert.equal(apu.dmc.irqFlag, false);
    return apu;
  }
  // Read clears frame only; DMC keeps the line asserted.
  const a = bothPending();
  a.writeReg(0x4010, 0x80 | 0x0f);
  a.writeReg(0x4013, 0x00);
  a.writeReg(0x4015, 0x10);
  a.step(6);
  assert.equal(a.frameIrq, true);
  assert.equal(a.dmc.irqFlag, true);
  assert.equal(a.irqLine, true, 'OR of frame and DMC flags');
  assert.equal(a.peekStatus(), 0xc0, 'status reports both flags');
  assert.equal(a.readStatus() & 0xc0, 0xc0);
  assert.equal(a.frameIrq, false, '$4015 read clears frame flag');
  assert.equal(a.dmc.irqFlag, true, '$4015 read keeps DMC flag');
  assert.equal(a.irqLine, true);
  a.writeReg(0x4015, 0x00);
  assert.equal(a.dmc.irqFlag, false, '$4015 write clears DMC flag');
  assert.equal(a.irqLine, false);

  // Write clears DMC only; $4017 inhibit clears frame only.
  const b = bothPending();
  b.writeReg(0x4010, 0x80 | 0x0f);
  b.writeReg(0x4013, 0x00);
  b.writeReg(0x4015, 0x10);
  b.step(6);
  assert.equal(b.frameIrq, true);
  assert.equal(b.dmc.irqFlag, true);
  b.writeReg(0x4015, 0x00);
  assert.equal(b.dmc.irqFlag, false);
  assert.equal(b.frameIrq, true, '$4015 write keeps frame flag');
  assert.equal(b.irqLine, true);
  b.writeReg(0x4017, 0x40);
  assert.equal(b.frameIrq, false, '$4017 bit 6 clears frame flag');
  assert.equal(b.irqLine, false);
});

test('Round 56 NES DMC ROM: two short IRQs are raised, counted and cleared', () => {
  const { sys } = loadRom('polycore-r56-dmc-double-irq.nes');
  const edges = [];
  let prev = sys.apu.dmc.irqFlag;
  const origStep = sys.apu.step.bind(sys.apu);
  sys.apu.step = (cycles) => {
    origStep(cycles);
    const now = sys.apu.dmc.irqFlag;
    if (now !== prev) {
      edges.push({ flag: now, cycle: sys.cpu.cycles });
      prev = now;
    }
  };
  let loops = 0;
  while (sys.ram[0x30f] !== 0xa5 && loops++ < 5000) sys.step();
  assert.equal(sys.ram[0x30f], 0xa5, 'IRQ handler reached its two-IRQ marker');
  assert.equal(sys.ram[0x300], 2, 'exactly two DMC IRQs were serviced');
  assert.equal(edges.length, 4, 'two rising and two falling IRQ-flag edges');
  const rises = edges.filter((e) => e.flag);
  assert.equal(rises.length, 2);
  assert.equal(edges[0].flag, true);
  assert.equal(edges[1].flag, false);
  assert.equal(edges[2].flag, true);
  assert.equal(edges[3].flag, false);
  const delta = rises[1].cycle - rises[0].cycle;
  assert.ok(delta > 0 && delta < 200, `two IRQs are short after each other (${delta} cycles)`);
  assert.equal(sys.apu.dmc.irqFlag, false);
  assert.equal(sys.apu.irqLine, false);
  for (let i = 0; i < 4; i++) sys.runFrame();
  assert.equal(sys.ram[0x300], 2, 'no third IRQ after DMC was disabled');
  assert.equal(sys.apu.dmc.irqFlag, false);
});

/* ------------------------------------------------------------------ */
/* Save states and statecheck coverage for new fields                  */
/* ------------------------------------------------------------------ */

test('Round 56 NES save state: mid-copy sprite evaluation and DMC IRQ flag round-trip', () => {
  const original = makeEvalScene({
    sprites: Array.from({ length: 9 }, (_, i) => [i, 3, 0, 16 + i * 16]),
  });
  original.stepDots(6); // dot 66, mid-copy: Y copied, tile/attr/X pending
  assert.equal(original.evalByte, 1);
  assert.equal(original.secondary.length, 1);
  assert.equal(original.secondary[0].tile, 0);
  const ppuState = original.saveState();
  assert.equal(ppuState.evalByte, 1, 'evalByte is serialized in the PPU state');

  const { ppu: restored } = createPpuFixture({ mirroring: 'vertical' });
  restored.loadState(JSON.parse(JSON.stringify(ppuState)));
  assert.equal(restored.evalByte, 1);
  assert.equal(restored.evalSlots, 0);
  assert.equal(restored.secondary.length, 1);
  assert.equal(restored.secondary[0].tile, 0);

  original.stepDots(64); // through dot 129: overflow and realignment in progress
  restored.stepDots(64);
  assert.ok(original.status & 0x20);
  assert.equal(restored.status & 0x20, 0x20, 'restored evaluation sets overflow at dot 129');
  assert.equal(restored.evalOverflow, original.evalOverflow);
  assert.equal(restored.evalM, original.evalM);
  assert.equal(restored.evalIndex, original.evalIndex);
  assert.equal(restored.evalByte, original.evalByte);
  assert.deepEqual(restored.secondary, original.secondary);

  const { apu } = makeDmc();
  apu.step(20);
  assert.equal(apu.dmc.irqFlag, true);
  const apuState = apu.saveState();
  assert.equal(apuState.dmc.irqFlag, true, 'dmc.irqFlag is serialized in the APU state');
  const restoredApu = new Apu();
  restoredApu.readMemory = () => 0xff;
  restoredApu.loadState(JSON.parse(JSON.stringify(apuState)));
  assert.equal(restoredApu.dmc.irqFlag, true);
  assert.equal(restoredApu.peekStatus() & 0x80, 0x80);
  restoredApu.writeReg(0x4015, 0x00);
  assert.equal(restoredApu.dmc.irqFlag, false, 'restored flag clears on $4015 write');
});

test('Round 56 NES statecheck: all new NES ROMs reload and replay byte-identically', () => {
  const written = writeRound56Roms();
  assert.equal(written.length, 5);
  assert.deepEqual(ROUND56_ROM_FILES, [
    'polycore-r56-ppu-overflow.nes',
    'polycore-r56-ppu-sprite0-late.nes',
    'polycore-r56-dmc-double-irq.nes',
    'polycore-r56-sms-collision-pair.sms',
    'polycore-r56-gg-stereo.gg',
  ]);
  for (const [file, builder] of ROUND56_ROMS) {
    const built = builder();
    const onDisk = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, file)));
    assert.deepEqual(onDisk, built, `${file} matches its builder`);
  }

  const dir = mkdtempSync(join(tmpdir(), 'polycore-r56-nes-'));
  try {
    const files = [
      'polycore-r56-ppu-overflow.nes',
      'polycore-r56-ppu-sprite0-late.nes',
      'polycore-r56-dmc-double-irq.nes',
    ];
    for (const file of files) copyFileSync(join(BUILD_ROM_DIR, file), join(dir, file));
    for (const file of files) {
      const result = checkRomState(join(dir, file), { frames: 5, movieFrames: 3 });
      assert.equal(result.result, 'OK', `${file}: ${result.errors.join('; ')}`);
      assert.equal(result.stateChecksum, result.reloadedChecksum);
    }
    const results = runStateCheckFolder(dir, {
      frames: 5,
      movieFrames: 3,
      extensions: ['.nes'],
    });
    assert.equal(results.length, 3);
    for (const result of results) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
