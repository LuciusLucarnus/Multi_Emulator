// Generates the self-made SMS and Game Gear demo ROMs:
//   tests/roms/polycore-sms-demo.sms (32 KiB, header region SMS export)
//   tests/roms/polycore-gg-demo.gg  (32 KiB, header region GG export)
// Both demos show a scrolling tile field, two sprites, controller-driven
// movement, PSG sound and VBlank/line timing; the GG demo also uses stereo
// and the Start button register/NMI.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleZ80 } from './asmz80.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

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

const TILE_DATA = [
  ...makeTile(() => 0), // tile 0: empty
  ...makeTile(() => 1), // tile 1: solid colour 1 (blue)
  ...makeTile((x, y) => (((x + y) & 1) ? 2 : 4)), // tile 2: red/white checker
  ...makeTile((x, y) => {
    if (x === 0 || x === 7 || y === 0 || y === 7) return 3; // white border
    if (x >= 2 && x <= 5 && y >= 2 && y <= 5) return 2; // magenta core
    return 1; // yellow body
  }) // tile 3: sprite
];

// Logical 4-bit RGB palette: entries 0..15 background, 16..31 sprites.
const PALETTE_RGB = [
  [0, 0, 0], [0, 0, 15], [15, 0, 0], [0, 15, 0], [15, 15, 15], [15, 15, 0], [15, 0, 15], [0, 15, 15],
  [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0],
  [0, 0, 0], [15, 15, 0], [15, 0, 15], [15, 15, 15], [0, 15, 15], [15, 0, 0], [0, 15, 0], [0, 0, 15],
  [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]
];
// SMS CRAM: one byte %00BBGGRR per entry (32 bytes).
const PALETTE_DATA_SMS = PALETTE_RGB.map(([r, g, b]) => (((b >> 2) & 3) << 4) | (((g >> 2) & 3) << 2) | ((r >> 2) & 3));
// Game Gear CRAM: two bytes per entry, even GGGGRRRR, odd 0000BBBB (64 bytes).
const PALETTE_DATA_GG = [];
for (const [r, g, b] of PALETTE_RGB) PALETTE_DATA_GG.push((g << 4) | r, b);

// 32x28 name table: alternating solid and checker tiles.
const NAME_TABLE_DATA = [];
for (let row = 0; row < 28; row++) {
  for (let col = 0; col < 32; col++) {
    NAME_TABLE_DATA.push(((row + col) & 1) ? 2 : 1, 0);
  }
}

// SAT layout at $3F00: 64 Y bytes, 64 unused bytes, then 64 x (X, tile) pairs.
// sprite 0 = player, sprite 1 = auto-moving sprite, then $D0 terminator.
const SAT_DATA = [];
for (let i = 0; i < 64; i++) SAT_DATA.push(i === 0 ? 99 : i === 1 ? 119 : 0xd0);
for (let i = 0; i < 64; i++) SAT_DATA.push(0);
for (let i = 0; i < 64; i++) SAT_DATA.push(i === 0 ? 100 : i === 1 ? 60 : 0, i < 2 ? 3 : 0);

function dbBlock(bytes) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    lines.push('  .db ' + bytes.slice(i, i + 16).map((b) => '$' + (b & 0xff).toString(16).padStart(2, '0')).join(', '));
  }
  return lines.join('\n');
}

function buildSource(isGG) {
  const paletteBytes = isGG ? PALETTE_DATA_GG : PALETTE_DATA_SMS;
  const ggStereo = isGG ? `
  ; Game Gear stereo: channel 0 right only, channel 1 left only
  ld a, $21
  out ($06), a
` : '';
  return `
.equ PLAYER_X, $C000
.equ PLAYER_Y, $C001
.equ FRAME, $C002
.equ SCROLL_X, $C003
.equ PAUSE_COUNT, $C004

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
  xor a
  ld ($c002), a
  ld ($c003), a
  ld ($c004), a
  ld a, 100
  ld ($c000), a
  ld a, 99
  ld ($c001), a

  ; VDP registers: mode 4, display on + frame IRQ, name $3800, SAT $3F00
  ld c, 0
  ld a, $04
  call writeVdpReg
  ld c, 1
  ld a, $60
  call writeVdpReg
  ld c, 2
  ld a, $ff
  call writeVdpReg
  ld c, 3
  ld a, $ff
  call writeVdpReg
  ld c, 4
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
  xor a
  call writeVdpReg
  ld c, 9
  xor a
  call writeVdpReg
  ld c, 10
  ld a, $ff
  call writeVdpReg

  ; Palette (32 bytes CRAM, wraps at 32)
  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, ${paletteBytes.length}
  call copyVramBytes

  ; Pattern tiles to VRAM $0000
  ld hl, $0000
  call setVramWrite
  ld hl, tileData
  ld bc, tileDataEnd - tileData
  call copyVramBytes

  ; Name table to VRAM $3800
  ld hl, $3800
  call setVramWrite
  ld hl, nameTableData
  ld bc, nameTableDataEnd - nameTableData
  call copyVramBytes

  ; SAT to VRAM $3F00
  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes

  ; PSG: ch0 tone $1FC vol 0, ch1 tone $1A3 vol 2, noise off
  ld a, $8c
  call psgWrite
  ld a, $1f
  call psgWrite
  ld a, $90
  call psgWrite
  ld a, $a3
  call psgWrite
  ld a, $1a
  call psgWrite
  ld a, $b2
  call psgWrite
  ld a, $ff
  call psgWrite
${ggStereo}
  ei

mainLoop:
  halt
  in a, ($dc)
  ld b, a
  and $08
  jr nz, noRight
  ld a, ($c000)
  inc a
  ld ($c000), a
noRight:
  ld a, b
  and $04
  jr nz, noLeft
  ld a, ($c000)
  dec a
  ld ($c000), a
noLeft:
  ld a, b
  and $01
  jr nz, noUp
  ld a, ($c001)
  dec a
  ld ($c001), a
noUp:
  ld a, b
  and $02
  jr nz, noDown
  ld a, ($c001)
  inc a
  ld ($c001), a
noDown:
  jr mainLoop

irqHandler:
  push af
  push bc
  push de
  push hl
  push ix
  in a, ($bf)
  ld a, ($c002)
  inc a
  ld ($c002), a
  ld a, ($c003)
  inc a
  ld ($c003), a
  ld c, 8
  call writeVdpReg
  ld hl, $3f00
  call setVramWrite
  ld a, ($c001)
  out ($be), a
  ld hl, $3f80
  call setVramWrite
  ld a, ($c000)
  out ($be), a
  ld hl, $3f82
  call setVramWrite
  ld a, ($c002)
  add a, a
  add a, $3c
  out ($be), a
  ld a, ($c002)
  and $0f
  or $80
  call psgWrite
  pop ix
  pop hl
  pop de
  pop bc
  pop af
  ei
  reti

nmiHandler:
  push af
  ld a, ($c004)
  inc a
  ld ($c004), a
  pop af
  retn

writeVdpReg:
  out ($bf), a
  ld a, c
  or $80
  out ($bf), a
  ret

setVramWrite:
  ld a, l
  out ($bf), a
  ld a, h
  and $3f
  or $40
  out ($bf), a
  ret

setCramWrite:
  ld a, l
  out ($bf), a
  ld a, h
  and $3f
  or $c0
  out ($bf), a
  ret

copyVramBytes:
  ld a, (hl)
  out ($be), a
  inc hl
  dec bc
  ld a, b
  or c
  jr nz, copyVramBytes
  ret

psgWrite:
  out ($7f), a
  ret

paletteData:
${dbBlock(paletteBytes)}
tileData:
${dbBlock(TILE_DATA)}
tileDataEnd:

nameTableData:
${dbBlock(NAME_TABLE_DATA)}
nameTableDataEnd:

satData:
${dbBlock(SAT_DATA)}
`;
}

function buildRom(isGG) {
  const source = buildSource(isGG);
  const { bytes, symbols, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`Demo code/data too large: ends at $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  // Standard Sega cartridge header at $7FF0.
  const sig = 'TMR SEGA';
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = sig.charCodeAt(i);
  rom[0x7ff8] = 0x00; rom[0x7ff9] = 0x00;
  let checksum = 0;
  for (let i = 0; i < 0x7ff0; i++) checksum = (checksum + rom[i]) & 0xffff;
  rom[0x7ffa] = checksum & 0xff;
  rom[0x7ffb] = (checksum >> 8) & 0xff;
  rom[0x7ffc] = 0x12; // product code 1234 (BCD)
  rom[0x7ffd] = 0x34;
  rom[0x7ffe] = 0x00; // version 0
  // Region nibble: 4 = SMS export, 6 = GG export; size nibble C = 32 KiB.
  rom[0x7fff] = ((isGG ? 6 : 4) << 4) | 0x0c;
  return { rom, checksum, symbols };
}

mkdirSync(join(ROOT, 'tests/roms'), { recursive: true });
for (const [isGG, file] of [[false, 'polycore-sms-demo.sms'], [true, 'polycore-gg-demo.gg']]) {
  const { rom, checksum } = buildRom(isGG);
  const outPath = join(ROOT, 'tests/roms', file);
  writeFileSync(outPath, rom);
  console.log(`${file}: ${rom.length} bytes, checksum $${checksum.toString(16).padStart(4, '0')}`);
}
