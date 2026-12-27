import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes, isInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Nes, createMapper, isMapperSupported, supportedMappers, mapperSupportInfo,
  mapperSupportTable,
} from '../../systems/nes/index.js';
import { PAL_TIMING, NTSC_TIMING } from '../../systems/nes/Timing.js';
import {
  ROUND51_ROMS, ROUND51_ROM_FILES, buildNes2TrainerRom, buildNes2RamRom, buildNes2PalRom,
} from '../../scripts/round51-roms.js';
import { makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const parsed = parseInes(bytes);
  const cartridge = new NesCartridge(parsed);
  return { bytes, parsed, cartridge, sys: new Nes(cartridge, { headless: true, rewind: false }) };
}

function headerFor(overrides = {}) {
  return makeInesRom({ nes2: true, ...overrides });
}

function trainerRom(fill = 0x33, options = {}) {
  const rom = makeInesRom({ nes2: true, ...options });
  const out = new Uint8Array(rom.length + 512);
  out.set(rom.subarray(0, 16), 0);
  out[6] |= 0x04; // trainer flag
  out.fill(fill, 16, 16 + 512);
  out.set(rom.subarray(16), 16 + 512);
  return out;
}

test('Round 51 NES 2.0 ROM builders match files and metadata', () => {
  assert.deepEqual(
    ROUND51_ROMS.filter(([kind]) => kind === 'nes').map(([, file]) => file),
    ['polycore-r51-nes2-trainer.nes', 'polycore-r51-nes2-ram.nes', 'polycore-r51-nes2-pal.nes'],
  );
  assert.equal(ROUND51_ROM_FILES.length, 10);
  const trainer = loadRom('polycore-r51-nes2-trainer.nes');
  assert.deepEqual(trainer.bytes, buildNes2TrainerRom());
  assert.equal(trainer.parsed.format, 'NES 2.0');
  assert.equal(trainer.parsed.mapper, 0);
  assert.equal(trainer.parsed.trainer, true);
  assert.equal(trainer.parsed.trainerData.length, 512);
  assert.equal(trainer.parsed.prgRamSize, 8192);
  assert.equal(trainer.cartridge.trainerLoaded, true);
  assert.equal(trainer.cartridge.prgRam[0x1000], 0x5a, '$7000 trainer byte');
  assert.equal(trainer.cartridge.prgRam[0x1000 + 0x1ff], 0xa5, '$71FF trainer byte');
  assert.ok(trainer.parsed.warnings.some((w) => /Trainer present/.test(w)));
  assert.ok(trainer.sys.loadWarnings.length >= 1, 'console exposes load warnings');

  const ram = loadRom('polycore-r51-nes2-ram.nes');
  assert.deepEqual(ram.bytes, buildNes2RamRom());
  assert.equal(ram.parsed.prgRamSize, 16384);
  assert.equal(ram.parsed.chrRamSize, 8192);
  assert.equal(ram.parsed.hasChrRam, true);
  assert.equal(ram.cartridge.prgRam.length, 16384);
  assert.equal(ram.cartridge.chrRam.length, 8192);

  const pal = loadRom('polycore-r51-nes2-pal.nes');
  assert.deepEqual(pal.bytes, buildNes2PalRom());
  assert.equal(pal.parsed.region, 'pal');
  assert.equal(pal.sys.region, 'pal');
  assert.equal(pal.sys.timing, PAL_TIMING);
  assert.equal(pal.sys.timing.fps, PAL_TIMING.fps);
});

test('Round 51 NES 2.0 ROMs run to their pass markers', () => {
  const trainer = loadRom('polycore-r51-nes2-trainer.nes');
  for (let i = 0; i < 2; i++) trainer.sys.runFrame();
  assert.equal(trainer.sys.ram[0x10], 0x55, 'trainer ROM reads $7000-$71FF and passes');
  assert.equal(trainer.cartridge.prgRam[0x1200], 0xaa, 'ROM wrote $7200 in PRG-RAM');

  const ram = loadRom('polycore-r51-nes2-ram.nes');
  for (let i = 0; i < 2; i++) ram.sys.runFrame();
  assert.equal(ram.sys.ram[0x10], 0x55, 'PRG-RAM/CHR-RAM round-trip passes');
  assert.equal(ram.sys.ram[0x20], 0x5a);
  assert.equal(ram.cartridge.prgRam[0], 0x11, '$6000');
  assert.equal(ram.cartridge.prgRam[0x1ff], 0x22, '$61FF');
  assert.equal(ram.cartridge.prgRam[0x1000], 0x33, '$7000');
  assert.equal(ram.cartridge.prgRam[0x1fff], 0x44, '$7FFF');
  assert.equal(ram.cartridge.chrRam[0], 0xa5, 'CHR-RAM byte written through $2007');

  const pal = loadRom('polycore-r51-nes2-pal.nes');
  for (let i = 0; i < 2; i++) pal.sys.runFrame();
  assert.equal(pal.sys.ram[0x10], 0x55);
  assert.equal(pal.sys.ram[0x20], 0x01);
  assert.ok(Math.abs(pal.sys.timing.fps - 50.00697796826829) < 1e-9);
  assert.equal(pal.sys.timing, PAL_TIMING);
  assert.notEqual(PAL_TIMING.fps, NTSC_TIMING.fps);
});

test('Round 51 NES 2.0 header diagnostics: trainer, reserved bits, console, TV system, RAM caps', () => {
  const plain = parseInes(makeInesRom({ nes2: true }));
  assert.deepEqual(plain.warnings, []);

  // Trainer flag with payload -> warning + trainer loaded by cartridge.
  const withTrainer = parseInes(trainerRom(0x33));
  assert.ok(withTrainer.warnings.some((w) => /Trainer present/.test(w)));
  assert.equal(withTrainer.trainerData[0], 0x33);
  const cart = new NesCartridge(withTrainer);
  assert.equal(cart.trainerLoaded, true);
  assert.equal(cart.prgRam[0x1000], 0x33);
  assert.equal(cart.prgRam[0x11ff], 0x33);

  // Trainer flag but only 64 bytes of NES 2.0 PRG-RAM: loaded with a notice, no crash.
  const smallRam = trainerRom(0x44, { prgRamShift: 1 });
  const smallParsed = parseInes(smallRam);
  assert.equal(smallParsed.prgRamSize, 128);
  const smallCart = new NesCartridge(smallParsed);
  assert.equal(smallCart.trainerLoaded, false);
  assert.ok(smallCart.loadWarnings.some((w) => /Trainer present but PRG-RAM/.test(w)));

  // Byte 12 reserved bits -> NTSC fallback with a warning.
  const reserved = headerFor();
  reserved[12] = 0x81;
  const reservedParsed = parseInes(reserved);
  assert.equal(reservedParsed.region, 'ntsc');
  assert.ok(reservedParsed.warnings.some((w) => /reserved bits/.test(w)));

  // Multiple-region code and non-NES console types load as standard NTSC with notices.
  const multi = headerFor();
  multi[12] = 2;
  const multiParsed = parseInes(multi);
  assert.equal(multiParsed.region, 'multi');
  assert.ok(multiParsed.warnings.some((w) => /multiple region/.test(w)));
  assert.equal(new Nes(new NesCartridge(multiParsed), { headless: true, rewind: false }).region, 'ntsc');

  const vs = headerFor();
  vs[7] = (vs[7] & 0xfc) | 1; // console type 1 (Vs. System)
  const vsParsed = parseInes(vs);
  assert.equal(vsParsed.consoleType, 1);
  assert.ok(vsParsed.warnings.some((w) => /console type 1/.test(w)));

  // Huge NES 2.0 RAM sizes warn in the parser and clamp in the cartridge.
  const huge = headerFor({ prgRamShift: 15, chrRamShift: 15, chr: new Uint8Array(0) });
  const hugeParsed = parseInes(huge);
  assert.equal(hugeParsed.prgRamSize, 2097152);
  assert.ok(hugeParsed.warnings.some((w) => /PRG-RAM size .* exceeds/.test(w)));
  assert.ok(hugeParsed.warnings.some((w) => /CHR-RAM size .* exceeds/.test(w)));
  const hugeCart = new NesCartridge(hugeParsed);
  assert.equal(hugeCart.prgRam.length, 0x10000);
  assert.equal(hugeCart.chrRam.length, 0x20000);
});

test('Round 51 damaged headers: wrong magic, truncation and fuzzed images never crash', () => {
  const base = buildNes2TrainerRom();
  assert.equal(isInes(base), true);

  // Wrong magic: rejected clearly, detect() returns false.
  const badMagic = base.slice();
  badMagic[0] = 0x00;
  assert.equal(isInes(badMagic), false);
  assert.throws(() => parseInes(badMagic), /Not an iNES ROM \(missing "NES\\x1A" signature\)/);

  // Truncated at every critical boundary: header, trainer, PRG, CHR.
  for (const cut of [1, 15, 16, 16 + 511, 16 + 512, 16 + 512 + 100, base.length - 1]) {
    const truncated = base.slice(0, cut);
    assert.throws(() => parseInes(truncated), (error) => {
      assert.ok(error instanceof Error);
      assert.ok(/too small for an iNES header|truncated/.test(error.message), error.message);
      return true;
    }, `truncated at ${cut}`);
  }

  // Zero PRG / absurd exponent sizes fail fast.
  const zeroPrg = makeInesRom({ nes2: true });
  zeroPrg[4] = 0;
  zeroPrg[9] &= 0xf0;
  assert.throws(() => parseInes(zeroPrg), /NES 2\.0 ROM has no PRG ROM/);
  const absurd = makeInesRom({ nes2: true });
  absurd[4] = 0xfc;
  absurd[9] = (absurd[9] & 0xf0) | 0x0f;
  assert.throws(() => parseInes(absurd), /PRG ROM size is too large.*exponent 63/);

  // Deterministic fuzz over header bytes: every result is either a valid
  // parse + cartridge or a clear Error; no TypeError/RangeError escapes.
  let seed = 0x51c0ffee;
  const next = () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return seed;
  };
  let valid = 0;
  let rejected = 0;
  for (let round = 0; round < 300; round++) {
    const mutated = base.slice();
    const flips = 1 + (next() % 4);
    for (let i = 0; i < flips; i++) mutated[next() % 16] = next() & 0xff;
    try {
      const parsed = parseInes(mutated);
      const cart = new NesCartridge(parsed);
      assert.ok(cart.prgRom.length > 0);
      assert.ok(cart.prgRam.length > 0);
      valid++;
    } catch (error) {
      assert.ok(error instanceof Error, 'thrown value is an Error');
      assert.ok(error.message.length > 5, 'error has a clear message');
      assert.ok(!/Cannot read|undefined is not|Maximum call stack/.test(error.message), error.message);
      rejected++;
    }
  }
  assert.ok(valid > 0 && rejected > 0, `fuzz covered both outcomes (${valid} valid, ${rejected} rejected)`);
});

test('Round 51 mapper 0-255: every ID has a clear implemented/fallback/unsupported answer', () => {
  const table = mapperSupportTable();
  assert.equal(table.length, 256);
  assert.deepEqual(table.map((entry) => entry.id), Array.from({ length: 256 }, (_, id) => id));
  const supported = supportedMappers();
  const implemented = table.filter((entry) => entry.kind === 'implemented');
  const fallbacks = table.filter((entry) => entry.kind === 'fallback');
  const unsupported = table.filter((entry) => entry.kind === 'unsupported');
  assert.equal(implemented.length, 72, '72 implemented mappers');
  assert.deepEqual(fallbacks.map((entry) => entry.id), [247], 'mapper 247 is the documented fallback');
  assert.equal(unsupported.length, 256 - supported.length);
  assert.equal(supported.length, 73);

  for (const entry of table) {
    assert.equal(entry.supported, isMapperSupported(entry.id), `support flag for ${entry.id}`);
    assert.ok(entry.reason && entry.reason.length > 10, `reason for ${entry.id}`);
    if (entry.kind === 'unsupported') {
      assert.equal(entry.supported, false);
      assert.match(entry.reason, new RegExp(`mapper ${entry.id}\\b`));
      assert.match(entry.reason, /no implementation is registered/);
    } else {
      assert.equal(entry.supported, true);
      assert.ok(entry.name, `mapper class name for ${entry.id}`);
    }
    if (entry.id === 247) {
      assert.equal(entry.kind, 'fallback');
      assert.match(entry.reason, /documented fallback/);
    }
    if (supported.includes(entry.id) && entry.id !== 247) assert.equal(entry.kind, 'implemented');
    if (!supported.includes(entry.id)) assert.equal(entry.kind, 'unsupported');
  }

  // Unsupported IDs are rejected with the documented reason in the error.
  for (const id of [8, 12, 17, 20, 29, 31, 32, 35, 36, 38, 39, 40, 41, 43, 44, 45, 46, 49, 63, 70, 72, 73, 74, 76, 77, 80, 81, 82, 83, 84, 86, 88, 91, 92, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 106, 107, 108, 109, 110, 112, 114, 116, 117, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 181, 182, 183, 184, 186, 187, 188, 189, 190, 191, 192, 193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 207, 208, 209, 211, 212, 213, 214, 216, 217, 218, 219, 220, 221, 222, 223, 224, 225, 226, 227, 228, 229, 230, 231, 233, 234, 235, 236, 237, 238, 239]) {
    assert.equal(isMapperSupported(id), false, `mapper ${id} unsupported`);
    assert.throws(() => createMapper({ mapperId: id }), (error) => {
      assert.match(error.message, new RegExp(`NES mapper ${id} is not supported yet \\(no implementation is registered for mapper ${id}`));
      assert.match(error.message, /supported mappers: .*0.*232/);
      return true;
    }, `mapper ${id}`);
  }
  assert.equal(mapperSupportInfo(247).kind, 'fallback');
  assert.throws(() => mapperSupportInfo(-1), /Invalid NES mapper ID/);
  assert.throws(() => mapperSupportInfo(4096), /Invalid NES mapper ID/);
  assert.throws(() => mapperSupportInfo(1.5), /Invalid NES mapper ID/);
});
