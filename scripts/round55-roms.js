/**
 * PolyCore Round 55 - SMS/GG accuracy test ROMs.
 *
 * Generated into build/roms/ only (not part of tests/roms or the ROM catalog):
 *
 * - polycore-r55-sms-collision-limit.sms
 *     Mode 4, display on. Nine sprites share one scanline (8-sprite limit ->
 *     overflow bit 6) and the first two overlap (collision bit 5). The VINT
 *     handler captures the status byte; tile 2 is shown only when both bits
 *     are set. The golden framebuffer hash pins the result.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleZ80 } from './asmz80.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');

const SMS_PALETTE = Object.freeze([
  0x00, 0x03, 0x0c, 0x30, 0x0f, 0x33, 0x3c, 0x3f,
  0x0b, 0x0a, 0x39, 0x25, 0x16, 0x1b, 0x2a, 0x3a,
  0x30, 0x0f, 0x3f, 0x33, 0x3c, 0x03, 0x0c, 0x2a,
  0x16, 0x39, 0x0b, 0x25, 0x1b, 0x3a, 0x00, 0x3f,
]);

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
  rom[0x7fff] = ((isGG ? 6 : 4) << 4) | 0x0c;
}

function packRom(source, options) {
  const { bytes, end } = assembleZ80(`${source}\n${Z80_HELPERS}\n`);
  if (end > 0x7ff0) throw new Error(`ROM source too large: $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  writeSegaHeader(rom, options);
  return rom;
}

function makePatternTable() {
  // Mode 4: 32 bytes per tile, 4 bitplanes, 8 rows. Tiles 0..3:
  // 0 transparent, 1 colour 1, 2 colour 2, 3 colour 3.
  const tiles = new Uint8Array(4 * 32);
  for (let tile = 1; tile <= 3; tile++) {
    for (let row = 0; row < 8; row++) {
      for (let plane = 0; plane < 4; plane++) {
        if ((tile >> plane) & 1) tiles[tile * 32 + row * 4 + plane] = 0xff;
      }
    }
  }
  return tiles;
}

function makeNameTable() {
  const name = new Uint8Array(32 * 28 * 2);
  for (let i = 0; i < 32 * 28; i++) {
    name[i * 2] = 1;
    name[i * 2 + 1] = 0;
  }
  return name;
}

function makeSatCollisionLimit() {
  const sat = new Uint8Array(256);
  sat.fill(0xd0);
  // Nine sprites on visible lines 33..40. The first two overlap at x=80
  // (collision); the 9th sprite exceeds the 8-per-line limit (overflow).
  const xs = [80, 80, 16, 32, 48, 64, 96, 112, 128];
  for (let i = 0; i < xs.length; i++) {
    sat[i] = 0x20;
    sat[0x80 + i * 2] = xs[i];
    sat[0x81 + i * 2] = 1;
  }
  return sat;
}

export function buildRound55CollisionLimitRom() {
  const tiles = makePatternTable();
  const name = makeNameTable();
  const sat = makeSatCollisionLimit();
  const cram = Uint8Array.from(SMS_PALETTE);
  const source = `
.equ VDP_DATA, $BE
.equ VDP_CTRL, $BF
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
  ld ($c000), a
  ld ($c010), a
  ; Palette (SMS Mode 4 CRAM).
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, 32
  call copyCramBytes
  ; Pattern table at $0000 (tiles 0..3).
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, ${tiles.length}
  call copyVramBytes
  ; Name table at $3800, filled with tile 1.
  ld hl, $3800
  call setVramWrite
  ld hl, nameData
  ld bc, ${name.length}
  call copyVramBytes
  ; Sprite attribute table at $3F00 (R5=$FF), matching Vdp satBase.
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  ; VDP registers: Mode 4, name table $3800, SAT $3F00, sprite pattern $0000.
  ld c, 0
  ld a, $04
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
  ld a, $00
  call writeVdpReg
  ld c, 10
  ld a, $ff
  call writeVdpReg
  ; Display on + frame IRQ enabled. The first halt aligns to VINT and clears
  ; the latched flags; the second halt captures one complete frame with the
  ; nine sprites evaluated on line 33.
  ld c, 1
  ld a, $60
  call writeVdpReg
  ei
  halt
  ld a, $00
  ld ($c000), a
  ld ($c010), a
  halt
  di
  ; Hide all sprites for the result display.
  ld hl, $3f00
  call setVramWrite
  ld a, $d0
  out (VDP_DATA), a
  ; Tile 2 (green) only when overflow ($40) and collision ($20) are both set.
  ld a, ($c000)
  and $60
  cp $60
  jr z, resultOk
  ld a, 3
  jr writeResult
resultOk:
  ld a, 2
writeResult:
  push af
  ld hl, $3800
  call setVramWrite
  pop af
  out (VDP_DATA), a
  xor a
  out (VDP_DATA), a
  ld c, 1
  ld a, $40
  call writeVdpReg
idle:
  jr idle
irqHandler:
  push af
  in a, (VDP_CTRL)
  ld ($c000), a
  ld a, $01
  ld ($c010), a
  pop af
  ei
  reti
nmiHandler:
  retn
cramData:
${dbBlock(cram)}
tileData:
${dbBlock(tiles)}
nameData:
${dbBlock(name)}
satData:
${dbBlock(sat)}
`;
  return packRom(source, { isGG: false, productCode: 5501 });
}

export const ROUND55_ROMS = Object.freeze([
  ['polycore-r55-sms-collision-limit.sms', buildRound55CollisionLimitRom],
]);

export const ROUND55_ROM_FILES = Object.freeze(ROUND55_ROMS.map(([file]) => file));

export function writeRound55Roms() {
  mkdirSync(BUILD_ROM_DIR, { recursive: true });
  const written = [];
  for (const [file, builder] of ROUND55_ROMS) {
    const rom = builder();
    writeFileSync(join(BUILD_ROM_DIR, file), rom);
    written.push({ file: `build/roms/${file}`, bytes: rom.length });
  }
  return written;
}

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  for (const entry of writeRound55Roms()) {
    console.log(`wrote ${entry.file} (${entry.bytes} bytes)`);
  }
}
