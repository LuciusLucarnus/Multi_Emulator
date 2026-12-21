#!/usr/bin/env node
/**
 * Builds the freely licensed PolyCore homebrew test ROM(s).
 *
 * Output: tests/roms/polycore-demo.nes
 *   - iNES 1.0, mapper 0 (NROM), 16 KiB PRG-ROM, 8 KiB CHR-ROM, vertical mirroring
 *   - draws a tile background with attribute colours
 *   - moves a sprite with the D-pad (controller port 1)
 *   - uses NMI + OAM DMA every frame
 *
 * The ROM is original work created for this repository (CC0-1.0 / public domain).
 * No copyrighted ROMs are used or downloaded.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble6502 } from './asm6502.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const DEMO_SOURCE = `
; ---------------------------------------------------------------
; PolyCore demo ROM - original homebrew test program (CC0-1.0)
; ---------------------------------------------------------------
.equ PPUCTRL   $2000
.equ PPUMASK   $2001
.equ PPUSTATUS $2002
.equ OAMADDR   $2003
.equ OAMDATA   $2004
.equ PPUSCROLL $2005
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ OAMDMA    $4014
.equ JOY1      $4016
.equ JOY2      $4017

.equ spriteX   $00
.equ spriteY   $01
.equ frame     $02
.equ nmiFlag   $03
.equ padState  $04

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    INX                 ; X = 0
    STX PPUCTRL         ; NMI off, rendering off
    STX PPUMASK
    STX $4010           ; disable DMC IRQ
    STX JOY1            ; controller strobe low

reset_vblank1:
    BIT PPUSTATUS
    BPL reset_vblank1

    ; clear 2 KiB RAM ($0000-$07FF)
    LDA #$00
    TAX
reset_clearram:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE reset_clearram

reset_vblank2:
    BIT PPUSTATUS
    BPL reset_vblank2

    ; --- palette ($3F00-$3F1F) ---
    LDA #$3F
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDX #$00
reset_palette:
    LDA paletteData,X
    STA PPUDATA
    INX
    CPX #$20
    BNE reset_palette

    ; --- nametable 0: 960 tiles of tile 1 ---
    LDA #$20
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #$01
    LDY #$00
    LDX #$03
reset_fillpages:
    STA PPUDATA
    INY
    BNE reset_fillpages
    DEX
    BNE reset_fillpages
    LDY #$C0            ; 192 remaining tiles (768 + 192 = 960)
reset_fillrest:
    STA PPUDATA
    DEY
    BNE reset_fillrest

    ; --- attribute table (64 bytes) ---
    LDX #$00
reset_attributes:
    LDA attributeData,X
    STA PPUDATA
    INX
    CPX #$40
    BNE reset_attributes

    ; --- eight tiles of type 2 at row 4, columns 4..11 ---
    LDA #$20
    STA PPUADDR
    LDA #$84            ; $2000 + 4*32 + 4
    STA PPUADDR
    LDA #$02
    LDX #$08
reset_tiles:
    STA PPUDATA
    DEX
    BNE reset_tiles

    ; --- eight tiles of type 3 at row 24, columns 12..19 ---
    LDA #$23
    STA PPUADDR
    LDA #$0C            ; $2000 + 24*32 + 12 = $230C
    STA PPUADDR
    LDA #$03
    LDX #$08
reset_tiles2:
    STA PPUDATA
    DEX
    BNE reset_tiles2

    ; --- OAM shadow at $0200: hide all sprites, then place sprite 0 ---
    LDX #$00
    LDA #$F0
reset_clearoam:
    STA $0200,X
    INX
    BNE reset_clearoam
    LDA #99             ; Y (top - 1)
    STA $0200
    LDA #$03            ; tile 3
    STA $0201
    LDA #$00            ; palette 0, in front of background
    STA $0202
    LDA #50             ; X
    STA $0203
    STA spriteX
    LDA #99
    STA spriteY

    ; --- enable rendering and NMI ---
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$80            ; NMI on, 8x8 sprites, pattern table 0
    STA PPUCTRL
    LDA #$1E            ; show background + sprites, no left clipping
    STA PPUMASK

main:
    LDA nmiFlag
    BEQ main
    LDA #$00
    STA nmiFlag

    ; read controller 1 (strobe)
    LDA #$01
    STA JOY1
    LDA #$00
    STA JOY1
    LDX #$08
main_readpad:
    LDA JOY1
    LSR A
    ROL padState
    DEX
    BNE main_readpad

    ; padState bits: A B Select Start Up Down Left Right (A = bit 7)
    LDA padState
    AND #$01            ; Right
    BEQ main_noright
    INC spriteX
main_noright:
    LDA padState
    AND #$02            ; Left
    BEQ main_noleft
    DEC spriteX
main_noleft:
    LDA padState
    AND #$08            ; Up
    BEQ main_noup
    DEC spriteY
main_noup:
    LDA padState
    AND #$04            ; Down
    BEQ main_nodown
    INC spriteY
main_nodown:
    LDA spriteX
    STA $0203
    LDA spriteY
    STA $0200
    JMP main

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA
    LDA #$00
    STA OAMADDR
    LDA #$02
    STA OAMDMA
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    INC frame
    LDA #$01
    STA nmiFlag
    PLA
    TAY
    PLA
    TAX
    PLA
    RTI

irq:
    RTI

paletteData:
    ; background palettes
    .byte $0F, $30, $16, $12
    .byte $0F, $2A, $1A, $30
    .byte $0F, $28, $27, $30
    .byte $0F, $24, $14, $30
    ; sprite palettes (first entry mirrors $3F00)
    .byte $0F, $16, $28, $30
    .byte $0F, $2A, $30, $12
    .byte $0F, $24, $30, $27
    .byte $0F, $30, $16, $2A

attributeData:
    .byte $00, $00, $00, $00, $00, $00, $00, $00
    .byte $00, $55, $55, $55, $55, $55, $55, $00
    .byte $00, $55, $AA, $AA, $AA, $AA, $55, $00
    .byte $00, $55, $AA, $FF, $FF, $AA, $55, $00
    .byte $00, $55, $AA, $FF, $FF, $AA, $55, $00
    .byte $00, $55, $AA, $AA, $AA, $AA, $55, $00
    .byte $00, $55, $55, $55, $55, $55, $55, $00
    .byte $00, $00, $00, $00, $00, $00, $00, $00

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Four 2bpp tiles for the demo CHR-ROM. */
export function buildDemoChrRom() {
  const chr = new Uint8Array(8192);
  const writeTile = (index, low, high) => {
    const base = index * 16;
    for (let row = 0; row < 8; row++) {
      chr[base + row] = low[row];
      chr[base + 8 + row] = high[row];
    }
  };
  // Tile 0: blank
  writeTile(0, new Array(8).fill(0x00), new Array(8).fill(0x00));
  // Tile 1: solid colour 3
  writeTile(1, new Array(8).fill(0xff), new Array(8).fill(0xff));
  // Tile 2: alternating colours 1 and 2
  writeTile(2, new Array(8).fill(0xaa), new Array(8).fill(0x55));
  // Tile 3: ball/diamond with shaded centre
  writeTile(
    3,
    [0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18],
    [0x00, 0x18, 0x3c, 0x7e, 0x7e, 0x3c, 0x18, 0x00],
  );
  return chr;
}

/** Build the complete iNES demo ROM file. */
export function buildDemoRom() {
  const { image } = assemble6502(DEMO_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Demo PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  const chr = buildDemoChrRom();

  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0); // "NES\x1A"
  header[4] = prg.length / 16384; // PRG banks
  header[5] = chr.length / 8192; // CHR banks
  header[6] = 0x01; // vertical mirroring (bit 0), mapper 0 low nibble = 0
  header[7] = 0x00; // mapper 0 high nibble, iNES 1.0

  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const rom = buildDemoRom();
  const outDir = join(ROOT, 'tests', 'roms');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'polycore-demo.nes');
  writeFileSync(outPath, rom);
  console.log(`Wrote ${outPath} (${rom.length} bytes, ${rom.length / 1024} KiB)`);
}
