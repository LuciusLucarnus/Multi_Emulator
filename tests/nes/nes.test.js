import test from 'node:test';
import assert from 'node:assert/strict';
import { RomLoader } from '../../core/Cartridge.js';
import {
  CONTROLLER_BUTTONS,
  NES_PALETTE_RGB,
  Nes,
  NesCartridge,
  Ppu,
  createNesSystem,
  parseInes,
  registerNesRomFormat,
  timingForRegion,
} from '../../systems/nes/index.js';
import { assembleNesRom, bytesEqual, makeInesRom, paletteRgb, pixelAt } from '../helpers/fixtures.js';

function makeSystem(source, options = {}) {
  const { rom, symbols } = assembleNesRom(source, options);
  const cartridge = new NesCartridge(parseInes(rom));
  const sys = new Nes(cartridge);
  return { sys, cartridge, symbols, rom };
}

const LOOP_SOURCE = 'reset:\n  SEI\n  LDX #$FF\n  TXS\nloop:\n  JMP loop\n';

test('RomLoader integration: iNES ROM -> cartridge -> Nes system', () => {
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  const { rom } = assembleNesRom(LOOP_SOURCE);
  const cartridge = loader.load(rom, { title: 'Loop Test' });
  assert.ok(cartridge instanceof NesCartridge);
  assert.equal(cartridge.title, 'Loop Test');
  const sys = createNesSystem(cartridge, { sampleRate: 44100 });
  assert.ok(sys instanceof Nes);
  assert.equal(sys.system, 'nes');
  assert.equal(sys.width, 256);
  assert.equal(sys.height, 240);
  assert.ok(Math.abs(sys.fps - 60.0988) < 0.001);
  assert.equal(sys.mapper.name, 'NROM');
  assert.equal(sys.framebuffer.length, 256 * 240 * 4);
  assert.throws(() => new Nes(null), TypeError);
  assert.throws(() => new Nes({ system: 'gb' }), TypeError);
});

test('CPU memory map mirrors RAM and PPU registers', () => {
  const { sys } = makeSystem(LOOP_SOURCE);
  sys.bus.write8(0x0005, 0x42);
  assert.equal(sys.bus.read8(0x0005), 0x42);
  assert.equal(sys.bus.read8(0x0805), 0x42);
  assert.equal(sys.bus.read8(0x1005), 0x42);
  assert.equal(sys.bus.read8(0x1805), 0x42);
  sys.bus.write8(0x1805, 0x24);
  assert.equal(sys.ram[5], 0x24);

  // $2008 and $3FF8 mirror $2000 (PPUCTRL).
  sys.bus.write8(0x2008, 0x1e);
  assert.equal(sys.ppu.ctrl, 0x1e);
  sys.bus.write8(0x3ff8, 0x00);
  assert.equal(sys.ppu.ctrl, 0x00);

  // PPUDATA through mirrored PPU registers.
  sys.bus.write8(0x2006, 0x20);
  sys.bus.write8(0x2006, 0x00);
  sys.bus.write8(0x2007, 0x5a);
  sys.bus.write8(0x200e, 0x20); // $2006 mirror
  sys.bus.write8(0x200e, 0x00);
  sys.bus.read8(0x200f); // $2007 mirror (fills buffer)
  assert.equal(sys.bus.read8(0x200f), 0x5a);
  assert.equal(sys.bus.read8(0x4018), 0x5a, 'test mode / open bus returns the last bus byte ($2007 read)');
});

test('CPU executes a program from PRG ROM and soft reset clears RAM', () => {
  const { sys, symbols } = makeSystem(
    'reset:\n' +
      '  LDX #$FF\n' +
      '  TXS\n' +
      '  LDA #$42\n' +
      '  STA $10\n' +
      'loop:\n' +
      '  INC $11\n' +
      '  JMP loop\n',
  );
  assert.equal(sys.cpu.pc, symbols.get('RESET'));
  for (let i = 0; i < 6; i++) sys.step();
  assert.equal(sys.ram[0x10], 0x42);
  assert.ok(sys.ram[0x11] >= 1);
  assert.equal(sys.cpu.sp, 0xff);
  assert.equal(sys.cpu.pc, symbols.get('LOOP'), 'JMP loop executed');

  sys.ram[0x0200] = 0x77;
  sys.reset();
  assert.equal(sys.ram[0x10], 0);
  assert.equal(sys.ram[0x11], 0);
  assert.equal(sys.ram[0x0200], 0);
  assert.equal(sys.cpu.pc, symbols.get('RESET'));
  assert.equal(sys.cpu.sp, 0xfd);
  assert.equal(sys.cpu.cycles, 0, 'reset zeroes ticks instead of adding 7');
  assert.equal(sys.cpu.instructions, 0);
});

test('OAM DMA copies a RAM page, honours OAMADDR and charges 513/514 cycles', () => {
  const { sys } = makeSystem('reset:\n  NOP\n  NOP\n');
  for (let i = 0; i < 256; i++) sys.ram[0x0200 + i] = (i * 5) & 0xff;
  sys.ppu.oamAddr = 0;
  sys.cpu.cycles = 1; // odd CPU cycle
  sys.bus.write8(0x4014, 0x02);
  assert.deepEqual(Array.from(sys.ppu.oam), Array.from(sys.ram.subarray(0x200, 0x300)));
  assert.equal(sys.dmaCycles, 514, 'odd CPU cycle -> 514 DMA cycles');
  const cycles = sys.step();
  assert.ok(cycles >= 514, 'DMA cycles are added to the instruction');
  assert.equal(sys.dmaCycles, 0);

  // OAMADDR offsets the destination and wraps around the 256-byte OAM.
  for (let i = 0; i < 256; i++) sys.ram[0x0300 + i] = 0xff - i;
  sys.ppu.oamAddr = 0x10;
  sys.bus.write8(0x4014, 0x03);
  assert.equal(sys.ppu.oam[0x10], 0xff);
  assert.equal(sys.ppu.oam[0x00], sys.ram[0x03f0]);
  assert.equal(sys.ppu.oam[0x0f], sys.ram[0x03ff]);

  // Even CPU cycle count -> 513 DMA cycles.
  const even = makeSystem('reset:\n  LDA #$00\n  NOP\n');
  even.sys.step(); // LDA immediate = 2 cycles -> cpu.cycles = 2 (even)
  even.sys.bus.write8(0x4014, 0x00);
  assert.equal(even.sys.dmaCycles, 513);
});

test('controller ports: strobe, shift order and open-bus high bits', () => {
  const { sys } = makeSystem(LOOP_SOURCE);
  sys.setController(
    0,
    CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.START | CONTROLLER_BUTTONS.RIGHT,
  );
  sys.setController(1, CONTROLLER_BUTTONS.B | CONTROLLER_BUTTONS.LEFT);

  sys.bus.write8(0x4016, 1);
  sys.bus.write8(0x4016, 0);
  const port1 = [];
  for (let i = 0; i < 8; i++) port1.push(sys.bus.read8(0x4016) & 1);
  assert.deepEqual(port1, [1, 0, 0, 1, 0, 0, 0, 1], 'A, B, Select, Start, Up, Down, Left, Right');
  assert.equal(sys.bus.read8(0x4016) & 0x40, 0x40, 'open-bus bit 6 is set');
  assert.equal(sys.bus.read8(0x4016) & 1, 1, 'reads return 1 after all 8 buttons');

  const port2 = [];
  for (let i = 0; i < 8; i++) port2.push(sys.bus.read8(0x4017) & 1);
  assert.deepEqual(port2, [0, 1, 0, 0, 0, 0, 1, 0]);

  // Strobe high continuously returns the A button bit.
  sys.bus.write8(0x4016, 1);
  assert.equal(sys.bus.read8(0x4016) & 1, 1);
  sys.setController(0, CONTROLLER_BUTTONS.B);
  sys.bus.write8(0x4016, 1);
  assert.equal(sys.bus.read8(0x4016) & 1, 0);
  sys.bus.write8(0x4016, 0);
  assert.equal(sys.bus.read8(0x4016) & 1, 0, 'B is the next shifted bit');

  assert.throws(() => sys.setController(2, 0), RangeError);
});

test('CPU-driven PPU setup renders a CHR-RAM tile (full bus integration)', () => {
  const { sys } = makeSystem(
    'reset:\n' +
      '  SEI\n' +
      '  LDX #$FF\n' +
      '  TXS\n' +
      '  LDA #$00\n' +
      '  STA $2000\n' +
      '  STA $2001\n' +
      '  LDA #$00\n' + // write 16 bytes of $FF to CHR RAM $0010 (tile 1)
      '  STA $2006\n' +
      '  LDA #$10\n' +
      '  STA $2006\n' +
      '  LDA #$FF\n' +
      '  LDX #$10\n' +
      'writetile:\n' +
      '  STA $2007\n' +
      '  DEX\n' +
      '  BNE writetile\n' +
      '  LDA #$3F\n' + // palette $3F00-$3F03
      '  STA $2006\n' +
      '  LDA #$00\n' +
      '  STA $2006\n' +
      '  LDA #$0F\n' +
      '  STA $2007\n' +
      '  LDA #$30\n' +
      '  STA $2007\n' +
      '  LDA #$16\n' +
      '  STA $2007\n' +
      '  LDA #$12\n' +
      '  STA $2007\n' +
      '  LDA #$20\n' + // nametable 0: 960 tiles of tile 1
      '  STA $2006\n' +
      '  LDA #$00\n' +
      '  STA $2006\n' +
      '  LDA #$01\n' +
      '  LDY #$00\n' +
      '  LDX #$03\n' +
      'fillpages:\n' +
      '  STA $2007\n' +
      '  INY\n' +
      '  BNE fillpages\n' +
      '  DEX\n' +
      '  BNE fillpages\n' +
      '  LDY #$C0\n' +
      'fillrest:\n' +
      '  STA $2007\n' +
      '  DEY\n' +
      '  BNE fillrest\n' +
      '  LDA #$00\n' +
      '  STA $2005\n' +
      '  STA $2005\n' +
      '  STA $2000\n' +
      '  LDA #$0A\n' +
      '  STA $2001\n' +
      'loop:\n' +
      '  JMP loop\n',
    { chr: new Uint8Array(0) }, // CHR RAM cartridge
  );
  assert.equal(sys.cartridge.hasChrRam, true);
  sys.runFrame();
  sys.runFrame();
  assert.equal(sys.ppu.mask, 0x0a);
  assert.equal(sys.ppu.ctrl, 0x00);
  assert.equal(sys.ppu.palette[0], 0x0f);
  assert.equal(sys.ppu.palette[3], 0x12);
  assert.equal(sys.ppu.vram[0], 1);
  const blue = paletteRgb(NES_PALETTE_RGB, 0x12);
  assert.deepEqual(pixelAt(sys.ppu.framebuffer, 0, 1), blue);
  assert.deepEqual(pixelAt(sys.ppu.framebuffer, 128, 120), blue);
  assert.deepEqual(pixelAt(sys.ppu.framebuffer, 255, 239), blue);
});

test('PAL consoles use 312 scanlines and ~50 fps timing', () => {
  assert.equal(timingForRegion('ntsc').scanlinesPerFrame, 262);
  assert.equal(timingForRegion('pal').scanlinesPerFrame, 312);
  assert.equal(timingForRegion('dendy').scanlinesPerFrame, 312);
  assert.equal(timingForRegion('unknown').name, 'ntsc');

  const { rom } = assembleNesRom(LOOP_SOURCE, { region: 'pal' });
  const sys = new Nes(new NesCartridge(parseInes(rom)));
  assert.equal(sys.region, 'pal');
  assert.equal(sys.timing.name, 'pal');
  assert.equal(sys.ppu.timing.scanlinesPerFrame, 312);
  assert.ok(Math.abs(sys.fps - 50.007) < 0.02);
  const before = sys.cpu.cycles;
  sys.runFrame();
  const elapsed = sys.cpu.cycles - before;
  // 341 * 312 / 3.2 = 33247.5 CPU cycles per PAL frame.
  assert.ok(elapsed > 33230 && elapsed < 33270, `PAL frame took ${elapsed} CPU cycles`);
  const before2 = sys.cpu.cycles;
  sys.runFrame();
  const elapsed2 = sys.cpu.cycles - before2;
  assert.ok(elapsed2 > 33230 && elapsed2 < 33270, `second PAL frame took ${elapsed2} CPU cycles`);
});

test('unsupported mappers fail with a clear error', () => {
  const rom = makeInesRom({ mapper: 8 });
  const cartridge = new NesCartridge(parseInes(rom));
  assert.throws(() => new Nes(cartridge), /mapper 8 is not supported.*0/);
});

test('cartridge PRG RAM persists across soft reset and is saved in snapshots', () => {
  const { sys } = makeSystem(LOOP_SOURCE, { battery: true });
  sys.bus.write8(0x6000, 0x5a);
  assert.equal(sys.bus.read8(0x6000), 0x5a);
  const snapshot = sys.serializeState();
  assert.equal(snapshot.system, 'nes');
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.block.tag, 'NES2');
  assert.equal(snapshot.ram.length, 2048);
  sys.reset();
  assert.equal(sys.bus.read8(0x6000), 0x5a, 'PRG RAM survives a soft reset');
  sys.bus.write8(0x6000, 0x00);
  sys.deserializeState(snapshot);
  assert.equal(sys.bus.read8(0x6000), 0x5a);
  assert.throws(() => sys.deserializeState(null), /Not an NES save state/);
  assert.throws(() => sys.deserializeState({ system: 'gb' }), /Not an NES save state/);
});

test('Nes save states carry the framebuffer and PPU position', () => {
  const { sys } = makeSystem(LOOP_SOURCE);
  sys.ppu.paletteWrite(0x3f00, 0x30); // white backdrop
  for (let i = 0; i < 2; i++) sys.runFrame();
  const frame = Uint8Array.from(sys.framebuffer);
  const pos = { scanline: sys.ppu.scanline, dot: sys.ppu.dot, frame: sys.ppu.frame, v: sys.ppu.v };
  const snapshot = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(typeof snapshot.ppu.framebuffer, 'object');
  assert.equal(snapshot.ppu.framebuffer.format, 'nes-palette-rle-v1');
  assert.ok(JSON.stringify(snapshot.ppu.framebuffer).length < 20000, 'compact framebuffer instead of 327,680 base64 chars');

  // Advance with a different backdrop so the picture changes.
  sys.ppu.paletteWrite(0x3f00, 0x16);
  sys.runFrame();
  assert.equal(bytesEqual(sys.framebuffer, frame), false);

  sys.deserializeState(snapshot);
  assert.equal(bytesEqual(sys.framebuffer, frame), true, 'framebuffer restored immediately');
  assert.equal(sys.ppu.scanline, pos.scanline);
  assert.equal(sys.ppu.dot, pos.dot);
  assert.equal(sys.ppu.frame, pos.frame);
  assert.equal(sys.ppu.v, pos.v);
});

test('PPU class is usable standalone with a custom mapping', () => {
  const chr = new Uint8Array(0x2000);
  const ppu = new Ppu({ mapper: { ppuRead: (a) => chr[a & 0x1fff], ppuWrite: (a, v) => { chr[a & 0x1fff] = v; } } });
  assert.equal(ppu.readReg(2) & 0x80, 0);
  assert.equal(ppu.frame, 0);
  ppu.stepDots(89342);
  assert.equal(ppu.frame, 1);
});
