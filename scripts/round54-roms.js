/**
 * PolyCore Round 54 - SMS/GG flag, interrupt and GG-PAL-clock test ROMs.
 *
 * Four original homebrew 32 KiB Sega ROMs, generated into build/roms/ only
 * (they are NOT part of tests/roms and do not change roms:check):
 *
 * - polycore-r54-sms-overflow-off.sms
 *     Display off (R1 bit 6 = 0), nine sprites on one scanline. The VDP frame
 *     interrupt still fires; the status read in the IRQ handler must show the
 *     overflow flag (bit 6). The captured result selects a visible tile.
 * - polycore-r54-sms-nocollision-off.sms
 *     Display off, two overlapping opaque sprites on one scanline. The IRQ
 *     handler's status read must NOT show the collision flag (bit 5).
 * - polycore-r54-sms-vint-off.sms
 *     Display off with frame IRQ enabled (R1 = $20). The frame IRQ is still
 *     delivered while the display is off; the handler reads status $80.
 * - polycore-r54-gg-pal-clock.gg
 *     Game Gear PAL-mode ROM. Reads port $00 bit 5 (PAL mode) and selects a
 *     visible tile accordingly; tests/sms/round54.test.js pins the GG CPU
 *     clock (3.579545 MHz, fixed in PAL mode) and the 313-line PAL frame.
 *
 * Run directly to write the files into build/roms/.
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

function makeSat(kind) {
  const sat = new Uint8Array(256);
  sat.fill(0xd0);
  if (kind === 'nine') {
    for (let i = 0; i < 9; i++) {
      sat[i] = 0x20; // Y=32 -> visible lines 33..40
      sat[0x80 + i * 2] = 0x20 + i * 8;
      sat[0x81 + i * 2] = 1; // opaque tile 1
    }
  } else if (kind === 'overlap') {
    for (let i = 0; i < 2; i++) {
      sat[i] = 0x20;
      sat[0x80 + i * 2] = 0x80;
      sat[0x81 + i * 2] = 1;
    }
  }
  return sat;
}

function buildFlagRom({ productCode, satKind, bitMask, setTile, clearTile, vintMode = false }) {
  const height = 32;
  // Palette entry 1..3 provide three distinct colours for the result tiles.
  const tiles = makePatternTable();
  const name = makeNameTable();
  const sat = makeSat(satKind);
  const cram = Uint8Array.from(SMS_PALETTE);
  const test = vintMode
    ? `
  ; Display off but frame IRQ enabled: the pending flag and IRQ line must
  ; still fire. The handler stores the status byte in RESULT and sets IRQSEEN.
testCapture:
  ld c, 1
  ld a, $20
  call writeVdpReg
  ei
  halt
  ld a, $00
  ld ($c000), a
  ld ($c010), a
  halt
  di
`
    : `
  ; Display off, frame IRQ enabled. The first halt aligns to VINT; the second
  ; halt waits one complete frame with sprites evaluated and display off.
testCapture:
  ld c, 1
  ld a, $20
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
`;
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
${test}
  ; Pick the visible result tile from the captured status byte.
  ld a, ($c000)
  and ${hexByte(bitMask)}
  jr z, resultClear
  ld a, ${setTile}
  jr writeResult
resultClear:
  ld a, ${clearTile}
writeResult:
  push af
  ld hl, $3800
  call setVramWrite
  pop af
  out (VDP_DATA), a
  xor a
  out (VDP_DATA), a
  ; Turn the display on for the result frame (no further IRQ needed).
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
  void height;
  return packRom(source, { isGG: false, productCode });
}

export function buildRound54OverflowOffRom() {
  // 9 sprites + display off: overflow bit 6 must be set -> tile 2.
  return buildFlagRom({
    productCode: 5401,
    satKind: 'nine',
    bitMask: 0x40,
    setTile: 2,
    clearTile: 3,
  });
}

export function buildRound54NoCollisionOffRom() {
  // 2 overlapping opaque sprites + display off: collision bit 5 must stay
  // clear -> tile 2 (collision set would select tile 3).
  return buildFlagRom({
    productCode: 5402,
    satKind: 'overlap',
    bitMask: 0x20,
    setTile: 3,
    clearTile: 2,
  });
}

export function buildRound54VintOffRom() {
  // Display off, VINT enabled: status bit 7 must be set and IRQ delivered
  // -> tile 2.
  return buildFlagRom({
    productCode: 5403,
    satKind: 'none',
    bitMask: 0x80,
    setTile: 2,
    clearTile: 3,
    vintMode: true,
  });
}

export function buildRound54GgPalRom() {
  const tiles = makePatternTable();
  const name = makeNameTable();
  const cram = ggCramFromSms(SMS_PALETTE);
  const sat = makeSat('none');
  // Visible GG crop is x=48..207, y=24..167. Name-table cell row 4, col 8
  // is screen cell (8,4) -> pixel (64,32), inside the 160x144 window.
  // Name table byte address = $3800 + (4*32 + 8)*2 = $3910.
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
  ; GG 12-bit CRAM (64 bytes, 2 bytes per colour).
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, 64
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
  ; SAT at $3F00 with terminator $D0.
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes
  ; Mode 4, name table $3800, SAT $3F00, sprite pattern $0000.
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
  ld a, $f0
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
  ; Display on (R1 bit 6).
  ld c, 1
  ld a, $40
  call writeVdpReg
  ; Read GG port $00: bit 5 (NNTS) = PAL mode. Select tile 2 for PAL, 3 for
  ; NTSC writes, at visible cell (row 4, col 8) = name-table address $3910.
  in a, ($00)
  and $20
  jr z, notPal
  ld a, 2
  jr writeMarker
notPal:
  ld a, 3
writeMarker:
  push af
  ld hl, $3910
  call setVramWrite
  pop af
  out (VDP_DATA), a
  xor a
  out (VDP_DATA), a
idle:
  jr idle
irqHandler:
  push af
  in a, (VDP_CTRL)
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
  return packRom(source, { isGG: true, productCode: 5404 });
}

export const ROUND54_ROMS = Object.freeze([
  ['polycore-r54-sms-overflow-off.sms', buildRound54OverflowOffRom],
  ['polycore-r54-sms-nocollision-off.sms', buildRound54NoCollisionOffRom],
  ['polycore-r54-sms-vint-off.sms', buildRound54VintOffRom],
  ['polycore-r54-gg-pal-clock.gg', buildRound54GgPalRom],
]);

export const ROUND54_ROM_FILES = Object.freeze(ROUND54_ROMS.map(([file]) => file));

export function writeRound54Roms() {
  mkdirSync(BUILD_ROM_DIR, { recursive: true });
  const written = [];
  for (const [file, builder] of ROUND54_ROMS) {
    const rom = builder();
    writeFileSync(join(BUILD_ROM_DIR, file), rom);
    written.push({ file: `build/roms/${file}`, bytes: rom.length });
  }
  return written;
}

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  for (const entry of writeRound54Roms()) {
    console.log(`wrote ${entry.file} (${entry.bytes} bytes)`);
  }
}
