/**
 * PolyCore Round 53 - NES PPU edge-case test ROMs.
 *
 * The ROMs are generated into build/roms/ only; they are NOT part of the
 * 116-ROM tests/roms catalog and do not change frontend or roms:check.
 *
 * - polycore-r53-sprite0.nes:
 *     Sprite-0 hit rules across three frames: transparent sprite pixel over
 *     opaque background does not hit, opaque sprite 0 at X=64 hits and the
 *     latched hit is still visible in the VBlank NMI status read, opaque
 *     sprite 0 at X=255 never hits. Results: $0300/$0301/$0302 status bytes,
 *     $030F = $A5 when all three rules hold.
 * - polycore-r53-8x16.nes:
 *     8x16 sprite with vertical flip (whole 16-pixel pair mirrored) and the
 *     $3F10 -> $3F00 palette mirror: writes $3F10 = $2A, reads $3F00 through
 *     $2007 into $0300, then shows a flipped 8x16 sprite over the mirrored
 *     backdrop. Pixels are checked by tests/nes/round53.test.js.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble6502 } from './asm6502.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');

function makeNes2(prg, chr, { mirroringVertical = true, mapper = 0 } = {}) {
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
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

function assembleNrom16k(source, { nmi = 'reset' } = {}) {
  const full = `.org $C000\n${source}\n.org $FFFA\n.word ${nmi}, reset, reset\n`;
  const { image } = assemble6502(full, { origin: 0xC000, fill: 0xff });
  if (image.length !== 16384) throw new Error(`expected 16 KiB PRG image, got ${image.length}`);
  return image;
}

function makeSprite0Chr() {
  const chr = new Uint8Array(8192);
  // Tile 1: solid colour 1 (opaque background).
  chr.fill(0xff, 1 * 16, 1 * 16 + 8);
  // Tile 2: fully transparent (all planes zero).
  // Tile 3: solid colour 2 (opaque sprite pixel).
  chr.fill(0xff, 3 * 16 + 8, 3 * 16 + 16);
  return chr;
}

export function buildRound53Sprite0Rom() {
  const source = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$00
  sta $2000
  sta $2001
  sta $10
  sta $20
  sta $030f
  bit $2002
wait1:
  bit $2002
  bpl wait1
wait2:
  bit $2002
  bpl wait2

  ; Palette: $3F00 = $0F, $3F01 = $30, $3F11 = $16, $3F12 = $12.
  lda #$3f
  sta $2006
  lda #$00
  sta $2006
  lda #$0f
  sta $2007
  lda #$30
  sta $2007
  lda #$0f
  sta $2007
  lda #$0f
  sta $2007
  lda #$3f
  sta $2006
  lda #$11
  sta $2006
  lda #$16
  sta $2007
  lda #$12
  sta $2007

  ; Fill nametable 0 with tile 1, then clear the attribute table.
  lda #$20
  sta $2006
  lda #$00
  sta $2006
  ldy #$04
  ldx #$00
fill_nt:
  lda #$01
  sta $2007
  inx
  bne fill_nt
  dey
  bne fill_nt
  lda #$20
  sta $2006
  lda #$c0
  sta $2006
  ldx #$40
  lda #$00
clear_attr:
  sta $2007
  dex
  bne clear_attr

  ; Clear OAM to $FF (all sprites offscreen), then write sprite 0:
  ; frame 0 = transparent tile 2 at X=64, frame 1 = opaque tile 3 at X=64,
  ; frame 2 = opaque tile 3 at X=255 (never hits).
  lda #$00
  sta $2003
  ldx #$00
  lda #$ff
clear_oam:
  sta $2004
  inx
  bne clear_oam
  jsr write_sprite0_frame0

  bit $2002
  lda #$00
  sta $2005
  sta $2005
  lda #$80
  sta $2000
  lda #$1e
  sta $2001

wait_frames:
  lda $10
  cmp #$03
  bcc wait_frames
  lda $0300
  and #$40
  bne fail
  lda $0301
  and #$40
  beq fail
  lda $0302
  and #$40
  bne fail
  lda #$a5
  sta $030f
  jmp idle
fail:
  lda #$ee
  sta $030f
idle:
  inc $21
  jmp idle

nmi:
  pha
  txa
  pha
  lda $2002
  sta $20
  ldx $10
  cpx #$00
  beq save0
  cpx #$01
  beq save1
  cpx #$02
  beq save2
  jmp nmi_next
save0:
  sta $0300
  jmp nmi_next
save1:
  sta $0301
  jmp nmi_next
save2:
  sta $0302
nmi_next:
  inc $10
  lda $10
  cmp #$01
  bne check_frame2
  jsr write_sprite0_frame1
  jmp nmi_done
check_frame2:
  cmp #$02
  bne nmi_done
  jsr write_sprite0_frame2
nmi_done:
  pla
  tax
  pla
  rti

write_sprite0_frame0:
  lda #$00
  sta $2003
  lda #$09
  sta $2004
  lda #$02
  sta $2004
  lda #$00
  sta $2004
  lda #$40
  sta $2004
  rts

write_sprite0_frame1:
  lda #$00
  sta $2003
  lda #$09
  sta $2004
  lda #$03
  sta $2004
  lda #$00
  sta $2004
  lda #$40
  sta $2004
  rts

write_sprite0_frame2:
  lda #$00
  sta $2003
  lda #$09
  sta $2004
  lda #$03
  sta $2004
  lda #$00
  sta $2004
  lda #$ff
  sta $2004
  rts
`;
  const prg = assembleNrom16k(source, { nmi: 'nmi' });
  return makeNes2(prg, makeSprite0Chr());
}

function makeSprite8x16Chr() {
  const chr = new Uint8Array(8192);
  // 8x16 tile pair $10/$11 in pattern table $0000.
  // Tile $10 row 0: colour 1 (low plane $FF); other rows transparent.
  chr.fill(0xff, 0x10 * 16, 0x10 * 16 + 8);
  // Tile $11 row 7: colour 2 (high plane $FF); other rows transparent.
  chr.fill(0xff, 0x11 * 16 + 8 + 7, 0x11 * 16 + 8 + 8);
  return chr;
}

export function buildRound53Sprite8x16Rom() {
  const source = `
reset:
  sei
  cld
  ldx #$ff
  txs
  lda #$00
  sta $2000
  sta $2001
  sta $0300
  sta $0301
  bit $2002
wait1:
  bit $2002
  bpl wait1
wait2:
  bit $2002
  bpl wait2

  ; Write $3F10 = $2A (sprite palette 0 backdrop) and read it back through
  ; the mirrored $3F00 address via $2007. Store the value in $0300.
  lda #$3f
  sta $2006
  lda #$10
  sta $2006
  lda #$2a
  sta $2007
  lda #$3f
  sta $2006
  lda #$00
  sta $2006
  lda $2007
  sta $0300
  ; Read $3F10 directly as well; it must return the same $3F00 byte.
  lda #$3f
  sta $2006
  lda #$10
  sta $2006
  lda $2007
  sta $0301
  ; Sprite colours: $3F11 = $16 (colour 1), $3F12 = $12 (colour 2).
  lda #$3f
  sta $2006
  lda #$11
  sta $2006
  lda #$16
  sta $2007
  lda #$12
  sta $2007

  ; Clear OAM and place sprite 0: Y=40 (visible lines 41..56), tile $10,
  ; vertical flip ($80), X=40. 8x16 mode is enabled in PPUCTRL.
  lda #$00
  sta $2003
  ldx #$00
  lda #$ff
clear_oam:
  sta $2004
  inx
  bne clear_oam
  lda #$00
  sta $2003
  lda #$28
  sta $2004
  lda #$10
  sta $2004
  lda #$80
  sta $2004
  lda #$28
  sta $2004

  bit $2002
  lda #$00
  sta $2005
  sta $2005
  lda #$20
  sta $2000
  lda #$14
  sta $2001
idle:
  inc $21
  jmp idle
`;
  const prg = assembleNrom16k(source);
  return makeNes2(prg, makeSprite8x16Chr());
}

export const ROUND53_ROMS = Object.freeze([
  ['polycore-r53-sprite0.nes', buildRound53Sprite0Rom],
  ['polycore-r53-8x16.nes', buildRound53Sprite8x16Rom],
]);

export const ROUND53_ROM_FILES = Object.freeze(ROUND53_ROMS.map(([file]) => file));

export function writeRound53Roms() {
  mkdirSync(BUILD_ROM_DIR, { recursive: true });
  const written = [];
  for (const [file, builder] of ROUND53_ROMS) {
    const rom = builder();
    writeFileSync(join(BUILD_ROM_DIR, file), rom);
    written.push({ file: `build/roms/${file}`, bytes: rom.length });
  }
  return written;
}

const invokedDirectly = process.argv[1]
  && join(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  for (const entry of writeRound53Roms()) {
    console.log(`wrote ${entry.file} (${entry.bytes} bytes)`);
  }
}
