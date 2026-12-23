/**
 * PolyCore Round 28 – test ROM builders for the small unlicensed/discrete
 * mapper group: 15, 42, 180, 185 and 206.
 *
 * All ROMs are original homebrew (CC0-1.0), assembled with the project's
 * 6502 assembler. Every ROM writes a $5E magic byte to zero page $00, sets
 * pass markers $01..$N-2, and finishes with $D0 in the last marker byte.
 */
import { assemble6502 } from './asm6502.js';

function buildHeader(prg, chr, mapper, options = {}) {
  const {
    mirroringVertical = true,
    battery = false,
    nes2 = false,
    submapper = 0,
  } = options;
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] =
    (mirroringVertical ? 0x01 : 0x00) |
    (battery ? 0x02 : 0x00) |
    ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | (nes2 ? 0x08 : 0x00);
  if (nes2) {
    header[8] = ((submapper & 0x0f) << 4) | ((mapper >> 8) & 0x0f);
    header[9] = 0;
    header[10] = 0;
    header[11] = 0;
    header[12] = 0;
  }
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

function clearMarkers(first, last) {
  const lines = [];
  for (let i = first; i <= last; i++) lines.push(`    STA $${i.toString(16).padStart(2, '0')}`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Mapper 15 – 100-in-1 (K-1029/K-1030P)                               */
/* ------------------------------------------------------------------ */

const MAPPER15_SOURCE = `
; PolyCore Round 28 mapper 15 (100-in-1 K-1029) test ROM - CC0-1.0
; Markers: $00=$5E magic, $01 mode0 NROM-256, $02 mode1 UNROM lower bank 0
; and fixed upper bank 7, $03 lower bank 2, $04 lower bank 3 + horizontal
; mirroring bit, $05 PRG RAM absent, $06 CHR RAM writable in UNROM mode,
; $07=$D0 final.
.equ magic $00
.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$5e
    STA magic
    LDA #$00
${clearMarkers(1, 6)}
    ; reset mode 0 (NROM-256): $8000 = bank 0, $C000 = bank 1
    LDA $8200
    CMP #$a0
    BNE mode0done
    LDA $C200
    CMP #$a1
    BNE mode0done
    LDA #$01
    STA $01
mode0done:
    ; write $8001 (SS=01 UNROM), data 0: lower bank 0, upper fixed bank 7
    LDA #$00
    STA $8001
    LDA $8200
    CMP #$a0
    BNE bank0done
    LDA $C200
    CMP #$a7
    BNE bank0done
    LDA #$01
    STA $02
bank0done:
    ; lower bank 2
    LDA #$02
    STA $8001
    LDA $8200
    CMP #$a2
    BNE bank2done
    LDA #$01
    STA $03
bank2done:
    ; data $43: mirroring horizontal (bit 6), lower bank 3 (bits 5-0)
    LDA #$43
    STA $8001
    LDA $8200
    CMP #$a3
    BNE bank3done
    LDA #$01
    STA $04
bank3done:
    ; no PRG RAM: two distinct writes to $6000 must read back identically
    LDA #$11
    STA $6000
    LDA $6000
    STA $10
    LDA #$22
    STA $6000
    LDA $6000
    CMP $10
    BNE ramdone
    LDA #$01
    STA $05
ramdone:
    ; CHR RAM is write-enabled in UNROM mode: write/read tile 0 via $2007
    LDA #$00
    STA $2006
    STA $2006
    LDA #$5a
    STA $2007
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$5a
    BNE chrdone
    LDA #$01
    STA $06
chrdone:
    LDA #$d0
    STA $07
done:
    JMP done

.org $FFFA
    .word reset, reset, reset
`;

/** Build the mapper 15 test ROM: 128 KiB PRG, 8 KiB CHR RAM. */
export function buildMapper15Rom() {
  const prg = new Uint8Array(128 * 1024).fill(0xff);
  const { image } = assemble6502(MAPPER15_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`mapper 15 image is ${image.length} bytes`);
  // Bank 1 (mapped at $C000 in reset mode 0) and bank 7 (fixed UNROM upper
  // bank) carry identical code so execution continues across the first write.
  prg.set(image, 0x4000);
  prg.set(image, 0x1c000);
  for (let bank = 0; bank < 8; bank++) prg[bank * 0x4000 + 0x200] = 0xa0 + bank;
  return buildHeader(prg, new Uint8Array(0), 15, { mirroringVertical: true });
}

/* ------------------------------------------------------------------ */
/* Mapper 42 – FDS conversion                                          */
/* ------------------------------------------------------------------ */

const MAPPER42_SOURCE = `
; PolyCore Round 28 mapper 42 (FDS conversion) test ROM - CC0-1.0
; Markers: $00=$5E, $01 $6000 bank 0, $02 $6000 bank 3, $03 fixed last 32K,
; $04 PRG RAM absent, $05 IRQ fired and cleared, $06=$D0 final.
.equ magic $00
.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$5e
    STA magic
    LDA #$00
${clearMarkers(1, 5)}
    STA $20
    LDA $6200
    CMP #$40
    BNE prg0done
    LDA #$01
    STA $01
prg0done:
    LDA #$03
    STA $E000
    LDA $6200
    CMP #$43
    BNE prg3done
    LDA #$01
    STA $02
prg3done:
    LDA $8200
    CMP #$4c
    BNE fixdone
    LDA #$01
    STA $03
fixdone:
    LDA #$11
    STA $6000
    LDA $6000
    STA $10
    LDA #$22
    STA $6000
    LDA $6000
    CMP $10
    BNE ramdone
    LDA #$01
    STA $04
ramdone:
    LDA #$00
    STA $20
    CLI
    LDA #$01
    STA $E002
    LDY #$1a
waitOuter:
    LDX #$00
waitInner:
    DEX
    BNE waitInner
    DEY
    BNE waitOuter
    SEI
    LDA $20
    CMP #$01
    BCC irqdone
    LDA #$01
    STA $05
irqdone:
    LDA #$d0
    STA $06
done:
    JMP done

irq:
    INC $20
    PHA
    LDA #$00
    STA $E002
    PLA
    RTI

.org $FFFA
    .word reset, reset, irq
`;

/** Build the mapper 42 test ROM: 128 KiB PRG, 8 KiB CHR RAM. */
export function buildMapper42Rom() {
  const prg = new Uint8Array(128 * 1024).fill(0xff);
  const { image } = assemble6502(MAPPER42_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`mapper 42 image is ${image.length} bytes`);
  prg.set(image, 0x1c000);
  for (let bank = 0; bank < 16; bank++) prg[bank * 0x2000 + 0x200] = 0x40 + bank;
  return buildHeader(prg, new Uint8Array(0), 42, { mirroringVertical: true });
}

/* ------------------------------------------------------------------ */
/* Mapper 180 – inverted UxROM                                         */
/* ------------------------------------------------------------------ */

const MAPPER180_SOURCE = `
; PolyCore Round 28 mapper 180 (inverted UxROM) test ROM - CC0-1.0
; Markers: $00=$5E, $01 fixed first 16K bank, $02 initial $C000 bank 0,
; $03 $C000 bank 2, $04 fixed bank unchanged, $05 $C000 bank 4,
; $06 AND bus conflict forces bank 0, $07 PRG RAM absent, $08=$D0 final.
.equ magic $00
.org $8000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$5e
    STA magic
    LDA #$00
${clearMarkers(1, 7)}
    LDA $8200
    CMP #$60
    BNE bank0done
    LDA #$01
    STA $01
bank0done:
    LDA $C200
    CMP #$60
    BNE initdone
    LDA #$01
    STA $02
initdone:
    ; table byte at $8F00 is $02; write $FF -> bank 2
    LDA #$ff
    STA $8F00
    LDA $C200
    CMP #$62
    BNE bank2done
    LDA #$01
    STA $03
bank2done:
    LDA $8200
    CMP #$60
    BNE fixdone
    LDA #$01
    STA $04
fixdone:
    ; table byte at $8F01 is $04
    LDA #$ff
    STA $8F01
    LDA $C200
    CMP #$64
    BNE bank4done
    LDA #$01
    STA $05
bank4done:
    ; AND bus conflict: value $01 & ROM byte $06 at $8F02 = 0 -> bank 0
    LDA #$01
    STA $8F02
    LDA $C200
    CMP #$60
    BNE conflictDone
    LDA #$01
    STA $06
conflictDone:
    LDA #$11
    STA $6000
    LDA $6000
    STA $10
    LDA #$22
    STA $6000
    LDA $6000
    CMP $10
    BNE ramdone
    LDA #$01
    STA $07
ramdone:
    LDA #$d0
    STA $08
done:
    JMP done

.org $8F00
    .byte $02, $04, $06, $07
`;

/** Build the mapper 180 test ROM: 128 KiB PRG, 8 KiB CHR RAM. */
export function buildMapper180Rom() {
  const prg = new Uint8Array(128 * 1024).fill(0xff);
  const { image } = assemble6502(MAPPER180_SOURCE, { origin: 0x8000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`mapper 180 image is ${image.length} bytes`);
  const code = new Uint8Array(0x4000).fill(0xff);
  code.set(image);
  // Bank 0 carries the fixed code at $8000-$BFFF (and is mirrored at $C000
  // until a bank is selected). Every bank carries the reset vertices at its
  // offset $3FFA (CPU $FFFA-$FFFF).
  for (let bank = 0; bank < 8; bank++) {
    const base = bank * 0x4000;
    if (bank === 0) prg.set(code, base);
    prg[base + 0x3ffa] = 0x00;
    prg[base + 0x3ffb] = 0x80; // reset -> $8000
    prg[base + 0x3ffc] = 0x00;
    prg[base + 0x3ffd] = 0x80;
    prg[base + 0x3ffe] = 0x00;
    prg[base + 0x3fff] = 0x80;
  }
  for (let bank = 0; bank < 8; bank++) prg[bank * 0x4000 + 0x200] = 0x60 + bank;
  return buildHeader(prg, new Uint8Array(0), 180, { mirroringVertical: true });
}

/* ------------------------------------------------------------------ */
/* Mapper 185 – CNROM copy protection                                  */
/* ------------------------------------------------------------------ */

const MAPPER185_SOURCE = `
; PolyCore Round 28 mapper 185 (CNROM copy protection, NES 2.0 185.4)
; test ROM - CC0-1.0
; Markers: $00=$5E, $01 CHR enabled at reset, $02 wrong CS disables CHR,
; $03 correct CS re-enables CHR, $04 PRG RAM absent, $05=$D0 final.
.equ magic $00
.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$5e
    STA magic
    LDA #$00
${clearMarkers(1, 4)}
    ; latch = 0 at reset -> CS=0 (enabled on submapper 4); read CHR[0]
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$5a
    BNE enableDone
    LDA #$01
    STA $01
enableDone:
    ; write $03 to $F001 (ROM byte $FD) -> effective $01 (disabled)
    LDA #$03
    STA $F001
    LDA #$01
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$3c
    BEQ disabledDone
    LDA #$01
    STA $02
disabledDone:
    ; write $00 to $F000 (AND -> 0) -> enabled again; CHR[$0100] = $3C
    LDA #$00
    STA $F000
    LDA #$01
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$3c
    BNE reenableDone
    LDA #$01
    STA $03
reenableDone:
    LDA #$11
    STA $6000
    LDA $6000
    STA $10
    LDA #$22
    STA $6000
    LDA $6000
    CMP $10
    BNE ramdone
    LDA #$01
    STA $04
ramdone:
    LDA #$d0
    STA $05
done:
    JMP done

.org $F000
    .byte $fc, $fd, $fe, $ff

.org $FFFA
    .word reset, reset, reset
`;

/** Build the mapper 185 test ROM: NES 2.0 mapper 185 submapper 4, 32 KiB PRG, 8 KiB CHR ROM. */
export function buildMapper185Rom() {
  const prg = new Uint8Array(32768).fill(0xff);
  const { image } = assemble6502(MAPPER185_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`mapper 185 image is ${image.length} bytes`);
  prg.set(image, 0x4000);
  const chr = new Uint8Array(8192);
  chr[0x0000] = 0x5a;
  chr[0x0100] = 0x3c;
  return buildHeader(prg, chr, 185, {
    mirroringVertical: true,
    nes2: true,
    submapper: 4,
  });
}

/* ------------------------------------------------------------------ */
/* Mapper 206 – Namco 118 / DxROM                                      */
/* ------------------------------------------------------------------ */

const MAPPER206_SOURCE = `
; PolyCore Round 28 mapper 206 (Namco 118 / DxROM) test ROM - CC0-1.0
; Markers: $00=$5E, $01 $8000 bank 3, $02 $A000 bank 5, $03 fixed last 16K,
; $04 CHR 1K bank 7, $05 CHR 2K bank 3 low half, $06 CHR 2K bank 3 high half,
; $07 PRG RAM absent, $08=$D0 final.
.equ magic $00
.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$5e
    STA magic
    LDA #$00
${clearMarkers(1, 7)}
    ; bank select 6, data 3 -> $8000 maps 8K bank 3 ($8800 = $53)
    LDA #$06
    STA $8000
    LDA #$03
    STA $8001
    LDA $8800
    CMP #$53
    BNE prg6done
    LDA #$01
    STA $01
prg6done:
    ; bank select 7, data 5 -> $A000 maps 8K bank 5 ($A800 = $55)
    LDA #$07
    STA $8000
    LDA #$05
    STA $8001
    LDA $A800
    CMP #$55
    BNE prg7done
    LDA #$01
    STA $02
prg7done:
    ; fixed $C000-$FFFF = last 16K (8K banks 14/15); $C800 = $5E
    LDA $C800
    CMP #$5e
    BNE fixdone
    LDA #$01
    STA $03
fixdone:
    ; CHR register 2 (1K at $1000-$13FF), bank 7 -> $87
    LDA #$02
    STA $8000
    LDA #$07
    STA $8001
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$87
    BNE chr2done
    LDA #$01
    STA $04
chr2done:
    ; CHR register 0 (2K at $0000-$07FF), data $06 -> 2K bank 3 (1K 6/7)
    LDA #$00
    STA $8000
    LDA #$06
    STA $8001
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$86
    BNE chr0done
    LDA #$01
    STA $05
chr0done:
    ; CHR register 1 (2K at $0800-$0FFF), data $08 -> 2K bank 4 (1K 8/9)
    LDA #$01
    STA $8000
    LDA #$08
    STA $8001
    LDA #$08
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$88
    BNE chr1done
    LDA #$01
    STA $06
chr1done:
    LDA #$11
    STA $6000
    LDA $6000
    STA $10
    LDA #$22
    STA $6000
    LDA $6000
    CMP $10
    BNE ramdone
    LDA #$01
    STA $07
ramdone:
    LDA #$d0
    STA $08
done:
    JMP done

.org $FFFA
    .word reset, reset, reset
`;

/** Build the mapper 206 test ROM: 128 KiB PRG, 32 KiB CHR ROM, vertical mirroring. */
export function buildMapper206Rom() {
  const prg = new Uint8Array(128 * 1024).fill(0xff);
  const { image } = assemble6502(MAPPER206_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`mapper 206 image is ${image.length} bytes`);
  prg.set(image, 0x1c000);
  for (let bank = 0; bank < 16; bank++) prg[bank * 0x2000 + 0x800] = 0x50 + bank;
  const chr = new Uint8Array(32 * 1024);
  for (let bank = 0; bank < 32; bank++) chr.fill(0x80 + bank, bank * 1024, (bank + 1) * 1024);
  return buildHeader(prg, chr, 206, { mirroringVertical: true });
}

/** All five small-mapper Round 28 test ROMs. */
export const ROUND28_SMALL_ROMS = [
  ['polycore-mapper15.nes', buildMapper15Rom],
  ['polycore-mapper42.nes', buildMapper42Rom],
  ['polycore-mapper180.nes', buildMapper180Rom],
  ['polycore-mapper185.nes', buildMapper185Rom],
  ['polycore-mapper206.nes', buildMapper206Rom],
];
