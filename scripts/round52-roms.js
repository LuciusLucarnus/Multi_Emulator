/**
 * PolyCore Round 52 - SMS FM (YM2413) test ROM.
 *
 * polycore-r52-sms-fm.sms (original homebrew, 32 KiB Sega ROM):
 * - sets up a small Mode 4 display (palette, tiles, name table, sprite table)
 * - writes the FM Sound Unit audio control port $F2 = 3 (FM + PSG enabled)
 * - programs six melodic FM channels with ROM instruments 3..8, all keyed on
 * - switches $0E to rhythm mode and keys all five percussion voices on the
 *   recommended channel 7/8/9 frequency settings
 * - writes marker $52 to $C000 after setup, then waits in an IRQ-driven HALT
 *   loop (frame IRQ from R1 bit 5, status read clears the pending flag)
 *
 * Run directly to write tests/roms/sms/polycore-r52-sms-fm.sms.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleZ80 } from './asmz80.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SMS_DIR = join(ROOT, 'tests', 'roms', 'sms');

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

function writeSegaHeader(rom, { productCode }) {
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
  rom[0x7fff] = (4 << 4) | 0x0c; // export SMS, 32 KiB
}

function makeTiles() {
  const tiles = new Uint8Array(3 * 32);
  for (let tile = 1; tile <= 3; tile++) {
    for (let row = 0; row < 8; row++) {
      for (let plane = 0; plane < 4; plane++) {
        tiles[tile * 32 + row * 4 + plane] = ((tile >> plane) & 1) ? 0xff : 0x00;
      }
    }
  }
  return tiles;
}

function makeNameTable() {
  const name = new Uint8Array(32 * 28 * 2);
  for (let row = 0; row < 28; row++) {
    for (let col = 0; col < 32; col++) {
      const a = (row * 32 + col) * 2;
      name[a] = 1 + ((row + col) % 3);
      name[a + 1] = 0;
    }
  }
  return name;
}

function makeSat() {
  const sat = new Uint8Array(256);
  sat.fill(0xd0);
  return sat;
}

export function buildSmsFmRom() {
  const tiles = makeTiles();
  const name = makeNameTable();
  const sat = makeSat();
  const fmWrite = (reg, value) => `
  ld a, ${hexByte(reg)}
  out ($f0), a
  ld a, ${hexByte(value)}
  out ($f1), a`;
  const melodic = [
    // ch, instrument, volume, fnumLow, fnumHighBlockKey
    [0, 3, 0, 0x40, 0x18], // piano, A4-ish
    [1, 4, 2, 0x80, 0x1a], // flute
    [2, 5, 4, 0x40, 0x1c], // clarinet
    [3, 6, 5, 0x20, 0x16], // oboe
    [4, 7, 6, 0x60, 0x1a], // trumpet
    [5, 8, 7, 0xa0, 0x14], // organ
  ];
  const fmSetup = melodic.map(([ch, inst, vol, lo, hi]) =>
    fmWrite(0x30 + ch, (inst << 4) | vol)
    + fmWrite(0x10 + ch, lo)
    + fmWrite(0x20 + ch, hi)).join('\n');
  // Rhythm mode uses channels 7-9 (register indices 6-8) with fixed F-numbers
  // recommended by the YM2413 application manual and fixed patches 16-18.
  const rhythmSetup = `
${fmWrite(0x16, 0x20)}
${fmWrite(0x26, 0x05)}
${fmWrite(0x36, 0x00)}
${fmWrite(0x17, 0x50)}
${fmWrite(0x27, 0x05)}
${fmWrite(0x37, 0x00)}
${fmWrite(0x18, 0xc0)}
${fmWrite(0x28, 0x01)}
${fmWrite(0x38, 0x00)}
${fmWrite(0x0e, 0x3f)}`;

  const source = `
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
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, 32
  call copyCramBytes
  ld hl, $0020
  call setVramWrite
  ld hl, tileData
  ld bc, ${tiles.length}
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
  ld c, 1
  ld a, $60
  call writeVdpReg
  ; Enable FM and PSG through the FM Sound Unit control port $F2.
  ld a, $03
  out ($f2), a
${fmSetup}
${rhythmSetup}
  ld a, $52
  ld ($c000), a
  ei
mainLoop:
  halt
  jr mainLoop
irqHandler:
  push af
  in a, ($bf)
  pop af
  ei
  reti
nmiHandler:
  retn
cramData:
${dbBlock(SMS_PALETTE)}
tileData:
${dbBlock(tiles)}
nameData:
${dbBlock(name)}
satData:
${dbBlock(sat)}
${Z80_HELPERS}
`;
  const { bytes, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`ROM source too large: $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  writeSegaHeader(rom, { productCode: 5201 });
  return rom;
}

export const ROUND52_ROMS = Object.freeze([
  ['sms', 'polycore-r52-sms-fm.sms', buildSmsFmRom],
]);

export const ROUND52_ROM_FILES = Object.freeze(ROUND52_ROMS.map(([, file]) => file));

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  mkdirSync(SMS_DIR, { recursive: true });
  for (const [, file, builder] of ROUND52_ROMS) {
    const rom = builder();
    writeFileSync(join(SMS_DIR, file), rom);
    console.log(`wrote sms/${file} (${rom.length} bytes)`);
  }
}
