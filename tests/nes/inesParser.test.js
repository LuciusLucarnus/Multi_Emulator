import test from 'node:test';
import assert from 'node:assert/strict';
import { INES_HEADER_SIZE, isInes, parseInes } from '../../systems/nes/InesParser.js';
import { makeInesRom } from '../helpers/fixtures.js';

function headerBytes(overrides = {}) {
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = 1;
  header[5] = 1;
  for (const [index, value] of Object.entries(overrides)) header[Number(index)] = value;
  return header;
}

function join(header, ...parts) {
  const total = header.length + parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  out.set(header, 0);
  let offset = header.length;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function pattern(length, seed = 1) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * seed + seed) & 0xff;
  return out;
}

test('detects the iNES magic signature', () => {
  assert.equal(isInes(makeInesRom()), true);
  assert.equal(isInes(new Uint8Array([0x4e, 0x45, 0x53, 0x1b])), false);
  assert.equal(isInes(new Uint8Array(4)), false);
  assert.equal(isInes(null), false);
  assert.equal(INES_HEADER_SIZE, 16);
});

test('parses a plain iNES 1.0 ROM', () => {
  const prg = pattern(32768, 3);
  const chr = pattern(8192, 7);
  const rom = makeInesRom({ prg, chr, mapper: 0, mirroring: 'vertical', battery: true });
  const parsed = parseInes(rom);
  assert.equal(parsed.format, 'iNES');
  assert.equal(parsed.mapper, 0);
  assert.equal(parsed.submapper, 0);
  assert.equal(parsed.mirroring, 'vertical');
  assert.equal(parsed.battery, true);
  assert.equal(parsed.trainer, false);
  assert.equal(parsed.fourScreen, false);
  assert.equal(parsed.region, 'ntsc');
  assert.equal(parsed.prgRomSize, 32768);
  assert.equal(parsed.chrRomSize, 8192);
  assert.equal(parsed.prgBanks, 2);
  assert.equal(parsed.chrBanks, 1);
  assert.equal(parsed.hasChrRam, false);
  assert.equal(parsed.prgRom.length, 32768);
  assert.equal(parsed.chrRom.length, 8192);
  assert.deepEqual(Array.from(parsed.prgRom.subarray(0, 16)), Array.from(prg.subarray(0, 16)));
  assert.deepEqual(Array.from(parsed.chrRom.subarray(0, 16)), Array.from(chr.subarray(0, 16)));
  assert.equal(parsed.rawHeader.length, 16);
});

test('parses mapper high nibble, four-screen and horizontal mirroring', () => {
  const rom = makeInesRom({ mapper: 0x42, mirroring: 'horizontal', fourScreen: true });
  const parsed = parseInes(rom);
  assert.equal(parsed.mapper, 0x42);
  assert.equal(parsed.mirroring, 'four');
  assert.equal(parsed.fourScreen, true);
  assert.equal(parsed.battery, false);

  const defaults = parseInes(makeInesRom());
  assert.equal(defaults.mirroring, 'horizontal');
});

test('treats CHR ROM size 0 as 8 KiB CHR RAM', () => {
  const parsed = parseInes(makeInesRom({ chr: new Uint8Array(0) }));
  assert.equal(parsed.chrRomSize, 0);
  assert.equal(parsed.chrRom.length, 0);
  assert.equal(parsed.hasChrRam, true);
  assert.equal(parsed.chrRamSize, 8192);
});

test('skips a 512-byte trainer and exposes it', () => {
  const trainer = pattern(512, 5);
  const prg = pattern(16384, 2);
  const chr = pattern(8192, 4);
  const header = headerBytes({ 6: 0x04 }); // trainer flag, mapper 0
  const rom = join(header, trainer, prg, chr);
  const parsed = parseInes(rom);
  assert.equal(parsed.trainer, true);
  assert.equal(parsed.trainerData.length, 512);
  assert.deepEqual(Array.from(parsed.trainerData.subarray(0, 8)), Array.from(trainer.subarray(0, 8)));
  assert.deepEqual(Array.from(parsed.prgRom.subarray(0, 8)), Array.from(prg.subarray(0, 8)));
  assert.deepEqual(Array.from(parsed.chrRom.subarray(0, 8)), Array.from(chr.subarray(0, 8)));
});

test('rejects invalid and truncated iNES images', () => {
  assert.throws(() => parseInes(new Uint8Array(8)), /too small/);
  assert.throws(() => parseInes(new Uint8Array(16384)), /Not an iNES ROM/);
  assert.throws(
    () => parseInes(join(headerBytes({ 4: 2 }), pattern(16384))),
    /truncated/,
  );
  assert.throws(() => parseInes(join(headerBytes({ 4: 0 }), new Uint8Array(8192))), /no PRG ROM/);
});

test('parses NES 2.0 mapper and submapper fields', () => {
  const rom = makeInesRom({
    prg: pattern(32768),
    chr: pattern(16384),
    mapper: 0x123,
    submapper: 5,
    nes2: true,
        mirroring: 'vertical',
  });
  const parsed = parseInes(rom);
  assert.equal(parsed.format, 'NES 2.0');
  assert.equal(parsed.mapper, 0x123);
  assert.equal(parsed.submapper, 5);
  assert.equal(parsed.prgRomSize, 32768);
  assert.equal(parsed.chrRomSize, 16384);
  assert.equal(parsed.mirroring, 'vertical');
});

test('NES 2.0 identifier only applies when bits 2-3 are 10', () => {
  // flags7 bits 2-3 = 11 is NOT NES 2.0 (only 10 is).
  const header = headerBytes({ 4: 1, 5: 1, 6: 0x00, 7: 0x0c });
  const parsed = parseInes(join(header, pattern(16384), pattern(8192)));
  assert.equal(parsed.format, 'iNES');
  assert.equal(parsed.mapper, 0);
});

test('parses NES 2.0 exponent-multiplier ROM sizes', () => {
  // PRG: 2^14 * (2*1+1) = 49152 bytes -> lsb 0x39 (E=14, M=1), msb nibble 0xF
  // CHR: 2^13 * 1 = 8192 bytes        -> lsb 0x34 (E=13, M=0), msb nibble 0xF
  const prg = pattern(49152, 3);
  const chr = pattern(8192, 5);
  const header = headerBytes({ 4: 0x39, 5: 0x34, 6: 0x00, 7: 0x08, 8: 0x00, 9: 0xff });
  const parsed = parseInes(join(header, prg, chr));
  assert.equal(parsed.format, 'NES 2.0');
  assert.equal(parsed.prgRomSize, 49152);
  assert.equal(parsed.chrRomSize, 8192);
  assert.equal(parsed.prgRom.length, 49152);
  assert.deepEqual(Array.from(parsed.prgRom.subarray(-8)), Array.from(prg.subarray(-8)));
  assert.deepEqual(Array.from(parsed.chrRom.subarray(0, 8)), Array.from(chr.subarray(0, 8)));

  // 2^15 * 5 = 163840 bytes PRG (E=15, M=2 -> lsb = 15*4+2 = 62 = 0x3e)
  const bigPrg = pattern(163840, 1);
  const header2 = headerBytes({ 4: 0x3e, 5: 0x00, 6: 0x00, 7: 0x08, 8: 0x00, 9: 0x0f });
  const parsed2 = parseInes(join(header2, bigPrg));
  assert.equal(parsed2.prgRomSize, 163840);
  assert.equal(parsed2.hasChrRam, true);
});

test('parses NES 2.0 PRG/CHR RAM shift counts and TV system', () => {
  const header = headerBytes({ 4: 1, 5: 0, 6: 0x00, 7: 0x08, 8: 0x00, 9: 0x00, 10: 0x77, 11: 0x44, 12: 0x03 });
  const parsed = parseInes(join(header, pattern(16384)));
  assert.equal(parsed.prgRamSize, 16384, '8 KiB volatile + 8 KiB non-volatile');
  assert.equal(parsed.chrRamSize, 2048, '2 * 1 KiB CHR RAM');
  assert.equal(parsed.hasChrRam, true);
  assert.equal(parsed.region, 'dendy');

  const palHeader = headerBytes({ 4: 1, 5: 0, 6: 0x00, 7: 0x08, 8: 0x00, 9: 0x00, 10: 0x00, 11: 0x00, 12: 0x01 });
  assert.equal(parseInes(join(palHeader, pattern(16384))).region, 'pal');

  const multiHeader = headerBytes({ 4: 1, 5: 0, 6: 0x00, 7: 0x08, 8: 0x00, 9: 0x00, 10: 0x00, 11: 0x00, 12: 0x02 });
  assert.equal(parseInes(join(multiHeader, pattern(16384))).region, 'multi');
});

test('iNES 1.0 PAL flag in byte 9 bit 0 is recognised', () => {
  const header = headerBytes({ 4: 1, 5: 1, 9: 0x01 });
  const parsed = parseInes(join(header, pattern(16384), pattern(8192)));
  assert.equal(parsed.format, 'iNES');
  assert.equal(parsed.region, 'pal');
});

test('accepts ArrayBuffer and number[] input', () => {
  const rom = makeInesRom();
  const fromArray = parseInes(Array.from(rom));
  const fromBuffer = parseInes(rom.buffer.slice(rom.byteOffset, rom.byteOffset + rom.byteLength));
  assert.equal(fromArray.prgRomSize, 16384);
  assert.equal(fromBuffer.prgRomSize, 16384);
});
