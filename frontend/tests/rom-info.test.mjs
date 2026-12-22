import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  inspectNesRom,
  formatNesRomInfo,
  nesMapperName,
  formatNesRomSize,
  NES_KNOWN_SUBMMAPPERS,
  NES_MAPPER_NAMES,
} from '../src/rom-info.js';
import { makeInesRom } from '../../tests/helpers/fixtures.js';

test('ROM info: iNES NROM header reports mapper, support flag and sizes', () => {
  const rom = makeInesRom({
    prg: new Uint8Array(16384),
    chr: new Uint8Array(8192),
    mapper: 0,
    mirroring: 'vertical',
  });
  const info = inspectNesRom(rom);
  assert.ok(info);
  assert.equal(info.format, 'iNES');
  assert.equal(info.mapperId, 0);
  assert.equal(info.mapperName, 'NROM');
  assert.equal(info.supported, true);
  assert.equal(info.submapper, 0);
  assert.equal(info.prgSize, 16384);
  assert.equal(info.chrSize, 8192);
  assert.equal(info.hasChrRam, false);
  assert.equal(info.warning, null);
  assert.equal(info.unknownSubmapper, false);
  const text = formatNesRomInfo(info);
  assert.match(text, /Mapper #0 · NROM/);
  assert.match(text, /supported/);
  assert.doesNotMatch(text, /not supported/);
  assert.match(text, /PRG 16 KiB/);
  assert.match(text, /CHR 8 KiB/);
  assert.equal(formatNesRomSize(131072), '128 KiB');
  assert.equal(formatNesRomSize(512), '512 B');
});

test('ROM info: CHR RAM, larger NES 2.0 sizes and known submmappers', () => {
  const chrRam = inspectNesRom(makeInesRom({ prg: new Uint8Array(32768), chr: new Uint8Array(0), mapper: 23, nes2: true, submapper: 1 }));
  assert.equal(chrRam.hasChrRam, true);
  assert.equal(chrRam.chrSize, 0);
  assert.equal(chrRam.chrRamSize, 8192);
  assert.equal(chrRam.supported, true);
  assert.equal(chrRam.mapperName, 'VRC4f');
  assert.equal(chrRam.submapper, 1);
  assert.equal(chrRam.unknownSubmapper, false);
  assert.equal(chrRam.warning, null);
  assert.match(formatNesRomInfo(chrRam), /CHR 8 KiB RAM/);
  assert.match(formatNesRomInfo(chrRam), /submapper 1/);

  const nes2 = inspectNesRom(makeInesRom({ prg: new Uint8Array(65536), chr: new Uint8Array(16384), mapper: 5, nes2: true, submapper: 1 }));
  assert.equal(nes2.format, 'NES 2.0');
  assert.equal(nes2.mapperName, 'MMC5A');
  assert.equal(nes2.prgSize, 65536);
  assert.equal(nes2.chrSize, 16384);
  assert.equal(nes2.warning, null);
  assert.equal(NES_KNOWN_SUBMMAPPERS[4].includes(1), true);
  assert.equal(nesMapperName(4, 1), 'MMC6');
  assert.equal(nesMapperName(11, 2), 'Color Dreams');
  assert.equal(nesMapperName(25, 3), 'VRC2c');
});

test('ROM info: unknown NES 2.0 submapper and unsupported mapper', () => {
  const unknownSub = inspectNesRom(makeInesRom({
    mapper: 23,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(8192),
    nes2: true,
    submapper: 9,
  }));
  assert.equal(unknownSub.supported, true);
  assert.equal(unknownSub.submapper, 9);
  assert.equal(unknownSub.unknownSubmapper, true);
  assert.equal(unknownSub.warning, 'Unknown NES 2.0 submapper 9 (mapper 23)');
  assert.match(formatNesRomInfo(unknownSub), /Unknown NES 2\.0 submapper 9 \(mapper 23\)/);

  const unsupported = inspectNesRom(makeInesRom({
    mapper: 8,
    prg: new Uint8Array(16384),
    chr: new Uint8Array(8192),
  }));
  assert.equal(unsupported.mapperId, 8);
  assert.equal(unsupported.mapperName, 'Unknown mapper');
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.warning, null);
  const text = formatNesRomInfo(unsupported);
  assert.match(text, /Mapper #8 · Unknown mapper/);
  assert.match(text, /not supported/);

  const unsupportedSub = inspectNesRom(makeInesRom({
    mapper: 8,
    prg: new Uint8Array(16384),
    chr: new Uint8Array(8192),
    nes2: true,
    submapper: 2,
  }));
  assert.equal(unsupportedSub.supported, false);
  assert.equal(unsupportedSub.warning, 'Unknown NES 2.0 submapper 2 (mapper 8)');

  // iNES 1.0 never warns about a submapper field (it has none).
  const iNes = inspectNesRom(makeInesRom({ mapper: 23, nes2: false, submapper: 9 }));
  assert.equal(iNes.submapper, 0);
  assert.equal(iNes.warning, null);
});

test('ROM info: new mapper names and malformed/non-NES inputs', () => {
  assert.equal(nesMapperName(18), 'Jaleco SS88006');
  assert.equal(nesMapperName(69), 'Sunsoft FME-7');
  assert.equal(nesMapperName(85), 'VRC7');
  assert.equal(NES_MAPPER_NAMES[19], 'Namco 163');
  assert.equal(nesMapperName(16), 'Bandai FCG');
  assert.equal(nesMapperName(159), 'Bandai FCG');
  assert.equal(nesMapperName(64), 'Tengen RAMBO-1');
  assert.equal(nesMapperName(158), 'Tengen RAMBO-1');
  assert.equal(nesMapperName(67), 'Sunsoft-3');
  assert.equal(nesMapperName(68), 'Sunsoft-4');
  assert.equal(nesMapperName(33), 'Taito TC0190');
  assert.equal(nesMapperName(48), 'Taito TC0690');
  assert.equal(NES_KNOWN_SUBMMAPPERS[16].includes(4), true);
  assert.equal(NES_KNOWN_SUBMMAPPERS[16].includes(5), true);
  assert.equal(nesMapperName(28), 'Action 53');
  assert.equal(nesMapperName(30), 'UNROM 512');
  assert.equal(nesMapperName(111), 'Cheapocabra');
  assert.equal(nesMapperName(210), 'Namco 175/340');
  assert.equal(nesMapperName(210, 1), 'Namco 175');
  assert.equal(nesMapperName(210, 2), 'Namco 340');
  assert.equal(nesMapperName(215), 'Sugar Softec UNL-8237');
  assert.equal(nesMapperName(215, 1), 'Sugar Softec UNL-8237A');
  assert.equal(nesMapperName(232), 'Codemasters Quattro');
  assert.equal(nesMapperName(232, 1), 'Codemasters Quattro (Aladdin)');
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[4]], [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[30]], [0, 1, 2, 3, 4]);
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[210]], [0, 1, 2]);
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[215]], [0, 1]);
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[232]], [0, 1]);
  const namco340 = inspectNesRom(makeInesRom({
    mapper: 210,
    nes2: true,
    submapper: 2,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(8192),
  }));
  assert.equal(namco340.mapperName, 'Namco 340');
  assert.equal(namco340.submapper, 2);
  assert.equal(namco340.warning, null);
  const mmc3Sub = inspectNesRom(makeInesRom({
    mapper: 4,
    nes2: true,
    submapper: 4,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(8192),
  }));
  assert.equal(mmc3Sub.unknownSubmapper, false);
  assert.equal(mmc3Sub.warning, null);
  const mmc3T9552 = inspectNesRom(makeInesRom({
    mapper: 4,
    nes2: true,
    submapper: 5,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(8192),
  }));
  assert.equal(mmc3T9552.mapperName, 'MMC3 + T9552');
  assert.equal(mmc3T9552.unknownSubmapper, false);
  assert.equal(mmc3T9552.warning, null);

  assert.equal(inspectNesRom(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(inspectNesRom(new Uint8Array(16)), null);
  assert.equal(inspectNesRom(null), null);
  assert.equal(inspectNesRom(undefined), null);
  assert.equal(formatNesRomInfo(null), '');
});

test('ROM info: topbar test ROM selector lists Jaleco SS88006, FME-7 and VRC7 ROMs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [file, label] of [
    ['polycore-mapper18.nes', 'Mapper 18 · Jaleco SS88006'],
    ['polycore-fme7.nes', 'Mapper 69 · Sunsoft FME-7'],
    ['polycore-vrc7.nes', 'Mapper 85 · VRC7'],
  ]) {
    assert.ok(html.includes(`<option value="${file}">${label}`), `${file} option present`);
  }
  assert.ok(html.includes('id="rom-info"'), 'ROM info element present');
});

test('ROM info: topbar test ROM selector lists Bandai FCG, RAMBO-1, Sunsoft-3/4 and Taito ROMs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [file, label] of [
    ['polycore-bandai-fcg.nes', 'Mapper 16 · Bandai FCG'],
    ['polycore-rambo1.nes', 'Mapper 64 · Tengen RAMBO-1'],
    ['polycore-sunsoft3.nes', 'Mapper 67 · Sunsoft-3'],
    ['polycore-sunsoft4.nes', 'Mapper 68 · Sunsoft-4'],
    ['polycore-tc0190.nes', 'Mapper 33 · Taito TC0190'],
    ['polycore-tc0690.nes', 'Mapper 48 · Taito TC0690'],
  ]) {
    assert.ok(html.includes(`<option value="${file}">${label}`), `${file} option present`);
  }
});

test('ROM info: topbar test ROM selector lists homebrew, Namco, Quattro and MMC3 4-screen ROMs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [file, label] of [
    ['polycore-unrom512.nes', 'Mapper 30 · UNROM 512'],
    ['polycore-action53.nes', 'Mapper 28 · Action 53'],
    ['polycore-cheapocabra.nes', 'Mapper 111 · Cheapocabra'],
    ['polycore-quattro.nes', 'Mapper 232 · Codemasters Quattro'],
    ['polycore-namco175.nes', 'Mapper 210 · Namco 175'],
    ['polycore-namco340.nes', 'Mapper 210 · Namco 340'],
    ['polycore-sugar8237.nes', 'Mapper 215 · Sugar Softec UNL-8237'],
    ['polycore-mmc3-4screen.nes', 'Mapper 4 · MMC3 4-Screen'],
  ]) {
    assert.ok(html.includes(`<option value="${file}">${label}`), `${file} option present`);
  }
});
