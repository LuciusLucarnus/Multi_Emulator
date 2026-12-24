/**
 * PolyCore Round 35 - Master System / Game Gear core measurement ROMs.
 *
 * Generates 16 original self-test ROMs covering VDP line/VBlank IRQ timing,
 * sprite overflow/collision/priority, the 8-sprite zoom limit, scroll locks,
 * VRAM read-buffer/latch and register timing, Game Gear CRAM latch, PSG
 * tones/noise/stereo, controller ports and region detection, BIOS startup,
 * Game Gear boot mode and save-state round-trip workloads.
 *
 * Run directly to write tests/roms/sms/polycore-r35-*.{sms,gg}.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleZ80 } from './asmz80.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROM_DIR = join(__dirname, '..', 'tests', 'roms', 'sms');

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

function makeTile(fn) {
  const out = [];
  for (let row = 0; row < 8; row++) {
    const planes = [0, 0, 0, 0];
    for (let x = 0; x < 8; x++) {
      const c = fn(x, row);
      for (let p = 0; p < 4; p++) if ((c >> p) & 1) planes[p] |= 1 << (7 - x);
    }
    out.push(...planes);
  }
  return out;
}

function solidTile(colour) {
  return makeTile(() => colour);
}

function emptyTile() {
  return new Array(32).fill(0);
}

function regWrites(pairs) {
  return pairs.map(([reg, value]) =>
    `  ld c, ${reg}\n  ld a, ${hexByte(value)}\n  call writeVdpReg\n`,
  ).join('');
}

const HELPERS = `
.equ VDP_DATA, $BE
.equ VDP_CTRL, $BF
.equ PSG_PORT, $7F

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

setVramRead:
  ld a, l
  out (VDP_CTRL), a
  ld a, h
  and $3f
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

psgOut:
  out (PSG_PORT), a
  ret

clearRam:
  ld hl, $c000
  ld b, 0
  xor a
clearRamLoop:
  ld (hl), a
  inc hl
  djnz clearRamLoop
  ret
`;

function withHelpers(source) {
  return `${source}\n${HELPERS}\n`;
}

function writeHeader(rom, { isGG, sizeCode = 0x0c, productCode, regionCode = null }) {
  const sig = 'TMR SEGA';
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = sig.charCodeAt(i);
  rom[0x7ff8] = 0x00;
  rom[0x7ff9] = 0x00;
  let checksum = 0;
  for (let i = 0; i < 0x7ff0; i++) checksum = (checksum + rom[i]) & 0xffff;
  rom[0x7ffa] = checksum & 0xff;
  rom[0x7ffb] = (checksum >> 8) & 0xff;
  // Sega product code is stored as two BCD bytes (e.g. 3501 -> $35 $01).
  const codeDigits = String(productCode % 10000).padStart(4, '0').split('').map(Number);
  rom[0x7ffc] = (codeDigits[0] << 4) | codeDigits[1];
  rom[0x7ffd] = (codeDigits[2] << 4) | codeDigits[3];
  rom[0x7ffe] = 0x00;
  const region = regionCode ?? (isGG ? 6 : 4);
  rom[0x7fff] = ((region & 0x0f) << 4) | (sizeCode & 0x0f);
  return checksum;
}

function packRom(source, { isGG = false, productCode, regionCode = null, size = 0x8000 } = {}) {
  const { bytes, end } = assembleZ80(withHelpers(source));
  if (end > 0x7ff0) throw new Error(`ROM source too large: $${end.toString(16)}`);
  const rom = new Uint8Array(size).fill(0xff);
  rom.set(bytes, 0);
  writeHeader(rom, { isGG, productCode, regionCode });
  return rom;
}

const PALETTE = (() => {
  const p = new Array(32).fill(0);
  p[1] = 0x03; p[2] = 0x0c; p[3] = 0x30; p[4] = 0x0f;
  p[17] = 0x30; p[18] = 0x0c; p[19] = 0x3f;
  return p;
})();

/* --- 1. VDP line IRQ + VBlank IRQ --------------------------------------- */

export function buildVdpLineIrqRom() {
  const sat = new Uint8Array(256);
  sat[0] = 0xd0;
  const source = `
.equ LINE_COUNT, $C000
.equ FRAME_COUNT, $C001
.equ LAST_STATUS, $C002
.equ MAGIC, $C003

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
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0x04]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyCramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  in a, ($bf)
  ld c, 0
  ld a, $14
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
  ld (LAST_STATUS), a
  and $80
  jr nz, frameIrq
  ld a, (LINE_COUNT)
  inc a
  ld (LINE_COUNT), a
  jr irqDone
frameIrq:
  ld a, (FRAME_COUNT)
  inc a
  ld (FRAME_COUNT), a
irqDone:
  pop af
  ei
  reti
nmiHandler:
  retn
paletteData:
${dbBlock(PALETTE)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { productCode: 3501 });
}

/* --- 2. VDP overflow, collision and priority overlap -------------------- */

export function buildVdpFlagsRom() {
  const tiles = [...emptyTile(), ...solidTile(1), ...solidTile(2)];
  const names = new Uint8Array(32 * 28 * 2);
  for (let col = 0; col < 32; col++) {
    names[(6 * 32 + col) * 2] = 2;
    names[(6 * 32 + col) * 2 + 1] = col < 4 ? 0x10 : 0x00;
  }
  const satY = new Array(64).fill(0);
  for (let i = 0; i < 9; i++) satY[i] = 50;
  satY[9] = 0xd0;
  const satUnused = new Array(64).fill(0);
  const satAttr = new Array(128).fill(0);
  for (let i = 0; i < 9; i++) {
    const x = i === 0 ? 10 : i === 1 ? 12 : 40 + (i - 2) * 16;
    satAttr[i * 2] = x;
    satAttr[i * 2 + 1] = 1;
  }
  const sat = [...satY, ...satUnused, ...satAttr];
  const source = `
.equ LAST_STATUS, $C000
.equ FRAME_COUNT, $C001
.equ MAGIC, $C002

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
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0xff]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyCramBytes
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, 96
  call copyVramBytes
  ld hl, $3800
  call setVramWrite
  ld hl, nameData
  ld bc, 1792
  call copyVramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  in a, ($bf)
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
  ld (LAST_STATUS), a
  ld a, (FRAME_COUNT)
  inc a
  ld (FRAME_COUNT), a
  pop af
  ei
  reti
nmiHandler:
  retn
paletteData:
${dbBlock(PALETTE)}
tileData:
${dbBlock(tiles)}
nameData:
${dbBlock(names)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { productCode: 3502 });
}

/* --- 3. VDP 8-sprite limit with zoom and transparent sprites ------------ */

export function buildVdpSpritesRom() {
  const tiles = [...emptyTile(), ...solidTile(1)];
  const palette = new Array(32).fill(0);
  palette[17] = 0x30;
  const satY = new Array(64).fill(0);
  for (let i = 0; i < 9; i++) satY[i] = 40;
  satY[9] = 0xd0;
  const satUnused = new Array(64).fill(0);
  const satAttr = new Array(128).fill(0);
  for (let i = 0; i < 7; i++) {
    satAttr[i * 2] = 8 + i * 24;
    satAttr[i * 2 + 1] = 1;
  }
  satAttr[7 * 2] = 184; satAttr[7 * 2 + 1] = 0; // transparent, still counts
  satAttr[8 * 2] = 204; satAttr[8 * 2 + 1] = 1; // 9th sprite dropped
  const sat = [...satY, ...satUnused, ...satAttr];
  const source = `
.equ LAST_STATUS, $C000
.equ FRAME_COUNT, $C001
.equ MAGIC, $C002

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
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0xff]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyCramBytes
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, 64
  call copyVramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  in a, ($bf)
  ld c, 1
  ld a, $61
  call writeVdpReg
  ei
mainLoop:
  halt
  jr mainLoop
irqHandler:
  push af
  in a, ($bf)
  ld (LAST_STATUS), a
  ld a, (FRAME_COUNT)
  inc a
  ld (FRAME_COUNT), a
  pop af
  ei
  reti
nmiHandler:
  retn
paletteData:
${dbBlock(palette)}
tileData:
${dbBlock(tiles)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { productCode: 3503 });
}

/* --- 4. VDP scroll locks (R0 bit 6/7) ----------------------------------- */

export function buildVdpScrollLockRom() {
  const tiles = [
    ...emptyTile(),
    ...solidTile(1),
    ...solidTile(2),
    ...solidTile(3),
    ...solidTile(4)
  ];
  const names = new Uint8Array(32 * 28 * 2);
  for (let row = 0; row < 28; row++) {
    for (let col = 0; col < 32; col++) {
      let tile;
      if (row <= 1) tile = col < 4 ? 1 : 2;
      else if (row === 2) tile = 3;
      else tile = 4;
      names[(row * 32 + col) * 2] = tile;
    }
  }
  const palette = new Array(32).fill(0);
  palette[1] = 0x03; palette[2] = 0x0c; palette[3] = 0x30; palette[4] = 0x0f;
  const source = `
.equ MAGIC, $C000

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x08], [9, 0x08], [10, 0xff]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyCramBytes
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, 160
  call copyVramBytes
  ld hl, $3800
  call setVramWrite
  ld hl, nameData
  ld bc, 1792
  call copyVramBytes
  in a, ($bf)
  ld c, 0
  ld a, $c4
  call writeVdpReg
  ld c, 1
  ld a, $40
  call writeVdpReg
  jr __spin
__spin:
  jr __spin
paletteData:
${dbBlock(palette)}
tileData:
${dbBlock(tiles)}
nameData:
${dbBlock(names)}
`;
  return packRom(source, { productCode: 3504 });
}

/* --- 5. VDP VRAM read-buffer, latch and address auto-increment ---------- */

export function buildVdpVramLatchRom() {
  const source = `
.equ MAGIC, $C00F

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0xff]])}
  ld hl, $0000
  call setVramWrite
  ld a, $11
  out ($be), a
  ld a, $22
  out ($be), a
  ld a, $33
  out ($be), a
  ld hl, $0000
  call setVramRead
  in a, ($be)
  ld ($c000), a
  in a, ($be)
  ld ($c001), a
  in a, ($be)
  ld ($c002), a
  ld hl, $0000
  call setVramWrite
  ld a, $99
  out ($be), a
  in a, ($be)
  ld ($c003), a
  in a, ($be)
  ld ($c004), a
  in a, ($be)
  ld ($c005), a
  ld hl, $0100
  call setVramWrite
  ld a, $aa
  out ($be), a
  ld a, $bb
  out ($be), a
  ld hl, $0100
  call setVramRead
  in a, ($be)
  ld ($c006), a
  in a, ($be)
  ld ($c007), a
  ld hl, $3fff
  call setVramWrite
  ld a, $aa
  out ($be), a
  ld a, $bb
  out ($be), a
  ld hl, $3fff
  call setVramRead
  in a, ($be)
  ld ($c008), a
  in a, ($be)
  ld ($c009), a
  ld c, 1
  ld a, $40
  call writeVdpReg
  ld hl, $0200
  call setVramWrite
  ld a, $5a
  out ($be), a
  ld a, $5a
  ld ($c00a), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { productCode: 3505 });
}

/* --- 6. VDP register writes during active rendering --------------------- */

export function buildVdpRegTimingRom() {
  const palette = new Array(32).fill(0);
  palette[16] = 0x00; palette[17] = 0x03; palette[18] = 0x0c; palette[19] = 0x0f;
  palette[20] = 0x30; palette[21] = 0x33; palette[22] = 0x3c; palette[23] = 0x3f;
  const sat = new Uint8Array(256);
  sat[0] = 0xd0;
  const source = `
.equ FRAMES, $C000
.equ LINES, $C001
.equ LASTSTAT, $C002
.equ SOFT, $C003
.equ MAGIC, $C004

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
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [3, 0xff], [4, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0x00]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyCramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  in a, ($bf)
  ld c, 0
  ld a, $14
  call writeVdpReg
  ld c, 1
  ld a, $60
  call writeVdpReg
  ei
mainLoop:
  ld a, (SOFT)
  inc a
  ld (SOFT), a
  and $0f
  ld c, 7
  call writeVdpReg
  ld a, $ff
  ld c, 2
  call writeVdpReg
  ld a, (SOFT)
  ld c, 8
  call writeVdpReg
  ld a, (FRAMES)
  ld c, 9
  call writeVdpReg
  ei
  jr mainLoop
irqHandler:
  push af
  push bc
  in a, ($bf)
  ld (LASTSTAT), a
  and $80
  jr nz, vblank
  ld a, (LINES)
  inc a
  ld (LINES), a
  and $07
  ld c, 7
  call writeVdpReg
  ld a, (LINES)
  ld c, 8
  call writeVdpReg
  ld a, (FRAMES)
  ld c, 9
  call writeVdpReg
  ld a, $ff
  ld c, 2
  call writeVdpReg
  ld c, 3
  call writeVdpReg
  ld c, 4
  call writeVdpReg
  ld c, 5
  call writeVdpReg
  ld a, $fb
  ld c, 6
  call writeVdpReg
  xor a
  ld c, 10
  call writeVdpReg
  ld a, $14
  ld c, 0
  call writeVdpReg
  ld a, $60
  ld c, 1
  call writeVdpReg
  jr irqDone
vblank:
  ld a, (FRAMES)
  inc a
  ld (FRAMES), a
irqDone:
  pop bc
  pop af
  ei
  reti
nmiHandler:
  retn
paletteData:
${dbBlock(palette)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { productCode: 3506 });
}

/* --- 7. Game Gear CRAM even/odd write latch ----------------------------- */

export function buildGgCramLatchRom() {
  const source = `
.equ MAGIC, $C000

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0xff]])}
  ld hl, $0000
  call setCramWrite
  ld a, $aa
  out ($be), a
  ld a, $bb
  out ($be), a
  ld hl, $0020
  call setCramWrite
  ld a, $f0
  out ($be), a
  ld a, $00
  out ($be), a
  ld a, $fe
  out ($bf), a
  ld a, $ff
  out ($bf), a
  ld a, $12
  out ($be), a
  ld a, $34
  out ($be), a
  ld a, $56
  out ($be), a
  ld a, $78
  out ($be), a
  ld c, 1
  ld a, $40
  call writeVdpReg
  ld hl, $0020
  call setCramWrite
  ld a, $f0
  out ($be), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { isGG: true, productCode: 3507 });
}

/* --- 8. PSG tones, 10-bit divider registers and volume latch/data ------- */

export function buildPsgTonesRom() {
  const source = `
.equ MAGIC, $C000

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
${regWrites([[0, 0x04], [1, 0x00]])}
  ld a, $8c
  out ($7f), a
  ld a, $1f
  out ($7f), a
  ld a, $90
  out ($7f), a
  ld a, $05
  out ($7f), a
  ld a, $a0
  out ($7f), a
  ld a, $15
  out ($7f), a
  ld a, $b0
  out ($7f), a
  ld a, $c3
  out ($7f), a
  ld a, $0a
  out ($7f), a
  ld a, $d2
  out ($7f), a
  ld a, $ff
  out ($7f), a
  ld a, $35
  ld (MAGIC), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { productCode: 3508 });
}

/* --- 9. PSG noise channel and tone-2 clock mode ------------------------- */

export function buildPsgNoiseRom() {
  const source = `
.equ MAGIC, $C000

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
${regWrites([[0, 0x04], [1, 0x00]])}
  ld a, $c5
  out ($7f), a
  ld a, $13
  out ($7f), a
  ld a, $e7
  out ($7f), a
  ld a, $f0
  out ($7f), a
  ld a, $35
  ld (MAGIC), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { productCode: 3509 });
}

/* --- 10. Game Gear stereo panning and host volume ----------------------- */

export function buildGgPsgStereoRom() {
  const source = `
.equ STEREO_READ, $C000
.equ MAGIC, $C001

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
${regWrites([[0, 0x04], [1, 0x00]])}
  ld a, $8c
  out ($7f), a
  ld a, $1f
  out ($7f), a
  ld a, $90
  out ($7f), a
  ld a, $a0
  out ($7f), a
  ld a, $15
  out ($7f), a
  ld a, $b0
  out ($7f), a
  ld a, $c3
  out ($7f), a
  ld a, $0a
  out ($7f), a
  ld a, $d0
  out ($7f), a
  ld a, $ff
  out ($7f), a
  ld a, $0f
  out ($06), a
  ld a, $f0
  out ($06), a
  ld a, $21
  out ($06), a
  in a, ($06)
  ld (STEREO_READ), a
  ld a, $35
  ld (MAGIC), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { isGG: true, productCode: 3510 });
}

/* --- 11. Controller ports $DC/$DD and TH/TR behaviour ------------------- */

export function buildIoControllersRom() {
  const source = `
.equ INIT_DC, $C000
.equ INIT_DD, $C001
.equ DD_TH_LOW, $C002
.equ DD_TH_HIGH, $C003
.equ DC_TH_HIGH, $C004
.equ DD_TH_MIX, $C005
.equ DD_INPUTS, $C006
.equ MAGIC, $C007

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
  in a, ($dc)
  ld (INIT_DC), a
  in a, ($dd)
  ld (INIT_DD), a
  xor a
  out ($3f), a
  in a, ($dd)
  ld (DD_TH_LOW), a
  ld a, $f0
  out ($3f), a
  in a, ($dd)
  ld (DD_TH_HIGH), a
  in a, ($dc)
  ld (DC_TH_HIGH), a
  ld a, $50
  out ($3f), a
  in a, ($dd)
  ld (DD_TH_MIX), a
  ld a, $af
  out ($3f), a
  in a, ($dd)
  ld (DD_INPUTS), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { productCode: 3511 });
}

/* --- 12. Region detection via port $3F/$DD ------------------------------ */

export function buildIoRegionRom() {
  const source = `
.equ PROBE_HIGH, $C000
.equ PROBE_LOW, $C001
.equ MAGIC, $C002

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
  ld a, $f5
  out ($3f), a
  in a, ($dd)
  ld (PROBE_HIGH), a
  ld a, $55
  out ($3f), a
  in a, ($dd)
  ld (PROBE_LOW), a
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { productCode: 3512, regionCode: 3 });
}

/* --- 13. BIOS handoff target (synthetic BIOS runs first) ---------------- */

export function buildBiosStartRom() {
  const source = `
.equ CART_MARK, $C000

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, $ab
  out ($3e), a
  ld a, $35
  ld (CART_MARK), a
${regWrites([[0, 0x04], [1, 0x00], [7, 0x00]])}
  ld c, 1
  ld a, $40
  call writeVdpReg
  jr __spin
__spin:
  jr __spin
`;
  return packRom(source, { productCode: 3513 });
}

/* --- 14. Game Gear boot mode without BIOS ------------------------------- */

export function buildGgBootRom() {
  const source = `
.equ PORT0_READ, $C000
.equ PORT6_INIT, $C001
.equ PORT6_READ, $C002
.equ CART_BYTE, $C003
.equ BOOT_RAM0, $C004
.equ DC_READ, $C005
.equ MAGIC, $C006

.org $0000
  jp reset
.org $0038
  ei
  reti
.org $0066
  retn
.org $0100
reset:
  di
  im 1
  ld sp, $dff0
  ld a, ($c000)
  ld (BOOT_RAM0), a
  xor a
  ld ($c000), a
  in a, ($00)
  ld (PORT0_READ), a
  in a, ($06)
  ld (PORT6_INIT), a
  ld a, $5a
  out ($06), a
  in a, ($06)
  ld (PORT6_READ), a
  xor a
  out ($3e), a
  ld a, ($0200)
  ld (CART_BYTE), a
  in a, ($dc)
  ld (DC_READ), a
  ld a, $35
  ld (MAGIC), a
  jr __spin
__spin:
  jr __spin
.org $0200
  .db $77
`;
  return packRom(source, { isGG: true, productCode: 3514 });
}

/* --- 15. SMS save-state round-trip workload ----------------------------- */

function saveStateNameTable() {
  const names = new Uint8Array(32 * 28 * 2);
  for (let i = 0; i < 32 * 28; i++) {
    names[i * 2] = ((i >> 5) & 1) ? 2 : 1;
    names[i * 2 + 1] = 0;
  }
  return names;
}

function saveStateSat() {
  const satY = new Array(64).fill(0);
  for (let i = 0; i < 9; i++) satY[i] = 50;
  satY[9] = 0xd0;
  const satUnused = new Array(64).fill(0);
  const satAttr = new Array(128).fill(0);
  for (let i = 0; i < 9; i++) {
    satAttr[i * 2] = i === 0 ? 10 : i === 1 ? 12 : 40 + (i - 2) * 16;
    satAttr[i * 2 + 1] = 1;
  }
  return [...satY, ...satUnused, ...satAttr];
}

export function buildSmsSaveStateRom() {
  const tiles = [...emptyTile(), ...solidTile(1), ...solidTile(2)];
  const palette = new Array(32).fill(0);
  palette[1] = 0x03; palette[2] = 0x0c; palette[3] = 0x30;
  palette[16] = 0x30; palette[17] = 0x30; palette[18] = 0x0c;
  const names = saveStateNameTable();
  const sat = saveStateSat();
  const source = `
.equ LAST_STATUS, $C000
.equ LINE_COUNT, $C001
.equ FRAME_COUNT, $C002
.equ SCROLL, $C003
.equ DC_READ, $C005
.equ DD_READ, $C006
.equ MAGIC, $C0FF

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
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
  ld a, $08
  ld ($fffc), a
${regWrites([[0, 0x04], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0x03]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyCramBytes
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, 96
  call copyVramBytes
  ld hl, $3800
  call setVramWrite
  ld hl, nameData
  ld bc, 1792
  call copyVramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  ld a, $8c
  out ($7f), a
  ld a, $1f
  out ($7f), a
  ld a, $90
  out ($7f), a
  ld a, $a0
  out ($7f), a
  ld a, $15
  out ($7f), a
  ld a, $b4
  out ($7f), a
  ld a, $c3
  out ($7f), a
  ld a, $0a
  out ($7f), a
  ld a, $d7
  out ($7f), a
  ld a, $e5
  out ($7f), a
  ld a, $f2
  out ($7f), a
  in a, ($bf)
  ld c, 0
  ld a, $14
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
  push bc
  push de
  push hl
  in a, ($bf)
  ld (LAST_STATUS), a
  and $80
  jr nz, vblank
  ld a, (LINE_COUNT)
  inc a
  ld (LINE_COUNT), a
  ld c, 7
  and $07
  call writeVdpReg
  ld a, (LINE_COUNT)
  ld c, 8
  call writeVdpReg
  jr irqDone
vblank:
  ld a, (FRAME_COUNT)
  inc a
  ld (FRAME_COUNT), a
  ld a, (SCROLL)
  inc a
  ld (SCROLL), a
  ld c, 8
  call writeVdpReg
  ld c, 9
  call writeVdpReg
  ld a, (SCROLL)
  and $0f
  or $90
  call psgOut
  in a, ($dc)
  ld (DC_READ), a
  in a, ($dd)
  ld (DD_READ), a
  ld hl, $9000
  ld a, (hl)
  inc a
  ld (hl), a
  ld hl, $3f80
  call setVramWrite
  ld a, (SCROLL)
  out ($be), a
  ld hl, $9000
  ld a, (hl)
  and $01
  ld ($fffe), a
irqDone:
  pop hl
  pop de
  pop bc
  pop af
  ei
  reti
nmiHandler:
  retn
paletteData:
${dbBlock(palette)}
tileData:
${dbBlock(tiles)}
nameData:
${dbBlock(names)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { productCode: 3515 });
}

/* --- 16. Game Gear save-state round-trip workload ----------------------- */

export function buildGgSaveStateRom() {
  const tiles = [...emptyTile(), ...solidTile(1)];
  const palette = [];
  for (let i = 0; i < 32; i++) palette.push(i === 17 ? 0x30 : 0, i === 17 ? 0x00 : 0x00);
  const sat = saveStateSat();
  const source = `
.equ LAST_STATUS, $C000
.equ LINE_COUNT, $C001
.equ FRAME_COUNT, $C002
.equ STEREO_READ, $C003
.equ DC_READ, $C005
.equ DD_READ, $C006
.equ MAGIC, $C0FF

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
  ld a, $ab
  out ($3e), a
  call clearRam
  ld a, $35
  ld (MAGIC), a
  ld a, $08
  ld ($fffc), a
${regWrites([[0, 0x06], [1, 0x00], [2, 0xff], [5, 0xff], [6, 0xfb], [7, 0x00], [8, 0x00], [9, 0x00], [10, 0x05]])}
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 64
  call copyCramBytes
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, 64
  call copyVramBytes
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  ld a, $8c
  out ($7f), a
  ld a, $1f
  out ($7f), a
  ld a, $90
  out ($7f), a
  ld a, $a0
  out ($7f), a
  ld a, $15
  out ($7f), a
  ld a, $b4
  out ($7f), a
  ld a, $c3
  out ($7f), a
  ld a, $0a
  out ($7f), a
  ld a, $d6
  out ($7f), a
  ld a, $e7
  out ($7f), a
  ld a, $f2
  out ($7f), a
  ld a, $21
  out ($06), a
  in a, ($bf)
  ld c, 0
  ld a, $16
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
  push bc
  push de
  push hl
  in a, ($bf)
  ld (LAST_STATUS), a
  and $80
  jr nz, vblank
  ld a, (LINE_COUNT)
  inc a
  ld (LINE_COUNT), a
  ld c, 7
  and $07
  call writeVdpReg
  ld a, (LINE_COUNT)
  ld c, 8
  call writeVdpReg
  jr irqDone
vblank:
  ld a, (FRAME_COUNT)
  inc a
  ld (FRAME_COUNT), a
  ld a, (FRAME_COUNT)
  and $01
  jr nz, stereoA
  ld a, $5a
  jr stereoOut
stereoA:
  ld a, $21
stereoOut:
  out ($06), a
  in a, ($06)
  ld (STEREO_READ), a
  ld a, (FRAME_COUNT)
  and $0f
  or $90
  call psgOut
  in a, ($dc)
  ld (DC_READ), a
  in a, ($dd)
  ld (DD_READ), a
  ld hl, $9000
  ld a, (hl)
  inc a
  ld (hl), a
  ld a, $20
  out ($bf), a
  ld a, $c0
  out ($bf), a
  ld a, (FRAME_COUNT)
  and $0f
  or $b0
  out ($be), a
  ld a, $00
  out ($be), a
  ld hl, $3f80
  call setVramWrite
  ld a, (FRAME_COUNT)
  out ($be), a
irqDone:
  pop hl
  pop de
  pop bc
  pop af
  ei
  reti
nmiHandler:
  retn
paletteData:
${dbBlock(palette)}
tileData:
${dbBlock(tiles)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { isGG: true, productCode: 3516 });
}

export const ROUND35_ROM_BUILDERS = Object.freeze([
  { file: 'polycore-r35-vdp-line-irq.sms', build: buildVdpLineIrqRom },
  { file: 'polycore-r35-vdp-flags.sms', build: buildVdpFlagsRom },
  { file: 'polycore-r35-vdp-sprites.sms', build: buildVdpSpritesRom },
  { file: 'polycore-r35-vdp-scroll-lock.sms', build: buildVdpScrollLockRom },
  { file: 'polycore-r35-vdp-vram-latch.sms', build: buildVdpVramLatchRom },
  { file: 'polycore-r35-vdp-reg-timing.sms', build: buildVdpRegTimingRom },
  { file: 'polycore-r35-gg-cram-latch.gg', build: buildGgCramLatchRom },
  { file: 'polycore-r35-psg-tones.sms', build: buildPsgTonesRom },
  { file: 'polycore-r35-psg-noise.sms', build: buildPsgNoiseRom },
  { file: 'polycore-r35-gg-psg-stereo.gg', build: buildGgPsgStereoRom },
  { file: 'polycore-r35-io-controllers.sms', build: buildIoControllersRom },
  { file: 'polycore-r35-io-region.sms', build: buildIoRegionRom },
  { file: 'polycore-r35-bios-start.sms', build: buildBiosStartRom },
  { file: 'polycore-r35-gg-boot.gg', build: buildGgBootRom },
  { file: 'polycore-r35-sms-savestate.sms', build: buildSmsSaveStateRom },
  { file: 'polycore-r35-gg-savestate.gg', build: buildGgSaveStateRom },
]);

export function generateRound35Roms(outDir = ROM_DIR) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const { file, build } of ROUND35_ROM_BUILDERS) {
    const rom = build();
    writeFileSync(join(outDir, file), rom);
    written.push({ file, bytes: rom.length });
  }
  return written;
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const written = generateRound35Roms();
  console.log(`Wrote ${written.length} Round-35 ROMs to ${ROM_DIR}`);
}
