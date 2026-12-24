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
  MMC3_IRQ_REVISIONS,
  mmc3IrqRevision,
  timingText,
  inspectGbRom,
  formatGbRomInfo,
  inspectSmsRom,
  formatSmsRomInfo,
  inspectRom,
  formatRomInfo,
} from '../src/rom-info.js';
import { makeInesRom } from '../../tests/helpers/fixtures.js';
import { ROM_CATALOG } from '../src/rom-catalog.js';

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
  assert.match(text, /ℹ Note \(model notes, not errors\): ANE magic \$EE/);
  assert.equal(formatNesRomSize(131072), '128 KiB');
  assert.equal(formatNesRomSize(512), '512 B');
});

test('round 28: MMC5 ROM info shows documented parts and the four limits as hints, not warnings', () => {
  const files = [
    'polycore-mmc5-memory.nes', 'polycore-mmc5-nametables.nes', 'polycore-mmc5-graphics.nes',
    'polycore-mmc5-audio.nes', 'polycore-mmc5-irq.nes', 'polycore-mmc5-multiplier.nes',
    'polycore-mmc5-savestate.nes', 'polycore-mmc5-exram-arbitration.nes', 'polycore-mmc5-split.nes',
    'polycore-mmc5a.nes',
  ];
  for (const file of files) {
    const rom = new Uint8Array(readFileSync(new URL(`../../tests/roms/${file}`, import.meta.url)));
    const info = inspectNesRom(rom);
    assert.equal(info.mapperId, 5, `${file} mapper id`);
    assert.equal(info.supported, true, `${file} supported`);
    assert.equal(info.format, 'NES 2.0', `${file} NES 2.0`);
    assert.equal(info.warning, null, `${file} no unknown submapper`);
    const de = formatNesRomInfo(info, 'de');
    const en = formatNesRomInfo(info, 'en');
    assert.match(de, /Mapper #5 · MMC5/, `${file} DE mapper`);
    assert.match(en, /supported/, `${file} EN supported`);
    assert.match(de, /MMC5 belegt: Audio digital \(beide Pulse invertiert mit gemeinsamer APU-Puls-LUT, PCM negativ linear, 255 = −2× DMC-Vollausschlag\)/, `${file} DE facts`);
    assert.match(de, /Split x = 8·T − \(SCX & 7\)/, `${file} DE split formula`);
    assert.match(de, /ExRAM-Regel \(Modus 0\/1 CPU gewinnt, Modus 2\/3 PPU gewinnt\)/, `${file} DE ExRAM rule`);
    assert.match(en, /MMC5 documented: digital audio \(both pulses inverted on the shared APU pulse LUT, PCM negative linear, 255 = −2× DMC full scale\)/, `${file} EN facts`);
    assert.match(en, /split x = 8·T − \(SCX & 7\)/, `${file} EN split formula`);
    assert.match(en, /ExRAM rule \(mode 0\/1 CPU wins, mode 2\/3 PPU wins\)/, `${file} EN ExRAM rule`);
    assert.match(de, /Hinweis \(Modellgrenzen, kein Fehler\): analoges Audio-Netz an Pin 2 nicht modelliert; ExRAM-Sub-Dot\/Same-Dot nur deterministisches Modell; MMC5A-!\(M2\) nur Strobe-Event \(Cycle\/Dot\), keine Wellenform, externe Board-Verdrahtung unbekannt; MMC5A-Reset-Erkennung nur über detectReset\(\)\/Reset; PRG-RAM als 64-KiB-Superset/, `${file} DE limits`);
    assert.match(en, /Note \(model limits, not errors\): analog audio network at pin 2 not modelled; ExRAM sub-dot\/same-dot model only; MMC5A !\(M2\) is a strobe event \(cycle\/dot\), not a waveform, external board wiring unknown; MMC5A reset detection only via detectReset\(\)\/reset; PRG RAM as 64 KiB superset/, `${file} EN limits`);
    assert.match(de, /ℹ Hinweis \(Modellnotizen, kein Fehler\): ANE-Magic \$EE/, `${file} DE NES notes`);
    assert.match(en, /ℹ Note \(model notes, not errors\): ANE magic \$EE/, `${file} EN NES notes`);
    assert.match(de, /ℹ/, `${file} info marker`);
    assert.doesNotMatch(de, /⚠|grob nachgebildet|nicht bestimmbar/, `${file} DE is not a warning`);
    assert.doesNotMatch(en, /⚠|approximate|not determinable/, `${file} EN is not a warning`);
  }
  const mmc5a = inspectNesRom(new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-mmc5a.nes', import.meta.url))));
  assert.equal(mmc5a.mapperName, 'MMC5A');
  assert.match(formatNesRomInfo(mmc5a, 'de'), /Mapper #5 · MMC5A · unterstützt/);
});

test('round 31: supported NES ROMs show core model notes as an info hint, not a warning', () => {
  const nrom = inspectNesRom(makeInesRom({ prg: new Uint8Array(16384), chr: new Uint8Array(8192), mapper: 0 }));
  const de = formatNesRomInfo(nrom, 'de');
  const en = formatNesRomInfo(nrom, 'en');
  assert.match(de, /ℹ Hinweis \(Modellnotizen, kein Fehler\): ANE-Magic \$EE, DMC-Schatten max\. 64 Events bei der \$4015-Projektion, CPU-Reset synchron mit 7 Zyklen \(cycleBase 7, kein asynchrones \/RESET-Pin-Timing\)/);
  assert.match(en, /ℹ Note \(model notes, not errors\): ANE magic \$EE, DMC shadow max\. 64 events for the \$4015 projection, synchronous CPU reset with 7 cycles \(cycleBase 7, no asynchronous \/RESET pin timing\)/);
  assert.doesNotMatch(de, /⚠/);
  assert.doesNotMatch(en, /⚠/);
  // Unsupported mappers do not run, so they get no core notes.
  const unsupported = inspectNesRom(makeInesRom({ mapper: 8, prg: new Uint8Array(16384), chr: new Uint8Array(8192) }));
  assert.doesNotMatch(formatNesRomInfo(unsupported, 'en'), /model notes/);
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
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[19]], [0, 1, 2, 3, 4, 5]);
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
  // Round 25: mapper 85 NES 2.0 submmappers 1 (VRC7b) and 2 (VRC7a) are known.
  assert.deepEqual([...NES_KNOWN_SUBMMAPPERS[85]], [0, 1, 2]);
  assert.equal(nesMapperName(85, 1), 'VRC7b');
  assert.equal(nesMapperName(85, 2), 'VRC7a');
  const vrc7a = inspectNesRom(new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-vrc7-fm.nes', import.meta.url))));
  assert.equal(vrc7a.mapperId, 85);
  assert.equal(vrc7a.submapper, 2);
  assert.equal(vrc7a.mapperName, 'VRC7a');
  assert.equal(vrc7a.unknownSubmapper, false);
  assert.equal(vrc7a.warning, null);
  assert.doesNotMatch(formatNesRomInfo(vrc7a, 'de'), /Unbekannter NES-2\.0-Submapper/);
  assert.doesNotMatch(formatNesRomInfo(vrc7a, 'de'), /grob nachgebildet/);
  const vrc7b = inspectNesRom(new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-vrc7b.nes', import.meta.url))));
  assert.equal(vrc7b.submapper, 1);
  assert.equal(vrc7b.mapperName, 'VRC7b');
  assert.equal(vrc7b.warning, null);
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

test('ROM info: quick picker catalog lists Jaleco SS88006, FME-7 and VRC7 ROMs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [file, label] of [
    ['polycore-mapper18.nes', 'Mapper 18 · Jaleco SS88006'],
    ['polycore-fme7.nes', 'Mapper 69 · Sunsoft FME-7'],
    ['polycore-vrc7.nes', 'Mapper 85 · VRC7'],
  ]) {
    const entry = ROM_CATALOG.find((item) => item.file === file);
    assert.ok(entry, `${file} in the catalog`);
    assert.ok(entry.de.includes(label), `${file} label "${label}"`);
  }
  assert.ok(html.includes('id="rom-picker-dialog"'), 'ROM picker dialog present');
  assert.ok(html.includes('id="rom-info"'), 'ROM info element present');
});

test('ROM info: quick picker catalog lists Bandai FCG, RAMBO-1, Sunsoft-3/4 and Taito ROMs', () => {
  for (const [file, label] of [
    ['polycore-bandai-fcg.nes', 'Mapper 16 · Bandai FCG'],
    ['polycore-rambo1.nes', 'Mapper 64 · Tengen RAMBO-1'],
    ['polycore-sunsoft3.nes', 'Mapper 67 · Sunsoft-3'],
    ['polycore-sunsoft4.nes', 'Mapper 68 · Sunsoft-4'],
    ['polycore-tc0190.nes', 'Mapper 33 · Taito TC0190'],
    ['polycore-tc0690.nes', 'Mapper 48 · Taito TC0690'],
  ]) {
    const entry = ROM_CATALOG.find((item) => item.file === file);
    assert.ok(entry, `${file} in the catalog`);
    assert.ok(entry.de.includes(label), `${file} label "${label}"`);
  }
});

test('ROM info: catalog lists homebrew, Namco, Quattro and MMC3 4-screen ROMs', () => {
  for (const [file, label] of [
    ['polycore-unrom512.nes', 'Mapper 30 · UNROM 512'],
    ['polycore-action53.nes', 'Mapper 28 · Action 53'],
    ['polycore-cheapocabra.nes', 'Mapper 111 · Cheapocabra'],
    ['polycore-quattro.nes', 'Mapper 232 · Codemasters Quattro'],
    ['polycore-namco175.nes', 'Mapper 210 · Namco 175'],
    ['polycore-namco340.nes', 'Mapper 210 · Namco 340'],
    ['polycore-sugar8237.nes', 'Mapper 215 · Sugar Softec UNL-8237'],
    ['polycore-mmc3-4screen.nes', 'Mapper 4 · MMC3 4-Screen'],
    ['polycore-namco163-8ch.nes', 'Mapper 19.5 · Namco 163 8ch (+18 dB)'],
  ]) {
    const entry = ROM_CATALOG.find((item) => item.file === file);
    assert.ok(entry, `${file} in the catalog`);
    assert.ok(entry.de.includes(label), `${file} label "${label}"`);
  }
});

test('ROM info: Game Boy headers report mapper, support flag, PRG/RAM sizes and warnings', () => {
  const mbc5 = inspectGbRom(new Uint8Array(readFileSync(new URL('../../tests/roms/gb/mbc5_test.gb', import.meta.url))));
  assert.equal(mbc5.system, 'gb');
  assert.equal(mbc5.mapperId, 3);
  assert.equal(mbc5.mapperName, 'MBC5');
  assert.equal(mbc5.supported, true);
  assert.equal(mbc5.cartType, 0x1b);
  assert.equal(mbc5.prgSize, 512 * 1024);
  assert.equal(mbc5.ramSize, 32 * 1024);
  assert.equal(mbc5.title, 'POLYCORE MBC5');
  assert.equal(mbc5.cgb, false);
  assert.equal(mbc5.warning, null);
  const text = formatGbRomInfo(mbc5);
  assert.match(text, /Mapper #3 · MBC5/);
  assert.match(text, /supported/);
  assert.match(text, /PRG 512 KiB/);
  assert.match(text, /CHR —/);
  assert.match(text, /RAM 32 KiB/);
  assert.match(text, /type 0x1B/);

  const cgb = inspectGbRom(new Uint8Array(readFileSync(new URL('../../tests/roms/gb/cgb_basic.gb', import.meta.url))));
  assert.equal(cgb.cgb, true);
  assert.equal(formatRomInfo(cgb), formatGbRomInfo(cgb));
  const sgb = inspectGbRom(new Uint8Array(readFileSync(new URL('../../tests/roms/gb/sgb_round16_test.gb', import.meta.url))));
  assert.equal(sgb.sgb, true);

  const unknown = new Uint8Array(0x150);
  unknown[0x147] = 0x99;
  unknown[0x148] = 0x00;
  unknown[0x149] = 0x02;
  const bad = inspectGbRom(unknown);
  assert.equal(bad.mapperId, 5);
  assert.equal(bad.mapperName, 'Unsupported');
  assert.equal(bad.supported, false);
  assert.equal(bad.warning, 'Unknown cartridge type 0x99');
  assert.match(formatGbRomInfo(bad), /not supported/);
  assert.match(formatGbRomInfo(bad), /Unknown cartridge type 0x99/);
  assert.equal(inspectGbRom(new Uint8Array(16)), null);
});

test('ROM info: SMS/GG headers and generic inspectRom/formatRomInfo dispatch', () => {
  const sms = inspectSmsRom(new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-sms-demo.sms', import.meta.url))));
  assert.equal(sms.system, 'sms');
  assert.equal(sms.mapperId, 0);
  assert.equal(sms.mapperName, 'Sega mapper');
  assert.equal(sms.supported, true);
  assert.equal(sms.header, true);
  assert.equal(sms.prgSize, 32768);
  assert.match(formatSmsRomInfo(sms), /Mapper #0 · Sega mapper/);
  assert.match(formatSmsRomInfo(sms), /PRG 32 KiB/);
  const gg = inspectSmsRom(new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-gg-demo.gg', import.meta.url))), 'gg');
  assert.equal(gg.format, 'GG');
  assert.equal(gg.supported, true);

  const nesBytes = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-example.nes', import.meta.url)));
  assert.equal(inspectRom('nes', nesBytes).mapperName, 'NROM');
  assert.equal(inspectRom('gb', new Uint8Array(readFileSync(new URL('../../tests/roms/gb/mbc5_test.gb', import.meta.url)))).mapperName, 'MBC5');
  assert.equal(inspectRom('gg', new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-gg-demo.gg', import.meta.url)))).format, 'GG');
  assert.equal(inspectRom('mock', nesBytes), null);
  assert.equal(formatRomInfo(null), '');
});

test('round 29: SMS/GG ROM info shows core values and three ℹ model limits, never as warnings', () => {
  const romBytes = (file) => new Uint8Array(readFileSync(new URL(`../../tests/roms/sms/${file}`, import.meta.url)));
  const sms = inspectSmsRom(romBytes('polycore-r35-vdp-line-irq.sms'));
  const gg = inspectSmsRom(romBytes('polycore-r35-gg-psg-stereo.gg'), 'gg');
  assert.equal(sms.supported, true);
  assert.equal(gg.supported, true);
  assert.equal(gg.format, 'GG');
  assert.equal(sms.warning, null);
  const smsDe = formatSmsRomInfo(sms, 'de');
  const smsEn = formatSmsRomInfo(sms, 'en');
  for (const text of [smsDe, smsEn]) {
    assert.equal((text.match(/ℹ/g) || []).length, 2, 'two ℹ hints');
    assert.doesNotMatch(text, /⚠/);
  }
  assert.match(smsDe, /SMS\/GG-Kern: VDP-Zeilen-IRQ.*316-Dot-Verzögerung.*Sprite-Overflow.*Scroll-Locks R0\.6\/R0\.7.*VRAM-Read-Latch.*PSG-Tonteiler.*GG-Stereo/);
  assert.match(smsDe, /Hinweis: drei Modellgrenzen – 316-Dot-Zeilen-IRQ ist ein Modellwert, Post-BIOS-\/GG-Power-On-Register sind nachgebildet, PSG-DAC und Tiefpass bleiben offen/);
  assert.match(smsEn, /SMS\/GG core: VDP line IRQ.*316-dot delay.*sprite overflow\/collision latches.*scroll locks R0\.6\/R0\.7.*VRAM read latch.*PSG tone divider.*GG stereo/);
  assert.match(smsEn, /three model limits – the 316-dot line IRQ is a model value, post-BIOS\/GG power-on registers are modelled, PSG DAC and low-pass remain open/);
  assert.equal(formatRomInfo(sms, 'de'), smsDe);
  assert.match(formatSmsRomInfo(gg, 'en'), /ℹ .*GG stereo/);
  assert.match(formatSmsRomInfo(gg, 'de'), /ℹ .*GG-Stereo/);
  // Every round-35 ROM is recognized with its header and gets the hints.
  for (const [file, id] of [
    ['polycore-r35-vdp-flags.sms', 'sms'], ['polycore-r35-vdp-sprites.sms', 'sms'],
    ['polycore-r35-vdp-scroll-lock.sms', 'sms'], ['polycore-r35-vdp-vram-latch.sms', 'sms'],
    ['polycore-r35-vdp-reg-timing.sms', 'sms'], ['polycore-r35-gg-cram-latch.gg', 'gg'],
    ['polycore-r35-psg-tones.sms', 'sms'], ['polycore-r35-psg-noise.sms', 'sms'],
    ['polycore-r35-gg-psg-stereo.gg', 'gg'], ['polycore-r35-io-controllers.sms', 'sms'],
    ['polycore-r35-io-region.sms', 'sms'], ['polycore-r35-bios-start.sms', 'sms'],
    ['polycore-r35-gg-boot.gg', 'gg'], ['polycore-r35-sms-savestate.sms', 'sms'],
    ['polycore-r35-gg-savestate.gg', 'gg'],
  ]) {
    const info = inspectSmsRom(romBytes(file), id);
    assert.equal(info.supported, true, `${file} supported`);
    assert.equal(info.format, id === 'gg' ? 'GG' : 'SMS');
    assert.equal(info.warning, null, `${file} header parsed`);
    assert.equal((formatSmsRomInfo(info, 'de').match(/ℹ/g) || []).length, 2, `${file} hints`);
  }
});

test('ROM info: quick picker button/dialogs and mobile/SGB controls are present', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="rom-picker-btn"'), 'ROM picker trigger present');
  for (const id of ['rom-picker-dialog', 'rom-picker-search', 'rom-picker-chips', 'rom-picker-status', 'rom-picker-empty', 'mapper-dialog', 'mapper-search', 'mapper-rows']) {
    assert.ok(html.includes(`id="${id}"`), `${id} present`);
  }
  for (const file of [
    'polycore-example.nes', 'dma_corners_test.gb', 'cgb_dma_corners_test.gb',
    'joypad_corners_test.gb', 'ppu_round16_test.gb', 'ram16_test.gb',
    'sgb_round16_test.gb', 'mbc1_2x512_test.gb', 'polycore-mapper15.nes', 'polycore-mapper255.nes',
  ]) {
    assert.ok(ROM_CATALOG.some((entry) => entry.file === file), `${file} in the catalog`);
  }
  for (const id of ['touch-controls', 'fullscreen-btn', 'play-toolbar', 'opt-gb-sgb', 'gamepad-status']) {
    assert.ok(html.includes(`id="${id}"`), `${id} present`);
  }
  for (const action of ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select']) {
    assert.ok(html.includes(`data-touch="${action}"`), `${action} touch button present`);
  }
});

test('ROM info formats NES, GB and SMS summaries in German and English', () => {
  const nesInfo = inspectNesRom(makeInesRom({ prg: new Uint8Array(16384), chr: new Uint8Array(8192), mapper: 0 }));
  assert.match(formatNesRomInfo(nesInfo), /Mapper #0 · NROM · supported/);
  assert.match(formatNesRomInfo(nesInfo, 'en'), /supported/);
  assert.match(formatNesRomInfo(nesInfo, 'de'), /unterstützt/);
  assert.doesNotMatch(formatNesRomInfo(nesInfo, 'de'), /supported/);
  assert.match(formatNesRomInfo({ ...nesInfo, supported: false }, 'de'), /nicht unterstützt/);
  assert.equal(formatRomInfo(nesInfo, 'en'), formatNesRomInfo(nesInfo, 'en'));
  assert.equal(formatRomInfo(nesInfo, 'de'), formatNesRomInfo(nesInfo, 'de'));

  const gb = inspectGbRom(new Uint8Array(readFileSync(new URL('../../tests/roms/gb/dmg_basic.gb', import.meta.url))));
  assert.match(formatGbRomInfo(gb, 'en'), /supported/);
  assert.match(formatGbRomInfo(gb, 'de'), /unterstützt/);
  assert.equal(formatRomInfo(gb, 'de'), formatGbRomInfo(gb, 'de'));

  const sms = inspectSmsRom(new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-sms-demo.sms', import.meta.url))));
  assert.match(formatSmsRomInfo(sms, 'en'), /supported/);
  assert.match(formatSmsRomInfo(sms, 'de'), /unterstützt/);
  assert.equal(formatRomInfo(sms, 'de'), formatSmsRomInfo(sms, 'de'));
});

test('round 26: ROM info shows NES 2.0 byte-12 timing NTSC/PAL/Dendy and the MMC3 IRQ revision', () => {
  const romBytes = (file) => new Uint8Array(readFileSync(new URL(`../../tests/roms/${file}`, import.meta.url)));

  const timingCases = [
    ['polycore-timing-ntsc.nes', 'ntsc', 0, /Timing: NTSC/],
    ['polycore-timing-pal.nes', 'pal', 1, /Timing: PAL/],
    ['polycore-timing-dendy.nes', 'dendy', 3, /Timing: Dendy/],
  ];
  for (const [file, timing, byte, pattern] of timingCases) {
    const info = inspectNesRom(romBytes(file));
    assert.equal(info.format, 'NES 2.0', file);
    assert.equal(info.timing, timing, `${file} timing`);
    assert.equal(info.timingByte, byte, `${file} byte 12`);
    assert.match(formatNesRomInfo(info, 'de'), pattern, `${file} DE`);
    assert.match(formatNesRomInfo(info, 'en'), pattern, `${file} EN`);
  }
  // Dendy must be shown as Dendy, never as PAL.
  const dendyInfo = inspectNesRom(romBytes('polycore-timing-dendy.nes'));
  assert.equal(timingText('dendy', 'de'), 'Dendy');
  assert.equal(timingText('dendy', 'en'), 'Dendy');
  assert.doesNotMatch(formatNesRomInfo(dendyInfo, 'en'), /Timing: PAL/);
  assert.doesNotMatch(formatNesRomInfo(dendyInfo, 'de'), /Timing: PAL/);

  // Multi-region (byte 12 = 2) and unknown/reserved bits (fallback NTSC).
  const multi = inspectNesRom(makeInesRom({ mapper: 0, nes2: true, tvCode: 2 }));
  assert.equal(multi.timing, 'multi');
  assert.match(formatNesRomInfo(multi, 'en'), /Timing: NTSC\/PAL \(multi\)/);
  assert.match(formatNesRomInfo(multi, 'de'), /Timing: NTSC\/PAL \(Multi\)/);
  const reserved = inspectNesRom(makeInesRom({ mapper: 0, nes2: true, tvCode: 0x84 }));
  assert.equal(reserved.timing, 'ntsc');
  assert.match(formatNesRomInfo(reserved, 'en'), /Timing: NTSC/);
  // Plain iNES headers have no byte 12 timing or MMC3 revision field.
  assert.equal(inspectNesRom(makeInesRom({ mapper: 0 })).timing, null);
  assert.equal(inspectNesRom(makeInesRom({ mapper: 4, prg: new Uint8Array(32768), chr: new Uint8Array(8192) })).irqRevision, null);

  // NES 2.0 mapper 4: submapper 0/2/3/4 select IRQ revision B/C/MC-ACC/A.
  assert.deepEqual({ ...MMC3_IRQ_REVISIONS }, { 0: 'B', 1: 'B', 2: 'C', 3: 'MC-ACC', 4: 'A', 5: 'B' });
  assert.equal(mmc3IrqRevision(0), 'B');
  assert.equal(mmc3IrqRevision(2), 'C');
  assert.equal(mmc3IrqRevision(3), 'MC-ACC');
  assert.equal(mmc3IrqRevision(4), 'A');
  assert.equal(mmc3IrqRevision(9), 'B', 'unknown submapper falls back to the core standard B');
  const revCases = [
    ['polycore-mmc3-rev-b.nes', 0, 'B', 'MMC3'],
    ['polycore-mmc3-rev-c.nes', 2, 'C', 'MMC3C'],
    ['polycore-mmc3-mcacc.nes', 3, 'MC-ACC', 'MC-ACC'],
    ['polycore-mmc3-rev-a.nes', 4, 'A', 'MMC3A'],
  ];
  for (const [file, submapper, rev, mapperName] of revCases) {
    const info = inspectNesRom(romBytes(file));
    assert.equal(info.mapperId, 4, file);
    assert.equal(info.submapper, submapper, `${file} submapper`);
    assert.equal(info.mapperName, mapperName, `${file} mapper name`);
    assert.equal(info.irqRevision, rev, `${file} IRQ revision`);
    assert.equal(info.unknownSubmapper, false, `${file} known submapper`);
    assert.equal(info.warning, null, `${file} no warning`);
    assert.match(formatNesRomInfo(info, 'de'), new RegExp(`MMC3-IRQ-Revision ${rev}`), `${file} DE`);
    assert.match(formatNesRomInfo(info, 'en'), new RegExp(`MMC3 IRQ revision ${rev}`), `${file} EN`);
    assert.match(formatNesRomInfo(info, 'de'), new RegExp(`Submapper ${submapper}`), `${file} DE submapper`);
  }
  // Real timing ROMs carry mapper 0 and no MMC3 revision; real MMC3 ROMs carry byte-12 NTSC.
  for (const file of ['polycore-timing-ntsc.nes', 'polycore-timing-dendy.nes']) {
    assert.equal(inspectNesRom(romBytes(file)).irqRevision, null, file);
  }
  for (const file of revCases.map(([name]) => name)) {
    const info = inspectNesRom(romBytes(file));
    assert.equal(info.timing, 'ntsc', `${file} byte 12 = 0`);
    assert.match(formatNesRomInfo(info, 'en'), /Timing: NTSC/, file);
  }
  assert.equal(NES_KNOWN_SUBMMAPPERS[4].includes(4), true);
  assert.equal(nesMapperName(4, 2), 'MMC3C');
  assert.equal(nesMapperName(4, 3), 'MC-ACC');
  assert.equal(nesMapperName(4, 4), 'MMC3A');
});
