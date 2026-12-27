/**
 * PolyCore Round 54 - short mapper test ROMs.
 *
 * One 32 KiB PRG + 8 KiB CHR iNES ROM per implemented mapper (72 total) is
 * generated into build/roms/ (not the tests/roms catalog). Each ROM carries a
 * minimal reset loop (`SEI; JMP $8000`) in every 16 KiB bank and valid reset,
 * NMI and IRQ vectors in both banks, so header parsing, cartridge creation and
 * mapper instantiation can be checked for every mapper without a full game.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supportedMappers, mapperSupportInfo } from '../systems/nes/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');

/** Mapper IDs whose support entry is marked implemented (excludes fallback). */
export function implementedMapperIds() {
  return supportedMappers().filter((id) => mapperSupportInfo(id).kind === 'implemented');
}

// Mapper-specific minimum shapes: Action 53 (28), Sunsoft-2 (93) and GTROM
// (111) need CHR RAM (CHR ROM size 0); Quattro (232) needs 64 KiB PRG.
const CHR_RAM_MAPPERS = new Set([28, 93, 111]);

/** Build a short iNES 1.0 ROM for one mapper. */
export function buildRound54MapperRom(id) {
  const mapper = id & 0xff;
  const prgSize = mapper === 232 ? 0x10000 : 0x8000;
  const chrSize = CHR_RAM_MAPPERS.has(mapper) ? 0 : 0x2000;
  const prg = new Uint8Array(prgSize).fill(0xff);
  for (let base = 0; base < prgSize; base += 0x4000) {
    prg.set([0x78, 0x4c, 0x00, 0x80], base); // SEI; JMP $8000
    // Vectors at $FFFA-$FFFF of a 16 KiB bank: NMI, RESET=$8000, IRQ.
    prg.set([0x00, 0x80, 0x00, 0x80, 0x00, 0x80], base + 0x3ffa);
  }
  const chr = new Uint8Array(chrSize);
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = prgSize / 16384;
  header[5] = chrSize / 8192;
  header[6] = ((mapper & 0x0f) << 4) | 0x01; // vertical mirroring
  header[7] = mapper & 0xf0;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

export function round54MapperRomFile(id) {
  return `polycore-r54-mapper-${String(id).padStart(3, '0')}.nes`;
}

export function writeRound54MapperRoms() {
  mkdirSync(BUILD_ROM_DIR, { recursive: true });
  const written = [];
  for (const id of implementedMapperIds()) {
    const file = round54MapperRomFile(id);
    const rom = buildRound54MapperRom(id);
    writeFileSync(join(BUILD_ROM_DIR, file), rom);
    written.push({ id, file: `build/roms/${file}`, bytes: rom.length });
  }
  return written;
}

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  for (const entry of writeRound54MapperRoms()) {
    console.log(`wrote ${entry.file} (mapper ${entry.id}, ${entry.bytes} bytes)`);
  }
}
