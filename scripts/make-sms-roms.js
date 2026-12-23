// Generates the self-made SMS and Game Gear demo ROMs:
//   tests/roms/sms/polycore-sms-demo.sms (32 KiB, header region SMS export)
//   tests/roms/sms/polycore-gg-demo.gg  (32 KiB, header region GG export)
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
  ld a, $00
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
  ; Enable display and VBlank IRQ only after VRAM setup (no VRAM stall during init).
  ld c, 1
  ld a, $60
  call writeVdpReg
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

// Standard Sega cartridge header at $7FF0.
function writeHeader(rom, { isGG, sizeCode = 0x0c, productCode = 0x1234 }) {
  const sig = 'TMR SEGA';
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = sig.charCodeAt(i);
  rom[0x7ff8] = 0x00; rom[0x7ff9] = 0x00;
  let checksum = 0;
  for (let i = 0; i < 0x7ff0; i++) checksum = (checksum + rom[i]) & 0xffff;
  rom[0x7ffa] = checksum & 0xff;
  rom[0x7ffb] = (checksum >> 8) & 0xff;
  rom[0x7ffc] = (productCode >> 8) & 0xff;
  rom[0x7ffd] = productCode & 0xff;
  rom[0x7ffe] = 0x00; // version 0
  // Region nibble: 4 = SMS export, 6 = GG export.
  rom[0x7fff] = ((isGG ? 6 : 4) << 4) | sizeCode;
  return checksum;
}

function buildRom(isGG) {
  const source = buildSource(isGG);
  const { bytes, symbols, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`Demo code/data too large: ends at $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  const checksum = writeHeader(rom, { isGG, sizeCode: 0x0c });
  return { rom, checksum, symbols };
}

// ---- VDP hardware test ROM: 9 sprites on a line, line IRQ and frame IRQ ----
function buildVdpTestRom() {
  const palette = new Array(32).fill(0);
  palette[17] = 0x30; // sprite colour 1 = blue (SMS CRAM %00BBGGRR)
  const tile1 = [];
  for (let row = 0; row < 8; row++) tile1.push(0xff, 0x00, 0x00, 0x00); // solid colour 1
  const sat = [];
  for (let i = 0; i < 64; i++) sat.push(i < 9 ? 50 : i === 9 ? 0xd0 : 0);
  for (let i = 0; i < 64; i++) sat.push(0);
  for (let i = 0; i < 64; i++) {
    if (i < 9) sat.push(8 + i * 16, 1);
    else sat.push(0, 0);
  }
  const source = `
.equ STATUS, $C010
.equ LINE_IRQS, $C011
.equ FRAME_IRQS, $C012
.equ OVERFLOW_SEEN, $C013
.equ LAST_STATUS, $C014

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
  ld (STATUS), a
  ld (LINE_IRQS), a
  ld (FRAME_IRQS), a
  ld (OVERFLOW_SEEN), a
  ld (LAST_STATUS), a

  ; Mode 4 + line IRQ enable, display off during VRAM setup
  ld c, 0
  ld a, $14
  call writeVdpReg
  ld c, 1
  xor a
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
  xor a
  call writeVdpReg
  ld c, 8
  xor a
  call writeVdpReg
  ld c, 9
  xor a
  call writeVdpReg
  ld c, 10
  ld a, 100
  call writeVdpReg

  ld hl, $0000
  call setCramWrite
  ld hl, paletteData
  ld bc, 32
  call copyVramBytes

  ld hl, $0020
  call setVramWrite
  ld hl, tile1Data
  ld bc, 32
  call copyVramBytes

  ld hl, $3f00
  call setVramWrite
  ld hl, satData
  ld bc, 256
  call copyVramBytes

  ; Display on + frame IRQ enable after setup
  ld c, 1
  ld a, $60
  call writeVdpReg
  ei

mainLoop:
  halt
  jr mainLoop

irqHandler:
  push af
  in a, ($bf)          ; reading status clears frame/line/overflow flags
  ld (LAST_STATUS), a
  bit 7, a
  jr nz, frameIrq
  ld a, (LINE_IRQS)
  inc a
  ld (LINE_IRQS), a
  jr checkOverflow
frameIrq:
  ld a, (FRAME_IRQS)
  inc a
  ld (FRAME_IRQS), a
checkOverflow:
  ld a, (LAST_STATUS)
  and $40
  jr z, irqDone
  ld a, (OVERFLOW_SEEN)
  inc a
  ld (OVERFLOW_SEEN), a
irqDone:
  pop af
  ei
  reti

nmiHandler:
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

paletteData:
${dbBlock(palette)}
tile1Data:
${dbBlock(tile1)}
satData:
${dbBlock(sat)}
`;
  const { bytes, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`VDP test ROM too large: $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  const checksum = writeHeader(rom, { isGG: false, sizeCode: 0x0c, productCode: 0x2001 });
  return { rom, checksum };
}

// ---- PSG sound pattern ROM (SMS mono / GG stereo) ----
function buildSoundRom(isGG) {
  const stereo = isGG ? `
  ; GG stereo: left = ch0 + ch2 (bits 4,6), right = ch1 + ch3 (bits 1,3)
  ld a, $5a
  out ($06), a
` : '';
  const source = `
.equ TICK, $C000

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
  xor a
  ld (TICK), a

  ; VDP: mode 4, display off (no frame/line IRQ needed)
  ld c, 0
  ld a, $04
  call writeVdpReg
  ld c, 1
  xor a
  call writeVdpReg

  ; ch0 tone $1FC, volume 0
  ld a, $8c
  call psgWrite
  ld a, $1f
  call psgWrite
  ld a, $90
  call psgWrite
  ; ch1 tone $1A3, volume 5 (latched volume nibble)
  ld a, $a3
  call psgWrite
  ld a, $1a
  call psgWrite
  ld a, $b5
  call psgWrite
  ; ch2 tone $0F0, volume 9
  ld a, $c0
  call psgWrite
  ld a, $0f
  call psgWrite
  ld a, $d9
  call psgWrite
  ; noise channel: white noise rate 0, volume 4
  ld a, $e4
  call psgWrite
  ld a, $f4
  call psgWrite
${stereo}
mainLoop:
  ld a, (TICK)
  inc a
  ld (TICK), a
  and $0f
  or $90              ; ch0 volume cycles 0..15 (tone pattern)
  call psgWrite
  ld bc, $0200

delay:
  dec bc
  ld a, b
  or c
  jr nz, delay
  jr mainLoop

writeVdpReg:
  out ($bf), a
  ld a, c
  or $80
  out ($bf), a
  ret

psgWrite:
  out ($7f), a
  ret
`;
  const { bytes, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`Sound ROM too large: $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  const checksum = writeHeader(rom, {
    isGG, sizeCode: 0x0c, productCode: isGG ? 0x2003 : 0x2002
  });
  return { rom, checksum };
}

// ---- PSG volume-ramp and noise-pattern ROM ----
// Channel 0 ramps through all 16 attenuation steps; the noise channel alternates
// between periodic ($E0) and white ($E4) mode every 16 ramp steps.
function buildPsgRampRom() {
  const source = `
.equ TICK, $C000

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
  xor a
  ld (TICK), a

  ; VDP mode 4, display off (no interrupts needed)
  ld c, 0
  ld a, $04
  call writeVdpReg
  ld c, 1
  xor a
  call writeVdpReg

  ; ch0 tone 15, ch1/ch2 silent, ch3 noise full volume
  ld a, $8f
  call psgWrite
  ld a, $00
  call psgWrite
  ld a, $bf
  call psgWrite
  ld a, $df
  call psgWrite
  ld a, $e0
  call psgWrite
  ld a, $f0
  call psgWrite

mainLoop:
  ld a, (TICK)
  inc a
  ld (TICK), a
  ld b, a
  and $0f
  or $90              ; ch0 volume cycles 0..15 -> 2 dB ramp
  call psgWrite
  ld a, b
  and $10
  jr nz, whiteNoise
  ld a, $e0           ; periodic noise, rate 0
  jr noiseWrite
whiteNoise:
  ld a, $e4           ; white noise, rate 0
noiseWrite:
  call psgWrite
  ld bc, $0100

delay:
  dec bc
  ld a, b
  or c
  jr nz, delay
  jr mainLoop

writeVdpReg:
  out ($bf), a
  ld a, c
  or $80
  out ($bf), a
  ret

psgWrite:
  out ($7f), a
  ret
`;
  const { bytes, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`PSG ramp ROM too large: $${end.toString(16)}`);
  const rom = new Uint8Array(0x8000).fill(0xff);
  rom.set(bytes, 0);
  const checksum = writeHeader(rom, { isGG: false, sizeCode: 0x0c, productCode: 0x2005 });
  return { rom, checksum };
}

// ---- Sega mapper / flash test ROM (64 KiB, 4 banks) ----
function buildMapperTestRom() {
  const source = `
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
  xor a
  ld ($c000), a
  ld ($c001), a
  ld ($c002), a
  ld ($c003), a

  ; Enable cartridge RAM at $8000-$BFFF, shift 0
  ld a, $08
  ld ($fffc), a
  ; Slot 1 bank 1
  ld a, 1
  ld ($fffe), a
  ld a, ($4000)
  ld ($c000), a
  ; Slot 1 bank 2
  ld a, 2
  ld ($fffe), a
  ld a, ($4000)
  ld ($c001), a
  ; Cartridge RAM write/read
  ld a, $5a
  ld ($9000), a
  xor a
  ld ($fffc), a
  ld a, $08
  ld ($fffc), a
  ld a, ($9000)
  ld ($c002), a
  ; Flash write attempt with $FFFC bit 7 (slot 1 bank 1)
  ld a, 1
  ld ($fffe), a
  ld a, $80
  ld ($fffc), a
  ld a, $7e
  ld ($4000), a
  ld a, ($4000)
  ld ($c003), a

done:
  jr done
`;
  const { bytes, end } = assembleZ80(source);
  if (end > 0x7ff0) throw new Error(`Mapper test ROM too large: $${end.toString(16)}`);
  const rom = new Uint8Array(0x10000).fill(0xff);
  rom.set(bytes, 0);
  rom[0x4000] = 0x11; // bank 1 marker at CPU $4000 when $FFFE=1
  rom[0x8000] = 0x22; // bank 2 marker at CPU $4000 when $FFFE=2
  const checksum = writeHeader(rom, { isGG: false, sizeCode: 0x0d, productCode: 0x2004 });
  return { rom, checksum };
}

const SMS_ROM_DIR = join(ROOT, 'tests/roms/sms');
mkdirSync(SMS_ROM_DIR, { recursive: true });
for (const [isGG, file] of [[false, 'polycore-sms-demo.sms'], [true, 'polycore-gg-demo.gg']]) {
  const { rom, checksum } = buildRom(isGG);
  const outPath = join(SMS_ROM_DIR, file);
  writeFileSync(outPath, rom);
  console.log(`${file}: ${rom.length} bytes, checksum $${checksum.toString(16).padStart(4, '0')}`);
}
for (const [file, build] of [
  ['polycore-sms-vdp.sms', buildVdpTestRom],
  ['polycore-sms-sound.sms', () => buildSoundRom(false)],
  ['polycore-gg-sound.gg', () => buildSoundRom(true)],
  ['polycore-sms-psg-ramp.sms', buildPsgRampRom],
  ['polycore-mapper-test.sms', buildMapperTestRom]
]) {
  const { rom, checksum } = build();
  writeFileSync(join(SMS_ROM_DIR, file), rom);
  console.log(`${file}: ${rom.length} bytes, checksum $${checksum.toString(16).padStart(4, '0')}`);
}
