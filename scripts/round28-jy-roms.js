/**
 * PolyCore Round 28 – test ROMs for mappers 90, 105, 242 and 246.
 *
 * Each builder returns a complete iNES image (Uint8Array) with a small
 * original CC0 self-test program in the reset bank. Markers at $00-$04:
 * $00 = $5E magic, $01-$03 = passed subtests (1), $04 = $D0 final.
 */
import { assemble6502 } from './asm6502.js';

function makeInes(prg, chr, mapper, options = {}) {
  const { mirroringVertical = true, battery = false } = options;
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = (prg.length / 16384) & 0xff;
  header[5] = (chr.length / 8192) & 0xff;
  header[6] =
    (mirroringVertical ? 0x01 : 0x00) |
    (battery ? 0x02 : 0x00) |
    ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | 0x00;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

/** Mapper 90 (J.Y. Company ASIC): PRG banks + PRG RAM. 128 KiB PRG, CHR RAM. */
const SOURCE_90 = `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ final  $04

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA magic
    STA pass1
    STA pass2
    STA pass3
    LDA #$5e
    STA magic
    LDA #$02
    STA $D000        ; 8 KiB PRG mode, fixed upper bank, CHR 8 KiB
    LDA #$01
    STA $D001        ; vertical mirroring
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE ramDone
    LDA #$01
    STA pass1
ramDone:
    LDA #$01
    STA $8000        ; window $8000 = bank 1
    LDA #$02
    STA $8001        ; window $A000 = bank 2
    LDA #$03
    STA $8002        ; window $C000 = bank 3
    LDA $8400
    CMP #$81
    BNE bankDone
    LDA $A400
    CMP #$82
    BNE bankDone
    LDA $C400
    CMP #$83
    BNE bankDone
    LDA #$01
    STA pass2
bankDone:
    LDA #$01
    STA pass3
    LDA #$d0
    STA final
done:
    JMP done
irq:
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

export function buildMapper90Rom() {
  const { image } = assemble6502(SOURCE_90, { origin: 0xe000, fill: 0xff });
  const prg = new Uint8Array(0x20000);
  prg.fill(0xff);
  for (let bank = 0; bank < 16; bank++) prg[bank * 0x2000 + 0x400] = 0x80 + bank;
  prg.set(image, 15 * 0x2000);
  return makeInes(prg, new Uint8Array(0), 90, { mirroringVertical: true });
}

/** Mapper 105 (NES-EVENT): serial MMC1-style unlock + PRG banks + PRG RAM. */
const SOURCE_105 = `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ final  $04

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA magic
    STA pass1
    STA pass2
    STA pass3
    LDA #$5e
    STA magic
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE ramDone
    LDA #$01
    STA pass1
ramDone:
    ; unlock: write I=0 (five 0 bits), then I=1 (0,0,0,0,1)
    LDA #$00
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    LDA #$01
    STA $A000
    ; O=0, A=0 -> first 32 KiB bank of the first chip
    LDA $8100
    CMP #$40
    BNE bankDone
    ; O=0, A=1, I=0 -> 32 KiB bank 1 (bits 0,1,0,0,0)
    LDA #$00
    STA $A000
    LDA #$01
    STA $A000
    LDA #$00
    STA $A000
    STA $A000
    STA $A000
    LDA $8100
    CMP #$41
    BNE bankDone
    LDA #$01
    STA pass2
bankDone:
    ; reset/acknowledge the timer (I=1) and keep A=0
    LDA #$00
    STA $A000
    STA $A000
    STA $A000
    STA $A000
    LDA #$01
    STA $A000
    LDA #$01
    STA pass3
    LDA #$d0
    STA final
done:
    JMP done
irq:
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

export function buildMapper105Rom() {
  const { image } = assemble6502(SOURCE_105, { origin: 0xc000, fill: 0xff });
  const prg = new Uint8Array(0x40000);
  prg.fill(0xff);
  for (let bank = 0; bank < 8; bank++) {
    prg[bank * 0x8000 + 0x100] = 0x40 + bank;
    prg.set(image, bank * 0x8000 + 0x4000);
  }
  return makeInes(prg, new Uint8Array(0), 105, { mirroringVertical: true });
}

/** Mapper 242 (address-latch multicart): PRG banks + battery PRG RAM. */
const SOURCE_242 = `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ final  $04

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA magic
    STA pass1
    STA pass2
    STA pass3
    LDA #$5e
    STA magic
    LDA #$a5
    STA $6000
    LDA $6000
    CMP #$a5
    BNE ramDone
    LDA #$01
    STA pass1
ramDone:
    ; latch: C=1 (A10), L=0, O=0, Q=0, PP=1 (A3), p=0, M=0, S=0 -> $8408
    LDA #$00
    STA $8408
    LDA $8100
    CMP #$62
    BNE bankDone
    ; latch: PP=2 (A4) -> $8410
    LDA #$00
    STA $8410
    LDA $8100
    CMP #$64
    BNE bankDone
    LDA #$01
    STA pass2
bankDone:
    LDA #$01
    STA pass3
    LDA #$d0
    STA final
done:
    JMP done
irq:
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

export function buildMapper242Rom() {
  const { image } = assemble6502(SOURCE_242, { origin: 0xc000, fill: 0xff });
  const prg = new Uint8Array(0x80000);
  prg.fill(0xff);
  for (let bank = 1; bank < 32; bank++) prg[bank * 0x4000 + 0x100] = 0x60 + bank;
  prg.set(image, 0);
  return makeInes(prg, new Uint8Array(0), 242, {
    mirroringVertical: true,
    battery: true,
  });
}

/** Mapper 246 (C&E G0151-1): PRG/CHR windows + 2 KiB PRG RAM. */
const SOURCE_246 = `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ final  $04

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA magic
    STA pass1
    STA pass2
    STA pass3
    LDA #$5e
    STA magic
    LDA #$5a
    STA $6800
    LDA $6800
    CMP #$5a
    BNE ramDone
    LDA #$01
    STA pass1
ramDone:
    LDA #$01
    STA $6000
    LDA #$02
    STA $6001
    LDA #$03
    STA $6002
    LDA $8100
    CMP #$81
    BNE prgDone
    LDA $A100
    CMP #$82
    BNE prgDone
    LDA $C100
    CMP #$83
    BNE prgDone
    LDA #$01
    STA pass2
prgDone:
    ; CHR window 0 bank 0 first byte $30
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$30
    BNE chrDone
    ; CHR window 0 bank 5 first byte $35
    LDA #$05
    STA $6004
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$35
    BNE chrDone
    LDA #$01
    STA pass3
chrDone:
    LDA #$d0
    STA final
done:
    JMP done
irq:
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

export function buildMapper246Rom() {
  const { image } = assemble6502(SOURCE_246, { origin: 0xe000, fill: 0xff });
  const prg = new Uint8Array(0x80000);
  prg.fill(0xff);
  for (let bank = 0; bank < 64; bank++) prg[bank * 0x2000 + 0x100] = 0x80 + bank;
  prg.set(image, 63 * 0x2000);
  const chr = new Uint8Array(0x10000);
  for (let bank = 0; bank < 32; bank++) chr[bank * 0x800] = 0x30 + bank;
  return makeInes(prg, chr, 246, { mirroringVertical: true, battery: true });
}

export const ROUND28_JY_ROMS = [
  ['polycore-mapper90.nes', buildMapper90Rom],
  ['polycore-mapper105.nes', buildMapper105Rom],
  ['polycore-mapper242.nes', buildMapper242Rom],
  ['polycore-mapper246.nes', buildMapper246Rom],
];
