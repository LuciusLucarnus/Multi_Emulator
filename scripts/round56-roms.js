/**
 * PolyCore Round 56 - NES/SMS/GG timing and edge test ROMs.
 * Generated into build/roms/ only (not part of tests/roms or the ROM catalog).
 *
 * - polycore-r56-ppu-overflow.nes: nine in-range sprites on visible line 50;
 *   overflow sets mid-line on line 49 dot 129. NMI stores $2002 and $A5.
 * - polycore-r56-ppu-sprite0-late.nes: opaque sprite 0 at X=100 on line 10;
 *   hit occurs at dot 101, not before. NMI stores $2002 and $5A.
 * - polycore-r56-dmc-double-irq.nes: 1-byte DMC sample, IRQ handler restarts
 *   it once through $4015; two IRQs are raised shortly after each other.
 * - polycore-r56-sms-collision-pair.sms: sprites 2 and 5 overlap at x=84;
 *   status collision bit set, overflow clear, result tile 2.
 * - polycore-r56-gg-stereo.gg: writes GG stereo $21 (channel 0 right,
 *   channel 1 left), verifies port $06 readback and produces stereo audio.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble6502 } from './asm6502.js';
import { assembleZ80 } from './asmz80.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');

function makeNes2(prg, chr, { mirroringVertical = true, mapper = 0 } = {}) {
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  const prgBanks = prg.length / 16384;
  const chrBanks = chr.length / 8192;
  header[4] = prgBanks & 0xff;
  header[5] = chrBanks & 0xff;
  header[6] = (mirroringVertical ? 0x01 : 0x00) | ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | 0x08;
  header[8] = (mapper >> 8) & 0x0f;
  header[9] = ((prgBanks >> 8) & 0x0f) | (((chrBanks >> 8) & 0x0f) << 4);
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

function assembleNrom16k(source, { nmi = 'reset', irq = 'reset' } = {}) {
  const full = `.org $C000\n${source}\n.org $FFFA\n.word ${nmi}, reset, ${irq}\n`;
  const { image } = assemble6502(full, { origin: 0xC000, fill: 0xff });
  if (image.length !== 16384) throw new Error(`expected 16 KiB PRG image, got ${image.length}`);
  return image;
}

function makeSolidChr() {
  const chr = new Uint8Array(8192);
  for (let row = 0; row < 8; row++) {
    chr[1 * 16 + row] = 0xff; // tile 1: colour 1
    chr[3 * 16 + row] = 0xff; // tile 3: colour 3
    chr[3 * 16 + 8 + row] = 0xff;
  }
  return chr;
}

const NES_SETUP = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$00
  sta $2000
  sta $2001
  sta $0300
  sta $030f
  bit $2002
wait1:
  bit $2002
  bpl wait1
wait2:
  bit $2002
  bpl wait2
  ; Palette: BG $0F,$30,$16,$12; sprite $0F,$16,$2A,$12.
  lda #$3f
  sta $2006
  lda #$00
  sta $2006
  ldx #$00
palette:
  lda paletteData,x
  sta $2007
  inx
  cpx #$20
  bne palette
  ; Nametable 0: 960 bytes tile 1, 64 attribute bytes 0.
  lda #$20
  sta $2006
  lda #$00
  sta $2006
  ldy #$03
fill_nt:
  ldx #$00
fill_nt_inner:
  lda #$01
  sta $2007
  inx
  bne fill_nt_inner
  dey
  bne fill_nt
  ldx #$c0
fill_nt_tail:
  lda #$01
  sta $2007
  dex
  bne fill_nt_tail
  lda #$23
  sta $2006
  lda #$c0
  sta $2006
  ldx #$40
  lda #$00
clear_attr:
  sta $2007
  dex
  bne clear_attr
  ; OAM shadow page: all sprites hidden ($FF Y).
  ldx #$00
  lda #$ff
fill_oam_shadow:
  sta $0200,x
  inx
  bne fill_oam_shadow
  ; Wait for the next vblank before OAM DMA and enabling rendering.
wait3:
  bit $2002
  bpl wait3
`;

function buildPpuOverflowRom() {
  const source = NES_SETUP + `
  ; Nine sprites on visible line 50 (OAM Y=49), solid tile 3.
  ldx #$00
sprites:
  lda spriteData,x
  sta $0200,x
  inx
  cpx #36
  bne sprites
  lda #$02
  sta $4014
  bit $2002
  lda #$00
  sta $2005
  sta $2005
  lda #$80
  sta $2000
  lda #$1e
  sta $2001
idle:
  inc $20
  jmp idle
nmi:
  pha
  lda $2002
  sta $0300
  and #$20
  beq nmiDone
  lda #$a5
  sta $030f
nmiDone:
  inc $21
  pla
  rti
paletteData:
  .byte $0f,$30,$16,$12,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f
  .byte $0f,$16,$2a,$12,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f
spriteData:
  .byte $31,$03,$00,$10
  .byte $31,$03,$00,$20
  .byte $31,$03,$00,$30
  .byte $31,$03,$00,$40
  .byte $31,$03,$00,$50
  .byte $31,$03,$00,$60
  .byte $31,$03,$00,$70
  .byte $31,$03,$00,$80
  .byte $31,$03,$00,$90
`;
  return makeNes2(assembleNrom16k(source, { nmi: 'nmi' }), makeSolidChr());
}

function buildPpuSprite0LateRom() {
  const source = NES_SETUP + `
  ; Sprite 0 at Y=9 (line 10), X=100, solid tile 3.
  lda #$09
  sta $0200
  lda #$03
  sta $0201
  lda #$00
  sta $0202
  lda #$64
  sta $0203
  lda #$02
  sta $4014
  bit $2002
  lda #$00
  sta $2005
  sta $2005
  lda #$80
  sta $2000
  lda #$1e
  sta $2001
idle:
  inc $20
  jmp idle
nmi:
  pha
  lda $2002
  sta $0300
  and #$40
  beq nmiDone
  lda #$5a
  sta $030f
nmiDone:
  inc $21
  pla
  rti
paletteData:
  .byte $0f,$30,$16,$12,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f
  .byte $0f,$16,$2a,$12,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f,$0f
`;
  return makeNes2(assembleNrom16k(source, { nmi: 'nmi' }), makeSolidChr());
}

function buildDmcDoubleIrqRom() {
  const source = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$00
  sta $0300
  sta $030f
  sta $20
  lda #$40
  sta $4017
  lda #$00
  sta $4011
  sta $4012
  sta $4013
  lda #$8f
  sta $4010
  lda #$10
  sta $4015
  cli
idle:
  inc $20
  jmp idle
irq:
  inc $0300
  lda $0300
  cmp #$02
  bcs second
  ; Clear the flag and restart the 1-byte sample.
  lda #$10
  sta $4015
  rti
second:
  ; Clear the flag and stop DMC.
  lda #$00
  sta $4015
  lda #$a5
  sta $030f
  rti
nmi:
  rti
`;
  const prg = assembleNrom16k(source, { nmi: 'nmi', irq: 'irq' });
  return makeNes2(prg, new Uint8Array(8192));
}

/* ----------------------------- SMS / GG ----------------------------- */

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
    lines.push('  .byte ' + Array.from(bytes.slice(i, i + 16)).map(hexByte).join(', '));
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

function makeSatCollisionPair() {
  const sat = new Uint8Array(256);
  sat.fill(0xd0);
  // SAT indices 2 (x=80) and 5 (x=84) overlap; eight sprites total so no
  // overflow. First opaque overlap is at x=84 on line 33..40.
  const xs = [16, 32, 80, 48, 64, 84, 96, 112];
  for (let i = 0; i < xs.length; i++) {
    sat[i] = 0x20;
    sat[0x80 + i * 2] = xs[i];
    sat[0x81 + i * 2] = 1;
  }
  return sat;
}

export function buildRound56SmsCollisionPairRom() {
  const tiles = makePatternTable();
  const name = makeNameTable();
  const sat = makeSatCollisionPair();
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
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, 32
  call copyCramBytes
  ld hl, $0000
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
  ei
  halt
  ld a, $00
  ld ($c000), a
  ld ($c010), a
  halt
  di
  ld hl, $3f00
  call setVramWrite
  ld a, $d0
  out (VDP_DATA), a
  ; Collision set (bit 5) and overflow clear (bit 6): tile 2, else tile 3.
  ld a, ($c000)
  and $60
  cp $20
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
  return packRom(source, { isGG: false, productCode: 5601 });
}

export function buildRound56GgStereoRom() {
  const tiles = makePatternTable();
  const name = makeNameTable();
  const cram = ggCramFromSms(SMS_PALETTE);
  const sat = new Uint8Array(256).fill(0xd0);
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
  ld hl, $0000
  call setCramWrite
  ld hl, cramData
  ld bc, 64
  call copyCramBytes
  ld hl, $0000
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
  ld bc, 16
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
  ; GG stereo: channel 0 right, channel 1 left.
  ld a, $21
  out ($06), a
  ; Channel 0: tone period $20, full volume (right side only).
  ld a, $80
  out ($7f), a
  ld a, $02
  out ($7f), a
  ld a, $90
  out ($7f), a
  ; Channel 1: tone period $20, volume 4 (left side only).
  ld a, $a0
  out ($7f), a
  ld a, $02
  out ($7f), a
  ld a, $b4
  out ($7f), a
  ; Read stereo back; $21 shows tile 2 at the GG crop origin, else tile 3.
  in a, ($06)
  cp $21
  jr z, stereoOk
  ld a, 3
  jr writeResult
stereoOk:
  ld a, 2
writeResult:
  push af
  ld hl, $38cc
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
  return packRom(source, { isGG: true, productCode: 5602 });
}

export const ROUND56_ROMS = Object.freeze([
  ['polycore-r56-ppu-overflow.nes', buildPpuOverflowRom],
  ['polycore-r56-ppu-sprite0-late.nes', buildPpuSprite0LateRom],
  ['polycore-r56-dmc-double-irq.nes', buildDmcDoubleIrqRom],
  ['polycore-r56-sms-collision-pair.sms', buildRound56SmsCollisionPairRom],
  ['polycore-r56-gg-stereo.gg', buildRound56GgStereoRom],
]);

export const ROUND56_ROM_FILES = Object.freeze(ROUND56_ROMS.map(([file]) => file));

export function writeRound56Roms() {
  mkdirSync(BUILD_ROM_DIR, { recursive: true });
  const written = [];
  for (const [file, builder] of ROUND56_ROMS) {
    const rom = builder();
    writeFileSync(join(BUILD_ROM_DIR, file), rom);
    written.push({ file: `build/roms/${file}`, bytes: rom.length });
  }
  return written;
}

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  for (const entry of writeRound56Roms()) {
    console.log(`wrote ${entry.file} (${entry.bytes} bytes)`);
  }
}
