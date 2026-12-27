/**
 * PolyCore Round 51 - SMS/GG TMS9918 mode ROMs and NES 2.0 edge-case ROMs.
 *
 * SMS/GG (original homebrew, 32 KiB Sega ROMs):
 * - polycore-r51-sms-graphics1.sms   Mode 0 Graphics I: pattern/name/colour table,
 *                                     4-sprite line limit with overflow, early clock.
 * - polycore-r51-sms-text.sms        Mode 1 Text: 40x24 6x8 glyphs, borders, R7 colours.
 * - polycore-r51-sms-graphics2.sms   Mode 2 Graphics II: 3 banks of pattern/colour
 *                                     tables, per-row colours, sprites.
 * - polycore-r51-sms-multicolor.sms  Mode 3 Multicolor: 4x4 colour blocks, sprites.
 * - polycore-r51-sms-tms-sprites.sms Mode 0 16x16 sprites with 2x zoom and early clock.
 * - polycore-r51-sms-scroll-blank.sms Mode 4: per-line horizontal scroll (R8 via line
 *                                     IRQ), vertical scroll R9, sprite priority, and a
 *                                     display-blank frame (R1 bit 6 off) in the cycle.
 * - polycore-r51-gg-graphics2.gg     Mode 2 on Game Gear with GG 12-bit CRAM and crop.
 *
 * NES (original homebrew 6502 / NES 2.0):
 * - polycore-r51-nes2-trainer.nes    NES 2.0 trainer placed at $7000-$71FF and checked.
 * - polycore-r51-nes2-ram.nes        NES 2.0 16 KiB PRG-RAM + 8 KiB CHR-RAM round-trip.
 * - polycore-r51-nes2-pal.nes        NES 2.0 PAL TV-system ROM (marker + timing check).
 *
 * Run directly to write the files into tests/roms/ and tests/roms/sms/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleZ80 } from './asmz80.js';
import { assemble6502 } from './asm6502.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SMS_DIR = join(ROOT, 'tests', 'roms', 'sms');
const NES_DIR = join(ROOT, 'tests', 'roms');

function hexByte(v) {
  return '$' + (v & 0xff).toString(16).padStart(2, '0');
}

function dbBlock(bytes) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    lines.push('  .db ' + Array.from(bytes.slice(i, i + 16)).map(hexByte).join(', '));
  }
  return lines.join('\n');
}

const SMS_PALETTE = Object.freeze([
  0x00, 0x03, 0x0c, 0x30, 0x0f, 0x33, 0x3c, 0x3f,
  0x0b, 0x0a, 0x39, 0x25, 0x16, 0x1b, 0x2a, 0x3a,
  0x30, 0x0f, 0x3f, 0x33, 0x3c, 0x03, 0x0c, 0x2a,
  0x16, 0x39, 0x0b, 0x25, 0x1b, 0x3a, 0x00, 0x3f,
]);

function ggCramFromSms(palette) {
  const out = new Uint8Array(64);
  for (let i = 0; i < 32; i++) {
    const c = palette[i] & 0x3f;
    const r = (c & 3) * 5;
    const g = ((c >> 2) & 3) * 5;
    const b = ((c >> 4) & 3) * 5;
    out[i * 2] = ((g & 0x0f) << 4) | (r & 0x0f);
    out[i * 2 + 1] = b & 0x0f;
  }
  return out;
}

function makeTmsPatternTable() {
  const patterns = [
    new Array(8).fill(0),
    [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01],
    new Array(8).fill(0xff),
    [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55],
    [0xff, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0xff],
    [0xcc, 0xcc, 0x33, 0x33, 0xcc, 0xcc, 0x33, 0x33],
    [0xf0, 0xf0, 0xf0, 0xf0, 0x0f, 0x0f, 0x0f, 0x0f],
    [0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18],
  ];
  const out = new Uint8Array(32 * 8);
  for (let tile = 0; tile < 32; tile++) out.set(patterns[tile % 8], tile * 8);
  return out;
}

function putSprite(sat, index, y, x, pattern, attr) {
  sat[index * 4] = y & 0xff;
  sat[index * 4 + 1] = x & 0xff;
  sat[index * 4 + 2] = pattern & 0xff;
  sat[index * 4 + 3] = attr & 0xff;
}

function makeSat(sprites) {
  const sat = new Uint8Array(256);
  for (let i = 0; i < 32; i++) sat[i * 4] = 0xd0;
  sprites.forEach((s, i) => putSprite(sat, i, s.y, s.x, s.pattern, s.attr ?? 0));
  return sat;
}

const Z80_HELPERS = `
.equ VDP_DATA, $BE
.equ VDP_CTRL, $BF

writeVdpReg:
  di
  push af
  out (VDP_CTRL), a
  ld a, c
  or $80
  out (VDP_CTRL), a
  pop af
  ret

setVramWrite:
  ld a, l
  out (VDP_CTRL), a
  ld a, h
  and $3f
  or $40
  out (VDP_CTRL), a
  ret

setCramWrite:
  ld a, l
  out (VDP_CTRL), a
  ld a, h
  and $3f
  or $c0
  out (VDP_CTRL), a
  ret

copyVramBytes:
  ld a, (hl)
  out (VDP_DATA), a
  inc hl
  dec bc
  ld a, b
  or c
  jr nz, copyVramBytes
  ret

copyCramBytes:
  ld a, (hl)
  out (VDP_DATA), a
  inc hl
  dec bc
  ld a, b
  or c
  jr nz, copyCramBytes
  ret
`;

function withHelpers(source) {
  return `${source}\n${Z80_HELPERS}\n`;
}

function writeSegaHeader(rom, { isGG, productCode }) {
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = 'TMR SEGA'.charCodeAt(i);
  rom[0x7ff8] = 0x00;
  rom[0x7ff9] = 0x00;
  let checksum = 0;
  for (let i = 0; i < 0x7ff0; i++) checksum = (checksum + rom[i]) & 0xffff;
  rom[0x7ffa] = checksum & 0xff;
  rom[0x7ffb] = (checksum >> 8) & 0xff;
  const codeDigits = String(productCode % 10000).padStart(4, '0').split('').map(Number);
  rom[0x7ffc] = (codeDigits[0] << 4) | codeDigits[1];
  rom[0x7ffd] = (codeDigits[2] << 4) | codeDigits[3];
  rom[0x7ffe] = 0x00;
  const region = isGG ? 6 : 4;
  rom[0x7fff] = ((region & 0x0f) << 4) | 0x0c;
}

function packSmsRom(source, { isGG = false, productCode = 5101, size = 0x8000 } = {}) {
  const { bytes, end } = assembleZ80(withHelpers(source));
  if (end > 0x7ff0) throw new Error(`ROM source too large: $${end.toString(16)}`);
  const rom = new Uint8Array(size).fill(0xff);
  rom.set(bytes, 0);
  writeSegaHeader(rom, { isGG, productCode });
  return rom;
}

/** Build a simple setup ROM: palette, VRAM blocks, register writes (R1 last). */
function buildTmsRom({ blocks, cram, regs, r1, isGG, productCode }) {
  const cramData = isGG ? cram : Uint8Array.from(cram);
  const vramWrites = blocks.map((b) => `
  ld hl, $${(b.addr & 0xffff).toString(16).padStart(4, '0')}
  call setVramWrite
  ld hl, ${b.label}
  ld bc, ${b.bytes.length}
  call copyVramBytes`).join('\n');
  const regWrites = regs.map(([reg, value]) => `
  ld c, ${reg}
  ld a, ${hexByte(value)}
  call writeVdpReg`).join('\n');
  const data = blocks.map((b) => `${b.label}:\n${dbBlock(b.bytes)}`).join('\n');
  const source = `
.org $0000
  di
  im 1
  ld sp, $dff0
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, ${cramData.length}
  call copyCramBytes
${vramWrites}
${regWrites}
  ld c, 1
  ld a, ${hexByte(r1)}
  call writeVdpReg
mainLoop:
  jr mainLoop

cramData:
${dbBlock(cramData)}
${data}
`;
  return packSmsRom(source, { isGG, productCode });
}

/* ------------------------------------------------------------------ */
/* 1. Graphics I (mode 0)                                              */
/* ------------------------------------------------------------------ */

export function buildSmsGraphics1Rom() {
  const pattern = makeTmsPatternTable();
  const color = new Uint8Array(32);
  color[0] = 0x20; // bg=0 (backdrop blue), fg=2 green
  color[1] = 0x40; // fg=4 yellow
  color[2] = 0x70; // fg=7 white
  color[3] = 0x50; // fg=5 cyan
  const name = new Uint8Array(32 * 24);
  for (let row = 0; row < 24; row++) {
    for (let col = 0; col < 32; col++) {
      const group = (row >> 1) & 3;
      const variant = 1 + ((row + col) % 7);
      name[row * 32 + col] = group * 8 + variant;
    }
  }
  const sat = makeSat([
    { y: 40, x: 30, pattern: 2, attr: 1 },
    { y: 40, x: 50, pattern: 3, attr: 2 },
    { y: 40, x: 70, pattern: 4, attr: 3 },
    { y: 40, x: 90, pattern: 7, attr: 4 },
    { y: 40, x: 110, pattern: 2, attr: 5 }, // dropped: 5th sprite on the line
    { y: 100, x: 36, pattern: 5, attr: 0x80 | 2 }, // early clock shifts 32 px left
    { y: 140, x: 180, pattern: 6, attr: 5 },
    { y: 160, x: 40, pattern: 7, attr: 2 },
  ]);
  return buildTmsRom({
    cram: SMS_PALETTE,
    regs: [[0, 0x00], [2, 0x0e], [3, 0x20], [4, 0x00], [5, 0x76], [6, 0x00], [7, 0x00]],
    r1: 0x40,
    productCode: 5101,
    blocks: [
      { addr: 0x0000, label: 'patternData', bytes: pattern },
      { addr: 0x0800, label: 'colorData', bytes: color },
      { addr: 0x3800, label: 'nameData', bytes: name },
      { addr: 0x3b00, label: 'satData', bytes: sat },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* 2. Text (mode 1)                                                    */
/* ------------------------------------------------------------------ */

export function buildSmsTextRom() {
  const chars = [
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
    [0xfc, 0x84, 0x84, 0x84, 0x84, 0x84, 0xfc, 0x00],
    [0xf0, 0x80, 0x80, 0xf0, 0x80, 0x80, 0x80, 0x00],
    [0xf8, 0x80, 0x80, 0xf0, 0x80, 0x00, 0x00, 0x00],
    [0xfc, 0x80, 0x80, 0x80, 0x80, 0x80, 0xfc, 0x00],
    [0xa8, 0xa8, 0xa8, 0xa8, 0xa8, 0xa8, 0xa8, 0x00],
    [0x50, 0xa8, 0xa8, 0x50, 0x20, 0x20, 0x50, 0x00],
    [0xfc, 0xa8, 0x54, 0xa8, 0x54, 0xa8, 0xfc, 0x00],
  ];
  const pattern = new Uint8Array(8 * 8);
  chars.forEach((rows, i) => pattern.set(rows, i * 8));
  const name = new Uint8Array(40 * 24);
  for (let row = 0; row < 24; row++) {
    for (let col = 0; col < 40; col++) {
      name[row * 40 + col] = 1 + ((row * 3 + col * 5) % 7);
    }
  }
  const cram = Uint8Array.from(SMS_PALETTE);
  cram[3] = 0x0f; // yellow foreground (R7 high nibble = 3)
  cram[16] = 0x30; // blue backdrop (R7 low nibble = 0)
  return buildTmsRom({
    cram,
    regs: [[0, 0x00], [2, 0x0e], [3, 0x00], [4, 0x00], [5, 0x76], [6, 0x00], [7, 0x30]],
    r1: 0x50, // display on + M1 text
    productCode: 5102,
    blocks: [
      { addr: 0x0000, label: 'patternData', bytes: pattern },
      { addr: 0x3800, label: 'nameData', bytes: name },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* 3. Graphics II (mode 2)                                             */
/* ------------------------------------------------------------------ */

function makeGraphics2Data() {
  const basePatterns = [
    new Array(8).fill(0),
    [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01],
    [0xff, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0xff],
    [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55],
    [0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18],
    [0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f],
    [0xc3, 0xc3, 0x3c, 0x3c, 0x3c, 0x3c, 0xc3, 0xc3],
    [0x81, 0x42, 0x24, 0x18, 0x18, 0x24, 0x42, 0x81],
  ];
  const patterns = new Uint8Array(3 * 64);
  const colors = new Uint8Array(3 * 64);
  for (let g = 0; g < 3; g++) {
    for (let t = 0; t < 8; t++) {
      const pat = basePatterns[(t + g) % 8];
      patterns.set(pat, g * 64 + t * 8);
      for (let row = 0; row < 8; row++) {
        let fg = 1 + ((g * 3 + t + row) % 7);
        let bg = (row & 1) ? (1 + ((t + g + 1) % 7)) : 0;
        if (bg === fg) fg = 1 + (fg % 7);
        colors[g * 64 + t * 8 + row] = ((fg & 0x0f) << 4) | (bg & 0x0f);
      }
    }
  }
  const name = new Uint8Array(32 * 24);
  for (let row = 0; row < 24; row++) {
    for (let col = 0; col < 32; col++) name[row * 32 + col] = 1 + ((row + col) % 7);
  }
  return { patterns, colors, name };
}

export function buildSmsGraphics2Rom() {
  const { patterns, colors, name } = makeGraphics2Data();
  const sat = makeSat([
    { y: 50, x: 60, pattern: 2, attr: 1 },
    { y: 50, x: 90, pattern: 3, attr: 2 },
    { y: 120, x: 200, pattern: 4, attr: 3 },
  ]);
  const blocks = [];
  for (let g = 0; g < 3; g++) {
    blocks.push({ addr: g * 0x800, label: `patternGroup${g}`, bytes: patterns.slice(g * 64, g * 64 + 64) });
  }
  for (let g = 0; g < 3; g++) {
    blocks.push({ addr: 0x2000 + g * 0x800, label: `colorGroup${g}`, bytes: colors.slice(g * 64, g * 64 + 64) });
  }
  blocks.push({ addr: 0x3800, label: 'nameData', bytes: name });
  blocks.push({ addr: 0x3b00, label: 'satData', bytes: sat });
  return buildTmsRom({
    cram: SMS_PALETTE,
    regs: [[0, 0x02], [2, 0x0e], [3, 0x80], [4, 0x00], [5, 0x76], [6, 0x00], [7, 0x00]],
    r1: 0x40,
    productCode: 5103,
    blocks,
  });
}

export function buildGgGraphics2Rom() {
  const { patterns, colors, name } = makeGraphics2Data();
  const sat = makeSat([
    { y: 60, x: 70, pattern: 2, attr: 1 },
    { y: 60, x: 120, pattern: 3, attr: 2 },
    { y: 110, x: 170, pattern: 4, attr: 3 },
  ]);
  const blocks = [];
  for (let g = 0; g < 3; g++) {
    blocks.push({ addr: g * 0x800, label: `patternGroup${g}`, bytes: patterns.slice(g * 64, g * 64 + 64) });
  }
  for (let g = 0; g < 3; g++) {
    blocks.push({ addr: 0x2000 + g * 0x800, label: `colorGroup${g}`, bytes: colors.slice(g * 64, g * 64 + 64) });
  }
  blocks.push({ addr: 0x3800, label: 'nameData', bytes: name });
  blocks.push({ addr: 0x3b00, label: 'satData', bytes: sat });
  return buildTmsRom({
    cram: ggCramFromSms(SMS_PALETTE),
    regs: [[0, 0x02], [2, 0x0e], [3, 0x80], [4, 0x00], [5, 0x76], [6, 0x00], [7, 0x00]],
    r1: 0x40,
    productCode: 5104,
    isGG: true,
    blocks,
  });
}

/* ------------------------------------------------------------------ */
/* 4. Multicolor (mode 3)                                              */
/* ------------------------------------------------------------------ */

export function buildSmsMulticolorRom() {
  const pattern = new Uint8Array(16 * 8);
  for (let t = 0; t < 16; t++) {
    for (let b = 0; b < 8; b++) {
      const hi = (t + b + 1) % 16;
      const lo = (t * 2 + b + 3) % 16;
      pattern[t * 8 + b] = ((hi & 0x0f) << 4) | (lo & 0x0f);
    }
  }
  const name = new Uint8Array(32 * 24);
  for (let row = 0; row < 24; row++) {
    for (let col = 0; col < 32; col++) name[row * 32 + col] = (row * 5 + col * 3) % 16;
  }
  const spritePatterns = new Uint8Array(4 * 8);
  spritePatterns.set([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0);
  spritePatterns.set([0x7e, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x7e], 8);
  spritePatterns.set([0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18], 16);
  spritePatterns.set([0xff, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0xff], 24);
  const sat = makeSat([
    { y: 60, x: 80, pattern: 1, attr: 1 },
    { y: 60, x: 110, pattern: 2, attr: 2 },
    { y: 60, x: 140, pattern: 3, attr: 3 },
    { y: 60, x: 170, pattern: 1, attr: 4 },
    { y: 60, x: 200, pattern: 2, attr: 5 }, // 5th on line -> dropped
  ]);
  return buildTmsRom({
    cram: SMS_PALETTE,
    regs: [[0, 0x00], [2, 0x0e], [3, 0x00], [4, 0x00], [5, 0x76], [6, 0x01], [7, 0x00]],
    r1: 0x48, // display on + M3 multicolor
    productCode: 5105,
    blocks: [
      { addr: 0x0000, label: 'patternData', bytes: pattern },
      { addr: 0x0800, label: 'spritePatternData', bytes: spritePatterns },
      { addr: 0x3800, label: 'nameData', bytes: name },
      { addr: 0x3b00, label: 'satData', bytes: sat },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* 5. TMS sprites 16x16 + 2x zoom                                      */
/* ------------------------------------------------------------------ */

export function buildSmsTmsSpritesRom() {
  const pattern = makeTmsPatternTable();
  const color = new Uint8Array(32);
  color[0] = 0x20;
  color[1] = 0x40;
  color[2] = 0x70;
  color[3] = 0x50;
  const name = new Uint8Array(32 * 24);
  for (let row = 0; row < 24; row++) {
    for (let col = 0; col < 32; col++) name[row * 32 + col] = 1 + ((row + col) % 3);
  }
  const sat = makeSat([
    { y: 20, x: 40, pattern: 4, attr: 1 },
    { y: 20, x: 100, pattern: 4, attr: 2 },
    { y: 90, x: 10, pattern: 4, attr: 0x80 | 3 }, // early clock
    { y: 90, x: 80, pattern: 4, attr: 4 },
    { y: 90, x: 150, pattern: 4, attr: 5 }, // 5th on line -> dropped
    { y: 150, x: 160, pattern: 4, attr: 2 },
  ]);
  return buildTmsRom({
    cram: SMS_PALETTE,
    regs: [[0, 0x00], [2, 0x0e], [3, 0x20], [4, 0x00], [5, 0x76], [6, 0x00], [7, 0x00]],
    r1: 0x43, // display on + 16x16 sprites + 2x zoom
    productCode: 5106,
    blocks: [
      { addr: 0x0000, label: 'patternData', bytes: pattern },
      { addr: 0x0800, label: 'colorData', bytes: color },
      { addr: 0x3800, label: 'nameData', bytes: name },
      { addr: 0x3b00, label: 'satData', bytes: sat },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* 6. Mode 4 per-line scroll, vertical scroll and blank frame          */
/* ------------------------------------------------------------------ */

function makeMode4PatternTable() {
  const out = new Uint8Array(5 * 32);
  for (let tile = 1; tile <= 4; tile++) {
    for (let row = 0; row < 8; row++) {
      for (let p = 0; p < 4; p++) {
        if ((tile >> p) & 1) out[tile * 32 + row * 4 + p] = 0xff;
      }
    }
  }
  return out;
}

export function buildSmsScrollBlankRom() {
  const pattern = makeMode4PatternTable();
  const name = new Uint8Array(32 * 28 * 2);
  for (let row = 0; row < 28; row++) {
    for (let col = 0; col < 32; col++) {
      const a = (row * 32 + col) * 2;
      name[a] = 1 + ((col + row * 2) % 4);
      name[a + 1] = 0;
    }
  }
  const sat = new Uint8Array(256);
  sat[0] = 0xd0;
  const source = `
.equ SCROLL, $C000
.equ FRAME, $C001
.org $0000
  jp reset
.org $0038
  jp irqHandler
.org $0066
  jp nmiHandler
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  xor a
  ld (SCROLL), a
  ld (FRAME), a
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, 32
  call copyCramBytes
  ld hl, $0000
  call setVramWrite
  ld hl, patternData
  ld bc, ${pattern.length}
  call copyVramBytes
  ld hl, $3800
  call setVramWrite
  ld hl, nameData
  ld bc, ${name.length}
  call copyVramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  ld c, 0
  ld a, $14
  call writeVdpReg
  ld c, 2
  ld a, $ff
  call writeVdpReg
  ld c, 5
  ld a, $ff
  call writeVdpReg
  ld c, 6
  ld a, $fb
  call writeVdpReg
  ld c, 7
  ld a, $00
  call writeVdpReg
  ld c, 8
  ld a, $00
  call writeVdpReg
  ld c, 9
  ld a, $05
  call writeVdpReg
  ld c, 10
  ld a, $00
  call writeVdpReg
  ld c, 1
  ld a, $60
  call writeVdpReg
  ei
mainLoop:
  halt
  jr mainLoop
irqHandler:
  push af
  in a, ($bf)
  and $80
  jr nz, frameIrq
  ld a, (SCROLL)
  add a, 5
  ld (SCROLL), a
  out ($bf), a
  ld a, $88
  out ($bf), a
  jr irqDone
frameIrq:
  ld a, (FRAME)
  inc a
  ld (FRAME), a
  cp 2
  jr nz, checkOff2
  ld c, 1
  xor a
  call writeVdpReg
  jr irqDone
checkOff2:
  cp 3
  jr nz, checkOn
  ld c, 1
  xor a
  call writeVdpReg
  jr irqDone
checkOn:
  cp 4
  jr nz, irqDone
  ld c, 1
  ld a, $60
  call writeVdpReg
irqDone:
  pop af
  ei
  reti
nmiHandler:
  retn
cramData:
${dbBlock(SMS_PALETTE)}
patternData:
${dbBlock(pattern)}
nameData:
${dbBlock(name)}
satData:
${dbBlock(sat)}
`;
  return packSmsRom(source, { productCode: 5107 });
}

/* ------------------------------------------------------------------ */
/* NES 2.0 edge-case ROMs                                              */
/* ------------------------------------------------------------------ */

function makeNes2(prg, chr, { mapper = 0, mirroringVertical = true, prgRamShift = 0, chrRamShift = 0, tvCode = 0, trainer = null } = {}) {
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  const prgBanks = prg.length / 16384;
  const chrBanks = chr.length / 8192;
  header[4] = prgBanks & 0xff;
  header[5] = chrBanks & 0xff;
  header[6] = (mirroringVertical ? 0x01 : 0x00) | (trainer ? 0x04 : 0x00) | ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | 0x08;
  header[8] = (mapper >> 8) & 0x0f;
  header[9] = ((prgBanks >> 8) & 0x0f) | (((chrBanks >> 8) & 0x0f) << 4);
  header[10] = prgRamShift & 0x0f;
  header[11] = chrRamShift & 0x0f;
  header[12] = tvCode & 0xff;
  const trainerBytes = trainer ? 512 : 0;
  const rom = new Uint8Array(16 + trainerBytes + prg.length + chr.length);
  rom.set(header, 0);
  if (trainer) rom.set(trainer, 16);
  rom.set(prg, 16 + trainerBytes);
  rom.set(chr, 16 + trainerBytes + prg.length);
  return rom;
}

function assembleNrom16k(source) {
  const full = `.org $C000\n${source}\n.org $FFFA\n.word reset, reset, reset\n`;
  const { image } = assemble6502(full, { origin: 0xC000, fill: 0xff });
  if (image.length !== 16384) throw new Error(`expected 16 KiB PRG image, got ${image.length}`);
  return image;
}

function makeChr() {
  const chr = new Uint8Array(8192);
  // Simple tiles: tile 1 solid colour 1, tile 2 solid colour 2, tile 3 solid colour 3.
  for (let tile = 1; tile <= 3; tile++) {
    chr.fill(0xff, tile * 16, tile * 16 + 8);
    if (tile & 2) chr.fill(0xff, tile * 16 + 8, tile * 16 + 16);
  }
  return chr;
}

export function buildNes2TrainerRom() {
  const source = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$00
  sta $00
  lda $7000
  cmp #$5a
  bne fail
  lda $7055
  cmp #$56
  bne fail
  lda $71ff
  cmp #$a5
  bne fail
  lda #$aa
  sta $7200
  lda $7200
  cmp #$aa
  bne fail
  lda #$55
  sta $10
  jmp done
fail:
  lda #$ee
  sta $10
done:
  inc $21
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  jmp done
`;
  const prg = assembleNrom16k(source);
  const trainer = new Uint8Array(512);
  for (let i = 0; i < 512; i++) trainer[i] = (i * 7 + 3) & 0xff;
  trainer[0] = 0x5a;
  trainer[0x55] = 0x56;
  trainer[0x1ff] = 0xa5;
  return makeNes2(prg, makeChr(), { prgRamShift: 7, trainer });
}

export function buildNes2RamRom() {
  const source = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$11
  sta $6000
  lda #$22
  sta $61ff
  lda #$33
  sta $7000
  lda #$44
  sta $7fff
  lda $6000
  cmp #$11
  bne fail
  lda $61ff
  cmp #$22
  bne fail
  lda $7000
  cmp #$33
  bne fail
  lda $7fff
  cmp #$44
  bne fail
  ; CHR-RAM write/read through the PPU data port
  lda #$00
  sta $2000
  sta $2001
  bit $2002
  lda #$00
  sta $2006
  sta $2006
  lda #$a5
  sta $2007
  lda #$00
  sta $2006
  sta $2006
  lda $2007
  lda $2007
  cmp #$a5
  bne fail
  lda #$5a
  sta $20
  lda #$55
  sta $10
  jmp done
fail:
  lda #$ee
  sta $10
done:
  inc $21
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  jmp done
`;
  const prg = assembleNrom16k(source);
  return makeNes2(prg, new Uint8Array(0), { prgRamShift: 8, chrRamShift: 7 });
}

export function buildNes2PalRom() {
  const source = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$01
  sta $20
  lda #$55
  sta $10
done:
  inc $21
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  nop
  jmp done
`;
  const prg = assembleNrom16k(source);
  return makeNes2(prg, makeChr(), { tvCode: 1 });
}

/* ------------------------------------------------------------------ */
/* Registry / CLI                                                      */
/* ------------------------------------------------------------------ */

export const ROUND51_ROMS = Object.freeze([
  ['sms', 'polycore-r51-sms-graphics1.sms', buildSmsGraphics1Rom],
  ['sms', 'polycore-r51-sms-text.sms', buildSmsTextRom],
  ['sms', 'polycore-r51-sms-graphics2.sms', buildSmsGraphics2Rom],
  ['sms', 'polycore-r51-sms-multicolor.sms', buildSmsMulticolorRom],
  ['sms', 'polycore-r51-sms-tms-sprites.sms', buildSmsTmsSpritesRom],
  ['sms', 'polycore-r51-sms-scroll-blank.sms', buildSmsScrollBlankRom],
  ['sms', 'polycore-r51-gg-graphics2.gg', buildGgGraphics2Rom],
  ['nes', 'polycore-r51-nes2-trainer.nes', buildNes2TrainerRom],
  ['nes', 'polycore-r51-nes2-ram.nes', buildNes2RamRom],
  ['nes', 'polycore-r51-nes2-pal.nes', buildNes2PalRom],
]);

export const ROUND51_ROM_FILES = Object.freeze(ROUND51_ROMS.map(([, file]) => file));

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  mkdirSync(SMS_DIR, { recursive: true });
  for (const [kind, file, builder] of ROUND51_ROMS) {
    const rom = builder();
    const dir = kind === 'sms' ? SMS_DIR : NES_DIR;
    writeFileSync(join(dir, file), rom);
    console.log(`wrote ${kind === 'sms' ? 'sms/' : ''}${file} (${rom.length} bytes)`);
  }
}
