import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes, Ppu } from '../../systems/nes/index.js';
import {
  PPU_OPEN_BUS_DECAY_DOTS,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
} from '../../systems/nes/Ppu.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function makeSystem(romName, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, romName)));
  return new Nes(new NesCartridge(parseInes(bytes)), options);
}

function makePatternPpu(headless, trace = null) {
  const chr = new Uint8Array(0x2000);
  for (let i = 0; i < chr.length; i++) chr[i] = (i * 29 + (i >> 5) * 17 + 3) & 0xff;
  const mapper = {
    ppuRead(address) {
      const a = address & 0x1fff;
      if (trace) trace.push(a);
      return chr[a];
    },
    ppuWrite() {},
  };
  const ppu = new Ppu({ mapper, mirroring: 'vertical', headless });
  ppu.mask = 0x1e; // show background and sprites, including left 8 pixels
  return ppu;
}

test('headless: sprite-0 hit happens at the same dot and the split ROM stays in sync', () => {
  function runAndRecord(options) {
    const sys = makeSystem('polycore-sprite0.nes', options);
    const hits = [];
    const originalTick = sys.ppu.tick.bind(sys.ppu);
    sys.ppu.tick = function tickWithHitTrace() {
      originalTick();
      if ((this.status & 0x40) !== 0 && hits.length === 0) {
        hits.push({ frame: this.frame, scanline: this.scanline, dot: this.dot });
      }
    };
    for (let i = 0; i < 8; i++) sys.runFrame();
    return { sys, hits };
  }

  const normal = runAndRecord();
  const headless = runAndRecord({ headless: true });
  assert.equal(normal.hits.length, 1, 'normal rendering records a sprite-0 hit');
  assert.equal(headless.hits.length, 1, 'headless mode records a sprite-0 hit');
  assert.deepEqual(headless.hits[0], normal.hits[0], 'sprite-0 hit at the same frame/scanline/dot');
  assert.equal(headless.sys.ppu.status, normal.sys.ppu.status);
  assert.equal(headless.sys.ppu.mask, normal.sys.ppu.mask);
  assert.equal(headless.sys.ppu.ctrl, normal.sys.ppu.ctrl);
  assert.deepEqual(Array.from(headless.sys.ram), Array.from(normal.sys.ram), 'CPU RAM including split-driven state matches');

  // The old headless shortcut never set sprite-0 hit and could not render the
  // split; with renderPixels the headless framebuffer matches normal exactly.
  const rendered = makeSystem('polycore-sprite0.nes', { headless: true, renderPixels: true });
  const normalFrame = makeSystem('polycore-sprite0.nes');
  for (let i = 0; i < 6; i++) {
    rendered.runFrame();
    normalFrame.runFrame();
  }
  assert.equal(
    Buffer.from(rendered.ppu.framebuffer).equals(Buffer.from(normalFrame.ppu.framebuffer)),
    true,
    'headless + renderPixels reproduces the normal frame 6 framebuffer',
  );
  assert.equal(rendered.ppu.renderPixels, true);
  assert.equal(normalFrame.ppu.renderPixels, false);
  rendered.reset();
  assert.equal(rendered.ppu.headless, true);
  assert.equal(rendered.ppu.renderPixels, true);
});

test('headless: sprite overflow flag and per-dot status match normal rendering', () => {
  function makeOverflowPpu(headless) {
    const ppu = makePatternPpu(headless);
    // Nine sprites on the same scanline: the eighth fills secondary OAM and
    // the ninth triggers the buggy overflow scan on scanline 50.
    for (let i = 0; i < 9; i++) {
      ppu.oam[i * 4] = 50;
      ppu.oam[i * 4 + 1] = 1;
      ppu.oam[i * 4 + 2] = 0;
      ppu.oam[i * 4 + 3] = i * 8;
    }
    ppu.scanline = 50;
    ppu.dot = 0;
    return ppu;
  }

  const normal = makeOverflowPpu(false);
  const headless = makeOverflowPpu(true);
  let firstOverflowDot = -1;
  for (let i = 0; i < 341; i++) {
    normal.tick();
    headless.tick();
    assert.equal(headless.status, normal.status, `status differs after tick ${i}`);
    if (firstOverflowDot < 0 && (headless.status & 0x20) !== 0) firstOverflowDot = i;
  }
  assert.ok(firstOverflowDot >= 0, 'sprite overflow flag was set');
  assert.equal(normal.status & 0x20, 0x20);
  assert.equal(headless.status & 0x20, 0x20);
  assert.equal(headless.secondary.length, 8, 'secondary OAM holds eight sprites');
  assert.deepEqual(
    headless.secondary.map((sprite) => [sprite.index, sprite.x, sprite.row]),
    normal.secondary.map((sprite) => [sprite.index, sprite.x, sprite.row]),
  );
});

test('headless: MMC2/MMC4 PPU reads and latches match normal mode exactly', () => {
  for (const romName of ['polycore-mmc2.nes', 'polycore-mmc4.nes']) {
    const normalTrace = [];
    const headlessTrace = [];
    function boot(options, trace) {
      const sys = makeSystem(romName, options);
      const originalRead = sys.mapper.ppuRead.bind(sys.mapper);
      sys.mapper.ppuRead = (address, context) => {
        trace.push(address & 0x1fff);
        return originalRead(address, context);
      };
      return sys;
    }
    const normal = boot({}, normalTrace);
    const headless = boot({ headless: true }, headlessTrace);
    for (let i = 0; i < 8; i++) {
      normal.runFrame();
      headless.runFrame();
    }
    assert.deepEqual(headlessTrace, normalTrace, `${romName}: identical ppuRead address trace`);
    assert.equal(headless.mapper.leftLatch, normal.mapper.leftLatch, `${romName}: left latch`);
    assert.equal(headless.mapper.rightLatch, normal.mapper.rightLatch, `${romName}: right latch`);
    assert.deepEqual(Array.from(headless.mapper.leftBanks), Array.from(normal.mapper.leftBanks));
    assert.deepEqual(Array.from(headless.mapper.rightBanks), Array.from(normal.mapper.rightBanks));
    assert.deepEqual(Array.from(headless.ram), Array.from(normal.ram), `${romName}: CPU RAM`);
  }

  // Full rendered frames must also issue exactly the same pattern-table reads
  // (background fetch phases + sprite fetch slots + garbage nametable reads).
  const normalTrace = [];
  const headlessTrace = [];
  const normal = makePatternPpu(false, normalTrace);
  const headless = makePatternPpu(true, headlessTrace);
  for (let frame = 0; frame < 2; frame++) {
    for (let dot = 0; dot < 89342; dot++) {
      normal.tick();
      headless.tick();
    }
  }
  assert.ok(normalTrace.length > 10000, `expected full fetch traffic, got ${normalTrace.length}`);
  assert.deepEqual(headlessTrace, normalTrace, 'full background/sprite fetch address trace');
  assert.equal(headless.status, normal.status);
  assert.equal(headless.scanline, normal.scanline);
  assert.equal(headless.dot, normal.dot);
  assert.equal(headless.frame, normal.frame);
});

test('headless: open-bus decay advances and expires exactly like normal mode', () => {
  const normal = new Ppu();
  const headless = new Ppu({ headless: true });
  for (const ppu of [normal, headless]) ppu.writeReg(5, 0xff); // latch $FF, refresh decay
  assert.equal(normal.openBus, 0xff);
  assert.equal(headless.openBus, 0xff);

  normal.stepDots(100);
  headless.stepDots(100);
  assert.equal(headless.openBusDecay, 100, 'headless ticks advance open-bus decay');
  assert.equal(normal.openBusDecay, 100);
  assert.equal(headless.openBus, 0xff);
  assert.equal(headless.openBus, normal.openBus);
  assert.equal(headless.openBusDecay, normal.openBusDecay);

  // Expire at the boundary through the real tick path (both modes).
  normal.openBus = 0xff;
  headless.openBus = 0xff;
  normal._openBusDecay = PPU_OPEN_BUS_DECAY_DOTS - 1;
  headless._openBusDecay = PPU_OPEN_BUS_DECAY_DOTS - 1;
  normal.stepDots(2);
  headless.stepDots(2);
  assert.equal(normal.openBus, 0);
  assert.equal(headless.openBus, 0);
  assert.equal(normal.openBusDecay, 0);
  assert.equal(headless.openBusDecay, 0);
});

test('headless: timing, VBlank/NMI and default black framebuffer stay exact on the demo ROM', () => {
  const normal = makeSystem('polycore-demo.nes');
  const headless = makeSystem('polycore-demo.nes', { headless: true });
  for (let i = 0; i < 10; i++) {
    normal.runFrame();
    headless.runFrame();
    assert.equal(headless.ppu.frame, normal.ppu.frame);
    assert.equal(headless.ppu.scanline, normal.ppu.scanline);
    assert.equal(headless.ppu.dot, normal.ppu.dot);
    assert.equal(headless.ppu.status, normal.ppu.status);
    assert.equal(headless.ppu.ctrl, normal.ppu.ctrl);
    assert.equal(headless.ppu.mask, normal.ppu.mask);
  }
  assert.deepEqual(Array.from(headless.ram), Array.from(normal.ram));
  const fb = headless.ppu.framebuffer;
  assert.equal(fb.length, SCREEN_WIDTH * SCREEN_HEIGHT * 4);
  for (let i = 0; i < fb.length; i += 4) {
    assert.equal(fb[i], 0);
    assert.equal(fb[i + 1], 0);
    assert.equal(fb[i + 2], 0);
    assert.equal(fb[i + 3], 255);
  }
});
