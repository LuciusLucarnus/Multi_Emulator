/**
 * PolyCore Round 28 – self-test ROM builders for the MMC3-family mappers
 * (37, 47, 118, 119, 245, 249, 250, 251, 254). Original homebrew (CC0-1.0).
 *
 * Every ROM boots on its mapper, checks bank switching (and nametable/CHR
 * behavior where relevant), leaves pass markers in zero page starting at
 * $00 ($5E magic, one $01 per check, final $D0) and then spins in a local
 * loop. None of them depends on external data or enables an IRQ.
 */
import { assemble6502 } from './asm6502.js';

const ORIGIN = 0xe000;
const CODE_SIZE = 0x2000;

function makeInesRom(prg, chr, mapper, options = {}) {
  const { battery = false, mirroring = 'vertical' } = options;
  if (prg.length === 0 || prg.length % 16384 !== 0) {
    throw new Error(`PRG size must be a multiple of 16 KiB, got ${prg.length}`);
  }
  if (chr.length % 8192 !== 0) {
    throw new Error(`CHR size must be a multiple of 8 KiB, got ${chr.length}`);
  }
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] =
    (mirroring === 'vertical' ? 0x01 : 0x00) |
    (battery ? 0x02 : 0x00) |
    ((mapper & 0x0f) << 4);
  header[7] = mapper & 0xf0;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

function assembleImage(source, name) {
  const { image } = assemble6502(source, { origin: ORIGIN, fill: 0xff });
  if (image.length !== CODE_SIZE) {
    throw new Error(`${name} code image is ${image.length} bytes, expected ${CODE_SIZE}`);
  }
  return image;
}

function signaturePrg(bankCount, bankSize = 0x2000, base = 0x40) {
  const prg = new Uint8Array(bankCount * bankSize).fill(0xff);
  for (let bank = 0; bank < bankCount; bank++) {
    prg[bank * bankSize] = (base + bank) & 0xff;
  }
  return prg;
}

function signatureChr(bankCount, bankSize = 0x400, base = 0x80) {
  const chr = new Uint8Array(bankCount * bankSize);
  for (let bank = 0; bank < bankCount; bank++) {
    chr.fill((base + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  return chr;
}

const INIT = `
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    LDA #$40
    STA $4017
    LDA #$00
    LDX #$2F
clear:
    STA $00,X
    DEX
    BPL clear
    LDA #$5e
    STA $00
`;

const PPU_HELPERS = `
readPpu:
    LDA $20
    STA $2006
    LDA $21
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpu:
    LDA $20
    STA $2006
    LDA $21
    STA $2006
    LDA $22
    STA $2007
    RTS

nmi:
    RTI
irq:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/* ------------------------------------------------------------------ */
/* Mapper 37: Nintendo MMC3 multicart (Q outer register)               */
/* ------------------------------------------------------------------ */

const MAPPER37_SOURCE = `
; Markers $00..$04: $5E magic, prgOk, outerOk, chrOk, $D0 final.
${INIT}
    ; R6=1 -> bank 1 at $8000 (outer=0, B=0, Q=0)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; outer=3 (B=3, Q=0) -> bank 8+1 = 9 ($49)
    LDA #$03
    STA $6000
    LDA $8000
    CMP #$49
    BNE failOuter
    ; outer=4 (B=0, Q=1) -> bank 16+1 = 17 ($51)
    LDA #$04
    STA $6000
    LDA $8000
    CMP #$51
    BNE failOuter
    ; outer=7 (B=3, Q=1) -> bank 24+1 = 25 ($59)
    LDA #$07
    STA $6000
    LDA $8000
    CMP #$59
    BNE failOuter
    LDA #$01
    STA $02
failOuter:
    ; CHR with Q=1: R0=0 -> 2 KiB bank 0 + outer 128 -> page 128 ($00)
    LDA #$04
    STA $6000
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$00
    BNE failChr
    ; Q=0 -> CHR page 0 ($80)
    LDA #$00
    STA $6000
    JSR readPpu
    CMP #$80
    BNE failChr
    LDA #$01
    STA $03
failChr:
    LDA #$d0
    STA $04
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper37Rom() {
  const image = assembleImage(MAPPER37_SOURCE, 'mapper 37');
  const prg = signaturePrg(32, 0x2000, 0x40);
  // The fixed last MMC3 bank (raw bank 31) maps to physical banks 7, 15 and
  // 31 for outer values 0-2, 3 and 4-7 respectively.
  for (const bank of [7, 15, 31]) prg.set(image, bank * 0x2000);
  const chr = signatureChr(256, 0x400, 0x80);
  return makeInesRom(prg, chr, 37);
}

/* ------------------------------------------------------------------ */
/* Mapper 47: MMC3 multicart (Super Spike V'Ball + NWC)                */
/* ------------------------------------------------------------------ */

const MAPPER47_SOURCE = `
; Markers $00..$04: $5E magic, prgOk, blockOk, chrOk, $D0 final.
${INIT}
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    ; block 0 -> PRG bank 1 ($41)
    LDA $8000
    CMP #$41
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; block 1 -> PRG bank 16+1 = 17 ($51)
    LDA #$01
    STA $6000
    LDA $8000
    CMP #$51
    BNE failBlock
    LDA #$01
    STA $02
failBlock:
    ; CHR block 1 -> CHR bank 128 ($00)
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$00
    BNE failChr
    ; block 0 -> CHR bank 0 ($80)
    LDA #$00
    STA $6000
    JSR readPpu
    CMP #$80
    BNE failChr
    LDA #$01
    STA $03
failChr:
    LDA #$d0
    STA $04
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper47Rom() {
  const image = assembleImage(MAPPER47_SOURCE, 'mapper 47');
  const prg = signaturePrg(32, 0x2000, 0x40);
  // The fixed last PRG bank is bank 15 of block 0 and bank 31 of block 1.
  prg.set(image, 15 * 0x2000);
  prg.set(image, 31 * 0x2000);
  const chr = signatureChr(256, 0x400, 0x80);
  return makeInesRom(prg, chr, 47);
}

/* ------------------------------------------------------------------ */
/* Mapper 118: TxSROM / TLSROM / TKSROM                                */
/* ------------------------------------------------------------------ */

const MAPPER118_SOURCE = `
; Markers $00..$05: $5E magic, prgOk, chrOk, ntOk, ramOk, $D0 final.
${INIT}
    ; R6=1 -> PRG bank 1 ($41)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; 2 KiB CHR mode, R0=0 -> 1 KiB bank 0 ($80)
    LDA #$00
    STA $8000
    LDA #$00
    STA $8001
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$80
    BNE failChr
    ; R0=2 (2 KiB bank 1 -> 1 KiB bank 2, $82)
    LDA #$02
    STA $8001
    JSR readPpu
    CMP #$82
    BNE failChr
    ; R0=$82: M bit does not change the CHR bank ($82)
    LDA #$82
    STA $8001
    JSR readPpu
    CMP #$82
    BNE failChr
    LDA #$01
    STA $02
failChr:
    ; Nametables: R0=$80 (M=1), R1=$00 (M=0)
    LDA #$00
    STA $8000
    LDA #$80
    STA $8001
    LDA #$01
    STA $8000
    LDA #$00
    STA $8001
    ; Write $2000=$11 and $2800=$22
    LDA #$20
    STA $20
    LDA #$00
    STA $21
    LDA #$11
    STA $22
    JSR writePpu
    LDA #$28
    STA $20
    LDA #$22
    STA $22
    JSR writePpu
    ; Read $2000 -> $11 (page 1)
    LDA #$20
    STA $20
    JSR readPpu
    CMP #$11
    BNE failNt
    ; Read $2800 -> $22 (page 0)
    LDA #$28
    STA $20
    JSR readPpu
    CMP #$22
    BNE failNt
    ; R0=$00 (M=0): $2000 now reads page 0 -> $22
    LDA #$00
    STA $8000
    LDA #$00
    STA $8001
    LDA #$20
    STA $20
    JSR readPpu
    CMP #$22
    BNE failNt
    ; R1=$80 (M=1): $2800 now reads page 1 -> $11
    LDA #$01
    STA $8000
    LDA #$80
    STA $8001
    LDA #$28
    STA $20
    JSR readPpu
    CMP #$11
    BNE failNt
    LDA #$01
    STA $03
failNt:
    ; PRG RAM
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE failRam
    LDA #$01
    STA $04
failRam:
    LDA #$d0
    STA $05
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper118Rom() {
  const image = assembleImage(MAPPER118_SOURCE, 'mapper 118');
  const prg = signaturePrg(16, 0x2000, 0x40);
  prg.set(image, 15 * 0x2000);
  const chr = signatureChr(128, 0x400, 0x80);
  return makeInesRom(prg, chr, 118);
}

/* ------------------------------------------------------------------ */
/* Mapper 119: TQROM (CHR ROM + internal 8 KiB CHR RAM)                */
/* ------------------------------------------------------------------ */

const MAPPER119_SOURCE = `
; Markers $00..$05: $5E magic, prgOk, ramOk, chrRomOk, ramChipOk, $D0 final.
${INIT}
    ; R6=1 -> PRG bank 1 ($41)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; PRG RAM
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE failRam
    LDA #$01
    STA $02
failRam:
    ; CHR ROM bank 0 ($80)
    LDA #$00
    STA $8000
    LDA #$00
    STA $8001
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$80
    BNE failChrRom
    ; R0=$40: CHR RAM bank 0
    LDA #$40
    STA $8001
    LDA #$5a
    STA $22
    JSR writePpu
    JSR readPpu
    CMP #$5a
    BNE failRamChip
    ; R0=$42: CHR RAM bank 2 (empty)
    LDA #$42
    STA $8001
    JSR readPpu
    CMP #$00
    BNE failRamChip
    LDA #$33
    STA $22
    JSR writePpu
    JSR readPpu
    CMP #$33
    BNE failRamChip
    ; Back to RAM bank 0 -> $5A still there
    LDA #$40
    STA $8001
    JSR readPpu
    CMP #$5a
    BNE failRamChip
    ; Back to CHR ROM bank 0 -> $80
    LDA #$00
    STA $8001
    JSR readPpu
    CMP #$80
    BNE failChrRom
    LDA #$01
    STA $03
failChrRom:
    ; Inverted 1 KiB mode, R2=3 -> CHR ROM bank 3 ($83)
    LDA #$82
    STA $8000
    LDA #$03
    STA $8001
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$83
    BNE failRamChip
    LDA #$01
    STA $04
failRamChip:
    LDA #$d0
    STA $05
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper119Rom() {
  const image = assembleImage(MAPPER119_SOURCE, 'mapper 119');
  const prg = signaturePrg(8, 0x2000, 0x40);
  prg.set(image, 7 * 0x2000);
  const chr = signatureChr(16, 0x400, 0x80);
  return makeInesRom(prg, chr, 119, { battery: true });
}

/* ------------------------------------------------------------------ */
/* Mapper 245: Waixing F003 (MMC3 + outer PRG bank via CHR A11)        */
/* ------------------------------------------------------------------ */

const MAPPER245_SOURCE = `
; Markers $00..$06: $5E magic, innerOk, outerOk, chrOk, backOk, ramOk, $D0.
${INIT}
    ; R6=1 -> inner PRG bank 1 ($41)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE failInner
    LDA #$01
    STA $01
failInner:
    ; R0=2: bit 1 selects outer 512 KiB bank 1. A PPU write updates the
    ; active outer bank.
    LDA #$00
    STA $8000
    LDA #$02
    STA $8001
    LDA #$00
    STA $20
    STA $21
    LDA #$77
    STA $22
    JSR writePpu
    ; R6=1 now maps physical 8 KiB bank 64+1 = 65 ($81)
    LDA $8000
    CMP #$81
    BNE failOuter
    LDA #$01
    STA $02
failOuter:
    ; CHR RAM is unbanked: $0000 still reads $77
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$77
    BNE failChr
    LDA #$01
    STA $03
failChr:
    ; R0=0 + PPU write selects outer 0 again
    LDA #$00
    STA $8000
    LDA #$00
    STA $8001
    LDA #$00
    STA $20
    LDA #$01
    STA $21
    LDA #$88
    STA $22
    JSR writePpu
    LDA $8000
    CMP #$41
    BNE failBack
    LDA #$01
    STA $04
failBack:
    ; PRG RAM (battery-backed 8 KiB)
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE failRam
    LDA #$01
    STA $05
failRam:
    LDA #$d0
    STA $06
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper245Rom() {
  const image = assembleImage(MAPPER245_SOURCE, 'mapper 245');
  const prg = signaturePrg(128, 0x2000, 0x40);
  // The fixed last MMC3 bank is physical bank 63 in outer 0 and 127 in outer 1.
  prg.set(image, 63 * 0x2000);
  prg.set(image, 127 * 0x2000);
  return makeInesRom(prg, new Uint8Array(0), 245, { battery: true });
}

/* ------------------------------------------------------------------ */
/* Mapper 249: Waixing T9552 ($00 bank order)                          */
/* ------------------------------------------------------------------ */

const MAPPER249_SOURCE = `
; Markers $00..$05: $5E magic, prgOk, chrOk, patternOk, ramOk, $D0 final.
${INIT}
    ; $5000=0: pattern 0 is the identity in the $00 bank order
    LDA #$00
    STA $5000
    ; R6=2 -> PRG bank 2 ($42)
    LDA #$06
    STA $8000
    LDA #$02
    STA $8001
    LDA $8000
    CMP #$42
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; CHR R0=0 -> 2 KiB bank 0 -> 1 KiB bank 0 ($80)
    LDA #$00
    STA $8000
    LDA #$00
    STA $8001
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$80
    BNE failChr
    ; R0=2 -> 2 KiB bank 1 -> 1 KiB bank 2 ($82)
    LDA #$02
    STA $8001
    JSR readPpu
    CMP #$82
    BNE failChr
    LDA #$01
    STA $02
failChr:
    ; Pattern 1 written through the $5000-$5FFF mirror: R6=2 maps to PRG
    ; bank 4 under the $00-order remapping ($44).
    LDA #$01
    STA $5abc
    LDA $8000
    CMP #$44
    BNE failPattern
    LDA #$00
    STA $5000
    LDA $8000
    CMP #$42
    BNE failPattern
    LDA #$01
    STA $03
failPattern:
    ; PRG RAM
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE failRam
    LDA #$01
    STA $04
failRam:
    LDA #$d0
    STA $05
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper249Rom() {
  const image = assembleImage(MAPPER249_SOURCE, 'mapper 249');
  const prg = signaturePrg(16, 0x2000, 0x40);
  // Fixed last MMC3 bank 15 maps to physical bank 15 under pattern 0 and to
  // bank 23 (mod 16 = 7) under pattern 1.
  prg.set(image, 15 * 0x2000);
  prg.set(image, 7 * 0x2000);
  const chr = signatureChr(64, 0x400, 0x80);
  return makeInesRom(prg, chr, 249);
}

/* ------------------------------------------------------------------ */
/* Mapper 250: Nitra MMC3 (A10 parity, A7-A0 value)                    */
/* ------------------------------------------------------------------ */

const MAPPER250_SOURCE = `
; Markers $00..$04: $5E magic, prgOk, ramOk, mirrorOk, $D0 final.
${INIT}
    ; Bank select = 6 ($8006 has A10=0, low byte $06)
    LDA #$00
    STA $8006
    ; Bank data = 1 ($8401 has A10=1, low byte $01) -> R6=1
    LDA #$00
    STA $8401
    LDA $8000
    CMP #$41
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; PRG RAM
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE failRam
    LDA #$01
    STA $02
failRam:
    ; Mirroring value 1 (horizontal): $A001 is even parity with low byte 1.
    LDA #$00
    STA $a001
    ; Write $2000=$11; horizontal mirroring makes $2400 read $11.
    LDA #$20
    STA $20
    LDA #$00
    STA $21
    LDA #$11
    STA $22
    JSR writePpu
    LDA #$24
    STA $20
    JSR readPpu
    CMP #$11
    BNE failMirror
    ; Mirroring value 0 (vertical): $A000 has low byte 0. Write $2000=$22;
    ; $2400 is now a different CIRAM page and stays 0.
    LDA #$00
    STA $a000
    LDA #$20
    STA $20
    LDA #$22
    STA $22
    JSR writePpu
    LDA #$24
    STA $20
    JSR readPpu
    CMP #$00
    BNE failMirror
    LDA #$01
    STA $03
failMirror:
    LDA #$d0
    STA $04
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper250Rom() {
  const image = assembleImage(MAPPER250_SOURCE, 'mapper 250');
  const prg = signaturePrg(16, 0x2000, 0x40);
  prg.set(image, 15 * 0x2000);
  const chr = signatureChr(64, 0x400, 0x80);
  return makeInesRom(prg, chr, 250);
}

/* ------------------------------------------------------------------ */
/* Mapper 251: GA23C (mapper 45 duplicate)                             */
/* ------------------------------------------------------------------ */

const MAPPER251_SOURCE = `
; Markers $00..$07: $5E magic, prgOk, orOk, chrOk, lockOk, resetOk, ramOk,
; $D0 final.
${INIT}
    ; Default outer registers (all 0): R6=1 -> PRG bank 1 ($41)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE failPrg
    LDA #$01
    STA $01
failPrg:
    ; Outer registers: r0=$10 (CHR OR), r1=$10 (PRG OR),
    ; r2=$0F (8 CHR bits from MMC3), r3=0 (PRG mask all 6 bits).
    ; R6=1 -> bank 1|$10 = 17 ($51).
    LDA #$10
    STA $6000
    LDA #$10
    STA $6000
    LDA #$0f
    STA $6000
    LDA #$00
    STA $6000
    LDA $8000
    CMP #$51
    BNE failOr
    LDA #$01
    STA $02
failOr:
    ; CHR with r0=$10: R0=0 -> CHR bank 16 ($90)
    LDA #$00
    STA $8000
    LDA #$00
    STA $8001
    LDA #$00
    STA $20
    STA $21
    JSR readPpu
    CMP #$90
    BNE failChr
    ; R0=2 -> 2 KiB bank 1 -> raw 1 KiB bank 2; outer $10 | 2 = 18 ($92)
    LDA #$02
    STA $8001
    JSR readPpu
    CMP #$92
    BNE failChr
    LDA #$01
    STA $03
failChr:
    ; Lock: r0=0, r1=0, r2=$0F, r3=$40 (lock + all PRG bits)
    LDA #$00
    STA $6000
    LDA #$00
    STA $6000
    LDA #$0f
    STA $6000
    LDA #$40
    STA $6000
    ; Locked write must be ignored; R6=1 stays PRG bank 1 ($41)
    LDA #$10
    STA $6000
    LDA $8000
    CMP #$41
    BNE failLock
    LDA #$01
    STA $04
failLock:
    ; Soft reset ($6001 odd) clears outer registers and unlocks: r1=$10 works
    LDA #$00
    STA $6001
    LDA #$00
    STA $6000
    LDA #$10
    STA $6000
    LDA #$00
    STA $6000
    LDA #$00
    STA $6000
    LDA $8000
    CMP #$51
    BNE failReset
    LDA #$01
    STA $05
failReset:
    ; PRG RAM at $7000 (outside the $6000-$6FFF outer register window)
    LDA #$5a
    STA $7000
    LDA $7000
    CMP #$5a
    BNE failRam
    LDA #$01
    STA $06
failRam:
    LDA #$d0
    STA $07
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper251Rom() {
  const image = assembleImage(MAPPER251_SOURCE, 'mapper 251');
  const prg = signaturePrg(32, 0x2000, 0x40);
  prg.set(image, 31 * 0x2000);
  const chr = signatureChr(64, 0x400, 0x80);
  return makeInesRom(prg, chr, 251);
}

/* ------------------------------------------------------------------ */
/* Mapper 254: Pikachu Y2K (MMC3 + PRG-RAM read XOR)                   */
/* ------------------------------------------------------------------ */

const MAPPER254_SOURCE = `
; Markers $00..$05: $5E magic, bankOk, xorOk, clearOk, ramOk, $D0 final.
${INIT}
    ; PRG RAM value $33, then XOR mask $5A via $A001. No $8000 write has
    ; happened yet, so reads are XORed ($33 ^ $5A = $69).
    LDA #$33
    STA $6000
    LDA #$5a
    STA $a001
    LDA $6000
    CMP #$69
    BNE failXor
    LDA #$01
    STA $02
failXor:
    ; First $8000 write disables the XOR: raw $33
    LDA #$00
    STA $8000
    LDA $6000
    CMP #$33
    BNE failClear
    LDA #$01
    STA $03
failClear:
    ; R6=1 -> PRG bank 1 ($41)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE failBank
    LDA #$01
    STA $01
failBank:
    ; Normal PRG RAM write/read after the XOR is disabled
    LDA #$a5
    STA $6001
    LDA $6001
    CMP #$a5
    BNE failRam
    LDA #$01
    STA $04
failRam:
    LDA #$d0
    STA $05
done:
    JMP done
${PPU_HELPERS}
`;

export function buildMapper254Rom() {
  const image = assembleImage(MAPPER254_SOURCE, 'mapper 254');
  const prg = signaturePrg(8, 0x2000, 0x40);
  prg.set(image, 7 * 0x2000);
  return makeInesRom(prg, new Uint8Array(0), 254, { battery: true });
}

export const ROUND28_MMC3_ROMS = Object.freeze([
  ['polycore-mapper37.nes', buildMapper37Rom],
  ['polycore-mapper47.nes', buildMapper47Rom],
  ['polycore-mapper118.nes', buildMapper118Rom],
  ['polycore-mapper119.nes', buildMapper119Rom],
  ['polycore-mapper245.nes', buildMapper245Rom],
  ['polycore-mapper249.nes', buildMapper249Rom],
  ['polycore-mapper250.nes', buildMapper250Rom],
  ['polycore-mapper251.nes', buildMapper251Rom],
  ['polycore-mapper254.nes', buildMapper254Rom],
]);
