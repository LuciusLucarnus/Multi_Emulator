import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join as pathJoin, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { INES_HEADER_SIZE, isInes, parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper0,
  createMapper,
  isMapperSupported,
  supportedMappers,
} from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

const MAGIC = [0x4e, 0x45, 0x53, 0x1a];
const ROM_DIR = pathJoin(dirname(fileURLToPath(import.meta.url)), '..', 'roms');

function headerBytes(overrides = {}) {
  const header = new Uint8Array(INES_HEADER_SIZE);
  header.set(MAGIC, 0);
  header[4] = 1; // one 16 KiB PRG bank
  header[5] = 1; // one 8 KiB CHR bank
  for (const [index, value] of Object.entries(overrides)) header[Number(index)] = value;
  return header;
}

function join(header, ...parts) {
  const total = header.length + parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  out.set(header, 0);
  let offset = header.length;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function expectClearThrow(fn, pattern, message) {
  const start = performance.now();
  assert.throws(fn, (error) => {
    assert.ok(error instanceof Error, `${message}: expected an Error instance`);
    assert.match(error.message, pattern, `${message}: got "${error.message}"`);
    return true;
  });
  assert.ok(performance.now() - start < 1000, `${message}: error was not immediate`);
}

test('parseInes rejects null, non-binary and empty inputs with a clear error', () => {
  for (const input of [null, undefined, {}, 'not binary', 42, true]) {
    expectClearThrow(
      () => parseInes(input),
      /Invalid iNES ROM input.*Expected binary data/,
      `input ${String(input)}`,
    );
  }
  assert.throws(() => parseInes(new Uint8Array(0)), /too small.*0 bytes/);
  assert.throws(() => parseInes(new Uint8Array(15)), /too small.*15 bytes/);
  assert.throws(() => parseInes(new ArrayBuffer(8)), /too small.*8 bytes/);
});

test('parseInes rejects a missing magic signature without touching payload', () => {
  const badHeader = new Uint8Array(16 + 16384 + 8192);
  expectClearThrow(() => parseInes(badHeader), /Not an iNES ROM.*signature/, 'bad magic');
  expectClearThrow(
    () => parseInes(join(headerBytes({ 0: 0x4e, 1: 0x45, 2: 0x53, 3: 0x1b }), new Uint8Array(16384), new Uint8Array(8192))),
    /Not an iNES ROM/,
    'bad fourth magic byte',
  );
  assert.equal(isInes(null), false);
  assert.equal(isInes(undefined), false);
  assert.equal(isInes('NES\\x1A'), false);
  assert.equal(isInes(new Uint8Array(15)), false);
});

test('parseInes rejects zero PRG in iNES and NES 2.0 images', () => {
  expectClearThrow(
    () => parseInes(join(headerBytes({ 4: 0, 6: 0x00 }), new Uint8Array(8192))),
    /iNES ROM has no PRG ROM/,
    'iNES zero PRG',
  );
  expectClearThrow(
    () => parseInes(headerBytes({ 4: 0, 5: 0, 7: 0x08, 9: 0x00 })),
    /NES 2\.0 ROM has no PRG ROM/,
    'NES 2.0 zero PRG',
  );
});

test('parseInes reports truncated PRG, CHR and trainer data with exact sizes', () => {
  // 32 KiB PRG + 8 KiB CHR declared, but only one PRG bank is present.
  expectClearThrow(
    () => parseInes(join(headerBytes({ 4: 2 }), new Uint8Array(16384))),
    /iNES ROM is truncated: expected 40976 bytes, got 16400/,
    'truncated PRG',
  );
  // 16 KiB PRG + 16 KiB CHR declared, one byte missing from CHR.
  expectClearThrow(
    () => parseInes(join(headerBytes({ 5: 2 }), new Uint8Array(16384 + 8192 - 1))),
    /iNES ROM is truncated: expected 32784 bytes, got 24591/,
    'truncated CHR',
  );
  // Trainer flag set: 512-byte trainer is part of the expected size.
  expectClearThrow(
    () => parseInes(join(headerBytes({ 4: 1, 5: 0, 6: 0x04 }), new Uint8Array(511), new Uint8Array(16384))),
    /iNES ROM is truncated: expected 16912 bytes, got 16911/,
    'truncated trainer',
  );
  expectClearThrow(
    () => parseInes(join(headerBytes({ 4: 1, 5: 0, 6: 0x04 }), new Uint8Array(512))),
    /iNES ROM is truncated: expected 16912 bytes, got 528/,
    'missing PRG after trainer',
  );

  // A complete trainer image still parses with the payload at the right offset.
  const trainer = new Uint8Array(512).fill(0xaa);
  const prg = new Uint8Array(16384).fill(0x55);
  const parsed = parseInes(join(headerBytes({ 4: 1, 5: 0, 6: 0x04 }), trainer, prg));
  assert.equal(parsed.trainer, true);
  assert.equal(parsed.trainerData.length, 512);
  assert.equal(parsed.trainerData[0], 0xaa);
  assert.equal(parsed.prgRom.length, 16384);
  assert.equal(parsed.prgRom[0], 0x55);
});

test('NES 2.0 absurd exponent-multiplier sizes fail fast without allocation', () => {
  // Exponent 63 is far beyond the NES 2.0 field limit we accept.
  expectClearThrow(
    () => parseInes(headerBytes({ 4: 0xfc, 7: 0x08, 9: 0x0f })),
    /NES 2\.0 PRG ROM size is too large.*exponent 63/,
    'PRG exponent 63',
  );
  // Exponent 30, multiplier 1 = 1 GiB; over the safety cap.
  expectClearThrow(
    () => parseInes(headerBytes({ 4: 0x78, 7: 0x08, 9: 0x0f })),
    /NES 2\.0 PRG ROM size is too large/,
    'PRG exponent 30',
  );
  // CHR exponent 31 in the high nibble of byte 9.
  expectClearThrow(
    () => parseInes(headerBytes({ 4: 1, 5: 0x7c, 7: 0x08, 9: 0xf0 })),
    /NES 2\.0 CHR ROM size is too large.*exponent 31/,
    'CHR exponent 31',
  );
  // Biggest normal 12-bit bank count (~60 MiB) with a tiny file: length check
  // rejects it immediately instead of allocating the declared ROM.
  expectClearThrow(
    () => parseInes(headerBytes({ 4: 0xff, 5: 0, 7: 0x08, 9: 0x0e })),
    /NES 2\.0 ROM is truncated: expected 62898192 bytes, got 16/,
    'huge normal bank count',
  );
});

test('NES 2.0 RAM shift counts stay bounded and cartridge RAM is clamped', () => {
  const parsed = parseInes(
    join(headerBytes({ 4: 1, 5: 0, 7: 0x08, 9: 0x00, 10: 0xff, 11: 0xff }), new Uint8Array(16384)),
  );
  assert.equal(parsed.prgRamSize, 4194304);
  assert.equal(parsed.chrRamSize, 4194304);
  assert.equal(parsed.hasChrRam, true);

  const cartridge = new NesCartridge(parsed);
  assert.equal(cartridge.prgRam.length, 0x10000);
  assert.equal(cartridge.chrRam.length, 0x20000);
  assert.equal(cartridge.prgRamSize, 0x10000);
  assert.equal(cartridge.chrRamSize, 0x20000);
  assert.doesNotThrow(() => cartridge.read8(0));
});

test('NesCartridge rejects malformed parsed header data clearly', () => {
  for (const bad of [null, undefined, [], 'rom', 42]) {
    expectClearThrow(
      () => new NesCartridge(bad),
      /NesCartridge requires parsed iNES header data/,
      `parsed ${String(bad)}`,
    );
  }
  expectClearThrow(
    () => new NesCartridge({}),
    /Invalid NES mapper ID: undefined/,
    'empty parsed object',
  );

  const base = () => ({
    mapper: 0,
    submapper: 0,
    prgRom: new Uint8Array(16384),
    chrRom: new Uint8Array(0),
    chrRomSize: 0,
    mirroring: 'horizontal',
    region: 'ntsc',
  });
  for (const mapper of [-1, 4096, 1.5, NaN, Infinity, '0', undefined]) {
    expectClearThrow(
      () => new NesCartridge({ ...base(), mapper }),
      /Invalid NES mapper ID/,
      `mapper ${String(mapper)}`,
    );
  }
  for (const submapper of [-1, 16, 1.5, NaN, '0']) {
    expectClearThrow(
      () => new NesCartridge({ ...base(), submapper }),
      /Invalid NES submapper ID/,
      `submapper ${String(submapper)}`,
    );
  }
  expectClearThrow(
    () => new NesCartridge({ ...base(), prgRom: undefined }),
    /invalid PRG\/CHR ROM|Expected binary data/,
    'missing PRG ROM',
  );
  expectClearThrow(
    () => new NesCartridge({ ...base(), prgRom: new Uint8Array(0) }),
    /has no PRG ROM/,
    'empty PRG ROM',
  );
  expectClearThrow(
    () => new NesCartridge({ ...base(), prgRom: 'not bytes' }),
    /invalid PRG\/CHR ROM.*Expected binary data/,
    'non-binary PRG ROM',
  );
  expectClearThrow(
    () => new NesCartridge({ ...base(), chrRom: 'not bytes' }),
    /invalid PRG\/CHR ROM.*Expected binary data/,
    'non-binary CHR ROM',
  );
});

test('NesCartridge sanitizes bad RAM sizes and accepts safe header fields', () => {
  const parsed = parseInes(makeInesRom({ chr: new Uint8Array(0) }));
  parsed.prgRamSize = -5;
  parsed.chrRamSize = NaN;
  parsed.title = undefined;
  const cartridge = new NesCartridge(parsed, null);
  assert.equal(cartridge.prgRam.length, 8192);
  assert.equal(cartridge.chrRam.length, 8192);
  assert.equal(cartridge.trainer, false);
  assert.equal(cartridge.trainerData, null);
  assert.equal(cartridge.format, 'iNES');
  assert.equal(cartridge.submapper, 0);
  assert.equal(cartridge.title, '');
  assert.equal(cartridge.header, parsed);

  parsed.prgRamSize = 1e12;
  parsed.chrRamSize = Infinity;
  const huge = new NesCartridge(parsed);
  assert.equal(huge.prgRam.length, 0x10000);
  assert.equal(huge.chrRam.length, 8192, 'non-finite CHR RAM size falls back to 8 KiB');
  parsed.chrRamSize = 1e12;
  assert.equal(new NesCartridge(parsed).chrRam.length, 0x20000);
});

test('createMapper rejects malformed cartridges and unsupported mapper IDs clearly', () => {
  for (const bad of [null, undefined, 0, 'cartridge', true]) {
    expectClearThrow(
      () => createMapper(bad),
      /createMapper requires an NES cartridge/,
      `cartridge ${String(bad)}`,
    );
  }
  for (const mapperId of [undefined, null, -1, 4096, 1.5, NaN, Infinity, '8']) {
    expectClearThrow(
      () => createMapper({ mapperId }),
      /Invalid NES mapper ID/,
      `mapperId ${String(mapperId)}`,
    );
  }

  assert.ok(supportedMappers().includes(0));
  assert.equal(isMapperSupported(8), false);
  for (const mapperId of [8, 999, 4095]) {
    assert.throws(
      () => createMapper({ mapperId }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(`NES mapper ${mapperId} is not supported yet`));
        assert.match(error.message, /supported mappers: .*0.*232/);
        return true;
      },
      `unsupported mapper ${mapperId}`,
    );
  }

  const cartridge = new NesCartridge(parseInes(makeInesRom()));
  assert.ok(createMapper(cartridge) instanceof Mapper0);
});

test('all existing NES test ROMs still parse and construct cartridges', () => {
  const files = readdirSync(ROM_DIR).filter((name) => name.toLowerCase().endsWith('.nes')).sort();
  assert.ok(files.length >= 37, `expected at least 37 test ROMs, found ${files.length}`);
  for (const file of files) {
    const bytes = new Uint8Array(readFileSync(pathJoin(ROM_DIR, file)));
    const parsed = parseInes(bytes);
    assert.ok(parsed.format === 'iNES' || parsed.format === 'NES 2.0', file);
    assert.ok(parsed.mapper >= 0 && parsed.mapper <= 0xfff, file);
    assert.ok(parsed.submapper >= 0 && parsed.submapper <= 0x0f, file);
    assert.ok(parsed.prgRom.length > 0, file);
    assert.equal(parsed.prgRomSize, parsed.prgRom.length, file);
    assert.equal(parsed.chrRomSize, parsed.chrRom.length, file);
    assert.ok(parsed.trainerData === null || parsed.trainerData.length === 512, file);
    const cartridge = new NesCartridge(parsed, { title: file });
    assert.equal(cartridge.mapperId, parsed.mapper, file);
    assert.equal(cartridge.mapperSubId, parsed.submapper, file);
    assert.equal(cartridge.prgSize, parsed.prgRomSize, file);
    assert.equal(cartridge.title, file, file);
    assert.ok(cartridge.prgRam instanceof Uint8Array, file);
  }
});

test('parseInes keeps accepting Uint8Array, ArrayBuffer and number[] input', () => {
  const rom = makeInesRom({ mapper: 4, prg: new Uint8Array(32768), chr: new Uint8Array(8192) });
  const fromBytes = parseInes(rom);
  const fromBuffer = parseInes(rom.buffer.slice(rom.byteOffset, rom.byteOffset + rom.byteLength));
  const fromArray = parseInes(Array.from(rom));
  for (const parsed of [fromBytes, fromBuffer, fromArray]) {
    assert.equal(parsed.mapper, 4);
    assert.equal(parsed.prgRom.length, 32768);
    assert.equal(parsed.chrRom.length, 8192);
  }
});
