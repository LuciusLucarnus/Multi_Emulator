// @ts-check
// Complete catalog of the self-made test ROMs in tests/roms/ (NES in the
// root, Game Boy in gb/, SMS/Game Gear in sms/) and the 101 PSX plain-text
// test programs in ROM_CATALOG (group 'psx'): five foundation programs in
// tests/psx/bins/ (path psx/<name>.hex) plus 91 programs in
// tests/psx/programs/ (path psx/programs/<name>.hex): nine round-39 GPU/DMA,
// four round-40 timer/INTC/pad, four round-41 CD-ROM, seven round-42 SPU,
// 26 round-43 GTE, 24 round-44 TLB/Cache, 17 round-45 GTE->GPU 3D. The full
// frontend catalog adds three round-46 and two round-47 debug programs
// (dbg-*.hex), the three round-48 CD-audio/DMA4 programs (cd-xa.hex,
// cd-cdda.hex, dma4.hex), the five round-49 CD data-path/DMA programs
// (edcecc-error.hex, subchannel-q.hex, ring-overflow.hex, dma3.hex,
// dma4-timing.hex), the three round-50 programs (mdec-decode.hex,
// cd-shell-door.hex, memcard-roundtrip.hex), the seven round-51 SMS/GG
// programs (polycore-r51-*) and the three round-51 NES programs
// (polycore-r51-nes2-*), the one round-52 SMS FM program
// (polycore-r52-sms-fm.sms): 342 entries, 112 PSX. Every
// entry has a German and an English label; the quick picker searches both,
// the file name and the system words. scripts/check-rom-catalog.mjs and the
// tests fail if a file in tests/roms/, tests/psx/bins/ or
// tests/psx/programs/ is missing from this list or listed twice.
//
// Round 40/41/42/43/44/45: the three Round 46 and two Round 47 dbg-*.hex
// programs, the three Round 48 CD-audio/DMA4 programs, the five Round 49
// data-path programs, the three Round 50 programs and the ten Round 51
// SMS/GG/NES programs are part of the frontend catalog
// (FRONTEND_ROM_CATALOG, 342 entries, 112 PSX, with an `r50: true` marker on
// the Round 50 entries so the picker switch "R50 programs" can hide them).
// ROM_CATALOG stays the 315 entry base list; scripts/check-rom-catalog.mjs
// attaches PSX_DEBUG_CATALOG, PSX_DEBUG_R47_CATALOG, PSX_CD_AUDIO_CATALOG,
// PSX_ROUND49_CATALOG, PSX_ROUND50_CATALOG, SMS_ROUND51_CATALOG,
// NES_ROUND51_CATALOG and SMS_ROUND52_CATALOG itself when
// `--include-round51 --include-round52` is passed for its CLI check
// (342 = 342, 116 NES, 83 GB, 31 SMS/GG, 112 PSX); the app, picker and
// ROM info use FRONTEND_ROM_CATALOG. The three raw CD test
// images from tests/psx/images/
// for the R41/R48/R49 programs are listed separately in
// FRONTEND_CD_IMAGE_CATALOG (not counted as ROMs; the picker shows them in a
// CD-image section and loads the right image automatically on program start).

import { PSX_GTE_CATALOG } from '../../systems/psx/tools/gte-catalog.js';
import { PSX_MMU_CACHE_CATALOG } from '../../systems/psx/tools/mmu-cache-catalog.js';
import { PSX_GTE_GPU_CATALOG } from '../../systems/psx/tools/gte-gpu-catalog.js';
import { PSX_DEBUG_CATALOG, PSX_DEBUG_R47_CATALOG } from '../../systems/psx/tools/debug-catalog.js';
import { PSX_CD_AUDIO_CATALOG } from '../../systems/psx/tools/cd-audio-catalog.js';
import { PSX_ROUND49_CATALOG } from '../../systems/psx/tools/round49-catalog.js';
import { PSX_ROUND50_CATALOG } from '../../systems/psx/tools/round50-catalog.js';
import { SMS_ROUND51_CATALOG } from '../../systems/sms/tools/round51-catalog.js';
import { SMS_ROUND52_CATALOG } from '../../systems/sms/tools/round52-catalog.js';
import { NES_ROUND51_CATALOG } from '../../systems/nes/tools/round51-catalog.js';
import { PSX_CD_IMAGE_CATALOG } from './psx-adapter.js';
import { ROUND48_ROM_CATALOG } from './round48-catalog.js';

const make = (group, dir, file, de, en = de) => Object.freeze({
  file,
  path: `${dir}${file}`,
  group,
  de,
  en,
});

// Short description for the ROM info line, separate from the picker label.
const summaryText = (de, en = de) => Object.freeze({ de, en });

// NES test ROMs that exercise one specific mapper: mapper ID for the accuracy
// filter (Exact / Partial / Approximate from the mapper table). Other test
// ROMs (bench-style, APU/PPU checks, GB, SMS/GG) count as exact.
const NES_ROM_MAPPERS = Object.freeze({
  'polycore-example.nes': 0,
  'polycore-demo.nes': 0,
  'polycore-action53.nes': 28,
  'polycore-axrom.nes': 7,
  'polycore-bandai-fcg.nes': 16,
  'polycore-bnrom.nes': 34,
  'polycore-camerica.nes': 71,
  'polycore-cheapocabra.nes': 111,
  'polycore-colordreams.nes': 11,
  'polycore-fme7.nes': 69,
  'polycore-fme7-512k.nes': 69,
  'polycore-gxrom.nes': 66,
  'polycore-irem.nes': 78,
  'polycore-mapper105.nes': 105,
  'polycore-mapper113.nes': 113,
  'polycore-mapper115.nes': 115,
  'polycore-mapper118.nes': 118,
  'polycore-mapper119.nes': 119,
  'polycore-mapper15.nes': 15,
  'polycore-mapper18.nes': 18,
  'polycore-mapper180.nes': 180,
  'polycore-mapper185.nes': 185,
  'polycore-mapper206.nes': 206,
  'polycore-mapper22.nes': 22,
  ...Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`polycore-mapper${240 + index}.nes`, 240 + index])),
  'polycore-mapper37.nes': 37,
  'polycore-mapper42.nes': 42,
  'polycore-mapper47.nes': 47,
  'polycore-mapper6.nes': 6,
  'polycore-mapper87.nes': 87,
  'polycore-mapper89.nes': 89,
  'polycore-mapper90.nes': 90,
  'polycore-mapper90b.nes': 90,
  'polycore-mapper93.nes': 93,
  'polycore-mmc1-scroll.nes': 1,
  'polycore-mmc2.nes': 9,
  'polycore-mmc3-4screen.nes': 4,
  'polycore-mmc3.nes': 4,
  'polycore-mmc3-rev-a.nes': 4,
  'polycore-mmc3-rev-b.nes': 4,
  'polycore-mmc3-rev-c.nes': 4,
  'polycore-mmc3-mcacc.nes': 4,
  'polycore-timing-ntsc.nes': 0,
  'polycore-timing-pal.nes': 0,
  'polycore-timing-dendy.nes': 0,
  'polycore-mmc4.nes': 10,
  'polycore-mmc5.nes': 5,
  'polycore-mmc5a.nes': 5,
  'polycore-mmc5-scanline.nes': 5,
  'polycore-mmc5-memory.nes': 5,
  'polycore-mmc5-nametables.nes': 5,
  'polycore-mmc5-graphics.nes': 5,
  'polycore-mmc5-audio.nes': 5,
  'polycore-mmc5-irq.nes': 5,
  'polycore-mmc5-multiplier.nes': 5,
  'polycore-mmc5-savestate.nes': 5,
  'polycore-mmc5-exram-arbitration.nes': 5,
  'polycore-mmc5-exram-subdot.nes': 5,
  'polycore-mmc5-split.nes': 5,
  'polycore-cpu-interrupts.nes': 0,
  'polycore-apu-4015.nes': 0,
  'polycore-mapper19-audio.nes': 19,
  'polycore-namco163-8ch.nes': 19,
  'polycore-namco163.nes': 19,
  'polycore-namco175.nes': 210,
  'polycore-namco340.nes': 210,
  'polycore-nina03.nes': 79,
  'polycore-quattro.nes': 232,
  'polycore-rambo1.nes': 64,
  'polycore-sugar8237.nes': 215,
  'polycore-sunsoft3.nes': 67,
  'polycore-sunsoft4.nes': 68,
  'polycore-tc0190.nes': 33,
  'polycore-tc0690.nes': 48,
  'polycore-unrom512.nes': 30,
  'polycore-vrc1.nes': 75,
  'polycore-vrc2b.nes': 23,
  'polycore-vrc2c.nes': 25,
  'polycore-vrc4.nes': 23,
  'polycore-vrc6.nes': 24,
  'polycore-vrc7.nes': 85,
  'polycore-vrc7-fm.nes': 85,
  'polycore-vrc7b.nes': 85,
  'polycore-mapper247-banking.nes': 247,
});

const nes = (file, de, en = de, extra = {}) => Object.freeze({
  ...make('nes', '', file, de, en),
  mapper: NES_ROM_MAPPERS[file] ?? null,
  ...extra,
});
const gb = (file, de, en = de) => make('gb', 'gb/', file, de, en);
const sms = (file, de, en = de, extra = {}) => Object.freeze({
  ...make('sms', 'sms/', file, de, en),
  ...extra,
});
// Round 32: PSX foundation programs live in tests/psx/bins/; the catalog path
// is psx/<name>.hex and the picker loads them from ../tests/psx/bins/.
const psx = (file, de, en = de, extra = {}) => Object.freeze({
  ...make('psx', 'psx/', file, de, en),
  ...extra,
});
// Round 33: the nine round-39 GPU/DMA programs live in tests/psx/programs/;
// the catalog path is psx/programs/<name>.hex and the picker routes them to
// ../tests/psx/programs/.
const psxProgram = (file, de, en = de, extra = {}) => Object.freeze({
  ...make('psx', 'psx/programs/', file, de, en),
  ...extra,
});

export const ROM_CATALOG = Object.freeze([
  // ----------------------------------------------------------------- NES (113)
  nes('polycore-example.nes', 'Beispiel · NROM, bewegte Kugel + Sprite-0-Split', 'Example · NROM, moving ball + sprite 0 split'),
  nes('polycore-demo.nes', 'Demo · NROM-Demospiel', 'Demo · NROM demo game'),
  nes('polycore-round11.nes', 'Runde 11 · OAMADDR-Refresh, Sprite-0, Scroll', 'Round 11 · OAMADDR refresh, sprite 0, scroll'),
  nes('polycore-round12.nes', 'Runde 12 · PPU-Konflikte, DMC, Zapper', 'Round 12 · PPU conflicts, DMC, Zapper'),
  nes('polycore-apu-timing.nes', 'APU-Timing · Frame-/DMC-IRQ, Length/Sweep', 'APU timing · frame/DMC IRQ, length/sweep'),
  nes('polycore-sprite0.nes', 'Sprite-0-Hit', 'Sprite 0 hit'),
  nes('polycore-scroll-y.nes', 'Vertikales Scrollen über 240 Zeilen', 'Vertical scroll past 240 lines'),
  nes('polycore-apu27.nes', 'Runde 27 · APU-Frame-Counter, Länge, Dreieck', 'Round 27 · APU frame counter, length, triangle'),
  nes('polycore-input27.nes', 'Runde 27 · Four Score, Zapper', 'Round 27 · Four Score, Zapper'),
  nes('polycore-savestate-midframe.nes',
    'Save-State · Mitten im Frame (Sprite-0, Scroll, OAM-DMA)',
    'Save state · mid-frame (sprite 0, scroll, OAM DMA)',
    { topic: 'savestate', summary: summaryText(
      'NROM: Sprite-0-Split, Mid-Frame-Scroll- und PPUADDR-Writes, OAM-DMA und Puls-Ton für einen Save-State mitten in einer sichtbaren Zeile.',
      'NROM: sprite 0 split, mid-frame scroll and PPUADDR writes, OAM DMA and pulse tone for a save state in the middle of a visible scanline.') }),
  nes('polycore-savestate-dmc.nes',
    'Save-State · Mitten im DMC-Sample',
    'Save state · mid-DMC sample',
    { topic: 'savestate', summary: summaryText(
      'NROM: loopender 65-Byte-DMC-Rampen-Sample mit Puls-Sweep/Envelope, Dreieck, Noise und RC-Filter für einen Save-State mitten im Sample.',
      'NROM: looping 65-byte DMC ramp sample with pulse sweep/envelope, triangle, noise and RC filter for a save state in the middle of a sample.') }),
  nes('polycore-savestate-irq.nes',
    'Save-State · Offener Mapper-IRQ (MMC3)',
    'Save state · pending mapper IRQ (MMC3)',
    { topic: 'savestate', summary: summaryText(
      'MMC3: kontinuierlicher Scanline-IRQ mit Reload/Ack, CHR-Bankwechsel, Scrollen und Puls-Ton für einen Save-State bei offenem IRQ.',
      'MMC3: continuous scanline IRQ with reload/ack, CHR banking, scrolling and pulse tone for a save state with a pending IRQ.') }),
  nes('polycore-action53.nes', 'Mapper 28 · Action 53'),
  nes('polycore-axrom.nes', 'Mapper 7 · AxROM'),
  nes('polycore-bandai-fcg.nes', 'Mapper 16 · Bandai FCG'),
  nes('polycore-bnrom.nes', 'Mapper 34 · BNROM / NINA-001'),
  nes('polycore-camerica.nes', 'Mapper 71 · Camerica'),
  nes('polycore-cheapocabra.nes', 'Mapper 111 · Cheapocabra'),
  nes('polycore-colordreams.nes', 'Mapper 11 · Color Dreams'),
  nes('polycore-dmc.nes', 'DMC · Direktlast, IRQ, Sample-Ende', 'DMC · direct load, IRQ, sample end'),
  nes('polycore-fme7.nes', 'Mapper 69 · Sunsoft FME-7'),
  nes('polycore-fme7-512k.nes', 'Mapper 69 · FME-7 512 KiB (kein 5B-Audio)', 'Mapper 69 · FME-7 512 KiB (no 5B audio)'),
  nes('polycore-frameirq.nes', 'APU-Frame-IRQ', 'APU frame IRQ'),
  nes('polycore-gxrom.nes', 'Mapper 66 · GxROM'),
  nes('polycore-irem.nes', 'Mapper 78 · Irem'),
  nes('polycore-mapper105.nes', 'Mapper 105 · NES-EVENT'),
  nes('polycore-mapper113.nes', 'Mapper 113 · HES NTD-8'),
  nes('polycore-mapper115.nes', 'Mapper 115 · Kasheng SFC'),
  nes('polycore-mapper118.nes', 'Mapper 118 · TxSROM/TLSROM'),
  nes('polycore-mapper119.nes', 'Mapper 119 · TQROM'),
  nes('polycore-mapper15.nes', 'Mapper 15 · K-1029/K-1030P (100-in-1)'),
  nes('polycore-mapper18.nes', 'Mapper 18 · Jaleco SS88006'),
  nes('polycore-mapper180.nes', 'Mapper 180 · inverted UxROM'),
  nes('polycore-mapper185.nes', 'Mapper 185 · CNROM copy protection'),
  nes('polycore-mapper206.nes', 'Mapper 206 · Namco 118 (DxROM)'),
  nes('polycore-mapper22.nes', 'Mapper 22 · VRC2a'),
  nes('polycore-mapper240.nes', 'Mapper 240 · CnE multicart'),
  nes('polycore-mapper241.nes', 'Mapper 241 · BxROM (WRAM)'),
  nes('polycore-mapper242.nes', 'Mapper 242 · Address-latch multicart (UNL-43272)'),
  nes('polycore-mapper243.nes', 'Mapper 243 · Sachen SA-020A'),
  nes('polycore-mapper244.nes', 'Mapper 244 · C&E Decathlon'),
  nes('polycore-mapper245.nes', 'Mapper 245 · Waixing F003'),
  nes('polycore-mapper246.nes', 'Mapper 246 · C&E G0151-1'),
  nes('polycore-mapper247.nes', 'Mapper 247 · Multicart (undocumented)'),
  nes('polycore-mapper247-banking.nes',
    'Mapper · 247 Banking/PRG-RAM (Fallback)',
    'Mapper · 247 banking/PRG RAM (fallback)',
    { topic: 'mapper', summary: summaryText(
      'Mapper-247-Fallback: alle vier 32-KiB-PRG- und 8-KiB-CHR-Bänke, Nibble-Wrap und 8 KiB PRG-RAM.',
      'Mapper 247 fallback: all four 32 KiB PRG and 8 KiB CHR banks, nibble wrap and 8 KiB PRG RAM.') }),
  nes('polycore-mapper248.nes', 'Mapper 248 · Kasheng SFC (115 alias)'),
  nes('polycore-mapper249.nes', 'Mapper 249 · Waixing T9552'),
  nes('polycore-mapper250.nes', 'Mapper 250 · Nitra multicart'),
  nes('polycore-mapper251.nes', 'Mapper 251 · GA23C'),
  nes('polycore-mapper252.nes', 'Mapper 252 · Waixing VRC4e (CHR pages 6/7)'),
  nes('polycore-mapper253.nes', 'Mapper 253 · Waixing VRC4e (CHR pages 4/5)'),
  nes('polycore-mapper254.nes', 'Mapper 254 · BTL Pikachu Y2K'),
  nes('polycore-mapper255.nes', 'Mapper 255 · 110-in-1'),
  nes('polycore-mapper255-ram.nes', 'Mapper 255 · 74\'670-RAM'),
  nes('polycore-mapper37.nes', 'Mapper 37 · MMC3 Multicart'),
  nes('polycore-mapper42.nes', 'Mapper 42 · FDS conversion'),
  nes('polycore-mapper47.nes', 'Mapper 47 · MMC3 Multicart'),
  nes('polycore-mapper6.nes', 'Mapper 6 · MMC3 clone'),
  nes('polycore-mapper87.nes', 'Mapper 87 · Jaleco J87'),
  nes('polycore-mapper89.nes', 'Mapper 89 · Sunsoft-2 (Sunsoft-3)'),
  nes('polycore-mapper90.nes', 'Mapper 90 · J.Y. Company ASIC'),
  nes('polycore-mapper90b.nes', 'Mapper 90 · Outer-CHR/MMC4-Latches'),
  nes('polycore-mapper93.nes', 'Mapper 93 · Sunsoft-2 (Sunsoft-3R)'),
  nes('polycore-mmc1-scroll.nes', 'MMC1 · Scrollen mit Bankwechsel', 'MMC1 · scrolling with bank switching'),
  nes('polycore-mmc2.nes', 'Mapper 9 · MMC2'),
  nes('polycore-mmc3-4screen.nes', 'Mapper 4 · MMC3 4-Screen'),
  nes('polycore-mmc3.nes', 'MMC3 · Bankwechsel und Scanline-IRQ', 'MMC3 · banking and scanline IRQ', { keywords: 'mmc3 a12 a12-trace irq counter prescaler latch reload' }),
  nes('polycore-mmc4.nes', 'Mapper 10 · MMC4'),
  nes('polycore-mmc5.nes', 'MMC5 · ExRAM, Split, IRQ, PCM'),
  nes('polycore-mmc5a.nes', 'MMC5A · Submapper 1', 'MMC5A · submapper 1',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 1 (MMC5A): $5207–$520A-Pins, $5800–$5BFF-Funktions-Strobes und 16-Bit-CPU-Timer; Pin-Eingänge über setMmc5aPinInputs, externe Board-Verdrahtung bleibt offen (Hinweis, kein Fehler).',
      'NES 2.0, submapper 1 (MMC5A): $5207–$520A pins, $5800–$5BFF function strobes and 16-bit CPU timer; pin inputs via setMmc5aPinInputs, external board wiring remains open (note, not an error).') }),
  nes('polycore-mmc5-scanline.nes', 'MMC5 · Scanline-Erkennung (echte PPU-Reads)', 'MMC5 · scanline detection (real PPU reads)'),
  nes('polycore-mapper19-audio.nes', 'Mapper 19 · Namco 163 Pin22/Audio-Update', 'Mapper 19 · Namco 163 pin22/audio update'),
  nes('polycore-namco163-8ch.nes', 'Mapper 19.5 · Namco 163 8ch (+18 dB)'),
  nes('polycore-namco163.nes', 'Mapper 19 · Namco 163'),
  nes('polycore-namco175.nes', 'Mapper 210 · Namco 175'),
  nes('polycore-namco340.nes', 'Mapper 210 · Namco 340'),
  nes('polycore-nina03.nes', 'Mapper 79 · NINA-03/06'),
  nes('polycore-ppuedge.nes', 'PPU-Randfälle · Sprite-0 links, Graustufen, Open Bus', 'PPU edge cases · left sprite 0, grayscale, open bus'),
  nes('polycore-quattro.nes', 'Mapper 232 · Codemasters Quattro'),
  nes('polycore-rambo1.nes', 'Mapper 64 · Tengen RAMBO-1'),
  nes('polycore-sugar8237.nes', 'Mapper 215 · Sugar Softec UNL-8237'),
  nes('polycore-sunsoft3.nes', 'Mapper 67 · Sunsoft-3'),
  nes('polycore-sunsoft4.nes', 'Mapper 68 · Sunsoft-4'),
  nes('polycore-tc0190.nes', 'Mapper 33 · Taito TC0190'),
  nes('polycore-tc0690.nes', 'Mapper 48 · Taito TC0690'),
  nes('polycore-unrom512.nes', 'Mapper 30 · UNROM 512'),
  nes('polycore-vrc1.nes', 'Mapper 75 · VRC1'),
  nes('polycore-vrc2b.nes', 'Mapper 23.3 · VRC2b'),
  nes('polycore-vrc2c.nes', 'Mapper 25.3 · VRC2c'),
  nes('polycore-vrc4.nes', 'Mapper 23 · VRC4'),
  nes('polycore-vrc6.nes', 'Mapper 24 · VRC6a'),
  nes('polycore-vrc7.nes', 'Mapper 85 · VRC7'),
  nes('polycore-vrc7-fm.nes',
    'Audio/OPLL · VRC7a OPLL-FM (6 Kanäle)',
    'Audio/OPLL · VRC7a OPLL FM (6 channels)',
    { topic: 'audio', summary: summaryText(
      'Mapper 85, Submapper 2 (VRC7a): OPLL-Kern mit sechs FM-Kanälen, Built-in- und Custom-Patches, Feedback, Lautstärke, Key-off/on und $0F-Testregister.',
      'Mapper 85, submapper 2 (VRC7a): OPLL core with six FM channels, built-in and custom patches, feedback, volume, key off/on and the $0F test register.') }),
  nes('polycore-vrc7b.nes', 'Mapper 85 · VRC7b (Submapper 1, stumm)', 'Mapper 85 · VRC7b (submapper 1, silent)'),
  nes('polycore-mmc3-rev-a.nes',
    'MMC3-IRQ · Revision A (MMC3A, alter IRQ-Stil)',
    'MMC3 IRQ · revision A (MMC3A, old-style IRQ)',
    { topic: 'mmc3', summary: summaryText(
      'NES 2.0, Submapper 4 (NEC MMC3A): Scanline-IRQ im alten Stil ($C001 OR $F0, Latch 0 löst nur einmal aus), PRG-/CHR-Banking, Mirroring und Puls-Ton.',
      'NES 2.0, submapper 4 (NEC MMC3A): scanline IRQ in old style ($C001 OR $F0, latch 0 fires only once), PRG/CHR banking, mirroring and pulse tone.') }),
  nes('polycore-mmc3-rev-b.nes',
    'MMC3-IRQ · Revision B (MMC3B, neuer IRQ-Stil)',
    'MMC3 IRQ · revision B (MMC3B, new-style IRQ)',
    { topic: 'mmc3', summary: summaryText(
      'NES 2.0, Submapper 0 (Sharp MMC3B): Scanline-IRQ im neuen Stil (wiederholt bei Latch 0), Reload-Lockout, PRG-/CHR-Banking, Puls-Ton.',
      'NES 2.0, submapper 0 (Sharp MMC3B): scanline IRQ in new style (repeats with latch 0), reload lockout, PRG/CHR banking, pulse tone.') }),
  nes('polycore-mmc3-rev-c.nes',
    'MMC3-IRQ · Revision C (MMC3C, festes Mirroring)',
    'MMC3 IRQ · revision C (MMC3C, hard-wired mirroring)',
    { topic: 'mmc3', summary: summaryText(
      'NES 2.0, Submapper 2 (MMC3C): feste Header-Spiegelung, $A000-Writes (auch Bit 3) werden ignoriert, Scanline-IRQ, Banking und Puls-Ton.',
      'NES 2.0, submapper 2 (MMC3C): fixed header mirroring, $A000 writes (including bit 3) are ignored, scanline IRQ, banking and pulse tone.') }),
  nes('polycore-mmc3-mcacc.nes',
    'MMC3-IRQ · MC-ACC (A12-Prescaler, ÷8)',
    'MMC3 IRQ · MC-ACC (A12 prescaler, ÷8)',
    { topic: 'mmc3', summary: summaryText(
      'NES 2.0, Submapper 3 (Acclaim MC-ACC): IRQ auf A12-Fallflanken mit ÷8-Prescaler, $C001 setzt den Prescaler zurück, Banking und Puls-Ton.',
      'NES 2.0, submapper 3 (Acclaim MC-ACC): IRQ on A12 falling edges with a ÷8 prescaler, $C001 resets the prescaler, banking and pulse tone.') }),
  nes('polycore-timing-ntsc.nes',
    'Timing · NTSC (Byte 12 = 0)',
    'Timing · NTSC (byte 12 = 0)',
    { topic: 'timing', summary: summaryText(
      'NES 2.0, Byte 12 = 0: NTSC-Takt (29780,7 CPU-Zyklen/Frame, 262 Zeilen); NMI-Frame-Zähler mit Sample-Speicher $30–$6F.',
      'NES 2.0, byte 12 = 0: NTSC timing (29780.7 CPU cycles/frame, 262 lines); NMI frame counter with sample buffer $30–$6F.') }),
  nes('polycore-timing-pal.nes',
    'Timing · PAL (Byte 12 = 1)',
    'Timing · PAL (byte 12 = 1)',
    { topic: 'timing', summary: summaryText(
      'NES 2.0, Byte 12 = 1: PAL-Takt (33247,5 CPU-Zyklen/Frame, 312 Zeilen, 3,2 PPU-Dots/CPU-Zyklus); NMI-Frame-Zähler mit Sample-Speicher.',
      'NES 2.0, byte 12 = 1: PAL timing (33247.5 CPU cycles/frame, 312 lines, 3.2 PPU dots/CPU cycle); NMI frame counter with sample buffer.') }),
  nes('polycore-timing-dendy.nes',
    'Timing · Dendy (Byte 12 = 3, 35464 Zyklen/Frame)',
    'Timing · Dendy (byte 12 = 3, 35464 cycles/frame)',
    { topic: 'timing', summary: summaryText(
      'NES 2.0, Byte 12 = 3: Dendy-Takt (35464 CPU-Zyklen/Frame, 312 Zeilen, VBlank/NMI erst ab Scanline 291); NMI-Frame-Zähler mit Sample-Speicher.',
      'NES 2.0, byte 12 = 3: Dendy timing (35464 CPU cycles/frame, 312 lines, VBlank/NMI only from scanline 291); NMI frame counter with sample buffer.') }),
  nes('polycore-mmc5-memory.nes',
    'MMC5 · Speicher (PRG-/CHR-Modi, ExRAM)',
    'MMC5 · memory (PRG/CHR modes, ExRAM)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: PRG-Modi 0–3, 64 KiB PRG-RAM mit Schreibschutz ($5102/$5103) und Bank $5113, CHR-Modi 0–3 mit $5130 sowie ExRAM-Zugriff (Modi 2/3).',
      'NES 2.0, submapper 0: PRG modes 0–3, 64 KiB PRG RAM with write protection ($5102/$5103) and $5113 banking, CHR modes 0–3 with $5130, and ExRAM access (modes 2/3).') }),
  nes('polycore-mmc5-nametables.nes',
    'MMC5 · Nametables, Fill und Extended Attributes',
    'MMC5 · nametables, fill and extended attributes',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: vier Nametable-Quellen über $5105 (CIRAM 0/1, ExRAM, Fill), Fill-Tile $5106/Fill-Palette $5107 und Extended Attributes pro 8×8-Tile.',
      'NES 2.0, submapper 0: four nametable sources via $5105 (CIRAM 0/1, ExRAM, fill), fill tile $5106/fill palette $5107, and extended attributes per 8×8 tile.') }),
  nes('polycore-mmc5-graphics.nes',
    'MMC5 · Grafik (8×16-Sprites, Vertical Split)',
    'MMC5 · graphics (8×16 sprites, vertical split)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: 8×16-Sprites über $5120–$5127, Right-Side-Split ab Tile 16 mit Split-Scroll $5201 und CL-Split-CHR-Bank $5202.',
      'NES 2.0, submapper 0: 8×16 sprites via $5120–$5127, right-side split from tile 16 with split scroll $5201 and CL split CHR bank $5202.') }),
  nes('polycore-mmc5-audio.nes',
    'MMC5 · Audio (Pulse, PCM)',
    'MMC5 · audio (pulses, PCM)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: zwei MMC5-Pulse mit Frame-Sequencer, PCM-DAC über $5010/$5011 (Write-/Read-Mode), PCM-IRQ und $5015-Status; Pulse invertiert und PCM 2× linear (belegt), analoges Audio-Netz nicht modelliert (Hinweis).',
      'NES 2.0, submapper 0: two MMC5 pulses with frame sequencer, PCM DAC via $5010/$5011 (write/read mode), PCM IRQ and $5015 status; pulses inverted and PCM 2× linear (documented), analog audio network not modelled (note).') }),
  nes('polycore-mmc5-irq.nes',
    'MMC5 · Scanline-IRQ ($5203/$5204)',
    'MMC5 · scanline IRQ ($5203/$5204)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: Scanline-Ziel $5203, IRQ-Pending und In-Frame aus $5204 mit Read-Clear, PPU-Nametable-Snoop und NMI-Gegentest.',
      'NES 2.0, submapper 0: scanline target $5203, IRQ pending and in-frame from $5204 with read-clear, PPU nametable snoop and NMI counter-check.') }),
  nes('polycore-mmc5-multiplier.nes',
    'MMC5 · Multiplier und $5204 Read-Clear',
    'MMC5 · multiplier and $5204 read-clear',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: 8×8→16-Multiplier über $5205/$5206 (173×211, $FFFF, Nullfall) und $5204-Bit-7-Pending/Clear mit In-Frame-Bit.',
      'NES 2.0, submapper 0: 8×8→16 multiplier via $5205/$5206 (173×211, $FFFF, zero case) and $5204 bit 7 pending/clear with the in-frame bit.') }),
  nes('polycore-mmc5-savestate.nes',
    'MMC5 · Save-State (Split, CHR, IRQ, Audio)',
    'MMC5 · save state (split, CHR, IRQ, audio)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: laufender Right-Side-Split, CHR-Bankwechsel, Scanline-IRQ, PRG-RAM-Zähler und Pulse/PCM für Save-State-Roundtrips mit NES2-Mapperblock (MMC5 v1).',
      'NES 2.0, submapper 0: live right-side split, CHR banking, scanline IRQ, PRG RAM counter and pulse/PCM for save-state round trips with the NES2 mapper block (MMC5 v1).') }),
  nes('polycore-mmc5-exram-arbitration.nes',
    'MMC5 · ExRAM-Arbitration (Modus 0/1 vs. 2/3)',
    'MMC5 · ExRAM arbitration (mode 0/1 vs. 2/3)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: CPU-ExRAM-Writes gegen PPU-Attribut-Fetches; im Gleichtakt gewinnt Modus 0/1 (CPU) bzw. Modus 2/3 (PPU), das Ergebnis erscheint grün oder rot auf dem Schirm.',
      'NES 2.0, submapper 0: CPU ExRAM writes against PPU attribute fetches; on a same-dot conflict mode 0/1 (CPU) or mode 2/3 (PPU) wins, and the result appears green or red on screen.') }),
  nes('polycore-mmc5-split.nes',
    'MMC5 · Split-Fetch (Grenze, Fine-X, Scroll)',
    'MMC5 · split fetch (boundary, fine X, scroll)',
    { topic: 'mmc5', summary: summaryText(
      'NES 2.0, Submapper 0: zehn Split-Konfigurationen prüfen die Grenze x = 8·T − (SCX & 7), linke/rechte Seite, Coarse-/Fine-X, Prefetch und Scroll-Wrap 239→0.',
      'NES 2.0, submapper 0: ten split configurations check the boundary x = 8·T − (SCX & 7), left/right side, coarse/fine X, prefetch and scroll wrap 239→0.') }),
  nes('polycore-mmc5-exram-subdot.nes',
    'Runde 36/37 · MMC5 ExRAM-Sub-Dot & Same-Dot',
    'Round 36/37 · MMC5 ExRAM sub-dot & same-dot',
    { topic: 'mmc5', keywords: 'r36 r37 round 36 37 mmc5 exram subdot sub-dot same-dot arbitration conflict cpu ppu pending writes mode 0 2 fetch dot delay',
      summary: summaryText(
        'NES 2.0, Submapper 0 (MMC5): 8 Mode-0- und 8 Mode-2-Konfigurationen prüfen ExRAM-Sub-Dot-Hiding über 16 Dot-Offsets und die Same-Dot-Arbitration (Modus 0/1 CPU, Modus 2/3 PPU); Runde 37 justiert die Mode-0-Verzögerung auf den PPU-Fetch-Dot (CPU gewinnt).',
        'NES 2.0, submapper 0 (MMC5): 8 mode-0 and 8 mode-2 configurations check ExRAM sub-dot hiding over 16 dot offsets and same-dot arbitration (mode 0/1 CPU, mode 2/3 PPU); round 37 retunes the mode-0 delay to the PPU fetch dot (CPU wins).') }),
  nes('polycore-cpu-interrupts.nes',
    'Runde 36/37 · CPU-Interrupts, illegale Opcodes & Reset',
    'Round 36/37 · CPU interrupts, illegal opcodes & reset',
    { keywords: 'r36 r37 round 36 37 cpu 6502 interrupts irq nmi brk poll delay plp cli sei hijack bfh reset cyclebase illegal opcodes lxa ane arr sha shx shy tas rw',
      summary: summaryText(
        'NROM: 6502-Interrupts mit NMI, IRQ, BRK, NMI-Hijack und dem um eine Instruktion verzögerten IRQ-Poll nach PLP/SEI/CLI (irqPollDelayed); Runde 37 ergänzt die 7-Zyklus-Reset-Sequenz (SP $FD, cycleBase 7) sowie LXA/ANE/ARR/SBC $EB/SHA/SHX/SHY/TAS-Marker.',
        'NROM: 6502 interrupts with NMI, IRQ, BRK, NMI hijack and the one-instruction-delayed IRQ poll after PLP/SEI/CLI (irqPollDelayed); round 37 adds the 7-cycle reset sequence (SP $FD, cycleBase 7) and LXA/ANE/ARR/SBC $EB/SHA/SHX/SHY/TAS markers.') }),
  nes('polycore-apu-4015.nes',
    'Runde 36/37 · APU $4015 (Status-Projektion)',
    'Round 36/37 · APU $4015 (status projection)',
    { keywords: 'r36 r37 round 36 37 apu 4015 frame irq reads conflict triangle dmc status length projection shadow 29829',
      summary: summaryText(
        'NROM: $4015-Statuslesen am exakten Lesezyklus mit Frame-IRQ-Flag, geplanten Leseconflicts (frameStatusReads), Length-Zählern, DMC-Schatten und Triangle-DAC-Halt; Runde 37 prüft Reads bei 29829/29835/29847 ($40/$40/$00).',
        'NROM: $4015 status reads at the exact read cycle with the frame IRQ flag, scheduled read conflicts (frameStatusReads), length counters, DMC shadow and triangle DAC hold; round 37 checks reads at 29829/29835/29847 ($40/$40/$00).') }),

  // ------------------------------------------------------------ Game Boy (83)
  gb('apu_amp_lfsr_test.gb', 'APU · CH2/CH4 Amplitude und LFSR', 'APU · CH2/CH4 amplitude and LFSR'),
  gb('apu_quirks_test.gb', 'APU · Eigenheiten', 'APU · quirks'),
  gb('apu_round18_test.gb', 'Runde 18 · APU', 'Round 18 · APU'),
  gb('apu_round21_test.gb', 'Runde 21 · APU', 'Round 21 · APU'),
  gb('apu_round25_test.gb', 'Runde 25 · APU', 'Round 25 · APU'),
  gb('apu_test.gb', 'APU · Grundfunktionen', 'APU · basics'),
  gb('audio_wave_test.gb', 'CH3 · Wave-RAM', 'CH3 · wave RAM'),
  gb('boot_state_test.gb', 'Startzustand nach dem Boot', 'State after boot'),
  gb('camera_grid_round23_test.gb', 'Runde 23 · Camera-Grid', 'Round 23 · Camera grid'),
  gb('camera_round22_test.gb', 'Runde 22 · Camera-Sensor', 'Round 22 · Camera sensor'),
  gb('camera_scene_round24_test.gb', 'Runde 24 · Camera-Sensor/Dither', 'Round 24 · Camera sensor/dither'),
  gb('camera_test.gb', 'Game Boy Camera'),
  gb('cgb_attr_test.gb', 'CGB · Tile-Attribute', 'CGB · tile attributes'),
  gb('cgb_basic.gb', 'CGB · Farbtest', 'CGB · colour test'),
  gb('cgb_dma_corners_test.gb', 'Runde 15 · CGB-DMA-Randfälle', 'Round 15 · CGB DMA corners'),
  gb('cgb_palette_test.gb', 'CGB · Paletten-RAM', 'CGB · palette RAM'),
  gb('cgb_priority_lcdc0_test.gb', 'CGB · Prioritäten bei LCDC.0 = 0', 'CGB · priorities with LCDC.0 = 0'),
  gb('cgb_priority_test.gb', 'CGB · Prioritäten', 'CGB · priorities'),
  gb('cgb_round21_test.gb', 'Runde 21 · CGB', 'Round 21 · CGB'),
  gb('dma_bus_test.gb', 'OAM-DMA · Busverhalten', 'OAM DMA · bus behaviour'),
  gb('dma_corners_test.gb', 'Runde 15 · OAM-DMA-Randfälle', 'Round 15 · OAM DMA corners'),
  gb('dmg_basic.gb', 'DMG · einfaches Testbild', 'DMG · basic test screen'),
  gb('double_speed_round25_test.gb', 'Runde 25 · Doppeltempo-Umschaltung', 'Round 25 · double-speed switch'),
  gb('double_speed_test.gb', 'CGB · Doppeltempo', 'CGB · double speed'),
  gb('gbc_quality_test.gb', 'CGB · Farbkorrektur und Qualität', 'CGB · colour correction and quality'),
  gb('hdma_gdma_test.gb', 'CGB · HDMA und GDMA'),
  gb('huc1_round21_test.gb', 'Runde 21 · HuC1', 'Round 21 · HuC1'),
  gb('huc1_test.gb', 'HuC1'),
  gb('huc3_ir_round23_test.gb', 'Runde 23 · HuC3-IR-Register', 'Round 23 · HuC3 IR register'),
  gb('huc3_round22_test.gb', 'Runde 22 · HuC3-IR', 'Round 22 · HuC3 IR'),
  gb('huc3_test.gb', 'HuC3'),
  gb('ir_test.gb', 'Infrarot-Port', 'Infrared port'),
  gb('ir_timing_test.gb', 'Runde 22 · IR-Timing', 'Round 22 · IR timing'),
  gb('joypad_corners_test.gb', 'Runde 15 · Joypad-Randfälle', 'Round 15 · joypad corners'),
  gb('lcd_glitch_test.gb', 'LCD · Ein-/Aus-Glitch', 'LCD · on/off glitch'),
  gb('link_echo_cgb_master.gb', 'Link-Echo (CGB) · Master'),
  gb('link_echo_cgb_slave.gb', 'Link-Echo (CGB) · Slave'),
  gb('link_echo_master.gb', 'Link-Echo · Master'),
  gb('link_echo_slave.gb', 'Link-Echo · Slave'),
  gb('link_stream_master.gb', 'Link-Stream · Master'),
  gb('link_stream_slave.gb', 'Link-Stream · Slave'),
  gb('lyc_vblank_test.gb', 'Runde 14 · LYC/VBlank', 'Round 14 · LYC/VBlank'),
  gb('mbc1_2x512_test.gb', 'Runde 16 · MBC1-Varianten', 'Round 16 · MBC1 variants'),
  gb('mbc1_round21_test.gb', 'Runde 21 · MBC1', 'Round 21 · MBC1'),
  gb('mbc1_test.gb', 'MBC1 · Grundfunktionen', 'MBC1 · basics'),
  gb('mbc1m_test.gb', 'MBC1M · Multicart-Layout', 'MBC1M · multicart layout'),
  gb('mbc2_round21_test.gb', 'Runde 21 · MBC2', 'Round 21 · MBC2'),
  gb('mbc2_test.gb', 'MBC2'),
  gb('mbc30_crystal_test.gb', 'Runde 24 · MBC30-Grenzfall (2 MiB, 64 KiB RAM)', 'Round 24 · MBC30 boundary (2 MiB, 64 KiB RAM)'),
  gb('mbc30_test.gb', 'Runde 22 · MBC30-Erkennung', 'Round 22 · MBC30 detection'),
  gb('mbc3_guard_test.gb', 'Runde 24 · MBC3-Grenzfall (kein MBC30)', 'Round 24 · MBC3 boundary (not MBC30)'),
  gb('mbc3_rtc_test.gb', 'MBC3 · RTC'),
  gb('mbc3_test.gb', 'MBC3'),
  gb('mbc5_large_test.gb', 'MBC5 · großer ROM', 'MBC5 · large ROM'),
  gb('mbc5_round21_test.gb', 'Runde 21 · MBC5', 'Round 21 · MBC5'),
  gb('mbc5_test.gb', 'MBC5'),
  gb('mbc6_test.gb', 'MBC6 · Flash'),
  gb('mbc7_edge_test.gb', 'MBC7 · Randfälle', 'MBC7 · edge cases'),
  gb('mbc7_test.gb', 'MBC7 · Sensor/EEPROM'),
  gb('mmm01_lock_test.gb', 'MMM01 · Lock'),
  gb('mmm01_test.gb', 'MMM01'),
  gb('oam_bug_test.gb', 'OAM-Bug'),
  gb('oam_dma_test.gb', 'OAM-DMA'),
  gb('ppu_fifo_test.gb', 'PPU · Pixel-FIFO/Fetcher', 'PPU · pixel FIFO/fetcher'),
  gb('ppu_round16_test.gb', 'Runde 16 · PPU', 'Round 16 · PPU'),
  gb('ppu_round21_test.gb', 'Runde 21 · PPU', 'Round 21 · PPU'),
  gb('ppu_stat_test.gb', 'PPU · STAT und LY/LYC', 'PPU · STAT and LY/LYC'),
  gb('ppu_timing_test.gb', 'PPU-Timing', 'PPU timing'),
  gb('ram16_test.gb', 'Runde 16 · RAM-Header', 'Round 16 · RAM header'),
  gb('rumble_test.gb', 'Rumble-Motor', 'Rumble motor'),
  gb('serial_link_master.gb', 'Serial-Link · Master'),
  gb('serial_link_slave.gb', 'Serial-Link · Slave'),
  gb('sgb_round16_test.gb', 'Runde 16 · SGB-Befehle', 'Round 16 · SGB commands'),
  gb('sgb_obj_round23_test.gb', 'Runde 23 · SGB-Objekte', 'Round 23 · SGB objects'),
  gb('sgb_round22_test.gb', 'Runde 22 · SGB-Ausbau', 'Round 22 · SGB expansion'),
  gb('sgb_test.gb', 'Super Game Boy'),
  gb('stop_test.gb', 'STOP-Befehl', 'STOP instruction'),
  gb('tama5_round22_test.gb', 'Runde 22 · TAMA5-Timer/Alarm', 'Round 22 · TAMA5 timer/alarm'),
  gb('tama5_test.gb', 'TAMA5'),
  gb('tilt_round23_test.gb', 'Runde 23 · Tilt-Skala/Latch', 'Round 23 · Tilt scale/latch'),
  gb('tilt_test.gb', 'Runde 22 · Tilt-Modell', 'Round 22 · Tilt model'),
  gb('timer_corners_test.gb', 'Runde 14 · Timer-Randfälle', 'Round 14 · timer corners'),
  gb('timing_test.gb', 'CPU-/Timer-Timing', 'CPU/timer timing'),

  // ---------------------------------------------------------- SMS/GG (23)
  sms('polycore-gg-demo.gg', 'Game-Gear-Demo · Sprite, Eingabe, Start-NMI', 'Game Gear demo · sprite, input, start NMI'),
  sms('polycore-gg-sound.gg', 'Game Gear · Stereo-PSG'),
  sms('polycore-mapper-test.sms', 'SMS · Sega-Mapper-Test', 'SMS · Sega mapper test'),
  sms('polycore-sms-demo.sms', 'SMS-Demo · Sprite, Eingabe, Pause-NMI', 'SMS demo · sprite, input, pause NMI'),
  sms('polycore-sms-psg-ramp.sms', 'SMS · PSG-Lautstärkerampe', 'SMS · PSG volume ramp'),
  sms('polycore-sms-sound.sms', 'SMS · PSG-Ton', 'SMS · PSG sound'),
  sms('polycore-sms-vdp.sms', 'SMS · VDP-Test (Mode 4, Scroll, IRQ)', 'SMS · VDP test (Mode 4, scroll, IRQ)'),
  sms('polycore-r35-vdp-line-irq.sms',
    'Runde 35 · VDP-Zeilen-IRQ (Zähler, 316-Dot-Verzögerung)',
    'Round 35 · VDP line IRQ (counter, 316-dot delay)',
    { keywords: 'r35 vdp line irq zeilen irq zähler verzögerung delay 316 reload r10 vblank pending int z80',
      summary: summaryText(
        'SMS: Zeilen-IRQ-Zähler mit Reload R10 und 316-Dot-Verzögerung, VBlank- und Line-Pending-Flags sowie die IRQ-Leitung des Z80.',
        'SMS: line IRQ counter with R10 reload and 316-dot delay, VBlank and line pending flags and the Z80 IRQ line.') }),
  sms('polycore-r35-vdp-flags.sms',
    'Runde 35 · VDP-Flags (Sprite-Overflow, Kollision)',
    'Round 35 · VDP flags (sprite overflow, collision)',
    { keywords: 'r35 vdp flags status overflow collision kollision sprite limit latch readStatus',
      summary: summaryText(
        'SMS: Sprite-Overflow- und Kollisions-Flags werden gesetzt und bis zum Status-Lesen gehalten; prüft auch das 8-Sprite-Limit.',
        'SMS: sprite overflow and collision flags are set and held until the status is read; also checks the 8-sprite limit.') }),
  sms('polycore-r35-vdp-sprites.sms',
    'Runde 35 · VDP-Sprites (8er-Limit, Zoom, Priorität)',
    'Round 35 · VDP sprites (8-sprite limit, zoom, priority)',
    { keywords: 'r35 vdp sprites sprite limit 8 zoom priority priorität mode4 overlap',
      summary: summaryText(
        'SMS: acht Sprites pro Zeile, 2×-Zoom, transparente Sprites im Limit und Mode-4-Priorität von Sprite 0 hinter Background-Tiles.',
        'SMS: eight sprites per line, 2× zoom, transparent sprites in the limit and Mode 4 priority of sprite 0 behind background tiles.') }),
  sms('polycore-r35-vdp-scroll-lock.sms',
    'Runde 35 · VDP-Scroll-Locks (R0 Bit 6/7)',
    'Round 35 · VDP scroll locks (R0 bit 6/7)',
    { keywords: 'r35 vdp scroll lock scroll-lock sperre r0 bit6 bit7 horizontal vertikal latch',
      summary: summaryText(
        'SMS: R0 Bit 6 sperrt horizontales Scrollen in den oberen 16 Zeilen, R0 Bit 7 sperrt vertikales Scrollen in den rechten 64 Spalten.',
        'SMS: R0 bit 6 locks horizontal scrolling in the top 16 lines, R0 bit 7 locks vertical scrolling in the right 64 columns.') }),
  sms('polycore-r35-vdp-vram-latch.sms',
    'Runde 35 · VDP-VRAM-Read-Latch',
    'Round 35 · VDP VRAM read latch',
    { keywords: 'r35 vdp vram read latch leselatch readBuffer autoincrement adresse',
      summary: summaryText(
        'SMS: VRAM-Reads liefern den Puffer und laden ihn mit Autoinkrement nach; Control-Code 0 richtet Puffer und Adresse ein.',
        'SMS: VRAM reads return the read buffer and reload it with auto-increment; control code 0 sets up buffer and address.') }),
  sms('polycore-r35-vdp-reg-timing.sms',
    'Runde 35 · VDP-Register- und Adress-Timing',
    'Round 35 · VDP register and address timing',
    { keywords: 'r35 vdp register timing regs autoincrement stall mode3 vram',
      summary: summaryText(
        'SMS: Schreiben aller elf VDP-Register während aktivem Rendering, Adress-Autoinkrement und Mode-3-VRAM-Stall.',
        'SMS: writes to all eleven VDP registers during active rendering, address auto-increment and Mode 3 VRAM stall.') }),
  sms('polycore-r35-gg-cram-latch.gg',
    'Runde 35 · GG-CRAM-Latch (12 Bit über zwei Bytes)',
    'Round 35 · GG CRAM latch (12-bit over two bytes)',
    { keywords: 'r35 gg game gear cram latch 12-bit palette farbe color ggCramLatch',
      summary: summaryText(
        'Game Gear: 12-Bit-CRAM-Farben werden über zwei Bytes geschrieben; das erste Byte bleibt im Latch bis zum zweiten Byte.',
        'Game Gear: 12-bit CRAM colours are written over two bytes; the first byte stays in the latch until the second byte arrives.') }),
  sms('polycore-r35-psg-tones.sms',
    'Runde 35 · PSG-Töne (10-Bit-Teiler, Volume-Latch)',
    'Round 35 · PSG tones (10-bit divider, volume latch)',
    { keywords: 'r35 psg sn76489 tone töne teiler divider 10-bit volume lautstärke attenuation latch',
      summary: summaryText(
        'SMS: drei Rechteckkanäle mit 10-Bit-Teiler und 16-Stufen-Lautstärke; Volume-Latch und Dämpfungstabelle.',
        'SMS: three square channels with 10-bit divider and 16-step volume; volume latch and attenuation table.') }),
  sms('polycore-r35-psg-noise.sms',
    'Runde 35 · PSG-Rauschen (LFSR, Ton-2-Modus)',
    'Round 35 · PSG noise (LFSR, tone-2 mode)',
    { keywords: 'r35 psg sn76489 noise rauschen lfsr white periodic tone2 ton2 noisePhase',
      summary: summaryText(
        'SMS: 15-Bit-LFSR mit White-/Periodic-Tap, Rauschrate aus Kanal 2 oder Ton-2-Modus mit Halbtakt-Phase.',
        'SMS: 15-bit LFSR with white/periodic tap, noise rate from channel 2 or tone-2 mode with half-rate phase.') }),
  sms('polycore-r35-gg-psg-stereo.gg',
    'Runde 35 · GG-PSG-Stereo (Port $06, GG-Lautstärke)',
    'Round 35 · GG PSG stereo (port $06, GG volume)',
    { keywords: 'r35 gg game gear psg stereo port 06 volume lautstärke panning kanäle',
      summary: summaryText(
        'Game Gear: Stereo-Panning pro Kanal über Port $06 und zusätzliche GG-Dämpfung (ggVolume 0–15).',
        'Game Gear: stereo panning per channel via port $06 and extra GG attenuation (ggVolume 0–15).') }),
  sms('polycore-r35-io-controllers.sms',
    'Runde 35 · IO-Controller ($DC/$DD, TH)',
    'Round 35 · IO controllers ($DC/$DD, TH)',
    { keywords: 'r35 io controller controllers dc dd th tr port spieler input buttons jp',
      summary: summaryText(
        'SMS: Controller-Ports $DC/$DD für zwei Spieler mit TH-Richtung, TR-Pegeln und japanischer TH-Rücklese-Semantik.',
        'SMS: controller ports $DC/$DD for two players with TH direction, TR levels and Japanese TH read-back behaviour.') }),
  sms('polycore-r35-io-region.sms',
    'Runde 35 · IO-Region (JP/Export, TV-System)',
    'Round 35 · IO region (JP/export, TV system)',
    { keywords: 'r35 io region jp export ntsc pal tv console region gg port 00',
      summary: summaryText(
        'SMS: Region und TV-System aus dem TMR-SEGA-Header (JP/Export, NTSC/PAL) sowie GG-Port $00 für Region und Start.',
        'SMS: region and TV system from the TMR SEGA header (JP/export, NTSC/PAL) plus GG port $00 for region and start.') }),
  sms('polycore-r35-bios-start.sms',
    'Runde 35 · BIOS-Start (Slot-Bänke, Write-Erkennung)',
    'Round 35 · BIOS start (slot banks, write detection)',
    { keywords: 'r35 bios start boot slot banks bänke write detection schreibzugriff post-bios',
      summary: summaryText(
        'SMS: BIOS bei $0000–$03FF, Slot-Bänke, Write-Erkennung auf Cartridge und Mapper-Register und Übergang in den Post-BIOS-Zustand.',
        'SMS: BIOS at $0000–$03FF, slot banks, write detection on cartridge and mapper registers and hand-off to the post-BIOS state.') }),
  sms('polycore-r35-gg-boot.gg',
    'Runde 35 · GG-Startmodus (Power-On, kein BIOS)',
    'Round 35 · GG boot mode (power-on, no BIOS)',
    { keywords: 'r35 gg game gear boot start power-on power on bios registers memory control',
      summary: summaryText(
        'Game Gear: Start ohne BIOS mit GG-Power-On-Registern, Memory-Control $A8 und deaktiviertem BIOS-Overlay.',
        'Game Gear: boot without BIOS with GG power-on registers, memory control $A8 and no BIOS overlay.') }),
  sms('polycore-r35-sms-savestate.sms',
    'Runde 35 · Save-State SMS35 (SMS)',
    'Round 35 · Save state SMS35 (SMS)',
    { keywords: 'r35 sms save-state savestate state zustand sms35 v1 roundtrip 300 frames',
      summary: summaryText(
        'SMS: Save-State-Roundtrip mit SMS35-Block v1 (VDP-Zähler, GG-CRAM-Latch, Noise-Phase, GG-Lautstärke, BIOS/IO-Felder) über 300 Frames.',
        'SMS: save-state round trip with SMS35 block v1 (VDP counter, GG CRAM latch, noise phase, GG volume, BIOS/IO fields) over 300 frames.') }),
  sms('polycore-r35-gg-savestate.gg',
    'Runde 35 · Save-State SMS35 (Game Gear)',
    'Round 35 · Save state SMS35 (Game Gear)',
    { keywords: 'r35 gg game gear save-state savestate state zustand sms35 v1 roundtrip 300 frames',
      summary: summaryText(
        'Game Gear: Save-State-Roundtrip mit SMS35-Block v1, 300 Frames inklusive Eingaben, identischer Framebuffer, Audio und State-Hash.',
        'Game Gear: save-state round trip with SMS35 block v1, 300 frames including input, identical framebuffer, audio and state hash.') }),

  // ----------------------------------------------------------------- PSX (22)
  // Round 38 PSX foundation binaries (tests/psx/bins/*.hex), loaded as
  // plain-text test programs by frontend/src/psx-adapter.js.
  psx('alu.hex',
    'PSX · R3000A ALU, Schieben, Logik, SLT',
    'PSX · R3000A ALU, shifts, logic, SLT',
    { keywords: 'psx ps1 playstation r3000a mips mips-i alu arithmetic logic shift slt addiu addu subu round 38 r38',
      summary: summaryText(
        'R3000A: ALU, logische Operationen, Schieben, ADDIU/SLTIU und SLT-Ergebnisse im RAM; endet in der _halt-Schleife.',
        'R3000A: ALU, logical operations, shifts, ADDIU/SLTIU and SLT results in RAM; ends in the _halt loop.') }),
  psx('branches.hex',
    'PSX · Branches, Delay-Slots, JAL/JR',
    'PSX · branches, delay slots, JAL/JR',
    { keywords: 'psx ps1 playstation r3000a mips mips-i branches branch delay slot jump jal jr jalr beq bne blez bgtz regimm link round 38 r38',
      summary: summaryText(
        'R3000A: bedingte und unbedingte Branches, Branch-Delay-Slots, Link-Register und J/JAL/JR/JALR/BAL.',
        'R3000A: conditional and unconditional branches, branch delay slots, link registers and J/JAL/JR/JALR/BAL.') }),
  psx('loaddelay.hex',
    'PSX · Load-Delay, LWL/LWR, Byte/Halbwort',
    'PSX · load delay, LWL/LWR, byte/halfword',
    { keywords: 'psx ps1 playstation r3000a mips mips-i load delay slot lwl lwr swl swr unaligned byte halfword lb lh lw sb sh sw cancel round 38 r38',
      summary: summaryText(
        'R3000A: Load-Delay-Slot, Load-Abbruch, LWL/LWR-Merge, unaligned Zugriffe sowie Byte- und Halbwort-Loads/-Stores.',
        'R3000A: load delay slot, load cancelling, LWL/LWR merge, unaligned access and byte/halfword loads/stores.') }),
  psx('muldiv.hex',
    'PSX · MULT/MULTU/DIV/DIVU, HI/LO',
    'PSX · MULT/MULTU/DIV/DIVU, HI/LO',
    { keywords: 'psx ps1 playstation r3000a mips mips-i multiply divide mult multu div divu hi lo mfhi mflo mthi mtlo round 38 r38',
      summary: summaryText(
        'R3000A: MULT/MULTU/DIV/DIVU mit HI/LO, MFHI/MFLO/MTHI/MTLO und Randfälle wie Division durch Null.',
        'R3000A: MULT/MULTU/DIV/DIVU with HI/LO, MFHI/MFLO/MTHI/MTLO and edge cases such as division by zero.') }),
  psx('exceptions.hex',
    'PSX · Exceptions, COP0, Handler',
    'PSX · exceptions, COP0, handler',
    { keywords: 'psx ps1 playstation r3000a mips mips-i exceptions syscall break overflow arithmetic reserved instruction cop0 status cause epc badvaddr handler rfe round 38 r38',
      summary: summaryText(
        'R3000A: Syscall, Break, Reserved Instruction und Overflow mit Handler bei 0x80000080, COP0 Cause/EPC/BD/BT und Rückkehr.',
        'R3000A: Syscall, Break, Reserved Instruction and Overflow with handler at 0x80000080, COP0 Cause/EPC/BD/BT and return.') }),

  // Round 39 GPU/DMA programs (tests/psx/programs/*.hex, PlayStation round 39).
  psxProgram('gpu-fill.hex',
    'PSX · GPU · Fill-Rect (02h), Masken & Draw-Area-Bypass',
    'PSX · GPU · fill rect (02h), mask & draw-area bypass',
    { keywords: 'psx ps1 playstation gpu gpu-fill fill rect rechteck 02h vram maske mask pbw pbc draw area draw-area rundung rounding 320x240 round 39 r39',
      summary: summaryText(
        'GPU-Fill (02h): 320×240 rot plus 16×16 grün; X-Maske 0x3F0, Breitenrundung, Masken-Bits und Draw-Area werden vom Fill bewusst ignoriert.',
        'GPU fill (02h): 320×240 red plus 16×16 green; the fill deliberately ignores the X mask 0x3F0, width rounding, mask bits and the draw area.') }),
  psxProgram('gpu-line.hex',
    'PSX · GPU · Linien & Polylinien, Gouraud, Dither',
    'PSX · GPU · lines & polylines, Gouraud, dither',
    { keywords: 'psx ps1 playstation gpu gpu-line line linie linien polyline polylinie bresenham gouraud dither 40h 50h vram round 39 r39',
      summary: summaryText(
        'GPU-Linien (40h/50h): flache rote Linie und Gouraud-Linie rot→grün, Endpunkte inklusive, 4×4-Dither auf dunklem Hintergrund.',
        'GPU lines (40h/50h): flat red line and red→green Gouraud line, inclusive endpoints, 4×4 dither on a dark background.') }),
  psxProgram('gpu-rect.hex',
    'PSX · GPU · Rechtecke/Sprites, Größencodes, Semi-Transparenz',
    'PSX · GPU · rectangles/sprites, size codes, semi-transparency',
    { keywords: 'psx ps1 playstation gpu gpu-rect rect rechteck rectangle sprite 1x1 8x8 16x16 variable größe size clipping draw area semi transparency additiv additive abr 60h 70h 78h round 39 r39',
      summary: summaryText(
        'GPU-Rechtecke (60h–7Fh): variable Größe 100×60, 16×16, 1×1 und 8×8, additives Semi-Transparent überlagert, Clipping an der Draw-Area.',
        'GPU rectangles (60h–7Fh): variable size 100×60, 16×16, 1×1 and 8×8, additive semi-transparent overlay, draw-area clipping.') }),
  psxProgram('gpu-tri-flat.hex',
    'PSX · GPU · Flache Dreiecke & Quads, Top-Left-Regel',
    'PSX · GPU · flat triangles & quads, top-left rule',
    { keywords: 'psx ps1 playstation gpu gpu-tri-flat triangle dreieck quad flat draw offset versatz top-left rule z-order split 20h 28h rastern round 39 r39',
      summary: summaryText(
        'GPU-Dreieck und -Quad (20h/28h): roter Draw-Offset (10,5), Top-Left-Füllregel ohne doppelte Kante und Quad-Split in Z-Reihenfolge.',
        'GPU triangle and quad (20h/28h): red with draw offset (10,5), top-left fill rule without doubled edges and quad split in Z order.') }),
  psxProgram('gpu-tri-gouraud.hex',
    'PSX · GPU · Gouraud-Dreiecke, Interpolation, Dither',
    'PSX · GPU · Gouraud triangles, interpolation, dither',
    { keywords: 'psx ps1 playstation gpu gpu-tri-gouraud gouraud interpolation farbe color gradient dither 30h rgb vram round 39 r39',
      summary: summaryText(
        'GPU-Gouraud-Dreiecke (30h): RGB-Eckfarben mit Floor-Interpolation, 4×4-Dither und dunklem Dither-Testdreieck.',
        'GPU Gouraud triangles (30h): RGB corner colours with floor interpolation, 4×4 dither and a dark dither test triangle.') }),
  psxProgram('gpu-sprite-textured.hex',
    'PSX · GPU · Texturierte Sprites, CLUT, Upload, X-Flip',
    'PSX · GPU · textured sprites, CLUT, upload, X-flip',
    { keywords: 'psx ps1 playstation gpu gpu-sprite-textured sprite textur texture textured 4-bit clut upload a0h stp transparent semi modulation x-flip flip 60h 64h 65h round 39 r39',
      summary: summaryText(
        'GPU-Sprites mit eigener 8×8-Textur: CPU→VRAM-Upload, 4-Bit-CLUT, transparente 0000h-Texel, STP-Semi-Transparenz, Modulation und X-Flip.',
        'GPU sprites with an own 8×8 texture: CPU→VRAM upload, 4-bit CLUT, transparent 0000h texels, STP semi-transparency, modulation and X flip.') }),
  psxProgram('gpu-mask.hex',
    'PSX · GPU · Masken-Bits PBW/PBC',
    'PSX · GPU · mask bits PBW/PBC',
    { keywords: 'psx ps1 playstation gpu gpu-mask maske mask masken pbw pbc bit 15 stp geschützt protected fill overwrite e6h round 39 r39',
      summary: summaryText(
        'GPU-Masken (E6h): PBW setzt Bit 15, PBC schützt maskierte Ziele vor Rechtecken/Sprites, Fill überschreibt Masken und löscht Bit 15.',
        'GPU masks (E6h): PBW sets bit 15, PBC protects masked targets from rectangles/sprites, fill overwrites masks and clears bit 15.') }),
  psxProgram('dma-block.hex',
    'PSX · DMA · Kanal 2 (GPU) Block-Modus',
    'PSX · DMA · channel 2 (GPU) block mode',
    { keywords: 'psx ps1 playstation dma gpu channel 2 kanal block mode blockmodus chcr bcr madr dicr dpcr gp1 04h fill rect 6 words round 39 r39',
      summary: summaryText(
        'DMA-Kanal 2 (GPU) im Block-Modus: 6 Wörter (Fill rot + gelbes Rechteck), MADR/BCR/CHCR-Fortschreibung und DICR-Flag/Master-Bit.',
        'DMA channel 2 (GPU) in block mode: 6 words (red fill + yellow rectangle), MADR/BCR/CHCR updates and the DICR flag/master bit.') }),
  psxProgram('dma-linked-list.hex',
    'PSX · DMA · Linked-List (Kanal 2) + OTC (Kanal 6)',
    'PSX · DMA · linked list (channel 2) + OTC (channel 6)',
    { keywords: 'psx ps1 playstation dma gpu linked list linked-list kanal 2 6 otc ordering table ordering-table packet paket dc nptr 00ffffff chcr dicr block fill rect round 39 r39',
      summary: summaryText(
        'DMA-Kanal 6 (OTC) baut eine 4-Einträge-Rückwärtsliste, Kanal 2 (GPU) sendet zwei Pakete (Fill + Rechteck) im Linked-List-Modus mit DC/NPTR.',
        'DMA channel 6 (OTC) builds a 4-entry reverse list, channel 2 (GPU) sends two packets (fill + rectangle) in linked-list mode with DC/NPTR.') }),

  // Round 40 timer/INTC/pad programs (tests/psx/programs/*.hex, PlayStation round 40).
  psxProgram('timer-compare-irq.hex',
    'PSX · Timer · Compare-IRQ (T2), Repeat, ZRET, EQUF',
    'PSX · timer compare IRQ (T2), repeat, ZRET, EQUF',
    { keywords: 'psx ps1 playstation timer root counter t2 timer2 compare irq interrupt equf zret rept repeat pulse mode current target handler 3 irqs round 40 r40',
      summary: summaryText(
        'Timer2-Compare-IRQ (IRQ6): drei Compare-Ereignisse mit Repeat-Puls und ZRET; ein MODE-Read zeigt EQUF und löscht es, alle drei IRQs laufen über den Handler.',
        'Timer2 compare IRQ (IRQ6): three compare events with repeat pulse and ZRET; a MODE read shows EQUF and clears it, and all three IRQs pass through the handler.') }),
  psxProgram('timer-repeat-off.hex',
    'PSX · Timer · One-Shot (REPT=0), Re-Arm, MODE',
    'PSX · timer one-shot (REPT=0), re-arm, MODE',
    { keywords: 'psx ps1 playstation timer root counter t2 timer2 one-shot oneshot repeat rept rearm re-arm mode write irq quiet handler round 40 r40',
      summary: summaryText(
        'Timer2-One-Shot (REPT=0): nur 1 IRQ, nach der Wartezeit weiter 1; ein MODE-Write re-armt auf 2, danach bleibt der Timer still.',
        'Timer2 one-shot (REPT=0): only 1 IRQ and still 1 after the wait; a MODE write re-arms it to 2, then the timer stays silent.') }),
  psxProgram('intc-ack.hex',
    'PSX · INTC · I_STAT/I_MASK, Ack, Handler',
    'PSX · INTC · I_STAT/I_MASK, ack, handler',
    { keywords: 'psx ps1 playstation intc interrupt controller i_stat istat i_mask imask ack acknowledge write-1 write-0 clear enable timer2 handler irq round 40 r40',
      summary: summaryText(
        'INTC: I_STAT Write-1-No-Change/Write-0-Clear, I_MASK Write-1-Enable und Bits 11–15 = 0; zwei Timer2-IRQs werden im Handler bestätigt.',
        'INTC: I_STAT write-1-no-change/write-0-clear, I_MASK write-1-enable and bits 11–15 = 0; two Timer2 IRQs are acknowledged in the handler.') }),
  psxProgram('pad-query.hex',
    'PSX · Controller · Digital-Pad-Abfrage, ACK-IRQs, Select-Gate',
    'PSX · controller · digital pad query, ACK IRQs, Select gate',
    { keywords: 'psx ps1 playstation controller pad digital pad gamepad sio joy select gate 5a41 ff 41 5a fe buttons ack irq7 byte round 40 r40',
      summary: summaryText(
        'Digital-Pad-Abfrage: Antwort FF 41 5A FE FF (Select gedrückt), 4 ACK-IRQs; ein DR-Write ohne Select wird verworfen.',
        'Digital pad query: answer FF 41 5A FE FF (Select pressed) and 4 ACK IRQs; a DR write without Select is ignored.') }),

  // Round 41 CD-ROM programs (tests/psx/programs/*.hex, PlayStation round 41).
  // They need the core-owned R41 test image (tests/psx/images/polycore-r41-cd.img);
  // the frontend loads it at program start from the picker (or the image
  // selected in the CD-image section).
  psxProgram('cdrom-commands.hex',
    'PSX · CD-ROM · Kommandos, Antworten, GetID/Getparam',
    'PSX · CD-ROM · commands, responses, GetID/Getparam',
    { keywords: 'psx ps1 playstation cdrom cd-rom cd command commands getstat nop setloc test 20h getparam gettn gettd getlocl getlocp seekl getid stop status fifo irq int3 int2 int5 image image-needed r41 round 41',
      summary: summaryText(
        'CD-ROM-Kommandos (Init, Getstat, Test 20h, Getparam, TOC, Seek, GetID, Stop) mit Antwort-FIFO und IRQ-Typen; braucht das kern-eigene R41-Test-Image (tests/psx/images/polycore-r41-cd.img), das das Frontend beim Start aus dem Picker lädt.',
        'CD-ROM commands (Init, Getstat, Test 20h, Getparam, TOC, Seek, GetID, Stop) with response FIFO and IRQ types; needs the core-owned R41 test image (tests/psx/images/polycore-r41-cd.img), which the frontend loads at start from the picker.') }),
  psxProgram('cdrom-read-mode1.hex',
    'PSX · CD-ROM · ReadN Mode 1, 2048-Byte-Sektoren, Pause',
    'PSX · CD-ROM · ReadN mode 1, 2048-byte sectors, pause',
    { keywords: 'psx ps1 playstation cdrom cd-rom readn read seekl setloc pause mode1 mode 1 2048 800h edc ecc sector lba data fifo dataready irq image image-needed r41 round 41',
      summary: summaryText(
        'ReadN auf Mode-1-Sektoren: 2048 Byte pro Sektor ab LBA 0 (800h-Ansicht), zwei DataReady-IRQs und Pause; braucht das kern-eigene R41-Test-Image (tests/psx/images/polycore-r41-cd.img), das das Frontend beim Start aus dem Picker lädt.',
        'ReadN on mode 1 sectors: 2048 bytes per sector from LBA 0 (800h view), two DataReady IRQs and pause; needs the core-owned R41 test image (tests/psx/images/polycore-r41-cd.img), which the frontend loads at start from the picker.') }),
  psxProgram('cdrom-read-form2-whole.hex',
    'PSX · CD-ROM · ReadN Form2 2328 (918h), ganzer Sektor 2340 (924h), XA-Filter',
    'PSX · CD-ROM · ReadN Form2 2328 (918h), whole sector 2340 (924h), XA filter',
    { keywords: 'psx ps1 playstation cdrom cd-rom readn read form2 918h 924h 2328 2340 whole sector setmode setloc getlocl header subheader xa filter setfilter realtime adpcm image image-needed r41 round 41',
      summary: summaryText(
        'ReadN mit Form2 2328 Byte (918h) und ganzem Sektor 2340 Byte (924h) inklusive Header/Subheader sowie XA-Realtime-Filter; braucht das kern-eigene R41-Test-Image (tests/psx/images/polycore-r41-cd.img), das das Frontend beim Start aus dem Picker lädt.',
        'ReadN with Form2 2328 bytes (918h) and whole sector 2340 bytes (924h) including header/subheader plus the XA realtime filter; needs the core-owned R41 test image (tests/psx/images/polycore-r41-cd.img), which the frontend loads at start from the picker.') }),
  psxProgram('cdrom-error-paths.hex',
    'PSX · CD-ROM · Fehlerpfade (INT5, 10h/20h/40h/80h)',
    'PSX · CD-ROM · error paths (INT5, 10h/20h/40h/80h)',
    { keywords: 'psx ps1 playstation cdrom cd-rom error errors int5 10h 20h 40h 80h 04h 11h 06h unknown command parameter gettd gettn getlocl seekl readn cdda audio no disc image image-needed r41 round 41',
      summary: summaryText(
        'CD-ROM-Fehlerpfade: unbekanntes Kommando, falsche Parameterzahl/-subfunktion, Seek hinter das Disc-Ende, Audio ohne CDDA, GetlocL ohne Sektor, GetID ohne Disc; braucht das kern-eigene R41-Test-Image (tests/psx/images/polycore-r41-cd.img), das das Frontend beim Start aus dem Picker lädt.',
        'CD-ROM error paths: unknown command, wrong parameter count/subfunction, seek past the disc end, audio without CDDA, GetlocL without a sector, GetID without a disc; needs the core-owned R41 test image (tests/psx/images/polycore-r41-cd.img), which the frontend loads at start from the picker.') }),

  // Round 42 SPU programs (tests/psx/programs/*.hex, PlayStation round 42).
  // They use only the SPU registers 1F801C00h-1F801FFFh and run in the frontend
  // without a CD image or BIOS; the SPU stereo output goes to the app mixer.
  psxProgram('spu-adsr.hex',
    'PSX · Audio/SPU · ADSR (Attack, Decay, Sustain, Release)',
    'PSX · Audio/SPU · ADSR (attack, decay, sustain, release)',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound adsr attack decay sustain release key on off kon koff envx 3800 7000 7fff 3fff ffff voice round 42 r42',
      summary: summaryText(
        'SPU-ADSR: Key On, Attack 3800/7000/7FFF, Decay/Sustain 3FFF, KOFF-Release FFFF→0000, unkeyed Voice 0; danach laufender Ton mit Audio-Golden.',
        'SPU ADSR: key on, attack 3800/7000/7FFF, decay/sustain 3FFF, KOFF release FFFF→0000, unkeyed voice 0; running tone afterwards with audio golden.') }),
  psxProgram('spu-loop.hex',
    'PSX · Audio/SPU · Loop/Repeat, ENDX, End+Mute',
    'PSX · Audio/SPU · loop/repeat, ENDX, end+mute',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound loop repeat end mute endx lsax repeat address 0400 0402 0003 voice round 42 r42',
      summary: summaryText(
        'SPU-Loop: Repeat auf LSAX 0400h, End+Mute auf Voice 1 (0402h), ENDX 0003h, Loop-Stimme bleibt 3FFFh, unkeyed Voice 2 = 0; Audio-Golden.',
        'SPU loop: repeat at LSAX 0400h, end+mute on voice 1 (0402h), ENDX 0003h, loop voice stays 3FFFh, unkeyed voice 2 = 0; audio golden.') }),
  psxProgram('spu-noise.hex',
    'PSX · Audio/SPU · Noise-LFSR, NON, Capture',
    'PSX · Audio/SPU · noise LFSR, NON, capture',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound noise lfsr non non0 0002 000a capture adpcm voice endx round 42 r42',
      summary: summaryText(
        'SPU-Noise: NON0 0002h, ENDX 000Ah, Noise-LFSR auf Voice 1 gegen ADPCM-Voice 3, Capture-Vergleich LFSR gegen konstanten ADPCM-Sample; Audio-Golden.',
        'SPU noise: NON0 0002h, ENDX 000Ah, noise LFSR on voice 1 versus ADPCM voice 3, capture comparison LFSR versus constant ADPCM sample; audio golden.') }),
  psxProgram('spu-pitch.hex',
    'PSX · Audio/SPU · Pitch-Modulation (PMON)',
    'PSX · Audio/SPU · pitch modulation (PMON)',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound pitch modulation pmon pmon0 0002 1000 000b capture voice endx round 42 r42',
      summary: summaryText(
        'SPU-Pitch-Modulation: PITCH0 1000h, PMON0 0002h, ENDX 000Bh, modulierte Voice 1 gegen unmodulierte Voice 3 (Capture unterschiedlich); Audio-Golden.',
        'SPU pitch modulation: PITCH0 1000h, PMON0 0002h, ENDX 000Bh, modulated voice 1 versus unmodulated voice 3 (captures differ); audio golden.') }),
  psxProgram('spu-reverb.hex',
    'PSX · Audio/SPU · Hall-Reverb, 10 Presets, Work-Area',
    'PSX · Audio/SPU · Hall reverb, 10 presets, work area',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound reverb hall preset esa ea44 evol evoll evolr work area 10 presets room studio round 42 r42',
      summary: summaryText(
        'SPU-Reverb: Hall-Preset (ESA EA44h, alle 32 Reverb-Register), Ende+Mute, ESA-/EVOLL-/EVOL-Readback, Work-Area-Grenzen; Hall-Echo nach Warmup im Audio-Golden.',
        'SPU reverb: Hall preset (ESA EA44h, all 32 reverb registers), end+mute, ESA/EVOLL/EVOL readback, work-area bounds; Hall echo after warm-up in the audio golden.') }),
  psxProgram('spu-transfer.hex',
    'PSX · Audio/SPU · Transfer-FIFO, ManualWrite, DMAwrite/DMAread, STATX',
    'PSX · Audio/SPU · transfer FIFO, ManualWrite, DMAwrite/DMAread, STATX',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound transfer fifo manualwrite dmawrite dmaread statx tsa overflow 2800 3000 3200 3800 round 42 r42',
      summary: summaryText(
        'SPU-Transfer: ManualWrite mit 40 Writes (32 gespeichert, 8 Overflow), DMAwrite, DMAread, STATX-Busy/DMA-Request, TSA-Readback, RAM-Vergleich 2800h/3000h/3200h; Audio-Golden.',
        'SPU transfer: ManualWrite with 40 writes (32 stored, 8 overflow), DMAwrite, DMAread, STATX busy/DMA request, TSA readback, RAM comparison 2800h/3000h/3200h; audio golden.') }),
  psxProgram('spu-irq.hex',
    'PSX · Audio/SPU · IRQ9, IRQA, Handler',
    'PSX · Audio/SPU · IRQ9, IRQA, handler',
    { topic: 'spu',
      keywords: 'psx ps1 playstation audio spu sound irq irq9 irqa 0400 handler 80000080 intc i_stat pending masked acknowledge tsa round 42 r42',
      summary: summaryText(
        'SPU-IRQ9: IRQA 0400h, Handler bei 0x80000080 zählt genau einmal, löscht SPUCNT-Bit 6 und I_STAT.9, verspäteter maskierter RAM-IRQ (TSA=IRQA) bleibt pending; Audio-Golden.',
        'SPU IRQ9: IRQA 0400h, handler at 0x80000080 counts exactly once, clears SPUCNT bit 6 and I_STAT.9, late masked RAM IRQ (TSA=IRQA) stays pending; audio golden.') }),

  // Round 43 GTE programs (tests/psx/programs/gte-*.hex, frontend round 37).
  // The 26 entries come straight from the core catalog (systems/psx/tools/
  // gte-catalog.js, topic 'gte' = Grafik/Vektorrechnung), with DE/EN labels,
  // summaries and keywords; the frontend runs them without a CD image or BIOS
  // because the GTE is CPU-internal COP2. The topic labels follow the other
  // PSX programs (`PSX · Grafik/Vektorrechnung · …` / `… Graphics/Vector math …`).
  ...PSX_GTE_CATALOG.map((entry) => Object.freeze({
    ...entry,
    de: entry.de.replace('PSX · GTE · ', 'PSX · Grafik/Vektorrechnung · '),
    en: entry.en.replace('PSX · GTE · ', 'PSX · Graphics/Vector math · '),
  })),

  // Round 44 TLB/Cache programs (tests/psx/programs/tlb-*, cache-*, kseg-*,
  // memory-*.hex, frontend round 38). The 24 entries come straight from the
  // core catalog (systems/psx/tools/mmu-cache-catalog.js): 18 TLB/MMU programs
  // with topic 'tlb' and 6 cache programs with topic 'cache'. Labels follow
  // the other PSX programs (`PSX · TLB/MMU · …` / `PSX · Cache · …`).
  ...PSX_MMU_CACHE_CATALOG.map((entry) => Object.freeze({
    ...entry,
    topic: entry.topic === 'mmu' ? 'tlb' : entry.topic,
    de: entry.de.replace('PSX · MMU · ', 'PSX · TLB/MMU · '),
    en: entry.en.replace('PSX · MMU · ', 'PSX · TLB/MMU · '),
  })),

  // Round 45 GTE->GPU 3D programs (tests/psx/programs/3d-*.hex, frontend
  // round 39). The 17 entries come straight from the core catalog
  // (systems/psx/tools/gte-gpu-catalog.js): topic '3d', DE labels
  // `PSX · 3D-Kette · …`, EN labels `PSX · 3D pipeline · …`, summaries and
  // keywords (round 45 / r45). They run without a CD image or BIOS.
  ...PSX_GTE_GPU_CATALOG.map((entry) => Object.freeze({ ...entry })),
]);

// Round 40/41: the three Round 46 debug programs stay 3D-chain searchable
// (17 3d-* programs + 3 dbg-* programs = 20 hits for 3D-Kette/3D pipeline),
// while the two Round 47 debug programs are about IRQ order, CPU-only OT and
// have their own keywords (r47/round 47). The core catalog prefixes every
// dbg-* entry with "round 46 r46", so the R47 copies drop that prefix and add
// the golden values (order/masks/hashes) to their DE/EN summaries.
const PSX_DEBUG_R46_FRONTEND = PSX_DEBUG_CATALOG.map((entry) => Object.freeze({
  ...entry,
  keywords: `${entry.keywords} 3d-kette 3d pipeline gte gpu polygon dreieck triangle quad viereck nclip backface depth tiefe ordering table ot slot sz3 clip clipping offscreen textur texture`,
}));

const PSX_DEBUG_R47_SUMMARY = Object.freeze({
  'dbg-irq.hex': Object.freeze({
    de: ' Golden: Reihenfolge [0, 1, 4, 5, 6], Pending-Masken [73h, 72h, 70h, 60h, 40h], Frame-Hash 2a589ae1… (leerer Framebuffer).',
    en: ' Golden: order [0, 1, 4, 5, 6], pending masks [73h, 72h, 70h, 60h, 40h], frame hash 2a589ae1… (empty framebuffer).',
  }),
  'dbg-cpuot.hex': Object.freeze({
    de: ' Golden: Basis 14000h, 16 Slots, [7, 11], 500 geschriebene / 400 sichtbare Pixel, 0 DMA-Blöcke, Quelle cpu, Frame-Hash 518e2e05… (gleiches Bild wie dbg-ot.hex).',
    en: ' Golden: base 14000h, 16 slots, [7, 11], 500 written / 400 visible pixels, 0 DMA blocks, source cpu, frame hash 518e2e05… (same image as dbg-ot.hex).',
  }),
});

const PSX_DEBUG_R47_FRONTEND = PSX_DEBUG_R47_CATALOG.map((entry) => {
  const extra = PSX_DEBUG_R47_SUMMARY[entry.file];
  const keywords = String(entry.keywords ?? '').replace(/\bround 46 r46\b/, '').replace(/\s+/g, ' ').trim();
  if (!extra) return Object.freeze({ ...entry, keywords });
  return Object.freeze({
    ...entry,
    keywords: `${keywords} golden 2a589ae1 518e2e05 73h 72h 70h 60h 40h 14000h`,
    summary: Object.freeze({ de: `${entry.summary.de}${extra.de}`, en: `${entry.summary.en}${extra.en}` }),
  });
});

// Round 42: the three Round 48 CD-audio/DMA4 programs (cd-xa.hex,
// cd-cdda.hex, dma4.hex) come from the core catalog
// systems/psx/tools/cd-audio-catalog.js with DE/EN labels, summaries and
// keywords (cd, xa, cdda, dma4, round 48, r48). They need the core-owned R48
// test image (tests/psx/images/polycore-r48-cd.img), which the frontend
// loads at start from the picker; both summaries end with that note.
const PSX_CD_AUDIO_NOTE = Object.freeze({
  de: ' Braucht das kern-eigene R48-Test-Image (tests/psx/images/polycore-r48-cd.img), das das Frontend beim Start aus dem Picker lädt.',
  en: ' Needs the core-owned R48 test image (tests/psx/images/polycore-r48-cd.img), which the frontend loads at start from the picker.',
});

const PSX_CD_AUDIO_FRONTEND = PSX_CD_AUDIO_CATALOG.map((entry) => Object.freeze({
  ...entry,
  keywords: `${entry.keywords} cd-audio cdaudio image image-needed`,
  summary: Object.freeze({
    de: `${entry.summary.de}${PSX_CD_AUDIO_NOTE.de}`,
    en: `${entry.summary.en}${PSX_CD_AUDIO_NOTE.en}`,
  }),
}));

// Round 43: the five Round 49 CD data-path/DMA programs come from the core
// catalog systems/psx/tools/round49-catalog.js (topic 'cd' / 'dma', labels
// `PSX · CD-Datenpfad · …` / `PSX · CD data path · …`). They need the
// core-owned R49 test image (tests/psx/images/polycore-r49-cd.img), which the
// frontend loads at start from the picker.
const PSX_ROUND49_NOTE = Object.freeze({
  de: ' Braucht das kern-eigene R49-Test-Image (tests/psx/images/polycore-r49-cd.img), das das Frontend beim Start aus dem Picker lädt.',
  en: ' Needs the core-owned R49 test image (tests/psx/images/polycore-r49-cd.img), which the frontend loads at start from the picker.',
});

const PSX_ROUND49_FRONTEND = PSX_ROUND49_CATALOG.map((entry) => Object.freeze({
  ...entry,
  keywords: `${entry.keywords} cd-audio cdaudio image image-needed`,
  summary: Object.freeze({
    de: `${entry.summary.de}${PSX_ROUND49_NOTE.de}`,
    en: `${entry.summary.en}${PSX_ROUND49_NOTE.en}`,
  }),
}));

// Round 44: the three Round 50 programs come from the core catalog
// systems/psx/tools/round50-catalog.js (mdec-decode.hex topic 'video',
// cd-shell-door.hex topic 'cd', memcard-roundtrip.hex topic 'io'). All carry
// the `r50: true` marker (the picker switch "R50 programs" is on by default);
// cd-shell-door.hex needs the core-owned R49 test image, which the frontend
// loads at start from the picker. MDEC and memory card need no image.
const PSX_ROUND50_NOTE = Object.freeze({
  de: ' Braucht das kern-eigene R49-Test-Image (tests/psx/images/polycore-r49-cd.img), das das Frontend beim Start aus dem Picker lädt.',
  en: ' Needs the core-owned R49 test image (tests/psx/images/polycore-r49-cd.img), which the frontend loads at start from the picker.',
});

const PSX_ROUND50_FRONTEND = PSX_ROUND50_CATALOG.map((entry) => {
  const needsImage = entry.file === 'cd-shell-door.hex';
  return Object.freeze({
    ...entry,
    r50: true,
    keywords: needsImage ? `${entry.keywords} image image-needed` : entry.keywords,
    summary: Object.freeze({
      de: `${entry.summary.de}${needsImage ? PSX_ROUND50_NOTE.de : ''}`,
      en: `${entry.summary.en}${needsImage ? PSX_ROUND50_NOTE.en : ''}`,
    }),
  });
});

// Round 43: selectable raw CD test images from tests/psx/images/ (not counted
// as ROMs; shown in the picker's CD-image section, loaded on click or
// automatically when a CD program starts).
const CD_IMAGE_LABELS = Object.freeze({
  'polycore-r41-cd.img': Object.freeze({
    de: 'PSX · CD-Image · R41 Test-Image (90 Sektoren)',
    en: 'PSX · CD image · R41 test image (90 sectors)',
    keywords: 'psx ps1 playstation cd cdrom image img raw sectors 90 r41 round 41 commands read mode1 form2 form1 xa audio track 75',
    summaryDe: 'Roh-CD-Image für die vier R41-CD-ROM-Programme (90 Sektoren: Mode 1, Mode 2 Form 1/Form 2, XA-Realtime, Audio-Track ab LBA 75; 211.680 Byte). Im Picker laden oder beim Start eines R41-Programms automatisch.',
    summaryEn: 'Raw CD image for the four R41 CD-ROM programs (90 sectors: Mode 1, Mode 2 Form 1/Form 2, XA realtime, audio track from LBA 75; 211,680 bytes). Load in the picker or automatically when an R41 program starts.',
  }),
  'polycore-r48-cd.img': Object.freeze({
    de: 'PSX · CD-Image · R48 Test-Image (24 Sektoren)',
    en: 'PSX · CD image · R48 test image (24 sectors)',
    keywords: 'psx ps1 playstation cd cdrom image img raw sectors 24 r48 round 48 cdda xa adpcm dma4 audio track 16',
    summaryDe: 'Roh-CD-Image für die drei R48-Programme cd-xa.hex, cd-cdda.hex und dma4.hex (24 Sektoren: XA-ADPCM-Streams, Mode-2-Daten, CD-DA-Track ab LBA 16; 56.448 Byte). Im Picker laden oder beim Start eines R48-Programms automatisch.',
    summaryEn: 'Raw CD image for the three R48 programs cd-xa.hex, cd-cdda.hex and dma4.hex (24 sectors: XA-ADPCM streams, Mode 2 data, CD-DA track from LBA 16; 56,448 bytes). Load in the picker or automatically when an R48 program starts.',
  }),
  'polycore-r49-cd.img': Object.freeze({
    de: 'PSX · CD-Image · R49 Test-Image (24 Sektoren)',
    en: 'PSX · CD image · R49 test image (24 sectors)',
    keywords: 'psx ps1 playstation cd cdrom image img raw sectors 24 r49 round 49 r50 edc ecc subchannel q ring dma3 dma4 timing mode1 form1 form2 cdda audio track 16 shell door',
    summaryDe: 'Roh-CD-Image (24 Sektoren) für die fünf R49-Programme und cd-shell-door.hex (R50): Mode 1 LBA 0–4 gültig, LBA 5 mit gekipptem Nutzbyte (EDC/ECC-Fehler), Mode 2 Form 1 LBA 6–9, Form 2 LBA 10–11, Filler LBA 12–15, CD-DA LBA 16–23; 56.448 Byte. Im Picker laden oder beim Start eines R49-/R50-CD-Programms automatisch.',
    summaryEn: 'Raw CD image (24 sectors) for the five R49 programs and cd-shell-door.hex (R50): Mode 1 LBA 0–4 valid, LBA 5 with one flipped payload byte (EDC/ECC error), Mode 2 Form 1 LBA 6–9, Form 2 LBA 10–11, filler LBA 12–15, CD-DA LBA 16–23; 56,448 bytes. Load in the picker or automatically when an R49/R50 CD program starts.',
  }),
});

export const FRONTEND_CD_IMAGE_CATALOG = Object.freeze(PSX_CD_IMAGE_CATALOG.map((image) => {
  const labels = CD_IMAGE_LABELS[image.file];
  return Object.freeze({
    ...image,
    kind: 'cd-image',
    topic: 'cdimage',
    de: labels ? labels.de : `PSX · CD-Image · ${image.file}`,
    en: labels ? labels.en : `PSX · CD image · ${image.file}`,
    keywords: labels ? labels.keywords : 'psx ps1 playstation cd cdrom image',
    summary: summaryText(
      labels ? labels.summaryDe : '',
      labels ? labels.summaryEn : '',
    ),
  });
}));

/** Look up one CD image catalog entry by file name (null for other files). */
export function catalogImageEntry(file) {
  return FRONTEND_CD_IMAGE_CATALOG.find((entry) => entry.file === file) ?? null;
}

/**
 * Full frontend catalog used by the picker, ROM info and tests: the 315
 * base entries, the three Round 46 and two Round 47 debug programs, the
 * three Round 48 CD-audio/DMA4 programs, the five Round 49 data-path
 * programs, the three Round 50 programs and the ten Round 51 SMS/GG/NES
 * programs and the one Round 52 SMS FM program (342 entries, 112 PSX). The
 * Round 50 entries carry `r50: true`.
 * The ten Round 51 entries come from systems/sms/tools/round51-catalog.js
 * (seven SMS/GG programs, topic 'video', labels `SMS · Runde 51 · …` /
 * `SMS · Round 51 · …`) and systems/nes/tools/round51-catalog.js (three NES
 * 2.0 programs, topic 'accuracy', labels `NES · Runde 51 · …` /
 * `NES · Round 51 · …`), both with keywords round 51 / r51. The Round 52
 * entry comes from systems/sms/tools/round52-catalog.js
 * (`polycore-r52-sms-fm.sms`, topic 'audio', labels `SMS · Runde 52 · …` /
 * `SMS · Round 52 · …`, keywords round 52 / r52).
 * The five dbg-*.hex entries come from the
 * core catalog (systems/psx/tools/debug-catalog.js): topic 'debug', DE/EN
 * labels `PSX · Debug · …`, summaries and keywords (round 46 / r46, round 47
 * / r47). The three R48 entries come from
 * systems/psx/tools/cd-audio-catalog.js with DE/EN labels
 * `PSX · CD-Audio · …` / `PSX · CD audio · …`, topic 'audio' / 'dma' and
 * keywords cd, xa, cdda, dma4, round 48, r48. The five R49 entries come from
 * systems/psx/tools/round49-catalog.js with DE/EN labels
 * `PSX · CD-Datenpfad · …` / `PSX · CD data path · …`, topic 'cd' / 'dma'
 * and keywords edc, ecc, subchannel, ring, dma3, dma4, timing, round 49, r49.
 * The three R50 entries come from systems/psx/tools/round50-catalog.js
 * (mdec-decode.hex, cd-shell-door.hex, memcard-roundtrip.hex) with keywords
 * mdec, rle, idct, yuv, dma0, dma1, shell, door, memory card, joy, r50.
 */
export const FRONTEND_ROM_CATALOG = Object.freeze([
  ...ROM_CATALOG,
  ...PSX_DEBUG_R46_FRONTEND,
  ...PSX_DEBUG_R47_FRONTEND,
  ...PSX_CD_AUDIO_FRONTEND,
  ...PSX_ROUND49_FRONTEND,
  ...PSX_ROUND50_FRONTEND,
  ...SMS_ROUND51_CATALOG,
  ...NES_ROUND51_CATALOG,
  ...SMS_ROUND52_CATALOG,
]);

/**
 * Round 48: full picker catalog = the 342 checked-in frontend entries plus the
 * 79 generated build/roms/ entries (R53 NES 2, R54 SMS/GG 4 + 72 NES mapper
 * smoke tests, R55 SMS 1) = 421 entries (NES 190, GB 83, SMS/GG 36, PSX 112).
 * The generated entries load from ../build/roms/ and are marked
 * `generated: true`; their paths are `build/roms/<file>`.
 */
export const PICKER_ROM_CATALOG = Object.freeze([
  ...FRONTEND_ROM_CATALOG,
  ...ROUND48_ROM_CATALOG,
]);

/** Look up one catalog entry by file name (e.g. for the ROM info line). */
/**
 * @param {string} file
 * @returns {any}
 */
export function catalogEntry(file) {
  return PICKER_ROM_CATALOG.find((entry) => entry.file === file) ?? null;
}

/** Localized short description of a catalog test ROM ('' when none is set). */
export function catalogSummary(file, lang = 'de') {
  const entry = catalogEntry(file);
  const summary = entry && entry.summary;
  if (!summary) return '';
  const l = lang === 'en' ? 'en' : 'de';
  return summary[l] ?? summary.de ?? summary.en ?? '';
}
