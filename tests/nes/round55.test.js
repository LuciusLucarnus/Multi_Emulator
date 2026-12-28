import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Apu,
  Mapper4,
  Nes,
  NesCartridge,
  Ppu,
  createMapper,
  parseInes,
} from '../../systems/nes/index.js';
import {
  createPpuFixture,
  makeInesRom,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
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

function hashString(text) {
  return fnv1a(new TextEncoder().encode(text));
}

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

/* ------------------------------------------------------------------ */
/* NES PPU: sprite overflow sets before sprite-0 hit on a scanline     */
/* ------------------------------------------------------------------ */

function makeOrderScene({ sprites, mask = 0x1e } = {}) {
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

test('Round 55 NES PPU: sprite overflow sets on the previous scanline before the sprite-0 hit', () => {
  const sprites = [];
  for (let i = 0; i < 9; i++) {
    // Sprite 0 at x=0 hits at line 10 dot 1; eight more sprites on line 10
    // make nine in range and set the overflow flag mid-line at line 9 dot 129.
    sprites.push([i, 3, 0, i === 0 ? 0 : 16 + i * 16]);
  }
  const ppu = makeOrderScene({ sprites });
  assert.equal(ppu.status & 0x60, 0, 'no overflow and no hit before evaluation');

  ppu.stepDots(69); // process line 9 dots 60..128, leave dot 129 pending
  assert.equal(ppu.status & 0x20, 0, 'overflow not set before the 9th sprite check');
  ppu.stepDots(1); // line 9 dot 129: 9th sprite is in range
  assert.equal(ppu.status & 0x20, 0x20, 'overflow sets mid-line at line 9 dot 129');
  assert.equal(ppu.status & 0x40, 0, 'no sprite-0 hit yet (line 10 is not rendered)');

  ppu.stepDots(211); // finish line 9 dots 130..340, pointer at line 10 dot 0
  assert.equal(ppu.scanline, 10);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.sprite0HitLine, null);
  ppu.stepDots(1); // line 10 dot 0 is idle
  assert.equal(ppu.status & 0x60, 0x20, 'overflow still set, hit still clear');
  ppu.stepDots(1); // line 10 dot 1 renders pixel x=0
  assert.equal(ppu.status & 0x20, 0x20, 'overflow remains latched');
  assert.equal(ppu.status & 0x40, 0x40, 'sprite-0 hit sets at line 10 dot 1');
  assert.equal(ppu.status & 0x60, 0x60);
  assert.equal(ppu.sprite0HitLine, 10);
  assert.equal(ppu.sprite0HitDot, 0);

  // Eight sprites stay below the limit and still produce the same hit.
  const eight = makeOrderScene({ sprites: sprites.slice(0, 8) });
  eight.stepDots(341 - 60 + 2); // through line 10 dot 1
  assert.equal(eight.status & 0x20, 0, 'eight sprites do not set overflow');
  assert.equal(eight.status & 0x40, 0x40, 'sprite-0 hit still sets');
  assert.equal(eight.sprite0HitLine, 10);
  assert.equal(eight.sprite0HitDot, 0);
});

test('Round 55 NES PPU: renderScanline reports overflow and sprite-0 hit together', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0x00));
  writeChrTile(chr, 3, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.oam.fill(0xff);
  for (let i = 0; i < 9; i++) {
    ppu.oam.set([9, 3, 0, i === 0 ? 0 : 16 + i * 16], i * 4);
  }
  ppu.writeReg(1, 0x1e);
  ppu.renderScanline(10);
  assert.equal(ppu.status & 0x60, 0x60, 'overflow and hit both set on the scanline');
  assert.equal(ppu.spriteOverflowOnScanline(10), true);
  assert.equal(ppu.sprite0HitLine, 10);
  assert.equal(ppu.sprite0HitDot, 0);
});

/* ------------------------------------------------------------------ */
/* NES APU: DMC sample addresses, loop and IRQ timing                  */
/* ------------------------------------------------------------------ */

function makeDmc({ loop = false, irq = true, address = 0xa0, length = 0x02 } = {}) {
  const apu = new Apu();
  apu.writeReg(0x4017, 0x40); // frame IRQ inhibited
  const reads = [];
  apu.readMemory = (addr) => {
    reads.push([addr, apu.clock.cycles]);
    return 0xff;
  };
  apu.writeReg(0x4011, 0x00);
  apu.writeReg(0x4012, address);
  apu.writeReg(0x4013, length);
  apu.writeReg(0x4010, (irq ? 0x80 : 0) | (loop ? 0x40 : 0) | 0x0f);
  apu.writeReg(0x4015, 0x10);
  return { apu, reads };
}

test('Round 55 NES APU: DMC multi-byte loop wraps the sample address without IRQ', () => {
  // $4012=$A0 -> $C000 + ($A0 << 6) = $E800, $4013=$02 -> 33 bytes.
  const { apu, reads } = makeDmc({ loop: true, irq: true });
  apu.step(13449);
  assert.equal(reads.length, 32, 'last byte is not fetched before cycle 13450');
  assert.equal(apu.dmc.irqFlag, false, 'loop mode never raises the sample-end IRQ');
  apu.step(1); // cycle 13450: last byte of the first pass
  assert.equal(reads.length, 33);
  assert.equal(reads[0][0], 0xe800);
  assert.equal(reads[0][1], 6);
  assert.equal(reads[32][0], 0xe820);
  assert.equal(reads[32][1], 13450);
  apu.step(432); // next 8-bit boundary schedules the loop reload
  assert.equal(reads.length, 34);
  assert.equal(reads[33][0], 0xe800, 'loop restarts at the sample start address');
  assert.equal(reads[33][1], 13882);
  assert.equal(apu.dmc.irqFlag, false, 'IRQ still clear after the wrap');
  assert.equal(apu.dmc.bytesRemaining, 32, 'loop reloads the byte count');
  assert.equal(apu.dmc.currentAddress, 0xe801);

  // Every fetch in the first loop is sequential from $E800 to $E820.
  for (let i = 0; i < 33; i++) assert.equal(reads[i][0], 0xe800 + i, `read ${i}`);
});

test('Round 55 NES APU: DMC non-looping sample IRQ timing is exact on the last fetch', () => {
  const { apu, reads } = makeDmc({ loop: false, irq: true });
  apu.step(13449);
  assert.equal(reads.length, 32, 'last byte is not fetched before cycle 13450');
  assert.equal(apu.dmc.irqFlag, false);
  assert.equal(apu.peekStatus() & 0x10, 0x10, 'DMC still active');
  apu.step(1);
  assert.equal(reads.length, 33);
  assert.equal(reads[32][0], 0xe820);
  assert.equal(reads[32][1], 13450);
  assert.equal(apu.dmc.irqFlag, true, 'IRQ flag sets on the last fetch');
  assert.equal(apu.irqLine, true);
  assert.equal(apu.dmc.bytesRemaining, 0);
  assert.equal(apu.peekStatus() & 0x90, 0x80, 'active bit clear, IRQ bit set');
  assert.equal(apu.dmc.currentAddress, 0xe821);
});

test('Round 55 NES APU: known DMC ROMs fetch the expected sample addresses and IRQ timing', () => {
  // polycore-dmc.nes: two 17-byte phases from $E000..$E010, rate $F.
  const dmc = loadRom('polycore-dmc.nes', { headless: true });
  const reads = [];
  const orig = dmc.sys.apu.readMemory;
  dmc.sys.apu.readMemory = (addr) => {
    if (addr >= 0x8000) reads.push([addr, dmc.sys.cpu.cycles]);
    return orig(addr);
  };
  for (let i = 0; i < 3; i++) dmc.sys.runFrame();
  assert.equal(reads.length, 34, 'two phases of 17 bytes');
  for (let phase = 0; phase < 2; phase++) {
    for (let i = 0; i < 17; i++) {
      assert.equal(reads[phase * 17 + i][0], 0xe000 + i, `phase ${phase} byte ${i}`);
    }
  }
  assert.deepEqual(reads[0], [0xe000, 512], 'phase 1 load fetch');
  assert.deepEqual(reads[16], [0xe010, 7026], 'phase 1 last fetch sets the IRQ');
  assert.deepEqual(reads[17], [0xe000, 43112], 'phase 2 load fetch');
  assert.deepEqual(reads[33], [0xe010, 49630], 'phase 2 last fetch');
  assert.equal(dmc.sys.ram[0x05], 1, 'ROM confirmed the DMC IRQ marker');
  assert.equal(dmc.sys.ram[0x06], 1, 'ROM confirmed the DMC + frame IRQ overlap');
  assert.equal(dmc.sys.ram[0x07], 0xd0, 'ROM reached its final marker');

  // polycore-apu-timing.nes: 33 bytes from $D000..$D020 at rate $F.
  const timing = loadRom('polycore-apu-timing.nes', { headless: true });
  const timingReads = [];
  const timingOrig = timing.sys.apu.readMemory;
  timing.sys.apu.readMemory = (addr) => {
    if (addr >= 0x8000) timingReads.push([addr, timing.sys.cpu.cycles]);
    return timingOrig(addr);
  };
  for (let i = 0; i < 3; i++) timing.sys.runFrame();
  assert.equal(timingReads.length, 33);
  for (let i = 0; i < 33; i++) assert.equal(timingReads[i][0], 0xd000 + i, `apu-timing byte ${i}`);
  assert.deepEqual(timingReads[0], [0xd000, 11410], 'apu-timing load fetch');
  assert.deepEqual(timingReads[32], [0xd020, 24829], 'apu-timing last fetch');
  assert.equal(timing.sys.ram[0x01], 1, 'ROM counted exactly one DMC IRQ');
});

/* ------------------------------------------------------------------ */
/* NES MMC3: A12 filter and IRQ counter latch golden test              */
/* ------------------------------------------------------------------ */

test('Round 55 NES MMC3: A12 filter and IRQ counter latch trace matches golden hash', () => {
  const cartridge = new NesCartridge(parseInes(makeInesRom({
    mapper: 4,
    nes2: true,
    submapper: 0,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(8192),
    mirroring: 'vertical',
  })));
  const mapper = createMapper(cartridge);
  assert.ok(mapper instanceof Mapper4);
  const trace = [];
  const snap = () => trace.push(JSON.stringify({
    counter: mapper.irqCounter,
    latch: mapper.irqLatch,
    reload: +mapper.irqReload,
    pending: +mapper.irqPending,
    enabled: +mapper.irqEnabled,
    locked: +mapper.reloadLocked,
    lowCycles: mapper.a12LowCycles,
    lastA12: mapper.lastA12,
  }));
  const low = (cycles) => {
    mapper.ppuRead(0x0000);
    mapper.advanceCpuCycles(cycles);
  };
  const high = () => mapper.ppuRead(0x1000);

  mapper.cpuWrite(0xc000, 5);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  snap();
  // One CPU cycle of A12 low is filtered out; three cycles clock the reload.
  low(1);
  high();
  snap();
  low(3);
  high();
  snap();
  low(3);
  high();
  snap();
  low(3);
  high();
  snap();
  low(3);
  high();
  snap();
  // Latch change while the counter is running.
  mapper.cpuWrite(0xc000, 2);
  snap();
  mapper.cpuWrite(0xe000, 0);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  snap();
  // Reload consumed: a second $C001 is ignored until the next clock.
  mapper.cpuWrite(0xc001, 0);
  snap();
  low(3);
  high();
  snap();
  mapper.cpuWrite(0xc001, 0);
  snap();
  low(3);
  high();
  snap();
  low(3);
  high();
  snap();
  low(3);
  high();
  snap();
  assert.equal(hashString(trace.join('\n')), '6136827c', 'MMC3 A12 filter/latch golden trace');
  assert.equal(mapper.irqLatch, 2);
  assert.equal(mapper.irqCounter, 127);
});

test('Round 55 NES MMC3: demo ROM golden framebuffer/IRQ count at frame 30', () => {
  const { sys } = loadRom('polycore-mmc3.nes', { headless: true });
  for (let i = 0; i < 30; i++) sys.runFrame();
  assert.equal(sys.ram[0x02], 27, 'one MMC3 IRQ per frame after reset (27 frames)');
  assert.equal(fnv1a(Uint8Array.from(sys.ppu.framebuffer.integer ?? sys.ppu.framebuffer)), '3dde1dc5', 'MMC3 demo frame 30 golden framebuffer');
  assert.equal(fnv1a(sys.ram), '0df14d54', 'MMC3 demo frame 30 golden RAM');
});
