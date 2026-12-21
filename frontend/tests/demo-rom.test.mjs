import test from 'node:test';
import assert from 'node:assert/strict';

import { Assembler, buildDemoRom, DEMO_ORIGIN, DEMO_ROM_NAME, DEMO_ROM_SIZE } from '../src/demo-rom.js';
import { MockCore, MOCK_MMIO } from '../src/mock-core.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';
import { base64ToBytes } from '../src/bytes.js';

const NES = findSystem('nes');

function bootDemo(opts = {}) {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false, cyclesPerFrame: 2000, ...opts });
  return core;
}

// ------------------------------------------------------------------ assembler

test('Assembler resolves relative and absolute labels', () => {
  const a = new Assembler(0);
  a.label('loop');
  a.inc('A');
  a.jr('loop', 'nz');
  const image = a.finish();
  assert.deepEqual([...image], [0x60, 0x0a, 0xfd]); // offset = 0 - (2 + 1) = -3

  const b = new Assembler(0);
  b.jp('target');
  b.nop();
  b.label('target');
  b.halt();
  assert.deepEqual([...b.finish()], [0x06, 0x04, 0x00, 0x00, 0x01]);

  const c = new Assembler(0);
  c.call('sub');
  c.label('sub');
  c.ret();
  assert.deepEqual([...c.finish()], [0x05, 0x03, 0x00, 0x02]);
});

test('Assembler encodes instruction helpers correctly', () => {
  const a = new Assembler(0);
  a.ldReg('A', 0x12);      // 10 12
  a.ldReg('B', '(HL)');    // 19
  a.ldReg('A', '(BC)');    // 2c
  a.ldRegReg('D', 'A');    // B0 + 3*7 + 0 = C5
  a.ldMemHL('B');          // 21
  a.ldMemHL(0x34);         // 17 34
  a.ldAbsA(0xbeef);        // 27 EF BE
  a.ldAAbs(0xf00d);        // 28 0D F0
  a.ldPair('DE', 0x5678);  // 81 78 56
  a.inc('L');              // 65
  a.dec('H');              // 6c
  a.incPair('DE');         // 84
  a.decPair('HL');         // 88
  a.alu('ADD', 'B');       // 31
  a.alu('SUB', 0x01);      // 71 01
  a.alu('CP', '(HL)');     // 5f
  a.xorA();                // 57
  a.addHLBC();             // 89
  a.rndA();                // 8a
  a.ret('z');              // 03
  a.ret('nz');             // 04
  a.label('x');
  a.brk();                 // ff
  assert.deepEqual([...a.finish()], [
    0x10, 0x12, 0x19, 0x2c, 0xc5, 0x21, 0x17, 0x34, 0x27, 0xef, 0xbe, 0x28, 0x0d, 0xf0,
    0x81, 0x78, 0x56, 0x66, 0x6d, 0x84, 0x88, 0x31, 0x71, 0x01, 0x5f, 0x50, 0x89, 0x8a,
    0x03, 0x04, 0xff,
  ]);

  // Forward references with conditions
  const b = new Assembler(0);
  b.jp('x', 'z');   // 08 06 00
  b.jr('x', 'nz');  // 0a 01
  b.nop();          // 00
  b.label('x');     // address 6
  b.brk();          // ff
  assert.deepEqual([...b.finish()], [0x08, 0x06, 0x00, 0x0a, 0x01, 0x00, 0xff]);

  // (DE) variants
  const c = new Assembler(0);
  c.ldReg('A', '(DE)'); // 2d
  c.emit(0x2b);
  assert.deepEqual([...c.finish()], [0x2d, 0x2b]);
  assert.throws(() => c.ldReg('C', '(BC)'), /Only A/);
});

test('Assembler reports duplicate labels, unknown labels, out-of-range JR and oversize images', () => {
  const dup = new Assembler(0);
  dup.label('x');
  assert.throws(() => dup.label('x'), /Duplicate label/);

  const unknown = new Assembler(0);
  unknown.jp('missing');
  assert.throws(() => unknown.finish(), /Unknown label "missing"/);

  const far = new Assembler(0);
  far.label('start');
  for (let i = 0; i < 130; i++) far.nop();
  far.jr('start');
  assert.throws(() => far.finish(), /out of range/);

  const big = new Assembler(0);
  big.nop();
  big.nop();
  assert.throws(() => big.finish(1), /beyond image size/);

  const a = new Assembler(0);
  assert.throws(() => a.ldReg('Q', 1), /Invalid register/);
  assert.throws(() => a.ldReg('A', 0x100), /Invalid 8-bit immediate/);
  assert.throws(() => a.alu('MUL', 1), /Invalid ALU op/);
  assert.throws(() => a.jp(0x10000), /Invalid 16-bit operand/);
  assert.throws(() => a.jr(5), /label/);
});

// ------------------------------------------------------------------ demo ROM image

test('buildDemoRom is deterministic, 512 bytes, entry is CALL center', () => {
  const a = buildDemoRom();
  const b = buildDemoRom();
  assert.ok(a instanceof Uint8Array);
  assert.equal(a.length, DEMO_ROM_SIZE);
  assert.equal(DEMO_ROM_SIZE, 0x200);
  assert.equal(DEMO_ORIGIN, 0x0100);
  assert.equal(DEMO_ROM_NAME, 'polycore-demo.rom');
  assert.deepEqual([...a], [...b]);
  assert.equal(a[0x100], 0x05); // CALL
  const target = a[0x101] | (a[0x102] << 8);
  assert.ok(target > 0x100 && target < 0x200);
  // Unused tail is zeroed.
  assert.equal(a[0x1ff], 0x00);
  // No copyright data: only opcodes and zeros.
  assert.ok(a.some((x) => x !== 0));
});

test('demo program fits and every byte after the code is zero padding', () => {
  const rom = buildDemoRom();
  let lastNonZero = 0;
  for (let i = 0; i < rom.length; i++) if (rom[i] !== 0) lastNonZero = i;
  assert.ok(lastNonZero < 0x1f0);
  for (let i = lastNonZero + 1; i < rom.length; i++) assert.equal(rom[i], 0);
});

// ------------------------------------------------------------------ demo program behaviour

test('demo initialises the ship at the center and reacts to the d-pad one unit per frame', () => {
  const core = bootDemo();
  core.runFrame(0);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [128, 128]);

  core.runFrame(INPUT_BITS.RIGHT);
  core.runFrame(INPUT_BITS.RIGHT);
  core.runFrame(INPUT_BITS.RIGHT);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [131, 128]);

  core.runFrame(INPUT_BITS.LEFT | INPUT_BITS.UP);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [130, 127]);

  core.runFrame(INPUT_BITS.DOWN);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [130, 128]);

  // No input keeps the ship still.
  core.runFrame(0);
  core.runFrame(0);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [130, 128]);
});

test('demo clamps the ship to the screen margins', () => {
  const right = bootDemo();
  right.runFrame(0);
  for (let i = 0; i < 120; i++) right.runFrame(INPUT_BITS.RIGHT);
  assert.equal(right.readMemory(MOCK_MMIO.PLAYER_X, 1)[0], 240);

  const left = bootDemo();
  left.runFrame(0);
  for (let i = 0; i < 120; i++) left.runFrame(INPUT_BITS.LEFT);
  assert.equal(left.readMemory(MOCK_MMIO.PLAYER_X, 1)[0], 16);

  const up = bootDemo();
  up.runFrame(0);
  for (let i = 0; i < 110; i++) up.runFrame(INPUT_BITS.UP);
  assert.equal(up.readMemory(MOCK_MMIO.PLAYER_Y, 1)[0], 24);

  const down = bootDemo();
  down.runFrame(0);
  for (let i = 0; i < 115; i++) down.runFrame(INPUT_BITS.DOWN);
  assert.equal(down.readMemory(MOCK_MMIO.PLAYER_Y, 1)[0], 232);
});

test('demo A button fires the shockwave once and it counts down', () => {
  const core = bootDemo();
  core.runFrame(0);
  assert.equal(core.readMemory(MOCK_MMIO.FX_TIMER, 1)[0], 0);
  core.runFrame(INPUT_BITS.A);
  assert.equal(core.readMemory(MOCK_MMIO.FX_TIMER, 1)[0], 11); // set to 12, decremented at end of the same frame
  core.runFrame(INPUT_BITS.A);
  assert.equal(core.readMemory(MOCK_MMIO.FX_TIMER, 1)[0], 10); // still held: no immediate refire
  for (let i = 0; i < 9; i++) core.runFrame(0);
  assert.equal(core.readMemory(MOCK_MMIO.FX_TIMER, 1)[0], 1);
  core.runFrame(0);
  assert.equal(core.readMemory(MOCK_MMIO.FX_TIMER, 1)[0], 0);
  // Held A refires after the timer ran out.
  core.runFrame(INPUT_BITS.A);
  assert.equal(core.readMemory(MOCK_MMIO.FX_TIMER, 1)[0], 11);
});

test('demo B toggles the palette on the press edge only', () => {
  const core = bootDemo();
  core.runFrame(0);
  assert.equal(core.readMemory(MOCK_MMIO.PALETTE_PHASE, 1)[0], 0);
  core.runFrame(INPUT_BITS.B);
  assert.equal(core.readMemory(MOCK_MMIO.PALETTE_PHASE, 1)[0], 1);
  core.runFrame(INPUT_BITS.B);
  assert.equal(core.readMemory(MOCK_MMIO.PALETTE_PHASE, 1)[0], 1);
  core.runFrame(0);
  core.runFrame(INPUT_BITS.B);
  assert.equal(core.readMemory(MOCK_MMIO.PALETTE_PHASE, 1)[0], 0);
});

test('demo Start recenters and Select toggles the scanline overlay on the press edge', () => {
  const core = bootDemo();
  core.runFrame(0);
  for (let i = 0; i < 6; i++) core.runFrame(INPUT_BITS.RIGHT | INPUT_BITS.UP);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [134, 122]);
  core.runFrame(INPUT_BITS.START);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [128, 128]);
  core.runFrame(INPUT_BITS.START); // still held: remains centered
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [128, 128]);

  core.runFrame(0);
  assert.equal(core.readMemory(MOCK_MMIO.SCANLINES, 1)[0], 0);
  core.runFrame(INPUT_BITS.SELECT);
  assert.equal(core.readMemory(MOCK_MMIO.SCANLINES, 1)[0], 1);
  core.runFrame(INPUT_BITS.SELECT);
  assert.equal(core.readMemory(MOCK_MMIO.SCANLINES, 1)[0], 1);
  core.runFrame(0);
  core.runFrame(INPUT_BITS.SELECT);
  assert.equal(core.readMemory(MOCK_MMIO.SCANLINES, 1)[0], 0);
});

test('demo scanline overlay changes the framebuffer', () => {
  const core = bootDemo();
  core.runFrame(0);
  const normal = Uint8ClampedArray.from(core.getFramebuffer());
  core.runFrame(INPUT_BITS.SELECT);
  const scanned = core.getFramebuffer();
  let diff = 0;
  for (let i = 0; i < normal.length; i += 4) if (normal[i] !== scanned[i] || normal[i + 1] !== scanned[i + 1] || normal[i + 2] !== scanned[i + 2]) diff += 1;
  assert.ok(diff > 1000);
});

test('demo state survives save/load and continues on the same path', () => {
  const core = bootDemo({ audio: true });
  core.runFrame(0);
  for (let i = 0; i < 10; i++) core.runFrame(INPUT_BITS.RIGHT);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [138, 128]);
  const state = JSON.parse(JSON.stringify(core.saveState()));
  for (let i = 0; i < 8; i++) core.runFrame(INPUT_BITS.LEFT | INPUT_BITS.A);
  core.loadState(state);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.PLAYER_X, 2)], [138, 128]);
  assert.deepEqual(base64ToBytes(state.ram).length, 0x8000);
  assert.equal(state.regs.PC, core.regs.PC);
  assert.equal(state.frames, core.frames);
});
