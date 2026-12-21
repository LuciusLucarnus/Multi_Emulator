/**
 * Shared helpers for PolyCore tests: CPU fixtures, assembler-backed test
 * programs, synthetic iNES images and a PPU harness.
 */
import { MemoryBus } from '../../core/MemoryBus.js';
import { Cpu6502 } from '../../systems/nes/Cpu6502.js';
import { Ppu } from '../../systems/nes/Ppu.js';
import { assemble6502 } from '../../scripts/asm6502.js';

/** Create a 6502 wired to a flat 64 KiB RAM. */
export function createCpuFixture(options = {}) {
  const ram = new Uint8Array(0x10000);
  const bus = new MemoryBus(0x10000);
  bus.map(0, 0xffff, {
    read: (offset) => ram[offset],
    write: (offset, _address, value) => {
      ram[offset] = value;
    },
  });
  const cpu = new Cpu6502(bus, { decimalMode: options.decimalMode ?? false });
  return { cpu, ram, bus };
}

/**
 * Assemble 6502 source, load it at `origin`, install reset/NMI/IRQ vectors
 * (all default to `reset` unless overridden) and reset the CPU.
 */
export function assembleAndLoad(source, options = {}) {
  const { origin = 0x8000, decimalMode = false, nmi = 'reset', irq = 'reset' } = options;
  const full = `${source}\n.org $FFFA\n.word ${nmi}, reset, ${irq}\n`;
  const { image, symbols } = assemble6502(full, { origin });
  const fixture = createCpuFixture({ decimalMode });
  fixture.ram.set(image, origin);
  fixture.cpu.reset();
  return { ...fixture, symbols };
}

/** Step the CPU n times, returning the cycles of each instruction. */
export function stepN(cpu, count) {
  const cycles = [];
  for (let i = 0; i < count; i++) cycles.push(cpu.step());
  return cycles;
}

/** Build an iNES 1.0 / NES 2.0 ROM image for tests. */
export function makeInesRom(options = {}) {
  const {
    prg = new Uint8Array(16384),
    chr = new Uint8Array(8192),
    mapper = 0,
    submapper = 0,
    mirroring = 'horizontal',
    battery = false,
    fourScreen = false,
    nes2 = false,
    region = 'ntsc',
    tvCode = null,
    prgRamShift = 0,
    chrRamShift = 0,
  } = options;
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  const prgBanks = prg.length / 16384;
  const chrBanks = chr.length / 8192;
  header[4] = prgBanks & 0xff;
  header[5] = chrBanks & 0xff;
  header[6] =
    (mirroring === 'vertical' ? 0x01 : 0) |
    (battery ? 0x02 : 0) |
    (fourScreen ? 0x08 : 0) |
    ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | (nes2 ? 0x08 : 0);
  if (nes2) {
    header[8] = ((mapper >> 8) & 0x0f) | ((submapper & 0x0f) << 4);
    header[9] = ((prgBanks >> 8) & 0x0f) | (((chrBanks >> 8) & 0x0f) << 4);
    header[10] = (prgRamShift & 0x0f) | 0; // volatile PRG RAM shift (low nibble)
    header[11] = (chrRamShift & 0x0f) | 0;
    const tv = tvCode ?? (region === 'pal' ? 1 : region === 'dendy' ? 3 : region === 'multi' ? 2 : 0);
    header[12] = tv;
  } else if (region === 'pal') {
    header[9] = 0x01;
  }
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

/**
 * Assemble 6502 source into a complete iNES ROM with reset/NMI/IRQ vectors
 * at $FFFA-$FFFF. `prgSize` must be 16384 or 32768 (NROM).
 */
export function assembleNesRom(source, options = {}) {
  const prgSize = options.prgSize ?? 32768;
  const origin = options.origin ?? (prgSize === 16384 ? 0xc000 : 0x8000);
  const {
    chr = new Uint8Array(8192),
    mirroring = 'vertical',
    nmi = 'reset',
    irq = 'reset',
    mapper = 0,
    battery = false,
    region = 'ntsc',
  } = options;
  const full = `.org $${origin.toString(16)}\n${source}\n.org $FFFA\n.word ${nmi}, reset, ${irq}\n`;
  const { image, symbols } = assemble6502(full, { origin, fill: 0xff });
  if (image.length !== prgSize) {
    throw new Error(`PRG image is ${image.length} bytes, expected ${prgSize}`);
  }
  const rom = makeInesRom({ prg: image, chr, mapper, mirroring, battery, region });
  return { rom, symbols, prg: image };
}

/** Build a ROM from explicit header bytes and payload parts. */
export function romFromHeader(header, ...parts) {
  const bytes = new Uint8Array(16);
  bytes.set(header, 0);
  let offset = 16;
  const total = parts.reduce((sum, part) => sum + part.length, 16);
  const rom = new Uint8Array(total);
  rom.set(bytes, 0);
  for (const part of parts) {
    rom.set(part, offset);
    offset += part.length;
  }
  return rom;
}

/** Create a PPU with a simple 8 KiB CHR RAM mapper attached. */
export function createPpuFixture(options = {}) {
  const chr = new Uint8Array(0x2000);
  const mapper = {
    ppuRead: (address) => chr[address & 0x1fff],
    ppuWrite: (address, value) => {
      chr[address & 0x1fff] = value & 0xff;
    },
  };
  const ppu = new Ppu({ mapper, mirroring: options.mirroring ?? 'horizontal' });
  return { ppu, chr, mapper };
}

/** Write a tile (8 rows of low/high bitplanes) into a CHR buffer. */
export function writeChrTile(chr, index, lowRows, highRows) {
  const base = index * 16;
  for (let row = 0; row < 8; row++) {
    chr[base + row] = lowRows[row] ?? 0;
    chr[base + 8 + row] = highRows[row] ?? 0;
  }
}

/** Fill a 32-byte region without calling writeReg 32 times through the CPU. */
export function writeVramViaPpu(ppu, address, bytes) {
  ppu.writeReg(6, (address >> 8) & 0x3f);
  ppu.writeReg(6, address & 0xff);
  for (const byte of bytes) ppu.writeReg(7, byte);
}

/** Compare two large byte buffers without building a giant assertion diff. */
export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const bufB = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return bufA.equals(bufB);
}

/** Read one pixel as [r, g, b, a]. */
export function pixelAt(framebuffer, x, y) {
  const offset = (y * 256 + x) * 4;
  return [framebuffer[offset], framebuffer[offset + 1], framebuffer[offset + 2], framebuffer[offset + 3]];
}

/** RGB triple of a NES palette entry index (0-63). */
export function paletteRgb(rgbTable, index) {
  return [rgbTable[index * 3], rgbTable[index * 3 + 1], rgbTable[index * 3 + 2], 255];
}

/** Run a callback-driven loop until vblank is set (maxDots guard). */
export function stepUntilVblank(ppu, maxDots = 200000) {
  let dots = 0;
  while ((ppu.status & 0x80) === 0) {
    ppu.tick();
    dots++;
    if (dots > maxDots) throw new Error('vblank did not arrive');
  }
  return dots;
}
