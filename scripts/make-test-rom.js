#!/usr/bin/env node
/**
 * Builds the freely licensed PolyCore homebrew test ROMs.
 *
 * Outputs in tests/roms/:
 *   - polycore-demo.nes         mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, sprites + D-pad
 *   - polycore-mmc1-scroll.nes  mapper 1 (MMC1), 64 KiB PRG, 16 KiB CHR, scrolling,
 *                               sprites, PRG/CHR bank switching at runtime
 *   - polycore-mmc3.nes         mapper 4 (MMC3), 32 KiB PRG, 16 KiB CHR, scrolling,
 *                               sprites, CHR banking and an IRQ-driven CHR split
 *   - polycore-scroll-y.nes     mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, horizontal
 *                               mirroring, vertical scroll over the 240-line boundary
 *   - polycore-apu-timing.nes   mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, frame IRQ,
 *                               DMC sample-IRQ/loop-off sample, length/sweep setup,
 *                               pulse volume ramp and nonlinear mixer exercise
 *   - polycore-mmc5.nes         mapper 5 (MMC5), NES 2.0 submapper 1 (MMC5A), 64 KiB PRG,
 *                               16 KiB CHR, 64 KiB battery-less PRG-RAM, PRG/PRG-RAM
 *                               banking tests, multiplier, ExRAM, scanline IRQ, PCM,
 *                               extended attributes and right-side vertical split
 *   - polycore-mmc5a.nes        mapper 5 NES 2.0 submapper 1 (MMC5A), 32 KiB PRG, 8 KiB CHR,
 *                               64 KiB PRG-RAM: pulse channels, $5015 status, $5207/$5208
 *                               ports, $5800/$5BFF open bus and $5209/$520A timer IRQ
 *   - polycore-mapper6.nes      mapper 6 (MMC3 clone), 32 KiB PRG, 16 KiB CHR: PRG/CHR
 *                               banking, mirroring and A12 scanline IRQ self-tests
 *   - polycore-axrom.nes        mapper 7 (AxROM), 64 KiB PRG (2 x 32 KiB), 8 KiB CHR RAM:
 *                               32 KiB PRG banking, one-screen nametable select and CHR-RAM
 *   - polycore-mmc2.nes         mapper 9 (MMC2), 64 KiB PRG (8 x 8 KiB), 32 KiB CHR
 *                               (8 x 4 KiB): PRG switching, fixed banks, CHR latches via
 *                               $0FD8/$0FE8/$1FD8/$1FE8 PPU reads and mirroring
 *   - polycore-mmc4.nes         mapper 10 (MMC4), 64 KiB PRG, 32 KiB CHR: 16 KiB PRG
 *                               banks, PRG RAM, full-range CHR latch triggers, mirroring
 *   - polycore-colordreams.nes  mapper 11 (Color Dreams), 128 KiB PRG, 32 KiB CHR:
 *                               32 KiB PRG / 8 KiB CHR banks with AND bus conflicts
 *   - polycore-gxrom.nes        mapper 66 (GxROM), 128 KiB PRG, 32 KiB CHR: nibble
 *                               PRG/CHR latch with AND bus conflicts
 *   - polycore-camerica.nes     mapper 71 (Camerica), 128 KiB PRG, 8 KiB CHR RAM:
 *                               16 KiB PRG banking, fixed last bank, Fire Hawk mirroring
 *   - polycore-sprite0.nes      mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: sprite-0 hit
 *                               mid-frame grayscale + X-scroll split for screenshot timing
 *   - polycore-example.nes      mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: small example game
 *                               with colored background, moving sprite-0 ball and split
 *                               (runner screenshot / golden frame 12)
 *   - polycore-round11.nes      mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: OAMADDR
 *                               refresh-bug copy and 600 ms PPU open-bus decay self-test
 *   - polycore-round12.nes      mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: NTSC 2C02G
 *                               OAMADDR-write row-corruption self-test
 *   - polycore-vrc4.nes         mapper 23 (VRC2b/VRC4e/f), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, mirroring and VRC IRQ self-tests
 *   - polycore-mapper22.nes     mapper 22 (VRC2a), 256 KiB PRG, 128 KiB CHR:
 *                               shifted CHR banking, PRG/mirroring and open-bus D0 test
 *   - polycore-vrc2b.nes        mapper 23 NES 2.0 submapper 3 (VRC2b), 256 KiB PRG,
 *                               64 KiB CHR: PRG/CHR banking, mirroring and Microwire latch
 *   - polycore-vrc2c.nes        mapper 25 NES 2.0 submapper 3 (VRC2c), 256 KiB PRG,
 *                               64 KiB CHR, 8 KiB PRG-RAM: banking, mirroring and WRAM test
 *   - polycore-vrc6.nes         mapper 24 (VRC6a), 128 KiB PRG, 64 KiB CHR: PRG/CHR
 *                               banking, mirroring and VRC6 pulse/saw audio setup
 *   - polycore-namco163.nes     mapper 19 (Namco 163), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, sound RAM/wavetable and IRQ self-tests
 *   - polycore-namco163-8ch.nes mapper 19 NES 2.0 submapper 5 (Namco 163, +18 dB mix),
 *                               128 KiB PRG, 64 KiB CHR: all eight wavetable channels active
 *   - polycore-mapper18.nes     mapper 18 (Jaleco SS88006), 256 KiB PRG, 128 KiB CHR:
 *                               nibble PRG/CHR banking, WRAM protect, mirroring and 4-bit IRQ
 *   - polycore-fme7.nes         mapper 69 (Sunsoft FME-7/5B), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR/RAM banking, mirroring, 16-bit IRQ and 5B audio setup
 *   - polycore-vrc7.nes         mapper 85 (Konami VRC7), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, mirroring, VRC IRQ and 6-channel FM/patch setup
 *   - polycore-bandai-fcg.nes   mapper 16 (Bandai FCG/LZ93D50), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, mirroring and cycle IRQ self-tests
 *   - polycore-rambo1.nes       mapper 64 (Tengen RAMBO-1), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, mirroring and CPU-cycle IRQ self-test
 *   - polycore-sunsoft3.nes     mapper 67 (Sunsoft-3), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, mirroring and 16-bit cycle IRQ self-test
 *   - polycore-sunsoft4.nes     mapper 68 (Sunsoft-4), 128 KiB PRG, 256 KiB CHR:
 *                               PRG/pattern CHR banking, mirroring and CHR nametable self-test
 *   - polycore-tc0190.nes       mapper 33 (Taito TC0190), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking and mirroring self-test (no IRQ)
 *   - polycore-tc0690.nes       mapper 48 (Taito TC0690), 128 KiB PRG, 64 KiB CHR:
 *                               PRG/CHR banking, mirroring and scanline IRQ self-test
 *   - polycore-unrom512.nes     mapper 30 (UNROM 512 flash), 512 KiB PRG flash,
 *                               32 KiB CHR RAM: PRG/CHR-RAM banking, mirroring and
 *                               flash erase/program self-test
 *   - polycore-action53.nes     mapper 28 (Action 53), 128 KiB PRG, 32 KiB CHR RAM:
 *                               inner bank, CHR RAM banking and mirroring self-test
 *   - polycore-cheapocabra.nes  mapper 111 (Cheapocabra/GTROM), 128 KiB PRG,
 *                               32 KiB PPU RAM: PRG/CHR page and 4-screen nametable test
 *   - polycore-quattro.nes      mapper 232 (Codemasters Quattro), 256 KiB PRG, 8 KiB CHR RAM:
 *                               block/page banking, mirroring, CHR RAM and LICENSE block test
 *   - polycore-namco175.nes     mapper 210 NES 2.0 submapper 1 (Namco 175), 128 KiB PRG,
 *                               64 KiB CHR ROM, 8 KiB PRG RAM: CHR/PRG banking, WRAM,
 *                               mirroring and bus-conflict-safe register writes
 *   - polycore-namco340.nes     mapper 210 NES 2.0 submapper 2 (Namco 340), 128 KiB PRG,
 *                               64 KiB CHR ROM: CHR/PRG banking and $E000 mirroring test
 *   - polycore-sugar8237.nes    mapper 215 (Sugar Softec UNL-8237), 128 KiB PRG, 64 KiB CHR:
 *                               MMC3-compatible banking/mirroring/IRQ test
 *   - polycore-mmc3-4screen.nes mapper 4 NES 2.0 submapper 0, 32 KiB PRG, 16 KiB CHR:
 *                               PRG/CHR banking and $A000 bit-3 four-screen mirroring test
 *   - polycore-vrc1.nes         mapper 75 (Konami VRC1), 128 KiB PRG, 128 KiB CHR:
 *                               PRG/CHR banking (5-bit 4 KiB CHR), mirroring test
 *   - polycore-irem.nes         mapper 78 NES 2.0 submapper 3 (Irem Holy Diver), 128 KiB PRG,
 *                               128 KiB CHR: bus-conflict bank select, PRG/CHR/mirroring test
 *   - polycore-bnrom.nes        mapper 34 NES 2.0 submapper 2 (BNROM), 128 KiB PRG,
 *                               8 KiB CHR RAM: 32 KiB PRG banks and AND bus conflicts
 *   - polycore-nina03.nes       mapper 79 (AVE NINA-03/06), 64 KiB PRG, 64 KiB CHR:
 *                               $4100-$5FFF register, 32 KiB PRG / 8 KiB CHR banks and
 *                               CNROM-style $8000-$FFFF fallback with AND bus conflicts
 *   - polycore-mapper87.nes     mapper 87 (J87), 32 KiB PRG, 32 KiB CHR: fixed PRG,
 *                               swapped CHR bank bits in $6000-$7FFF, open-bus reads
 *   - polycore-mapper89.nes     mapper 89 (Sunsoft-2 on Sunsoft-3), 128 KiB PRG, 128 KiB CHR:
 *                               AND bus conflicts, PRG/CHR banks and one-screen mirroring
 *   - polycore-mapper93.nes     mapper 93 (Sunsoft-2 on Sunsoft-3R), 128 KiB PRG, 8 KiB CHR RAM:
 *                               AND bus conflicts, PRG banks and CHR-RAM enable
 *   - polycore-mapper113.nes    mapper 113 (HES NTD-8), 256 KiB PRG, 128 KiB CHR:
 *                               $4100-$5FFF register, PRG/CHR banks and mirroring, no
 *                               $8000-$FFFF latch or bus conflicts
 *   - polycore-ppuedge.nes      mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: PPU/CPU open-bus
 *                               reads, sprite-0 left-column clipping and a fixed
 *                               greyscale + red-emphasis image
 *   - polycore-frameirq.nes     mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: APU frame-counter
 *                               IRQ self-test (4-step, 5-step, $4017 inhibit, re-enable)
 *   - polycore-dmc.nes          mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: DMC direct load,
 *                               rate $F sample playback, DMC IRQ and DMC + frame IRQ overlap
 *   - polycore-apu27.nes        mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR: 4-step/5-step frame
 *                               counter, pulse length halt/restart, triangle linear control
 *   - polycore-input27.nes      mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, opaque tile 1: 24-bit
 *                               $4016/$4017 serial stream capture for Four Score and Zapper
 *
 * The ROMs are original work created for this repository (CC0-1.0 / public domain).
 * No copyrighted ROMs are used or downloaded.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble6502 } from './asm6502.js';
import {
  ROUND28_SMALL_ROMS,
  buildMapper15Rom,
  buildMapper42Rom,
  buildMapper180Rom,
  buildMapper185Rom,
  buildMapper206Rom,
} from './round28-small-roms.js';
import {
  ROUND28_MMC3_ROMS,
  buildMapper37Rom,
  buildMapper47Rom,
  buildMapper118Rom,
  buildMapper119Rom,
  buildMapper245Rom,
  buildMapper249Rom,
  buildMapper250Rom,
  buildMapper251Rom,
  buildMapper254Rom,
} from './round28-mmc3-roms.js';
import {
  ROUND28_JY_ROMS,
  buildMapper90Rom,
  buildMapper105Rom,
  buildMapper242Rom,
  buildMapper246Rom,
} from './round28-jy-roms.js';
import {
  ROUND28_MULTICART_ROMS,
  buildMapper240Rom,
  buildMapper241Rom,
  buildMapper243Rom,
  buildMapper244Rom,
  buildMapper247Rom,
  buildMapper248Rom,
  buildMapper252Rom,
  buildMapper253Rom,
  buildMapper255Rom,
} from './round28-multicart-roms.js';
import {
  ROUND29_ROMS,
  buildMapper115Rom,
  buildMapper90bRom,
  buildMapper255RamRom,
} from './round29-roms.js';
import {
  ROUND30_ROMS,
  buildMapper19AudioRom,
  buildFme7LargeRom,
  buildVrc7bRom,
  buildMmc5ScanlineRom,
} from './round30-roms.js';
import { ROUND31_ROMS } from './round31-roms.js';
import { ROUND32_ROMS } from './round32-roms.js';
import { ROUND33_ROMS } from './round33-roms.js';
import { ROUND34_ROMS } from './round34-roms.js';
import { ROUND36_ROMS } from './round36-roms.js';

export {
  ROUND28_SMALL_ROMS,
  ROUND28_MMC3_ROMS,
  ROUND28_JY_ROMS,
  ROUND28_MULTICART_ROMS,
  ROUND29_ROMS,
  buildMapper115Rom,
  buildMapper90bRom,
  buildMapper255RamRom,
  ROUND30_ROMS,
  ROUND31_ROMS,
  ROUND32_ROMS,
  ROUND33_ROMS,
  ROUND34_ROMS,
  ROUND36_ROMS,
  buildMapper19AudioRom,
  buildFme7LargeRom,
  buildVrc7bRom,
  buildMmc5ScanlineRom,
  buildMapper15Rom,
  buildMapper42Rom,
  buildMapper180Rom,
  buildMapper185Rom,
  buildMapper206Rom,
  buildMapper37Rom,
  buildMapper47Rom,
  buildMapper118Rom,
  buildMapper119Rom,
  buildMapper245Rom,
  buildMapper249Rom,
  buildMapper250Rom,
  buildMapper251Rom,
  buildMapper254Rom,
  buildMapper90Rom,
  buildMapper105Rom,
  buildMapper242Rom,
  buildMapper246Rom,
  buildMapper240Rom,
  buildMapper241Rom,
  buildMapper243Rom,
  buildMapper244Rom,
  buildMapper247Rom,
  buildMapper248Rom,
  buildMapper252Rom,
  buildMapper253Rom,
  buildMapper255Rom,
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const SCROLL_Y_SOURCE = `
; ---------------------------------------------------------------
; PolyCore vertical scroll demo ROM - original homebrew test program (CC0-1.0)
;
; - Mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, horizontal mirroring
; - NT0 ($2000): 960 tiles of tile 1 (blue), attributes $03
; - NT2 ($2800): 960 tiles of tile 2 (white), attributes $03
; - NMI writes X=0 and scroll Y (0..239) to $2005 and advances Y one pixel,
;   wrapping 239->0. Starting at Y=232 crosses the 240-line boundary after a
;   few frames; every frame with Y>0 shows the bottom of NT0 and the top of
;   NT2 row 0 through the coarse-Y wrap. Attribute byte $03 is tile 3 (red)
;   if mistakenly fetched as a tile.
; ---------------------------------------------------------------
.equ PPUCTRL   $2000
.equ PPUMASK   $2001
.equ PPUSTATUS $2002
.equ PPUSCROLL $2005
.equ PPUADDR   $2006
.equ PPUDATA   $2007

.equ scrollY   $00

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    INX
    STX PPUCTRL
    STX PPUMASK
    STX $4010

reset_vblank1:
    BIT PPUSTATUS
    BPL reset_vblank1

    ; clear 2 KiB RAM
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

    ; palette: every group maps colour 1=white, 2=red, 3=blue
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

    ; nametable 0 ($2000): 960 tiles of tile 1 (blue), attributes $03
    LDA #$20
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #$01
    JSR fillNametable
    LDA #$03
    LDX #$40
reset_attr0:
    STA PPUDATA
    DEX
    BNE reset_attr0

    ; nametable 2 ($2800, second physical bank with horizontal mirroring):
    ; 960 tiles of tile 2 (white), attributes $03
    LDA #$28
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #$02
    JSR fillNametable
    LDA #$03
    LDX #$40
reset_attr2:
    STA PPUDATA
    DEX
    BNE reset_attr2

    ; start near the bottom of NT0 (232 = row 29, line 0)
    LDA #232
    STA scrollY
    LDA #$00
    STA PPUSCROLL
    LDA #232
    STA PPUSCROLL
    LDA #$80            ; NMI on, 8x8 sprites, pattern table 0
    STA PPUCTRL
    LDA #$0A            ; background on, show left 8 pixels
    STA PPUMASK

main:
    JMP main

; A = tile id, nametable address already written to $2006
fillNametable:
    LDY #$00
    LDX #$03
fillNametable_pages:
    STA PPUDATA
    INY
    BNE fillNametable_pages
    DEX
    BNE fillNametable_pages
    LDY #$C0
fillNametable_rest:
    STA PPUDATA
    DEY
    BNE fillNametable_rest
    RTS

nmi:
    PHA
    LDA #$00
    STA PPUSCROLL
    LDA scrollY
    STA PPUSCROLL
    INC scrollY
    LDA scrollY
    CMP #240
    BCC nmi_done
    LDA #$00
    STA scrollY
nmi_done:
    PLA
    RTI

irq:
    RTI

paletteData:
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

export const APU_TIMING_SOURCE = `
; ---------------------------------------------------------------
; PolyCore APU timing test ROM - original homebrew test program (CC0-1.0)
;
; - Mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, no PPU rendering needed
; - Sets up both pulse channels (sweep add/negate), triangle, noise and DMC
; - Main loop ramps pulse 1 constant volume through 0..15 with a delay between
;   steps, wrapping and counting full ramps in RAM
; - DMC plays a 33-byte sample at $D000 (16 zero bytes then 17 $FF bytes) at
;   rate $F with IRQ enabled and looping off
; - IRQ handler reads $4015, accumulates the seen status bits, counts frame
;   and DMC IRQs, and disables DMC after its sample-end IRQ so it does not
;   restart; frame IRQ stays enabled in 4-step mode
; ---------------------------------------------------------------
.equ frameCount $00
.equ dmcCount   $01
.equ irqCount   $02
.equ lastStatus $03
.equ rampIndex  $04
.equ initDone   $05
.equ statusOr   $06
.equ rampWraps  $07

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    INX
    STX $4010           ; DMC IRQ off while initialising
    STX $4015           ; disable all APU channels
    ; clear 2 KiB RAM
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

    ; Enable the four length-counter channels before loading their lengths.
    LDA #$0f
    STA $4015

    ; Pulse 1: 50% duty, constant volume 0 (ramped in main), sweep add shift 1,
    ; period $100, length index 1 (254 half-frames)
    LDA #$90
    STA $4000
    LDA #$81
    STA $4001
    LDA #$00
    STA $4002
    LDA #$09
    STA $4003

    ; Pulse 2: 25% duty, halt, constant volume 6, sweep negate shift 2,
    ; period $180, length index 1
    LDA #$76
    STA $4004
    LDA #$8a
    STA $4005
    LDA #$80
    STA $4006
    LDA #$09
    STA $4007

    ; Triangle: halt control, linear reload 15, period $40, length index 1
    LDA #$8f
    STA $4008
    LDA #$40
    STA $400a
    LDA #$08
    STA $400b

    ; Noise: halt, constant volume 8, period index 5, length index 1
    LDA #$38
    STA $400c
    LDA #$05
    STA $400e
    LDA #$08
    STA $400f

    ; DMC: IRQ enabled, no loop, rate $F; sample $D000 ($4012 = $40), 33 bytes
    LDA #$8f
    STA $4010
    LDA #$00
    STA $4011
    LDA #$40
    STA $4012
    LDA #$02
    STA $4013

    ; Enable pulse 1/2, triangle, noise and DMC (starts the load DMA)
    LDA #$1f
    STA $4015
    LDA #$01
    STA initDone
    LDA #$00
    STA $4017           ; 4-step mode, frame IRQ enabled
    CLI

main:
    INC rampIndex
    LDA rampIndex
    AND #$0f
    STA rampIndex
    BNE main_no_wrap
    INC rampWraps
main_no_wrap:
    LDA rampIndex
    ORA #$90            ; 50% duty, constant volume, halt clear
    STA $4000
    LDY #$ff
delay:
    NOP
    DEY
    BNE delay
    JMP main

irq:
    PHA
    TXA
    PHA
    INC irqCount
    LDA $4015           ; bit 6 = frame IRQ, bit 7 = DMC IRQ; clears frame flag
    STA lastStatus
    ORA statusOr
    STA statusOr
    LDA lastStatus
    AND #$40
    BEQ irq_no_frame
    INC frameCount
irq_no_frame:
    LDA lastStatus
    AND #$80
    BEQ irq_done
    INC dmcCount
    LDA #$0f            ; DMC off: clears DMC IRQ and prevents a restart
    STA $4015
irq_done:
    PLA
    TAX
    PLA
    RTI

nmi:
    RTI

; 33-byte DMC sample: 16 silent/decrease bytes then 17 maximum-rise bytes.
.org $D000
sampleData:
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff,$ff

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

export const MMC5_SOURCE = `
; ---------------------------------------------------------------
; PolyCore MMC5 test ROM - original homebrew test program (CC0-1.0)
;
; - NES 2.0 header: mapper 5, submapper 1 (MMC5A), 64 KiB PRG, 16 KiB CHR,
;   64 KiB PRG-RAM (8 x 8 KiB banks)
; - PRG self-tests: modes 0-3 signatures, PRG-RAM banking/protect, RAM in
;   the $8000 window; results in prgFlags ($00), prgRamOk ($01),
;   prgRamWindowOk ($0A)
; - 8x8 multiplier self-test; result in mulOk ($02)
; - ExRAM CPU mode 2/3 self-test; result in exramOk ($03)
; - PCM $5010/$5011/$5015 self-tests; results in pcmTest ($07),
;   soundStatus3 ($08), soundStatus0 ($09)
; - PPU screen: CIRAM nametable (tile 1), extended attributes from ExRAM
;   (palette = row & 3, 4 KiB CHR bank = col & 3 for columns 0-15),
;   right-side vertical split from column 16 using ExRAM as tile table and
;   $5202=3 as 4 KiB CHR bank; palette 0-3 have distinct color 1 entries
; - Scanline IRQ at $5203=80; handler reads $5204 (expects $C0: pending +
;   in-frame) and $5010 (expects $01 revision bit), counts IRQs in irqCount
; ---------------------------------------------------------------
.equ PPUCTRL    $2000
.equ PPUMASK    $2001
.equ PPUSTATUS  $2002
.equ PPUADDR    $2006
.equ PPUDATA    $2007

.equ prgFlags       $00
.equ prgRamOk       $01
.equ mulOk          $02
.equ exramOk        $03
.equ irqCount       $04
.equ lastIrqStatus  $05
.equ pcmIrqRead     $06
.equ pcmTest        $07
.equ soundStatus3   $08
.equ soundStatus0   $09
.equ prgRamWindowOk $0A

.equ dstLo $10
.equ dstHi $11
.equ tmp   $12

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    INX
    STX $4010
    STX $4015
    STX PPUCTRL
    STX PPUMASK
    LDA #$40            ; inhibit APU frame IRQ
    STA $4017
    LDA #$00
    TAX
clear:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clear

    ; --- PRG mode 3: four independent 8 KiB banks ($5114-$5117) ---
    LDA #$03
    STA $5100
    LDA #$80
    STA $5114
    LDA #$82
    STA $5115
    LDA #$83
    STA $5116
    LDA #$87
    STA $5117
    LDA $8000
    CMP #$B0
    BNE prg_m3_done
    LDA $A000
    CMP #$B2
    BNE prg_m3_done
    LDA $C000
    CMP #$B3
    BNE prg_m3_done
    LDA prgFlags
    ORA #$01
    STA prgFlags
prg_m3_done:

    ; --- PRG mode 0: one 32 KiB bank from $5117 (banks 4-7) ---
    LDA #$00
    STA $5100
    LDA #$87
    STA $5117
    LDA $8000
    CMP #$B4
    BNE prg_m0_done
    LDA $A000
    CMP #$B5
    BNE prg_m0_done
    LDA $C000
    CMP #$B6
    BNE prg_m0_done
    LDA prgFlags
    ORA #$02
    STA prgFlags
prg_m0_done:

    ; --- PRG mode 1: 16 KiB $5115 at $8000, 16 KiB $5117 at $C000 ---
    LDA #$01
    STA $5100
    LDA #$84
    STA $5115
    LDA #$87
    STA $5117
    LDA $8000
    CMP #$B4
    BNE prg_m1_done
    LDA $A000
    CMP #$B5
    BNE prg_m1_done
    LDA $C000
    CMP #$B6
    BNE prg_m1_done
    LDA prgFlags
    ORA #$04
    STA prgFlags
prg_m1_done:

    ; --- PRG mode 2: 16 KiB $5115, 8 KiB $5116, 8 KiB $5117 ---
    LDA #$02
    STA $5100
    LDA #$84
    STA $5115
    LDA #$86
    STA $5116
    LDA #$87
    STA $5117
    LDA $8000
    CMP #$B4
    BNE prg_m2_done
    LDA $A000
    CMP #$B5
    BNE prg_m2_done
    LDA $C000
    CMP #$B6
    BNE prg_m2_done
    LDA prgFlags
    ORA #$08
    STA prgFlags
prg_m2_done:

    ; Restore mode 3 with bank 7 fixed at $E000.
    LDA #$03
    STA $5100
    LDA #$80
    STA $5114
    LDA #$82
    STA $5115
    LDA #$83
    STA $5116
    LDA #$87
    STA $5117

    ; --- PRG-RAM banking and write protection ($5102/$5103) ---
    LDA #$02
    STA $5102
    LDA #$01
    STA $5103
    LDA #$05
    STA $5113
    LDA #$5A
    STA $6000
    LDA #$A5
    STA $7FFF
    LDA $6000
    CMP #$5A
    BNE prgram_done
    LDA $7FFF
    CMP #$A5
    BNE prgram_done
    LDA #$06
    STA $5113
    LDA $6000
    CMP #$00
    BNE prgram_done
    LDA #$05
    STA $5113
    LDA $6000
    CMP #$5A
    BNE prgram_done
    LDA #$0D            ; bank 13 wraps to bank 5 in 64 KiB PRG-RAM
    STA $5113
    LDA $6000
    CMP #$5A
    BNE prgram_done
    LDA #$00
    STA $5103           ; write protection off
    LDA #$11
    STA $6000
    LDA $6000
    CMP #$5A
    BNE prgram_done
    LDA #$01
    STA $5103           ; write protection back on
    LDA #$01
    STA prgRamOk
prgram_done:

    ; --- PRG-RAM bank 2 mapped into $8000-$9FFF via $5114 bit 7 clear ---
    LDA #$03
    STA $5100
    LDA #$02
    STA $5114
    LDA #$69
    STA $8000
    LDA #$02
    STA $5113
    LDA $6000
    CMP #$69
    BNE ramwin_done
    LDA #$01
    STA prgRamWindowOk
ramwin_done:
    LDA #$00
    STA $5113
    LDA #$80
    STA $5114

    ; --- Multiplier: 173 * 211 = $8E97 ---
    LDA #173
    STA $5205
    LDA #211
    STA $5206
    LDA $5205
    CMP #$97
    BNE mul_done
    LDA $5206
    CMP #$8E
    BNE mul_done
    LDA #$01
    STA mulOk
mul_done:

    ; --- ExRAM CPU access modes 2 (R/W) and 3 (read-only) ---
    LDA #$02
    STA $5104
    LDA #$5A
    STA $5C00
    LDA #$A5
    STA $5C01
    LDA $5C00
    CMP #$5A
    BNE exram_done
    LDA $5C01
    CMP #$A5
    BNE exram_done
    LDA #$03
    STA $5104
    LDA #$00
    STA $5C00
    LDA $5C00
    CMP #$5A
    BNE exram_done
    LDA #$01
    STA exramOk
exram_done:

    ; --- MMC5 audio: $5015 status and PCM $5010/$5011 IRQ/readback ---
    LDA #$03
    STA $5015
    LDA #$08            ; load pulse lengths ($5003/$5007 length index 1)
    STA $5003
    LDA #$08
    STA $5007
    LDA $5015
    STA soundStatus3
    LDA #$00
    STA $5015
    LDA $5015
    STA soundStatus0
    LDA #$80            ; PCM IRQ enable, write mode
    STA $5010
    LDA #$80
    STA $5011           ; DAC level $80
    LDA #$00
    STA $5011           ; zero write trips PCM IRQ, DAC unchanged
    LDA $5010           ; bit 7 IRQ + bit 0 MMC5A revision = $81
    STA pcmTest
    LDA #$00
    STA $5010           ; disable PCM IRQ
    LDA #$80
    STA $5011           ; final DAC level $80

    ; --- PPU setup: palette and CIRAM nametable (all pages read CIRAM 0) ---
    LDA #$00
    STA $5105
    LDA #$3F
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDX #$00
pal_loop:
    LDA mmc5Palette,X
    STA PPUDATA
    INX
    CPX #$20
    BNE pal_loop

    LDA #$20
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #$01
    LDY #$03
    LDX #$00
nt_pages:
    STA PPUDATA
    INX
    BNE nt_pages
    DEY
    BNE nt_pages
    LDX #192
nt_tail:
    STA PPUDATA
    DEX
    BNE nt_tail
    LDA #$00
    LDX #64
nt_attr:
    STA PPUDATA
    DEX
    BNE nt_attr

    ; --- Fill ExRAM: extended attribute bytes for cols 0-15, tile 1 for
    ;     the split region cols 16-31 ---
    LDA #$02
    STA $5104           ; CPU access mode for filling
    LDA #$00
    STA dstLo
    LDA #$5C
    STA dstHi
    LDX #$00            ; row 0..29
row_loop:
    LDY #$00            ; column 0..31
col_loop:
    CPY #16
    BCS ex_split_tile
    TYA
    AND #$03
    STA tmp
    TXA
    AND #$03
    ASL A
    ASL A
    ASL A
    ASL A
    ASL A
    ASL A
    ORA tmp
    JMP ex_store
ex_split_tile:
    LDA #$01            ; split nametable tile 1
ex_store:
    STA (dstLo),Y
    INY
    CPY #32
    BNE col_loop
    LDA dstLo
    CLC
    ADC #32
    STA dstLo
    LDA dstHi
    ADC #0
    STA dstHi
    INX
    CPX #30
    BNE row_loop

    ; Zero split attribute table bytes ($5FC0-$5FFF = ExRAM $3C0-$3FF).
    LDA #$00
    LDX #$00
split_attr_zero:
    STA $5FC0,X
    INX
    CPX #64
    BNE split_attr_zero

    ; --- Enable extended attributes, right split at tile 16, scanline IRQ ---
    LDA #$00
    STA $5130
    LDA #$01
    STA $5104           ; extended attribute mode
    LDA #$D0            ; split enable + right side + threshold 16
    STA $5200
    LDA #$00
    STA $5201
    LDA #$03
    STA $5202           ; split 4 KiB CHR bank 3
    LDA #80
    STA $5203
    LDA #$80
    STA $5204

wait_vblank:
    BIT PPUSTATUS
    BPL wait_vblank
    LDA #$00
    STA PPUCTRL
    LDA #$0A            ; background on, show left 8 pixels
    STA PPUMASK
    CLI

main:
    JMP main

irq:
    PHA
    TXA
    PHA
    INC irqCount
    LDA $5204
    STA lastIrqStatus
    LDA $5010
    STA pcmIrqRead
    PLA
    TAX
    PLA
    RTI

nmi:
    RTI

mmc5Palette:
    .byte $0F,$30,$16,$12
    .byte $0F,$2A,$30,$16
    .byte $0F,$21,$2A,$30
    .byte $0F,$16,$12,$2A
    .byte $0F,$30,$16,$12
    .byte $0F,$2A,$30,$16
    .byte $0F,$21,$2A,$30
    .byte $0F,$16,$12,$2A

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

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

export const MMC1_DEMO_SOURCE = `
; ---------------------------------------------------------------
; PolyCore MMC1 demo ROM - original homebrew test program (CC0-1.0)
;
; - Mapper 1 (MMC1): 64 KiB PRG (4 x 16 KiB), 16 KiB CHR (2 x 8 KiB)
; - Control register $0E: vertical mirroring, PRG mode 3 (last 16 KiB
;   bank fixed at $C000), 8 KiB CHR mode
; - NMI increments horizontal scroll, writes $2005 and runs OAM DMA
; - Sprite 0 is static, sprite 1 moves with the frame counter
; - Frame 30: PRG bank register = 1, reads the bank 1 signature at $8000
; - Frame 60: CHR bank register = 2 (second 8 KiB CHR bank)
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

.equ scrollX    $00
.equ frame      $01
.equ nmiFlag    $02
.equ prgMarker0 $03
.equ prgMarker1 $04
.equ ptrLo      $06
.equ ptrHi      $07
.equ mmcTemp    $08

.org $C000
; A = 5-bit value, X = register page ($80/$A0/$C0/$E0)
mmc1Write:
    STA mmcTemp
    STX ptrHi
    LDA #$00
    STA ptrLo
    LDX #$05
mmc1WriteLoop:
    LDA mmcTemp
    AND #$01
    LDY #$00
    STA (ptrLo),Y
    LDA mmcTemp
    LSR A
    STA mmcTemp
    DEX
    BNE mmc1WriteLoop
    RTS

reset:
    SEI
    CLD
    LDX #$FF
    TXS
    INX
    STX PPUCTRL
    STX PPUMASK
    STX $4010
    STX JOY1
    LDA #$40
    STA JOY2            ; inhibit APU frame IRQ

    ; MMC1 control: vertical mirroring, PRG mode 3, 8 KiB CHR mode
    LDA #$0E
    LDX #$80
    JSR mmc1Write

reset_vblank1:
    BIT PPUSTATUS
    BPL reset_vblank1

    ; clear 2 KiB RAM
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

    ; bank 0 signature at $8000 (switchable 16 KiB window)
    LDA $8000
    STA prgMarker0

reset_vblank2:
    BIT PPUSTATUS
    BPL reset_vblank2

    ; palette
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

    ; nametable 0 ($2000): 960 tiles of tile 1, 64 zero attribute bytes
    LDA #$20
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #$01
    JSR fillNametable
    LDA #$00
    LDX #$40
reset_attr0:
    STA PPUDATA
    DEX
    BNE reset_attr0

    ; nametable 1 ($2400): 960 tiles of tile 2, 64 zero attribute bytes
    LDA #$24
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #$02
    JSR fillNametable
    LDA #$00
    LDX #$40
reset_attr1:
    STA PPUDATA
    DEX
    BNE reset_attr1

    ; OAM shadow at $0200
    LDX #$00
    LDA #$F0
reset_clearoam:
    STA $0200,X
    INX
    BNE reset_clearoam
    LDA #79             ; sprite 0: top line 80
    STA $0200
    LDA #$03
    STA $0201
    LDA #$00
    STA $0202
    LDA #100
    STA $0203
    LDA #119            ; sprite 1: top line 120
    STA $0204
    LDA #$03
    STA $0205
    LDA #$01
    STA $0206
    LDA #40
    STA $0207

    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$80            ; NMI on, 8x8 sprites, pattern table 0
    STA PPUCTRL
    LDA #$1E
    STA PPUMASK

main:
    LDA nmiFlag
    BEQ main
    LDA #$00
    STA nmiFlag
    JMP main

; A = tile id, nametable address already written to $2006
fillNametable:
    LDY #$00
    LDX #$03
fillNametable_pages:
    STA PPUDATA
    INY
    BNE fillNametable_pages
    DEX
    BNE fillNametable_pages
    LDY #$C0
fillNametable_rest:
    STA PPUDATA
    DEY
    BNE fillNametable_rest
    RTS

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA

    INC frame
    LDA frame
    ASL A
    STA $0207           ; sprite 1 X = frame * 2
    LDA #$00
    STA OAMADDR
    LDA #$02
    STA OAMDMA          ; copy the updated shadow (incl. sprite 1)

    ; scroll: horizontal scroll advances one pixel per frame
    LDA scrollX
    STA PPUSCROLL
    LDA #$00
    STA PPUSCROLL
    INC scrollX

    ; frame 30: switch 16 KiB PRG bank at $8000 to bank 1
    LDA frame
    CMP #30
    BNE nmi_no_prg
    LDA #$01
    LDX #$E0
    JSR mmc1Write
    LDA $8000
    STA prgMarker1
nmi_no_prg:
    ; frame 60: switch 8 KiB CHR bank to bank 1 (register value 2)
    LDA frame
    CMP #60
    BNE nmi_no_chr
    LDA #$02
    LDX #$A0
    JSR mmc1Write
nmi_no_chr:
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
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $16, $28, $30
    .byte $0F, $2A, $30, $12
    .byte $0F, $24, $22, $30
    .byte $0F, $30, $16, $2A

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

export const MMC3_DEMO_SOURCE = `
; ---------------------------------------------------------------
; PolyCore MMC3 demo ROM - original homebrew test program (CC0-1.0)
;
; - Mapper 4 (MMC3): 32 KiB PRG (4 x 8 KiB), 16 KiB CHR (16 x 1 KiB)
; - $E000 fixed to the last 8 KiB PRG bank (code + vectors)
; - CHR registers: R0=4/R1=6 for sprites at $0000 (2 KiB banks),
;   R2=0/R3=1 for background at $1000 (1 KiB banks)
; - NMI: OAM DMA, horizontal scroll, sprite 1 movement, R2 reset to 0,
;   PRG bank R6=1 at frame 30, IRQ latch=20/reload/enable
; - MMC3 IRQ (one per frame, mid-screen): switches R2 to CHR bank 2
;   (alternate background tiles) and increments a RAM counter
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

.equ scrollX    $00
.equ frame      $01
.equ irqCount   $02
.equ prgMarker0 $03
.equ prgMarker1 $04
.equ nmiFlag    $05
.equ rowLeft    $0A
.equ rowParity  $0B

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    INX
    STX PPUCTRL
    STX PPUMASK
    STX $4010
    STX JOY1
    LDA #$40
    STA JOY2            ; inhibit APU frame IRQ so only MMC3 drives IRQ

    ; mirroring: vertical
    LDA #$00
    STA $A000

    ; CHR bank registers
    LDA #$00
    STA $8000
    LDA #$04
    STA $8001           ; R0 = 4 (sprites $0000-$07FF = banks 4,5)
    LDA #$01
    STA $8000
    LDA #$06
    STA $8001           ; R1 = 6 (sprites $0800-$0FFF = banks 6,7)
    LDA #$02
    STA $8000
    LDA #$00
    STA $8001           ; R2 = 0 (background $1000-$13FF = bank 0)
    LDA #$03
    STA $8000
    LDA #$01
    STA $8001           ; R3 = 1 (background $1400-$17FF = bank 1)
    LDA #$04
    STA $8000
    LDA #$02
    STA $8001           ; R4 = 2 (bank 2)
    LDA #$05
    STA $8000
    LDA #$03
    STA $8001           ; R5 = 3 (bank 3)

reset_vblank1:
    BIT PPUSTATUS
    BPL reset_vblank1

    ; clear 2 KiB RAM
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

    ; initial PRG bank R6=0 signature at $8000
    LDA $8000
    STA prgMarker0

reset_vblank2:
    BIT PPUSTATUS
    BPL reset_vblank2

    ; palette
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

    ; nametables 0 and 1: tile checkerboard, zero attributes
    LDA #$20
    JSR fillNametable
    LDA #$24
    JSR fillNametable

    ; OAM shadow at $0200
    LDX #$00
    LDA #$F0
reset_clearoam:
    STA $0200,X
    INX
    BNE reset_clearoam
    LDA #79             ; sprite 0: top line 80
    STA $0200
    LDA #$01            ; sprite tile 1 (ball)
    STA $0201
    LDA #$00
    STA $0202
    LDA #100
    STA $0203
    LDA #119            ; sprite 1: top line 120
    STA $0204
    LDA #$01
    STA $0205
    LDA #$01
    STA $0206
    LDA #40
    STA $0207

    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$90            ; NMI on, sprites $0000, background $1000
    STA PPUCTRL
    LDA #$1E
    STA PPUMASK
    CLI

main:
    LDA nmiFlag
    BEQ main
    LDA #$00
    STA nmiFlag
    JMP main

; A = high byte of nametable address ($20/$24)
fillNametable:
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDA #30
    STA rowLeft
    LDA #$00
    STA rowParity
fill_row:
    LDA rowParity
    BEQ fill_row_even
fill_row_odd:
    LDX #16
fill_row_odd_loop:
    LDA #$02
    STA PPUDATA
    LDA #$01
    STA PPUDATA
    DEX
    BNE fill_row_odd_loop
    JMP fill_row_done
fill_row_even:
    LDX #16
fill_row_even_loop:
    LDA #$01
    STA PPUDATA
    LDA #$02
    STA PPUDATA
    DEX
    BNE fill_row_even_loop
fill_row_done:
    LDA rowParity
    EOR #$01
    STA rowParity
    DEC rowLeft
    BNE fill_row
    LDA #$00
    LDX #$40
fill_attr:
    STA PPUDATA
    DEX
    BNE fill_attr
    RTS

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA

    INC frame
    LDA frame
    ASL A
    STA $0207           ; sprite 1 X = frame * 2
    LDA #$00
    STA OAMADDR
    LDA #$02
    STA OAMDMA          ; copy the updated shadow (incl. sprite 1)

    ; horizontal scroll advances one pixel per frame
    LDA scrollX
    STA PPUSCROLL
    LDA #$00
    STA PPUSCROLL
    INC scrollX

    ; upper part of the screen always uses CHR bank 0 for background
    LDA #$02
    STA $8000
    LDA #$00
    STA $8001

    ; frame 30: switch 8 KiB PRG bank R6 at $8000 to bank 1
    LDA frame
    CMP #30
    BNE nmi_no_prg
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    STA prgMarker1
nmi_no_prg:
    ; MMC3 scanline IRQ: latch 20, reload, enable
    LDA #20
    STA $C000
    STA $C001
    LDA #$01
    STA $E001

    LDA #$01
    STA nmiFlag
    PLA
    TAY
    PLA
    TAX
    PLA
    RTI

irq:
    PHA
    TXA
    PHA
    ; lower part of the screen uses alternate background CHR bank 2
    LDA #$02
    STA $8000
    LDA #$02
    STA $8001
    INC irqCount
    LDA #$00
    STA $E000           ; acknowledge and disable until the next NMI
    PLA
    TAX
    PLA
    RTI

paletteData:
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $30, $16, $12
    .byte $0F, $16, $28, $30
    .byte $0F, $2A, $30, $12
    .byte $0F, $24, $22, $30
    .byte $0F, $30, $16, $2A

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

const BALL_LOW = [0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18];
const BALL_HIGH = [0x00, 0x18, 0x3c, 0x7e, 0x7e, 0x3c, 0x18, 0x00];

function writeTileAt(chr, byteOffset, lowRows, highRows) {
  for (let row = 0; row < 8; row++) {
    chr[byteOffset + row] = lowRows[row] ?? 0;
    chr[byteOffset + 8 + row] = highRows[row] ?? 0;
  }
}

function solidTile(colour) {
  const low = new Array(8).fill(colour & 1 ? 0xff : 0x00);
  const high = new Array(8).fill(colour & 2 ? 0xff : 0x00);
  return [low, high];
}

/** Two 8 KiB CHR banks for the MMC1 demo (bank 0 normal, bank 1 alternate colours). */
export function buildMmc1ChrRom() {
  const chr = new Uint8Array(16384);
  const tile = (bank, index, low, high) => writeTileAt(chr, bank * 8192 + index * 16, low, high);
  for (const bank of [0, 1]) {
    tile(bank, 0, ...solidTile(0));
    tile(bank, 3, BALL_LOW, BALL_HIGH);
  }
  tile(0, 1, ...solidTile(3)); // blue
  tile(0, 2, ...solidTile(1)); // white
  tile(1, 1, ...solidTile(2)); // red
  tile(1, 2, ...solidTile(3)); // blue
  return chr;
}

function buildInesRom(prg, chr, mapper, mirroringVertical) {
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0); // "NES\x1A"
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] = (mirroringVertical ? 0x01 : 0) | ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | 0x00; // iNES 1.0
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rimSet(rom, prg, chr);
  return rom;
}

function rimSet(rom, prg, chr) {
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
}

/** 8 KiB CHR for the vertical scroll ROM: tile 1 blue, tile 2 white, tile 3 red. */
export function buildScrollYChrRom() {
  const chr = new Uint8Array(8192);
  writeTileAt(chr, 1 * 16, ...solidTile(3));
  writeTileAt(chr, 2 * 16, ...solidTile(1));
  writeTileAt(chr, 3 * 16, ...solidTile(2));
  return chr;
}

/** Build the vertical scroll test ROM (mapper 0, 16 KiB PRG, 8 KiB CHR, horizontal mirroring). */
export function buildScrollYRom() {
  const { image } = assemble6502(SCROLL_Y_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Scroll-Y PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, buildScrollYChrRom(), 0, false);
}

/** Build the APU timing test ROM (mapper 0, 16 KiB PRG, 8 KiB blank CHR). */
export function buildApuTimingRom() {
  const { image } = assemble6502(APU_TIMING_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`APU timing PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, new Uint8Array(8192), 0, false);
}

function buildNes2Mmc5Rom(prg, chr, submapper = 1, prgRamSize = 0x10000) {
  if (prg.length % 16384 !== 0) throw new Error('MMC5 PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('MMC5 CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0); // "NES\x1A"
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] = ((5 & 0x0f) << 4) | 0x00; // mapper low nibble, horizontal
  header[7] = 0x08; // NES 2.0 identifier, mapper high nibble 0
  header[8] = (submapper & 0x0f) << 4; // mapper bits 8-11 = 0, submapper
  header[9] = 0;
  let shift = 0;
  while ((64 << shift) < prgRamSize && shift < 15) shift++;
  if ((64 << shift) !== prgRamSize) throw new Error(`Unsupported MMC5 PRG-RAM size ${prgRamSize}`);
  header[10] = shift & 0x0f; // volatile PRG-RAM size
  header[11] = 0;
  header[12] = 0; // NTSC
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rimSet(rom, prg, chr);
  return rom;
}

/** 16 KiB CHR-ROM for the MMC5 ROM: four 4 KiB banks with solid tiles 1-3. */
export function buildMmc5ChrRom() {
  const chr = new Uint8Array(16384);
  const levels = [
    [1, 2, 3],
    [2, 3, 1],
    [3, 1, 2],
    [3, 2, 1],
  ];
  for (let bank = 0; bank < 4; bank++) {
    for (let tile = 1; tile <= 3; tile++) {
      writeTileAt(chr, bank * 0x1000 + tile * 16, ...solidTile(levels[bank][tile - 1]));
    }
  }
  return chr;
}

/** Build the MMC5 test ROM (NES 2.0 mapper 5 submapper 1, 64 KiB PRG, 16 KiB CHR, 64 KiB PRG-RAM). */
export function buildMmc5Rom() {
  const { image } = assemble6502(MMC5_SOURCE, { origin: 0xe000, fill: 0xff });
  if (image.length !== 0x2000) throw new Error(`MMC5 PRG image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(0x10000);
  prg.fill(0xff);
  for (let bank = 0; bank <= 6; bank++) prg[bank * 0x2000] = 0xb0 + bank;
  prg.set(image, 0xe000); // fixed last 8 KiB bank 7
  return buildNes2Mmc5Rom(prg, buildMmc5ChrRom(), 1, 0x10000);
}

/** Build the classic NROM demo ROM (mapper 0, 16 KiB PRG, 8 KiB CHR). */
export function buildDemoRom() {
  const { image } = assemble6502(DEMO_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Demo PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, buildDemoChrRom(), 0, true);
}

/** Build the MMC1 demo ROM (mapper 1, 64 KiB PRG, 16 KiB CHR). */
export function buildMmc1Rom() {
  const { image } = assemble6502(MMC1_DEMO_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`MMC1 PRG image is ${image.length} bytes, expected 16384`);
  const prg = new Uint8Array(0x10000);
  prg.fill(0xff);
  prg.set(image, 0xc000); // bank 3 (fixed at $C000)
  prg[0x0000] = 0xa0; // bank 0 data signature at $8000
  prg[0x4000] = 0xa1; // bank 1 data signature at $8000
  prg[0x8000] = 0xa2; // bank 2 data signature at $8000
  return buildInesRom(prg, buildMmc1ChrRom(), 1, true);
}

/**
 * 16 KiB CHR-ROM as 16 x 1 KiB banks for the MMC3 demo:
 *   bank 0: BG tiles at $1000 table (tile 1 = blue, tile 2 = white)
 *   bank 1: unused BG $1400 set (blank)
 *   bank 2: alternate BG tiles (tile 1 = red, tile 2 = blue)
 *   bank 3: unused
 *   bank 4: sprite tiles at $0000 table (tile 1 = ball)
 *   banks 5-7: remaining sprite patterns (blank)
 */
export function buildMmc3ChrRom() {
  const chr = new Uint8Array(16384);
  const bankTile = (bank, index, low, high) => writeTileAt(chr, bank * 1024 + index * 16, low, high);
  // bank 0: background, upper screen
  bankTile(0, 0, ...solidTile(0));
  bankTile(0, 1, ...solidTile(3));
  bankTile(0, 2, ...solidTile(1));
  // bank 2: alternate background, lower screen
  bankTile(2, 0, ...solidTile(0));
  bankTile(2, 1, ...solidTile(2));
  bankTile(2, 2, ...solidTile(3));
  // bank 4: sprites at $0000-$03FF
  bankTile(4, 0, ...solidTile(0));
  bankTile(4, 1, BALL_LOW, BALL_HIGH);
  return chr;
}

/** Build the MMC3 demo ROM (mapper 4, 32 KiB PRG, 16 KiB CHR). */
export function buildMmc3Rom() {
  const { image } = assemble6502(MMC3_DEMO_SOURCE, { origin: 0xe000, fill: 0xff });
  if (image.length !== 0x2000) throw new Error(`MMC3 PRG image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(0x8000);
  prg.fill(0xff);
  prg.set(image, 0x6000); // bank 3 (fixed at $E000)
  prg[0x0000] = 0xa0; // bank 0 signature at $8000
  prg[0x2000] = 0xb1; // bank 1 signature at $8000
  prg[0x4000] = 0xa2; // bank 2 signature
  return buildInesRom(prg, buildMmc3ChrRom(), 4, true);
}

const MMC5A_SOURCE = `
; ---------------------------------------------------------------
; PolyCore MMC5A test ROM - original homebrew test program (CC0-1.0)
;
; - NES 2.0 mapper 5 submapper 1 (MMC5A), 32 KiB PRG, 8 KiB blank CHR,
;   64 KiB PRG-RAM; code fixed in the last 8 KiB PRG bank at $E000
; - MMC5 pulses: enable both ($5015=3), write length $08 to $5003/$5007,
;   read status 3, disable and read 0; reload pulses for the frame and
;   leave them running (halt set) so the JS test can inspect audioMix
; - MMC5A $5207/$5208: both outputs high, CL3-only high, function mode
; - MMC5A $5800/$5BFF: reads return open bus (no built-in memory)
; - MMC5A $5209/$520A: 16-bit timer IRQ ($0040 CPU cycles), separate from
;   $5204; handler acknowledges via $5209 and checks $5204 bit 7 stays 0
; ---------------------------------------------------------------
.equ pulseStatus3     $00
.equ pulseStatus0     $01
.equ portOutOk        $02
.equ portBitOk        $03
.equ portFnOk         $04
.equ openBus5800      $05
.equ openBus5bff      $06
.equ timerIrqCount    $07
.equ timerAck         $08
.equ timerNoScanIrq   $09

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS

    ; --- MMC5 pulse status and length counters ---
    LDA #$03
    STA $5015
    LDA #$3f            ; duty 0, halt, constant volume 15
    STA $5000
    LDA #$00
    STA $5002
    LDA #$08            ; length index 1 -> 254
    STA $5003
    LDA #$bf            ; duty 2, halt, constant volume 15
    STA $5004
    LDA #$00
    STA $5006
    LDA #$08
    STA $5007
    LDA $5015
    AND #$03
    STA pulseStatus3
    LDA #$00
    STA $5015
    LDA $5015
    AND #$03
    STA pulseStatus0

    ; Re-enable and reload both pulses for ongoing mixer inspection.
    LDA #$03
    STA $5015
    LDA #$3f
    STA $5000
    LDA #$08
    STA $5003
    LDA #$bf
    STA $5004
    LDA #$08
    STA $5007

    ; --- MMC5A $5207/$5208 CL3/SL3 ports ---
    LDA #$00            ; both pins outputs
    STA $5207
    LDA #$c0            ; both outputs high
    STA $5208
    LDA $5208
    AND #$c0
    CMP #$c0
    BNE port_out_done
    LDA #$01
    STA portOutOk
port_out_done:
    LDA #$00            ; CL3 output high, SL3 output low
    STA $5207
    LDA #$40
    STA $5208
    LDA $5208
    AND #$c0
    CMP #$40
    BNE port_bit_done
    LDA #$01
    STA portBitOk
port_bit_done:
    LDA #$c3            ; both pins in $5800 read/write control function
    STA $5207
    LDA $5208
    AND #$c0
    CMP #$c0
    BNE port_fn_done
    LDA #$01
    STA portFnOk
port_fn_done:

    ; --- MMC5A $5800/$5BFF read open bus ---
    LDA $5800
    STA openBus5800
    LDA $5BFF
    STA openBus5bff

    ; --- MMC5A 16-bit timer IRQ, independent from $5204 ---
    LDA #$00
    STA timerIrqCount
    STA timerAck
    STA timerNoScanIrq
    STA $5204           ; scanline IRQ disabled
    LDA #$00
    STA $520a           ; timer high byte 0
    CLI
    LDA #$40
    STA $5209           ; low byte -> starts 0x0040 cycle countdown
wait_timer:
    LDA timerIrqCount
    BEQ wait_timer
    SEI
    JMP done

irq:
    PHA
    INC timerIrqCount
    LDA $5209           ; acknowledge timer IRQ and read flag
    AND #$80
    STA timerAck
    LDA $5204           ; scanline status must not report the timer IRQ
    AND #$80
    STA timerNoScanIrq
    PLA
    RTI

done:
    JMP done

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

const MAPPER6_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Mapper 6 (MMC3 clone) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 6, 32 KiB PRG (4 x 8 KiB), 16 KiB CHR (16 x 1 KiB)
; - $E000 fixed to bank 3 (code + vectors); bank 2 has signature $A2 at $C000
; - PRG R6=1 ($8000 signature $A1) and R7=2 ($A000 signature $A2) tests
; - CHR R2=3 read through PPU $2007 at $1000 expects bank 3 marker $43
; - $A000=1 selects horizontal mirroring
; - A12 scanline IRQ: latch 2, reload, enable; handler counts the IRQ,
;   disables/acknowledges with $E000 and sets irqFired
; ---------------------------------------------------------------
.equ prgOk      $00
.equ chrOk      $01
.equ irqCount   $02
.equ irqFired   $03
.equ lastChr    $04

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    ; --- PRG banking: R6=1 at $8000, R7=2 at $A000 ---
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$a1
    BNE prg_done
    LDA #$07
    STA $8000
    LDA #$02
    STA $8001
    LDA $A000
    CMP #$a2
    BNE prg_done
    LDA #$01
    STA prgOk
prg_done:

    ; --- CHR banking: R2=3 appears at PPU $1000 ---
    LDA #$02
    STA $8000
    LDA #$03
    STA $8001
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007           ; dummy read fills the PPU buffer
    LDA $2007
    STA lastChr
    CMP #$43
    BNE chr_done
    LDA #$01
    STA chrOk
chr_done:

    ; --- mirroring: $A000 bit 0 = 1 -> horizontal ---
    LDA #$01
    STA $A000

    ; --- scanline IRQ: latch 2, reload, enable ---
    LDA #$00
    STA irqFired
    STA irqCount
    LDA #$10            ; background $1000, sprites $0000, NMI off
    STA $2000
    LDA #$00
    STA $2005
    STA $2005
    LDA #$02
    STA $C000
    LDA #$00
    STA $C001
    LDA #$01
    STA $E001
    LDA #$1e            ; show background + sprites so A12 toggles
    STA $2001
    CLI
wait_irq:
    LDA irqFired
    BEQ wait_irq
    SEI
    LDA #$00
    STA $2001
    STA $2000
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $E000           ; disable and acknowledge scanline IRQ
    LDA #$01
    STA irqFired
    PLA
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

const AXROM_SOURCE = `
; ---------------------------------------------------------------
; PolyCore AxROM (mapper 7) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 7, 64 KiB PRG (2 x 32 KiB banks), 8 KiB CHR RAM
; - Both 32 KiB banks contain this same code at $8100; byte $8000 is the
;   bank signature ($A0 in bank 0, $A1 in bank 1)
; - Bank-select table writes avoid bus conflicts: the value written equals
;   the byte at the ROM address used
; - Tests: bank 0 signature, switch to bank 1 (0x01) signature, switch to
;   bank 1 with upper nametable page (0x11), CHR-RAM write/read at $0000
; ---------------------------------------------------------------
.equ prgOk      $00
.equ chrRamOk   $01
.equ finalSel   $02
.equ sign0      $03
.equ sign1      $04
.equ chrValue   $05

.org $8000
    .byte $00           ; patched to $A0 (bank 0) / $A1 (bank 1)
.org $8100
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    LDA $8000
    STA sign0
    CMP #$a0
    BNE prg_done

    ; Switch to 32 KiB bank 1 via a bus-conflict-safe table write.
    LDX #$01
    LDA bankSelectTable,X
    STA bankSelectTable,X
    LDA $8000
    STA sign1
    CMP #$a1
    BNE prg_done

    ; Bank 1 + upper single-screen nametable page (bit 4).
    LDX #$02
    LDA bankSelectTable,X
    STA bankSelectTable,X
    LDA #$01
    STA finalSel
    LDA #$01
    STA prgOk
prg_done:

    ; --- CHR-RAM write/read through PPU $2007 ---
    LDA #$00
    STA $2006
    STA $2006
    LDA #$5a
    STA $2007
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007           ; dummy read fills the buffer
    LDA $2007
    STA chrValue
    CMP #$5a
    BNE chr_done
    LDA #$01
    STA chrRamOk
chr_done:
    JMP done

bankSelectTable:
    .byte $00, $01, $11

done:
    JMP done

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

const MMC2_SOURCE = `
; ---------------------------------------------------------------
; PolyCore MMC2 (mapper 9) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 9, 64 KiB PRG (8 x 8 KiB), 32 KiB CHR (8 x 4 KiB)
; - Fixed PRG: bank 5 at $A000 signature $A5, bank 6 at $C000 signature
;   $A6, bank 7 (code + vectors) at $E000
; - $A000 selects PRG bank 0-2 at $8000 (signatures $A0/$A1/$A2)
; - CHR registers: $B000=4, $C000=5 (left), $D000=6, $E000=7 (right)
; - PPU $2007 reads of $0FD8/$0FE8 switch the left latch to bank 4/5;
;   reads of $1FD8/$1FE8 switch the right latch to bank 6/7
; - Results $00-$0A are checked by the JS test against the bank markers
;   ($44-$47); $F000=1 sets horizontal mirroring
; ---------------------------------------------------------------
.equ fixedA000  $00
.equ fixedC000  $01
.equ prgBank1   $02
.equ prgBank2   $03
.equ prgBank0   $04
.equ chrFdLeft  $05
.equ chrFeLeft  $06
.equ chrFdRight $07
.equ chrFeRight $08

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    ; --- fixed PRG banks ---
    LDA $A000
    STA fixedA000
    LDA $C000
    STA fixedC000

    ; --- switchable $8000 bank via $A000 ---
    LDA #$01
    STA $A000
    LDA $8000
    STA prgBank1
    LDA #$02
    STA $A000
    LDA $8000
    STA prgBank2
    LDA #$00
    STA $A000
    LDA $8000
    STA prgBank0

    ; --- CHR bank registers ---
    LDA #$04
    STA $B000
    LDA #$05
    STA $C000
    LDA #$06
    STA $D000
    LDA #$07
    STA $E000

    ; --- left latch $0FD8 -> $FD bank 4, read PPU $0000 -> $44 ---
    LDA #$0f
    STA $2006
    LDA #$d8
    STA $2006
    LDA $2007           ; trigger $0FD8
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007           ; dummy buffer read
    LDA $2007
    STA chrFdLeft

    ; --- left latch $0FE8 -> $FE bank 5, read PPU $0000 -> $45 ---
    LDA #$0f
    STA $2006
    LDA #$e8
    STA $2006
    LDA $2007           ; trigger $0FE8
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFeLeft

    ; --- right latch $1FD8 -> $FD bank 6, read PPU $1000 -> $46 ---
    LDA #$1f
    STA $2006
    LDA #$d8
    STA $2006
    LDA $2007           ; trigger $1FD8
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFdRight

    ; --- right latch $1FE8 -> $FE bank 7, read PPU $1000 -> $47 ---
    LDA #$1f
    STA $2006
    LDA #$e8
    STA $2006
    LDA $2007           ; trigger $1FE8
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFeRight

    ; --- mirroring: $F000 bit 0 = 1 -> horizontal ---
    LDA #$01
    STA $F000
done:
    JMP done

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

const MMC4_SOURCE = `
; ---------------------------------------------------------------
; PolyCore MMC4 (mapper 10) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 10, 64 KiB PRG (4 x 16 KiB), 32 KiB CHR (8 x 4 KiB)
; - $8000-$BFFF: 16 KiB switchable PRG bank selected by $A000 bits 0-3;
;   bank 3 (code + vectors) is fixed to the last 16 KiB at $8000-$FFFF
; - $6000-$7FFF: 8 KiB PRG RAM
; - CHR registers: $B000=4, $C000=5 (left), $D000=6, $E000=7 (right)
; - Full-range MMC4 latches: $0FD8-$0FDF / $0FE8-$0FEF switch the left
;   latch to $FD/$FE; $1FD8-$1FDF / $1FE8-$1FEF switch the right latch
; - $F000=1 sets horizontal mirroring
; ---------------------------------------------------------------
.equ fixedC000  $00
.equ prgBank1   $01
.equ prgBank2   $02
.equ prgBank0   $03
.equ prgRamOk   $04
.equ chrFdLeft  $05
.equ chrFeLeft  $06
.equ chrFdRight $07
.equ chrFeRight $08

.org $C000
    .byte $a3           ; fixed-bank signature at $C000
.org $C010
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    ; --- fixed last 16 KiB bank at $C000 ---
    LDA $C000
    STA fixedC000

    ; --- switchable 16 KiB PRG bank at $8000 via $A000 ---
    LDA #$01
    STA $A000
    LDA $8000
    STA prgBank1
    LDA #$02
    STA $A000
    LDA $8000
    STA prgBank2
    LDA #$00
    STA $A000
    LDA $8000
    STA prgBank0

    ; --- 8 KiB PRG RAM at $6000 ---
    LDA #$5a
    STA $6000
    LDA $6000
    STA prgRamOk

    ; --- CHR bank registers ---
    LDA #$04
    STA $B000
    LDA #$05
    STA $C000
    LDA #$06
    STA $D000
    LDA #$07
    STA $E000

    ; --- left latch $0FD9 (inside $0FD8-$0FDF) -> $FD bank 4 ---
    LDA #$0f
    STA $2006
    LDA #$d9
    STA $2006
    LDA $2007
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFdLeft

    ; --- left latch $0FEA (inside $0FE8-$0FEF) -> $FE bank 5 ---
    LDA #$0f
    STA $2006
    LDA #$ea
    STA $2006
    LDA $2007
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFeLeft

    ; --- right latch $1FDB (inside $1FD8-$1FDF) -> $FD bank 6 ---
    LDA #$1f
    STA $2006
    LDA #$db
    STA $2006
    LDA $2007
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFdRight

    ; --- right latch $1FEC (inside $1FE8-$1FEF) -> $FE bank 7 ---
    LDA #$1f
    STA $2006
    LDA #$ec
    STA $2006
    LDA $2007
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    STA chrFeRight

    ; --- mirroring: $F000 bit 0 = 1 -> horizontal ---
    LDA #$01
    STA $F000
done:
    JMP done

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

const COLOR_DREAMS_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Color Dreams (mapper 11) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 11, 128 KiB PRG (4 x 32 KiB), 32 KiB CHR (4 x 8 KiB)
; - Entire $8000-$FFFF is one 32 KiB PRG bank; the same code lives in every
;   bank, byte $8000 is the bank signature ($A0-$A3)
; - Write $8000-$FFFF: CCCC LLPP, bits 7-4 CHR 8 KiB bank, bits 1-0 PRG
;   32 KiB bank; AND bus conflict with the ROM byte at the write address
;   (the table bytes equal the values written)
; ---------------------------------------------------------------
.equ prgOk      $00
.equ chrOk      $01
.equ sign2      $02
.equ lastSign   $03
.equ lastChr    $04

.org $8000
    .byte $00           ; patched to $A0-$A3 per PRG bank
.org $8100
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    LDA $8000
    CMP #$a0
    BNE done

    ; --- PRG bank 1 + CHR bank 1 (0x11) ---
    LDX #$01
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    CMP #$a1
    BNE done
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    STA lastChr
    CMP #$51
    BNE done

    ; --- PRG bank 2 + CHR bank 2 (0x22) ---
    LDX #$02
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    STA sign2
    CMP #$a2
    BNE done
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    STA lastChr
    CMP #$52
    BNE done
    LDA #$01
    STA prgOk
    STA chrOk

    ; --- back to PRG bank 0 + CHR bank 0 (0x00) ---
    LDX #$00
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    STA lastSign
done:
    JMP done

bankTable:
    .byte $00, $11, $22, $33

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

const GXROM_SOURCE = `
; ---------------------------------------------------------------
; PolyCore GxROM (mapper 66) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 66, 128 KiB PRG (4 x 32 KiB), 32 KiB CHR (4 x 8 KiB)
; - Entire $8000-$FFFF is one 32 KiB PRG bank; code is duplicated in every
;   bank, byte $8000 is the bank signature ($B0-$B3)
; - Write $8000-$FFFF: xxPP xxCC, bits 5-4 PRG 32 KiB bank, bits 1-0 CHR
;   8 KiB bank; AND bus conflict with the ROM byte at the write address
;   (table bytes equal written values)
; ---------------------------------------------------------------
.equ prgOk      $00
.equ chrOk      $01
.equ sign3      $02
.equ lastChr    $03
.equ lastSign   $04

.org $8000
    .byte $00           ; patched to $B0-$B3 per PRG bank
.org $8100
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    LDA $8000
    CMP #$b0
    BNE done

    ; --- PRG bank 1 + CHR bank 1 (0x11) ---
    LDX #$01
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    CMP #$b1
    BNE done
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$61
    BNE done

    ; --- PRG bank 2 + CHR bank 2 (0x22) ---
    LDX #$02
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    CMP #$b2
    BNE done
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$62
    BNE done

    ; --- PRG bank 3 + CHR bank 0 (0x30) ---
    LDX #$03
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    STA sign3
    CMP #$b3
    BNE done
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    STA lastChr
    CMP #$60
    BNE done
    LDA #$01
    STA prgOk
    STA chrOk

    ; --- back to PRG bank 0 + CHR bank 0 (0x00) ---
    LDX #$00
    LDA bankTable,X
    STA bankTable,X
    LDA $8000
    STA lastSign
done:
    JMP done

bankTable:
    .byte $00, $11, $22, $30

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

const CAMERICA_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Camerica (mapper 71) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 71, 128 KiB PRG (8 x 16 KiB), 8 KiB CHR RAM
; - $C000-$FFFF fixed to the last 16 KiB bank (code + vectors)
; - Writes $C000-$FFFF bits 0-3 select the 16 KiB PRG bank at $8000-$BFFF
; - Writes $9000-$9FFF bit 4 select single-screen mirroring (Fire Hawk)
; - CHR RAM write/read through PPU $2007
; ---------------------------------------------------------------
.equ prgOk      $00
.equ chrOk      $01
.equ sign2      $02
.equ finalBank  $03

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001

    LDA $8000
    CMP #$a0
    BNE prg_done

    ; --- 16 KiB PRG bank 1 at $8000 via $C000 ---
    LDA #$01
    STA $C000
    LDA $8000
    CMP #$a1
    BNE prg_done

    ; --- 16 KiB PRG bank 2 ---
    LDA #$02
    STA $C000
    LDA $8000
    STA sign2
    CMP #$a2
    BNE prg_done
    LDA #$01
    STA prgOk
prg_done:

    ; --- fixed 8 KiB CHR RAM write/read ---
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
    BNE chr_done
    LDA #$01
    STA chrOk
chr_done:

    ; --- back to PRG bank 0, then single-screen mirroring high page ---
    LDA #$00
    STA $C000
    LDA $8000
    STA finalBank
    LDA #$10
    STA $9000
    ; Writes to $8000-$8FFF must not touch the Fire Hawk latch.
    LDA #$00
    STA $8000
done:
    JMP done

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

/** 32 KiB CHR-ROM for the MMC4 ROM: eight 4 KiB banks marked $40+bank. */
export function buildMmc4ChrRom() {
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 8; bank++) chr.fill((0x40 + bank) & 0xff, bank * 0x1000, (bank + 1) * 0x1000);
  return chr;
}

/** Build the MMC4 (mapper 10) test ROM: 64 KiB PRG (4 x 16 KiB), 32 KiB CHR. */
export function buildMmc4Rom() {
  const { image } = assemble6502(MMC4_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`MMC4 PRG image is ${image.length} bytes, expected 16384`);
  const prg = new Uint8Array(0x10000);
  prg.fill(0xff);
  prg.set(image, 0xc000); // fixed last 16 KiB bank at $C000
  prg[0x0000] = 0xa0; // bank 0 data signature at $8000
  prg[0x4000] = 0xa1; // bank 1 data signature at $8000
  prg[0x8000] = 0xa2; // bank 2 data signature at $8000
  return buildInesRom(prg, buildMmc4ChrRom(), 10, false);
}

/** 32 KiB CHR-ROM for the Color Dreams ROM: four 8 KiB banks marked $50+bank. */
export function buildColorDreamsChrRom() {
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 4; bank++) chr.fill((0x50 + bank) & 0xff, bank * 0x2000, (bank + 1) * 0x2000);
  return chr;
}

/** Build the Color Dreams (mapper 11) test ROM: 128 KiB PRG, 32 KiB CHR. */
export function buildColorDreamsRom() {
  const { image } = assemble6502(COLOR_DREAMS_SOURCE, { origin: 0x8000, fill: 0xff });
  if (image.length !== 0x8000) throw new Error(`Color Dreams PRG image is ${image.length} bytes, expected 32768`);
  const prg = new Uint8Array(0x20000);
  for (let bank = 0; bank < 4; bank++) {
    const copy = Uint8Array.from(image);
    copy[0] = 0xa0 + bank;
    prg.set(copy, bank * 0x8000);
  }
  return buildInesRom(prg, buildColorDreamsChrRom(), 11, true);
}

/** 32 KiB CHR-ROM for the GxROM ROM: four 8 KiB banks marked $60+bank. */
export function buildGxromChrRom() {
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 4; bank++) chr.fill((0x60 + bank) & 0xff, bank * 0x2000, (bank + 1) * 0x2000);
  return chr;
}

/** Build the GxROM (mapper 66) test ROM: 128 KiB PRG, 32 KiB CHR. */
export function buildGxromRom() {
  const { image } = assemble6502(GXROM_SOURCE, { origin: 0x8000, fill: 0xff });
  if (image.length !== 0x8000) throw new Error(`GxROM PRG image is ${image.length} bytes, expected 32768`);
  const prg = new Uint8Array(0x20000);
  for (let bank = 0; bank < 4; bank++) {
    const copy = Uint8Array.from(image);
    copy[0] = 0xb0 + bank;
    prg.set(copy, bank * 0x8000);
  }
  return buildInesRom(prg, buildGxromChrRom(), 66, true);
}

const SPRITE0_SOURCE = `
; ---------------------------------------------------------------
; PolyCore sprite-0 timing test ROM - original homebrew (CC0-1.0)
;
; - Mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, vertical mirroring
; - Background: 960 tiles of tile 1 (4 px colour 1, 4 px colour 2 stripes),
;   palette backdrop $0F, colour 1 $12, colour 2 $30, colour 3 $16
; - Sprite 0: ball tile 3 at X=100, Y=79 (first opaque pixel x=103, y=80)
; - Main loop polls $2002.40 for sprite-0 hit, then sets grayscale ($2001=$1F)
;   and fine-X scroll 4 ($2005) for the rest of the frame. The NMI restores
;   colour and scroll 0 during vblank. The frame therefore records the exact
;   sprite-0 hit and poll response dot in the row-80 grayscale boundary and
;   the lower-field scroll split in the frame screenshot.
; ---------------------------------------------------------------
.equ PPUCTRL   $2000
.equ PPUMASK   $2001
.equ PPUSTATUS $2002
.equ OAMADDR   $2003
.equ PPUSCROLL $2005
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ OAMDMA    $4014
.equ frameFlag $00

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA PPUCTRL
    STA PPUMASK
    ; Wait two vblanks for PPU warm-up.
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; Clear OAM shadow $0200-$02FF to Y=$F0 (hidden).
    LDA #$F0
    LDX #$00
clearOam:
    STA $0200,X
    INX
    BNE clearOam
    ; Sprite 0: Y=79, tile 3, attr 0, X=100.
    LDA #79
    STA $0200
    LDA #$03
    STA $0201
    LDA #$00
    STA $0202
    LDA #100
    STA $0203

    ; Palette $3F00-$3F1F.
    LDA #$3F
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDX #$00
palLoop:
    LDA paletteData,X
    STA PPUDATA
    INX
    CPX #32
    BNE palLoop

    ; Fill nametable 0 with 960 tile 1 entries.
    LDA #$20
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDX #$03
ntOuter:
    LDA #$01
    LDY #$00
ntInner:
    STA PPUDATA
    INY
    BNE ntInner
    DEX
    BNE ntOuter
    LDX #$C0
    LDA #$01
ntTail:
    STA PPUDATA
    DEX
    BNE ntTail
    ; 64 attribute bytes at $23C0: all 0.
    LDX #$40
    LDA #$00
attrLoop:
    STA PPUDATA
    DEX
    BNE attrLoop

    ; Upload OAM and set scroll 0,0.
    LDA #$00
    STA OAMADDR
    LDA #$02
    STA OAMDMA
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$1E
    STA PPUMASK
    LDA #$80
    STA PPUCTRL

main:
    LDA #$00
    STA frameFlag
waitFrame:
    LDA frameFlag
    BEQ waitFrame
waitClear:
    LDA PPUSTATUS
    AND #$40
    BNE waitClear
waitHit:
    LDA PPUSTATUS
    AND #$40
    BEQ waitHit
    ; Sprite-0 hit detected: grayscale and fine-X split for the rest of the frame.
    LDA #$1F
    STA PPUMASK
    LDA #$04
    STA PPUSCROLL
    LDA #$00
    STA PPUSCROLL
    JMP main

nmi:
    PHA
    LDA #$1E
    STA PPUMASK
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$01
    STA frameFlag
    PLA
    RTI

paletteData:
    .byte $0F, $12, $30, $16, $0F, $12, $30, $16
    .byte $0F, $12, $30, $16, $0F, $12, $30, $16
    .byte $0F, $16, $30, $12, $0F, $16, $30, $12
    .byte $0F, $16, $30, $12, $0F, $16, $30, $12

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;

/** 8 KiB CHR-ROM for the sprite-0 timing ROM: striped tile 1, ball tile 3. */
export function buildSprite0ChrRom() {
  const chr = new Uint8Array(8192);
  writeTileAt(chr, 1 * 16, new Array(8).fill(0xf0), new Array(8).fill(0x0f));
  writeTileAt(chr, 3 * 16, BALL_LOW, BALL_HIGH);
  return chr;
}

/** Build the sprite-0 timing test ROM (mapper 0, 16 KiB PRG, 8 KiB CHR). */
export function buildSprite0Rom() {
  const { image } = assemble6502(SPRITE0_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Sprite-0 PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, buildSprite0ChrRom(), 0, true);
}

const EXAMPLE_SOURCE = `
; ---------------------------------------------------------------
; PolyCore example game ROM - original homebrew (CC0-1.0)
;
; - Mapper 0 (NROM), 16 KiB PRG, 8 KiB CHR, vertical mirroring
; - Visible scene: dense colored tile pattern (tile 1) over a striped
;   floor (tile 2), with palette blocks changed every 2x2 tiles via
;   the attribute table (palettes 1, 2 and 3).
; - Sprite 0 is a ball (tile 3) that moves 4 px right per NMI and wraps
;   from X=228 to X=16. Main waits for sprite-0 hit ($2002 bit 6),
;   increments hitCount ($10), then switches to grayscale ($2001=$1F)
;   and fine-X scroll 4 ($2005) for the rest of the frame. The NMI
;   restores color and scroll 0, moves the sprite, runs OAM DMA and
;   increments frameCounter ($11). spriteX ($12) mirrors OAM X at $0203.
; - Zero-page markers: $10 hitCount, $11 frameCounter, $12 spriteX.
; ---------------------------------------------------------------
.equ PPUCTRL   $2000
.equ PPUMASK   $2001
.equ PPUSTATUS $2002
.equ OAMADDR   $2003
.equ PPUSCROLL $2005
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ OAMDMA    $4014
.equ frameFlag    $00
.equ hitCount     $10
.equ frameCounter $11
.equ spriteX      $12

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA PPUCTRL
    STA PPUMASK
    STA $4010
    ; Clear zero page $00-$1F.
    LDX #$1F
    LDA #$00
clearZp:
    STA $00,X
    DEX
    BPL clearZp
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; Clear OAM shadow $0200-$02FF to Y=$F0 (hidden).
    LDA #$F0
    LDX #$00
clearOam:
    STA $0200,X
    INX
    BNE clearOam
    ; Sprite 0: Y=95 (rows 96-103), tile 3 (ball), attr 0, X=64.
    LDA #95
    STA $0200
    LDA #$03
    STA $0201
    LDA #$00
    STA $0202
    LDA #64
    STA $0203
    STA spriteX

    ; Palette $3F00-$3F1F.
    LDA #$3F
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDX #$00
palLoop:
    LDA paletteData,X
    STA PPUDATA
    INX
    CPX #32
    BNE palLoop

    ; Nametable 0: rows 0-23 tile 1 (768 bytes), rows 24-29 tile 2 (192 bytes).
    LDA #$20
    STA PPUADDR
    LDA #$00
    STA PPUADDR
    LDX #$03
    LDA #$01
ntTop:
    LDY #$00
ntTopInner:
    STA PPUDATA
    INY
    BNE ntTopInner
    DEX
    BNE ntTop
    LDX #192
    LDA #$02
ntFloor:
    STA PPUDATA
    DEX
    BNE ntFloor
    ; 64 attribute bytes at $23C0 from attrData.
    LDX #$00
attrLoop:
    LDA attrData,X
    STA PPUDATA
    INX
    CPX #64
    BNE attrLoop

    ; Upload OAM, set scroll 0,0, enable rendering and NMI.
    LDA #$00
    STA OAMADDR
    LDA #$02
    STA OAMDMA
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$1E
    STA PPUMASK
    LDA #$80
    STA PPUCTRL

main:
    LDA #$00
    STA frameFlag
waitFrame:
    LDA frameFlag
    BEQ waitFrame
waitClear:
    LDA PPUSTATUS
    AND #$40
    BNE waitClear
waitHit:
    LDA PPUSTATUS
    AND #$40
    BEQ waitHit
    INC hitCount
    LDA #$1F
    STA PPUMASK
    LDA #$04
    STA PPUSCROLL
    LDA #$00
    STA PPUSCROLL
    JMP main

nmi:
    PHA
    TXA
    PHA
    LDA #$1E
    STA PPUMASK
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    INC frameCounter
    LDA spriteX
    CLC
    ADC #$04
    CMP #$E8
    BCC keepX
    LDA #$10
keepX:
    STA spriteX
    STA $0203
    LDA #$00
    STA OAMADDR
    LDA #$02
    STA OAMDMA
    LDA #$01
    STA frameFlag
    PLA
    TAX
    PLA
    RTI

paletteData:
    .byte $0F, $01, $20, $30, $0F, $1A, $2A, $30
    .byte $0F, $27, $12, $37, $0F, $16, $28, $30
    .byte $0F, $16, $30, $12, $0F, $16, $30, $12
    .byte $0F, $16, $30, $12, $0F, $16, $30, $12

attrData:
    .byte $55, $AA, $FF, $55, $AA, $FF, $55, $AA
    .byte $AA, $FF, $55, $AA, $FF, $55, $AA, $FF
    .byte $FF, $55, $AA, $FF, $55, $AA, $FF, $55
    .byte $55, $AA, $FF, $55, $AA, $FF, $55, $AA
    .byte $AA, $FF, $55, $AA, $FF, $55, $AA, $FF
    .byte $FF, $55, $AA, $FF, $55, $AA, $FF, $55
    .byte $AA, $55, $AA, $55, $AA, $55, $AA, $55
    .byte $55, $AA, $55, $AA, $55, $AA, $55, $AA

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;

/** 8 KiB CHR-ROM for the example game: textured brick, striped floor, ball. */
export function buildExampleChrRom() {
  const chr = new Uint8Array(8192);
  writeTileAt(
    chr,
    1 * 16,
    [0xaa, 0xaa, 0xaa, 0xaa, 0x55, 0x55, 0x55, 0x55],
    [0x55, 0x55, 0x55, 0x55, 0xaa, 0xaa, 0xaa, 0xaa],
  );
  writeTileAt(
    chr,
    2 * 16,
    [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55],
    [0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa],
  );
  writeTileAt(chr, 3 * 16, BALL_LOW, BALL_HIGH);
  return chr;
}

/** Build the small example game ROM (mapper 0, 16 KiB PRG, 8 KiB CHR). */
export function buildExampleRom() {
  const { image } = assemble6502(EXAMPLE_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Example PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, buildExampleChrRom(), 0, true);
}

/** Build the Camerica (mapper 71) test ROM: 128 KiB PRG (8 x 16 KiB), CHR RAM. */
export function buildCamericaRom() {
  const { image } = assemble6502(CAMERICA_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`Camerica PRG image is ${image.length} bytes, expected 16384`);
  const prg = new Uint8Array(0x20000);
  prg.fill(0xff);
  prg.set(image, 0x1c000); // fixed last 16 KiB bank at $C000
  prg[0x0000] = 0xa0; // bank 0 signature at $8000
  prg[0x4000] = 0xa1; // bank 1 signature at $8000
  prg[0x8000] = 0xa2; // bank 2 signature at $8000
  return buildInesRom(prg, new Uint8Array(0), 71, false);
}

/** 16 KiB CHR-ROM for the mapper 6 ROM: each 1 KiB bank holds its marker byte. */
export function buildMapper6ChrRom() {
  const chr = new Uint8Array(16384);
  for (let bank = 0; bank < 16; bank++) chr.fill((0x40 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  return chr;
}

/** Build the mapper 6 (MMC3 clone) test ROM: 32 KiB PRG, 16 KiB CHR. */
export function buildMapper6Rom() {
  const { image } = assemble6502(MAPPER6_SOURCE, { origin: 0xe000, fill: 0xff });
  if (image.length !== 0x2000) throw new Error(`Mapper 6 PRG image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(0x8000);
  prg.fill(0xff);
  prg.set(image, 0x6000); // bank 3 fixed at $E000
  prg[0x0000] = 0xa0; // bank 0 data signature at $8000
  prg[0x2000] = 0xa1; // bank 1 data signature at $8000
  prg[0x4000] = 0xa2; // bank 2 data signature at $C000
  return buildInesRom(prg, buildMapper6ChrRom(), 6, true);
}

/** Build the AxROM (mapper 7) test ROM: 64 KiB PRG (2 x 32 KiB), 8 KiB CHR RAM. */
export function buildAxromRom() {
  const { image } = assemble6502(AXROM_SOURCE, { origin: 0x8000, fill: 0xff });
  if (image.length !== 0x8000) throw new Error(`AxROM PRG image is ${image.length} bytes, expected 32768`);
  const bank0 = Uint8Array.from(image);
  const bank1 = Uint8Array.from(image);
  bank0[0] = 0xa0;
  bank1[0] = 0xa1;
  const prg = new Uint8Array(0x10000);
  prg.set(bank0, 0x0000);
  prg.set(bank1, 0x8000);
  return buildInesRom(prg, new Uint8Array(0), 7, false);
}

/** 32 KiB CHR-ROM for the MMC2 ROM: eight 4 KiB banks filled with marker $40+bank. */
export function buildMmc2ChrRom() {
  const chr = new Uint8Array(32768);
  for (let bank = 0; bank < 8; bank++) chr.fill((0x40 + bank) & 0xff, bank * 0x1000, (bank + 1) * 0x1000);
  return chr;
}

/** Build the MMC2 (mapper 9) test ROM: 64 KiB PRG (8 x 8 KiB), 32 KiB CHR. */
export function buildMmc2Rom() {
  const { image } = assemble6502(MMC2_SOURCE, { origin: 0xe000, fill: 0xff });
  if (image.length !== 0x2000) throw new Error(`MMC2 PRG image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(0x10000);
  prg.fill(0xff);
  prg.set(image, 0xe000); // bank 7 fixed at $E000
  prg[0x0000] = 0xa0; // bank 0 signature at $8000
  prg[0x2000] = 0xa1; // bank 1 signature at $8000
  prg[0x4000] = 0xa2; // bank 2 signature at $8000
  prg[0xa000] = 0xa5; // bank 5 fixed at $A000
  prg[0xc000] = 0xa6; // bank 6 fixed at $C000
  return buildInesRom(prg, buildMmc2ChrRom(), 9, false);
}

/** Build the MMC5A test ROM: NES 2.0 mapper 5 submapper 1, 32 KiB PRG, 8 KiB CHR. */
export function buildMmc5aRom() {
  const { image } = assemble6502(MMC5A_SOURCE, { origin: 0xe000, fill: 0xff });
  if (image.length !== 0x2000) throw new Error(`MMC5A PRG image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(0x8000);
  prg.fill(0xff);
  for (let bank = 0; bank <= 2; bank++) prg[bank * 0x2000] = 0xb0 + bank;
  prg.set(image, 0x6000); // bank 3 fixed at $E000 (reset default wraps here)
  return buildNes2Mmc5Rom(prg, new Uint8Array(8192), 1, 0x10000);
}

const ROUND11_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Round 11 diagnostic ROM - original homebrew (CC0-1.0)
;
; - Mapper 0 (NROM), 16 KiB PRG, 8 KiB blank CHR
; - OAMADDR refresh bug: writes OAM row $10 = [Y=20, tile=3, attr=0, X=40,
;   $F0,$F0,$F0,$F0], keeps OAMADDR=$10 written while rendering is active so
;   sprite evaluation starts at dot 65 with OAMADDR != 0. On 2C02G/H the
;   8-byte row at OAMADDR & $F8 is copied over OAM[0..7]. After two frames
;   rendering is disabled and OAM[0..3] is read back via $2003/$2004.
; - PPU open-bus decay: latches $FF via $2005 and waits 18 frames (NMI counts
;   frames without touching PPU registers), reads $2000 -> fresh $FF; latches
;   $FF again, waits 40 more frames (> 600 ms PPU dots) and reads $2000 -> 0.
; - Results in zero page:
;   $00-$03 OAM[0..3] (expect $14,$03,$00,$28), $04 oamRefreshOk ($01),
;   $05 openBusFresh (expect $FF), $06 openBusDecayed (expect $00), $07 openBusOk ($01)
; ---------------------------------------------------------------
.equ PPUCTRL   $2000
.equ PPUMASK   $2001
.equ PPUSTATUS $2002
.equ OAMADDR   $2003
.equ OAMDATA   $2004
.equ PPUSCROLL $2005
.equ frameCounter $10
.equ targetFrame  $11
.equ oam0         $00
.equ oam1         $01
.equ oam2         $02
.equ oam3         $03
.equ oamRefreshOk $04
.equ openBusFresh $05
.equ openBusDecayed $06
.equ openBusOk    $07

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA PPUCTRL
    STA PPUMASK
    ; Clear zero page $00-$1F.
    LDX #$1F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp
    ; Wait two vblanks.
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2
    ; Build a 256-byte OAM image in RAM page $02 and send it via OAM DMA.
    ; OAMADDR is still 0 after reset, so no $2003 write is needed here
    ; (avoids the 2C02G OAMADDR-write row corruption).
    LDX #$00
    LDA #$F0
fillOamPage:
    STA $0200,X
    INX
    BNE fillOamPage
    ; Sprite row $10: Y=20, tile=3, attr=0, X=40, then four hidden slots.
    LDA #20
    STA $0210
    LDA #$03
    STA $0211
    LDA #$00
    STA $0212
    LDA #40
    STA $0213
    LDA #$02
    STA $4014
    ; Enable NMI for frame counting and enable rendering.
    LDA #$80
    STA PPUCTRL
    LDA #$1E
    STA PPUMASK
    ; Wait for vblank NMI 1, then delay to visible line 0 dot ~20-60 and
    ; write OAMADDR=$10 once on a safe rendering dot (no row corruption).
waitNmi1:
    LDA frameCounter
    CMP #$01
    BCC waitNmi1
    LDY #$03
delayOuter:
    LDX #$9C
delayInner:
    DEX
    BNE delayInner
    DEY
    BNE delayOuter
    LDA #$10
    STA OAMADDR
    ; Let the rest of the rendered frame run until the next vblank NMI.
waitNmi2:
    LDA frameCounter
    CMP #$02
    BCC waitNmi2
    ; Turn rendering off (4-dot toggle delay) and wait a few cycles.
    LDA #$00
    STA PPUMASK
    NOP
    NOP
    NOP
    NOP
    ; Read OAM[0..3] back via OAMADDR/OAMDATA (reads do not auto-increment).
    LDA #$00
    STA OAMADDR
    LDA OAMDATA
    STA oam0
    LDA #$01
    STA OAMADDR
    LDA OAMDATA
    STA oam1
    LDA #$02
    STA OAMADDR
    LDA OAMDATA
    STA oam2
    LDA #$03
    STA OAMADDR
    LDA OAMDATA
    STA oam3
    ; Verify refresh-bug copy.
    LDA oam0
    CMP #20
    BNE oamFail
    LDA oam1
    CMP #$03
    BNE oamFail
    LDA oam2
    CMP #$00
    BNE oamFail
    LDA oam3
    CMP #40
    BNE oamFail
    LDA #$01
    STA oamRefreshOk
oamFail:
    ; Latch $FF on the PPU I/O bus after PPUCTRL writes are done.
    LDA #$FF
    STA PPUSCROLL
    LDA frameCounter
    CLC
    ADC #18
    STA targetFrame
waitFresh:
    LDA frameCounter
    CMP targetFrame
    BCC waitFresh
    LDA PPUCTRL
    STA openBusFresh
    ; Re-latch $FF and wait 40 more frames (> 600 ms of PPU dots).
    LDA #$FF
    STA PPUSCROLL
    LDA targetFrame
    CLC
    ADC #40
    STA targetFrame
waitDecayed:
    LDA frameCounter
    CMP targetFrame
    BCC waitDecayed
    LDA PPUCTRL
    STA openBusDecayed
    ; Verify fresh latch still had low bits and decayed latch is 0 in bits 0-4.
    LDA openBusFresh
    AND #$1F
    BEQ obFail
    LDA openBusDecayed
    AND #$1F
    BNE obFail
    LDA #$01
    STA openBusOk
obFail:
done:
    JMP done

nmi:
    INC frameCounter
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;

/** Build the Round 11 diagnostic ROM (NROM, OAMADDR refresh bug + open-bus decay). */
export function buildRound11Rom() {
  const { image } = assemble6502(ROUND11_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Round 11 PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, new Uint8Array(8192), 0, true);
}

const ROUND12_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Round 12 diagnostic ROM - original homebrew (CC0-1.0)
;
; - Mapper 0 (NROM), 16 KiB PRG, 8 KiB blank CHR
; - NTSC 2C02G OAMADDR-write row corruption: fills OAM via OAM DMA with the
;   byte index (OAM[i] = i, OAMADDR wraps to 0, PPU open bus ends at $FF).
;   Writing OAMADDR=$20 copies row 0 ($00..$07) over the open-bus row 31
;   and destination row 4; writing OAMADDR=$60 then copies row 4 over
;   destination row 12 (OAM[$60..$67] = $00..$07). OAM[$60] is read back
;   without another OAMADDR write: $00 means corruption happened, $60 means
;   the row was left untouched.
; - Results in zero page: $00 corruptVal (expect $00), $01 oamCorruptOk ($01)
; ---------------------------------------------------------------
.equ OAMADDR   $2003
.equ OAMDATA   $2004
.equ OAMDMA    $4014
.equ corruptVal   $00
.equ oamCorruptOk $01

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    ; Clear zero page $00-$1F.
    LDX #$1F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp
    ; Fill RAM page $02 with OAM[i] = i.
    LDX #$00
    TXA
fillPage:
    STA $0200,X
    INX
    BNE fillPage
    ; OAM DMA copies page $02 to OAM; OAMADDR wraps to 0, open bus = $FF.
    LDA #$02
    STA OAMDMA
    ; Write OAMADDR=$20: source row 0 -> open-bus row 31 -> dest row 4.
    LDA #$20
    STA OAMADDR
    ; Write OAMADDR=$60: source row 4 -> open-bus row 4 -> dest row 12.
    LDA #$60
    STA OAMADDR
    ; Read OAM[$60] directly (OAMADDR is already $60; reads do not increment).
    LDA OAMDATA
    STA corruptVal
    ; If the destination row still contains its original $60 byte, corruption
    ; did not happen.
    LDA corruptVal
    BNE corruptFail
    LDA #$01
    STA oamCorruptOk
corruptFail:
done:
    JMP done

nmi:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;

/** Build the Round 12 diagnostic ROM (NROM, OAMADDR-write row corruption). */
export function buildRound12Rom() {
  const { image } = assemble6502(ROUND12_SOURCE, { origin: 0xc000, fill: 0xff });
  if (image.length > 0x4000) throw new Error(`Round 12 PRG too large: ${image.length} bytes`);
  const prg = new Uint8Array(0x4000);
  prg.fill(0xff);
  prg.set(image);
  return buildInesRom(prg, new Uint8Array(8192), 0, true);
}

const VRC4_SOURCE = `
; ---------------------------------------------------------------
; PolyCore VRC2/VRC4 (iNES mapper 23) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 23 (VRC2b/VRC4e/f, iNES 1.0; NESdev lists the VRC4f/VRC2b
;   wiring $x000-$x003 used below): 128 KiB PRG (16 x 8 KiB), 64 KiB CHR
;   (64 x 1 KiB), vertical header mirroring
; - Fixed PRG: bank 14 at $C000-$DFFF (first byte $4E), bank 15 at
;   $E000-$FFFF (code + vectors); banks 0-14 are filled with $40+bank
; - Writes: $8000 PRG select 0 (8 KiB at $8000, or $C000 in swap mode),
;   $A000 PRG select 1 (8 KiB at $A000), $9000 nametable bits 0-1
;   (0 V, 1 H, 2 one-screen lower, 3 one-screen upper), $9002 bit0 W=1
;   PRG RAM enable / bit1 M=1 swap mode, $B000-$E003 split low/high
;   nibbles for CHR registers R0-R7, $F000/$F001 latch low/high nibble,
;   $F002 control (MEA bits), $F003 acknowledge
; - Tests PRG banks/swap mode, PRG RAM, all eight CHR 1 KiB windows,
;   vertical/horizontal/one-screen mirroring and a cycle-mode IRQ
; - Zero-page markers: $00 fixedBank ($4E), $01 prgOk, $02 prgRamOk,
;   $03 chrOk, $04 mirrorOk, $05 irqCount ($01), $06 irqOk, $07 swapOk,
;   $08 lastChr ($BF after the final CHR read)
; ---------------------------------------------------------------
.equ fixedBank   $00
.equ prgOk       $01
.equ prgRamOk    $02
.equ chrOk       $03
.equ mirrorOk    $04
.equ irqCount    $05
.equ irqOk       $06
.equ swapOk      $07
.equ lastChr     $08
.equ ppuAddrHi   $20
.equ ppuAddrLo   $21
.equ ppuValue    $22
.equ temp        $23

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; --- fixed second-to-last bank at $C000 ---
    LDA $C000
    STA fixedBank
    CMP #$4e
    BEQ fixedBankOk
    JMP done
fixedBankOk:

    ; --- PRG RAM via $9002 = $01 (W=1, M=0) ---
    LDA #$01
    STA $9002
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE prgRamFail
    LDA #$01
    STA prgRamOk
prgRamFail:

    ; --- PRG select 0 at $8000: banks 2, 3, 0 -> $42, $43, $40 ---
    LDA #$02
    STA $8000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$03
    STA $8000
    LDA $8000
    CMP #$43
    BNE prgFail
    LDA #$00
    STA $8000
    LDA $8000
    CMP #$40
    BNE prgFail
    ; --- PRG select 1 at $A000: bank 5 -> $45 ---
    LDA #$05
    STA $A000
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$00
    STA $A000
    LDA #$01
    STA prgOk
prgFail:

    ; --- PRG swap mode M=1: $8000 fixed bank 14, $C000 selected bank 6 ---
    LDA #$03
    STA $9002
    LDA #$06
    STA $8000
    LDA $8000
    CMP #$4e
    BNE swapFail
    LDA $C000
    CMP #$46
    BNE swapFail
    LDA #$01
    STA swapOk
swapFail:
    LDA #$01
    STA $9002
    LDA #$00
    STA $8000

    ; --- CHR R0-R7: split low nibble / high 5 bits ---
    ; R0 bank 1 ($81), R1 bank 2 ($82), R2 bank 3 ($83), R3 bank 4 ($84),
    ; R4 bank $11 ($91), R5 bank $21 ($A1), R6 bank $2F ($AF), R7 bank $3F ($BF)
    LDA #$01
    STA $B000
    LDA #$00
    STA $B001
    LDA #$02
    STA $B002
    LDA #$00
    STA $B003
    LDA #$03
    STA $C000
    LDA #$00
    STA $C001
    LDA #$04
    STA $C002
    LDA #$00
    STA $C003
    LDA #$01
    STA $D000
    LDA #$01
    STA $D001
    LDA #$01
    STA $D002
    LDA #$02
    STA $D003
    LDA #$0f
    STA $E000
    LDA #$02
    STA $E001
    LDA #$0f
    STA $E002
    LDA #$03
    STA $E003

    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$81
    JSR expectPpu
    BEQ chrP0
    JMP chrFail
chrP0:
    LDA #$04
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$82
    JSR expectPpu
    BEQ chrP1
    JMP chrFail
chrP1:
    LDA #$08
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$83
    JSR expectPpu
    BEQ chrP2
    JMP chrFail
chrP2:
    LDA #$0c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$84
    JSR expectPpu
    BEQ chrP3
    JMP chrFail
chrP3:
    LDA #$10
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$91
    JSR expectPpu
    BEQ chrP4
    JMP chrFail
chrP4:
    LDA #$14
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$a1
    JSR expectPpu
    BEQ chrP5
    JMP chrFail
chrP5:
    LDA #$18
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$af
    JSR expectPpu
    BEQ chrP6
    JMP chrFail
chrP6:
    LDA #$1c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$bf
    JSR expectPpu
    BEQ chrP7
    JMP chrFail
chrP7:
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- mirroring: write $2000=$11 and $2400=$22, then test 4 modes ---
    LDA #$00
    STA $9000
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$11
    STA ppuValue
    JSR writePpuByte
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$22
    STA ppuValue
    JSR writePpuByte

    ; vertical: 2000=11, 2800=11, 2400=22, 2C00=22
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m0a
    JMP mirrorFail
m0a:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m0b
    JMP mirrorFail
m0b:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m0c
    JMP mirrorFail
m0c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m0d
    JMP mirrorFail
m0d:
    ; horizontal: 2000=11, 2400=11, 2800=22, 2C00=22
    LDA #$01
    STA $9000
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m1a
    JMP mirrorFail
m1a:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m1b
    JMP mirrorFail
m1b:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m1c
    JMP mirrorFail
m1c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m1d
    JMP mirrorFail
m1d:
    ; one-screen lower: all four read $11
    LDA #$02
    STA $9000
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2a
    JMP mirrorFail
m2a:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2b
    JMP mirrorFail
m2b:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2c
    JMP mirrorFail
m2c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2d
    JMP mirrorFail
m2d:
    ; one-screen upper: all four read $22
    LDA #$03
    STA $9000
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3a
    JMP mirrorFail
m3a:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3b
    JMP mirrorFail
m3b:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3c
    JMP mirrorFail
m3c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3d
    JMP mirrorFail
m3d:
    LDA #$01
    STA mirrorOk
    JMP mirrorDone
mirrorFail:
mirrorDone:

    ; --- cycle-mode IRQ: latch $E0, control M=1 E=1 A=0, acknowledge $F003 ---
    LDA #$00
    STA $F000
    LDA #$0e
    STA $F001
    LDA #$00
    STA irqCount
    CLI
    LDA #$06
    STA $F002
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE done
    LDA #$01
    STA irqOk
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $F003
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

expectPpu:
    JSR readPpuByte
    STX temp
    CMP temp
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

const VRC6_SOURCE = `
; ---------------------------------------------------------------
; PolyCore VRC6a (iNES mapper 24) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 24 (VRC6a, A0/A1 register wiring): 128 KiB PRG (16 x 8 KiB),
;   64 KiB CHR (64 x 1 KiB), vertical header mirroring
; - Fixed PRG: bank 15 at $E000-$FFFF (code + vectors); banks 0-14 are
;   filled with $50+bank
; - Writes: $8000-$8003 16 KiB PRG select at $8000-$BFFF (bits 0-3),
;   $C000-$C003 8 KiB PRG select at $C000-$DFFF (bits 0-4),
;   $B003 PPU banking style / mirroring ($A0=RAM enable+CIRAM+vertical,
;   $A4=horizontal, $A8=one-screen lower, $AC=one-screen upper),
;   $D000-$D003 R0-R3 and $E000-$E003 R4-R7 1 KiB CHR banks,
;   $9003 audio frequency control, $900x pulse 1, $A00x pulse 2,
;   $B00x sawtooth
; - Tests 16 KiB/8 KiB PRG banking, PRG RAM, all eight CHR windows,
;   four mirroring modes, and enables all three VRC6 audio channels
;   with $4015=0 so the expansion audio is the only mixer source
; - Zero-page markers: $00 prg16Ok, $01 prg8Ok, $02 prgRamOk, $03 chrOk,
;   $04 mirrorOk, $05 audioPulse1, $06 audioPulse2, $07 audioSaw,
;   $08 audioOk, $09 lastChr ($88 after the final CHR read)
; ---------------------------------------------------------------
.equ prg16Ok      $00
.equ prg8Ok       $01
.equ prgRamOk     $02
.equ chrOk        $03
.equ mirrorOk     $04
.equ audioPulse1  $05
.equ audioPulse2  $06
.equ audioSaw     $07
.equ audioOk      $08
.equ lastChr      $09
.equ ppuAddrHi    $20
.equ ppuAddrLo    $21
.equ ppuValue     $22
.equ temp         $23

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; --- $B003 = $A0: PRG RAM enable, CIRAM nametables, vertical, CHR mode 0 ---
    LDA #$a0
    STA $B003
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE prgRamFail
    LDA #$01
    STA prgRamOk
prgRamFail:

    ; --- 16 KiB PRG bank 2 at $8000 = 8 KiB banks 4/5 ($54/$55) ---
    LDA #$02
    STA $8000
    LDA $8000
    CMP #$54
    BNE prg16Fail
    LDA $a000
    CMP #$55
    BNE prg16Fail
    LDA #$00
    STA $8000
    LDA $8000
    CMP #$50
    BNE prg16Fail
    LDA $a000
    CMP #$51
    BNE prg16Fail
    LDA #$01
    STA prg16Ok
prg16Fail:

    ; --- 8 KiB PRG bank 3 then 5 at $C000 ($53/$55) ---
    LDA #$03
    STA $C000
    LDA $c000
    CMP #$53
    BNE prg8Fail
    LDA #$05
    STA $C000
    LDA $c000
    CMP #$55
    BNE prg8Fail
    LDA #$00
    STA $C000
    LDA #$01
    STA prg8Ok
prg8Fail:

    ; --- CHR R0-R7: banks 1..8 -> $81..$88 in all eight 1 KiB windows ---
    LDA #$01
    STA $D000
    LDA #$02
    STA $D001
    LDA #$03
    STA $D002
    LDA #$04
    STA $D003
    LDA #$05
    STA $E000
    LDA #$06
    STA $E001
    LDA #$07
    STA $E002
    LDA #$08
    STA $E003

    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$81
    JSR expectPpu
    BEQ chrP0
    JMP chrFail
chrP0:
    LDA #$04
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$82
    JSR expectPpu
    BEQ chrP1
    JMP chrFail
chrP1:
    LDA #$08
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$83
    JSR expectPpu
    BEQ chrP2
    JMP chrFail
chrP2:
    LDA #$0c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$84
    JSR expectPpu
    BEQ chrP3
    JMP chrFail
chrP3:
    LDA #$10
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$85
    JSR expectPpu
    BEQ chrP4
    JMP chrFail
chrP4:
    LDA #$14
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$86
    JSR expectPpu
    BEQ chrP5
    JMP chrFail
chrP5:
    LDA #$18
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$87
    JSR expectPpu
    BEQ chrP6
    JMP chrFail
chrP6:
    LDA #$1c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$88
    JSR expectPpu
    BEQ chrP7
    JMP chrFail
chrP7:
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- mirroring: $B003 bits 3-2 and nametable aliases ---
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$11
    STA ppuValue
    JSR writePpuByte
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$22
    STA ppuValue
    JSR writePpuByte

    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m0a
    JMP mirrorFail
m0a:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m0b
    JMP mirrorFail
m0b:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m0c
    JMP mirrorFail
m0c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m0d
    JMP mirrorFail
m0d:
    LDA #$a4
    STA $B003
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m1a
    JMP mirrorFail
m1a:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m1b
    JMP mirrorFail
m1b:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m1c
    JMP mirrorFail
m1c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m1d
    JMP mirrorFail
m1d:
    LDA #$a8
    STA $B003
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2a
    JMP mirrorFail
m2a:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2b
    JMP mirrorFail
m2b:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2c
    JMP mirrorFail
m2c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2d
    JMP mirrorFail
m2d:
    LDA #$ac
    STA $B003
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3a
    JMP mirrorFail
m3a:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3b
    JMP mirrorFail
m3b:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3c
    JMP mirrorFail
m3c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m3d
    JMP mirrorFail
m3d:
    LDA #$01
    STA mirrorOk
    JMP mirrorDone
mirrorFail:
mirrorDone:
    LDA #$a0
    STA $B003

    ; --- VRC6 audio: pulse1, pulse2 and sawtooth enabled ---
    LDA #$00
    STA $9003          ; frequency control: no halt / no 16x / no 256x
    ; Pulse 1: duty 7 (50%), volume 15, period $040, enable
    LDA #$7f
    STA $9000
    LDA #$40
    STA $9001
    LDA #$80
    STA $9002
    LDA #$01
    STA audioPulse1
    ; Pulse 2: duty 7, volume 12, period $080, enable
    LDA #$7c
    STA $a000
    LDA #$80
    STA $a001
    LDA #$80
    STA $a002
    LDA #$01
    STA audioPulse2
    ; Sawtooth: accumulator rate 42, period $040, enable
    LDA #$2a
    STA $b000
    LDA #$40
    STA $b001
    LDA #$80
    STA $b002
    LDA #$01
    STA audioSaw
    LDA audioPulse1
    AND audioPulse2
    AND audioSaw
    STA audioOk

done:
    JMP done

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

expectPpu:
    JSR readPpuByte
    STX temp
    CMP temp
    RTS

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

const NAMCO163_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Namco 163 (iNES mapper 19) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 19, 128 KiB PRG (16 x 8 KiB), 64 KiB CHR (64 x 1 KiB), vertical
;   header mirroring; fixed PRG bank 15 at $E000-$FFFF (code + vectors),
;   banks 0-14 filled with $60+bank
; - Writes: $E000 PRG bank at $8000 (bits 0-5; bit6 audio halt),
;   $E800 PRG bank at $A000 (bits 0-5), $F000 PRG bank at $C000 (bits 0-5),
;   $8000-$DFFF 1 KiB CHR/NT bank selects (8 ranges for PPU $0000-$1FFF),
;   $F800 internal RAM address port (bit7 auto-increment, bits 0-6 address),
;   $4800 internal 128-byte RAM data port, $5000/$5800 IRQ counter/enable
; - Tests all three switchable PRG windows, PRG RAM ($F800=$40), all
;   eight CHR pattern windows, clearing/writing/readback of internal RAM
;   and channel 1 ($40-$47) wavetable registers, then enables audio and
;   runs a one-shot IRQ counter test from $7FE0 to $7FFF
; - Zero-page markers: $00 prg8000Ok, $01 prgA000Ok, $02 prgC000Ok,
;   $03 prgOk, $04 prgRamOk, $05 chrOk, $06 wavetableRamOk,
;   $07 audioWritten, $08 irqCount ($01), $09 irqOk, $0A lastChr ($88)
; ---------------------------------------------------------------
.equ prg8000Ok    $00
.equ prgA000Ok    $01
.equ prgC000Ok    $02
.equ prgOk        $03
.equ prgRamOk     $04
.equ chrOk        $05
.equ wavetableRamOk $06
.equ audioWritten $07
.equ irqCount     $08
.equ irqOk        $09
.equ lastChr      $0a
.equ ppuAddrHi    $20
.equ ppuAddrLo    $21
.equ temp         $22

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; --- halt Namco audio (bit 6 of $E000) while configuring sound RAM ---
    LDA #$40
    STA $E000

    ; --- PRG window $8000 via $E000: banks 2, 4, 0 -> $62, $64, $60 ---
    LDA #$42
    STA $E000
    LDA $8000
    CMP #$62
    BNE prg8Fail
    LDA #$44
    STA $E000
    LDA $8000
    CMP #$64
    BNE prg8Fail
    LDA #$40
    STA $E000
    LDA $8000
    CMP #$60
    BNE prg8Fail
    LDA #$01
    STA prg8000Ok
prg8Fail:
    ; --- PRG window $A000 via $E800: bank 5 -> $65, then bank 0 -> $60 ---
    LDA #$05
    STA $E800
    LDA $a000
    CMP #$65
    BNE prgAFail
    LDA #$00
    STA $E800
    LDA $a000
    CMP #$60
    BNE prgAFail
    LDA #$01
    STA prgA000Ok
prgAFail:
    ; --- PRG window $C000 via $F000: bank 6 -> $66, then bank 0 -> $60 ---
    LDA #$06
    STA $F000
    LDA $c000
    CMP #$66
    BNE prgCFail
    LDA #$00
    STA $F000
    LDA $c000
    CMP #$60
    BNE prgCFail
    LDA #$01
    STA prgC000Ok
prgCFail:
    LDA prg8000Ok
    AND prgA000Ok
    AND prgC000Ok
    STA prgOk

    ; --- PRG RAM: $F800=$40 enables all four 2 KiB chunks ($40-$4E) ---
    LDA #$40
    STA $F800
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE prgRamFail
    LDA #$01
    STA prgRamOk
prgRamFail:

    ; --- CHR pattern windows via $8000-$B800: banks 1..8 -> $81..$88 ---
    LDA #$01
    STA $8000
    LDA #$02
    STA $8800
    LDA #$03
    STA $9000
    LDA #$04
    STA $9800
    LDA #$05
    STA $a000
    LDA #$06
    STA $a800
    LDA #$07
    STA $b000
    LDA #$08
    STA $b800

    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$81
    JSR expectPpu
    BEQ chrP0
    JMP chrFail
chrP0:
    LDA #$04
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$82
    JSR expectPpu
    BEQ chrP1
    JMP chrFail
chrP1:
    LDA #$08
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$83
    JSR expectPpu
    BEQ chrP2
    JMP chrFail
chrP2:
    LDA #$0c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$84
    JSR expectPpu
    BEQ chrP3
    JMP chrFail
chrP3:
    LDA #$10
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$85
    JSR expectPpu
    BEQ chrP4
    JMP chrFail
chrP4:
    LDA #$14
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$86
    JSR expectPpu
    BEQ chrP5
    JMP chrFail
chrP5:
    LDA #$18
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$87
    JSR expectPpu
    BEQ chrP6
    JMP chrFail
chrP6:
    LDA #$1c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$88
    JSR expectPpu
    BEQ chrP7
    JMP chrFail
chrP7:
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- internal 128-byte sound RAM: clear all bytes with auto-increment ---
    LDA #$80
    STA $F800
    LDX #$80
    LDA #$00
clearSoundRam:
    STA $4800
    DEX
    BNE clearSoundRam

    ; waveform at $00-$07: 16 nibbles 0..15, low nibble first
    LDA #$80
    STA $F800
    LDX #$00
writeWave:
    LDA waveTable,X
    STA $4800
    INX
    CPX #$08
    BNE writeWave

    ; channel 1 registers at $40-$47: freq $4000, length 16 samples,
    ; wave address $00, volume 15
    LDA #$c0
    STA $F800
    LDX #$00
writeChan1:
    LDA chan1Table,X
    STA $4800
    INX
    CPX #$08
    BNE writeChan1

    ; $7F: C=7 enables all channels (only channel 1 has volume 15);
    ; channel 8 volume bits are 0
    LDA #$ff
    STA $F800
    LDA #$70
    STA $4800

    ; read back waveform, channel 1 registers and $7F
    LDA #$80
    STA $F800
    LDX #$00
readWave:
    LDA $4800
    CMP waveTable,X
    BNE wavFail
    INX
    CPX #$08
    BNE readWave
    LDA #$c0
    STA $F800
    LDX #$00
readChan1:
    LDA $4800
    CMP chan1Table,X
    BNE wavFail
    INX
    CPX #$08
    BNE readChan1
    LDA #$ff
    STA $F800
    LDA $4800
    CMP #$70
    BNE wavFail
    LDA #$01
    STA wavetableRamOk
wavFail:

    ; --- enable Namco audio (bit 6 of $E000 = 0) and select PRG bank 0 ---
    LDA #$00
    STA $E000
    LDA #$01
    STA audioWritten

    ; --- IRQ counter: $5000=$E0, $5800=$FF -> counter $7FE0, enable;
    ;     reaching $7FFF trips one IRQ; handler writes $5800=0 to ack ---
    LDA #$e0
    STA $5000
    LDA #$00
    STA irqCount
    CLI
    LDA #$ff
    STA $5800
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE done
    LDA #$01
    STA irqOk
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $5800
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

expectPpu:
    JSR readPpuByte
    STX temp
    CMP temp
    RTS

waveTable:
    .byte $10, $32, $54, $76, $98, $ba, $dc, $fe
chan1Table:
    .byte $00, $00, $40, $00, $f0, $00, $00, $0f

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

function buildFixedLastBankPrg(image, bankCount, signatureBase) {
  const bankSize = 8192;
  if (image.length !== bankSize) {
    throw new Error(`fixed-bank PRG image is ${image.length} bytes, expected ${bankSize}`);
  }
  const prg = new Uint8Array(bankCount * bankSize);
  for (let bank = 0; bank < bankCount - 1; bank++) {
    prg.fill((signatureBase + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  prg.set(image, (bankCount - 1) * bankSize);
  return prg;
}

function buildSignatureChrRom(banks, signatureBase) {
  const chr = new Uint8Array(banks * 1024);
  for (let bank = 0; bank < banks; bank++) {
    chr.fill((signatureBase + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

/** 128 KiB CHR-ROM for mapper 22 VRC2a: 128 x 1 KiB banks marked $80+bank. */
export function buildMapper22ChrRom() {
  return buildSignatureChrRom(128, 0x80);
}

/**
 * Shared VRC2 self-test source for VRC2a (mapper 22), VRC2b (23.3) and
 * VRC2c (25.3). `swapped` selects the A0/A1-swapped register map, `chrShift`
 * the VRC2a >>1 CHR bank wiring, and `aux` the board-specific $6000 test.
 */
function buildVrc2TestSource({ swapped, shifted, aux }) {
  const groupBase = (index) => 0xb000 + Math.floor(index / 2) * 0x1000;
  const lowAddr = (index) => {
    const base = groupBase(index);
    return base + (swapped ? (index & 1) : ((index & 1) * 2));
  };
  const highAddr = (index) => {
    const base = groupBase(index);
    return base + (swapped ? 2 + (index & 1) : 1 + ((index & 1) * 2));
  };
  const rawBanks = shifted
    ? [0x03, 0x05, 0x07, 0x09, 0x43, 0x83, 0xab, 0xff]
    : [0x01, 0x02, 0x03, 0x04, 0x11, 0x21, 0x2f, 0x3f];
  const expectedBanks = shifted
    ? rawBanks.map((raw) => (raw >> 1) & 0xff)
    : rawBanks.slice();
  let chrWrites = '';
  for (let i = 0; i < rawBanks.length; i++) {
    const raw = rawBanks[i];
    chrWrites += `    LDA #$${(raw & 0x0f).toString(16).padStart(2, '0')}\n`;
    chrWrites += `    STA $${lowAddr(i).toString(16)}\n`;
    chrWrites += `    LDA #$${((raw >> 4) & 0x0f).toString(16).padStart(2, '0')}\n`;
    chrWrites += `    STA $${highAddr(i).toString(16)}\n`;
  }
  let chrChecks = '';
  for (let i = 0; i < expectedBanks.length; i++) {
    const expected = (0x80 + expectedBanks[i]) & 0xff;
    const ppuHigh = (i * 4) & 0xff;
    chrChecks += `    LDA #$${ppuHigh.toString(16).padStart(2, '0')}\n`;
    chrChecks += '    STA ppuAddrHi\n';
    chrChecks += '    LDA #$00\n';
    chrChecks += '    STA ppuAddrLo\n';
    chrChecks += `    LDX #$${expected.toString(16).padStart(2, '0')}\n`;
    chrChecks += '    JSR expectPpu\n';
    chrChecks += `    BEQ chrP${i}\n`;
    chrChecks += '    JMP chrFail\n';
    chrChecks += `chrP${i}:\n`;
  }
  let auxTest;
  if (aux === 'latch') {
    auxTest = `    LDA #$01
    STA $6000
    LDA $6000
    AND #$01
    CMP #$01
    BNE auxFail
    LDA #$00
    STA $6000
    LDA $6000
    AND #$01
    BNE auxFail
`;
  } else if (aux === 'ram') {
    auxTest = `    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE auxFail
    LDA #$a5
    STA $7fff
    LDA $7fff
    CMP #$a5
    BNE auxFail
`;
  } else {
    auxTest = `    LDA #$01
    STA $6000
    LDA $6000
    AND #$01
    BNE auxFail
`;
  }
  const rawText = shifted
    ? `    ; VRC2a CHR outputs drop written bit 0: raw values 03/05/07/09/43/83/AB/FF
    ; select 1 KiB banks 01/02/03/04/21/41/55/7F.`
    : '    ; VRC2 CHR banks 01/02/03/04/11/21/2F/3F in the eight 1 KiB windows.';
  return `
; ---------------------------------------------------------------
; PolyCore VRC2 variant test ROM - original homebrew (CC0-1.0)
;
; - 256 KiB PRG (32 x 8 KiB, banks 0-30 signature $40+bank, bank 31
;   code/vectors at $E000-$FFFF), CHR signatures $80+bank, vertical header
; - Tests PRG banks $02/$12/$05 and fixed bank $5E at $C000
; - Tests all eight CHR 1 KiB windows, vertical/horizontal mirroring with
;   bit 1 ignored, and the board-specific $6000/$7FFF behavior
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 mirrorOk, $04 auxOk, $05 lastChr
; ---------------------------------------------------------------
.equ fixedBank   $00
.equ prgOk       $01
.equ chrOk       $02
.equ mirrorOk    $03
.equ auxOk       $04
.equ lastChr     $05
.equ ppuAddrHi   $20
.equ ppuAddrLo   $21
.equ ppuValue    $22
.equ temp        $23

.org $E000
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; --- fixed bank at $C000 ---
    LDA $C000
    STA fixedBank
    CMP #$5e
    BNE prgFail

    ; --- PRG regs: $8000 banks $02/$12, $A000 bank $05 ---
    LDA #$02
    STA $8000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$12
    STA $8000
    LDA $8000
    CMP #$52
    BNE prgFail
    LDA #$00
    STA $8000
    LDA #$05
    STA $A000
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$00
    STA $A000
    LDA #$01
    STA prgOk
prgFail:

    ; --- board-specific memory/latch path ---
${auxTest}    LDA #$01
    STA auxOk
auxFail:

    ; --- CHR banking ---
${rawText}
${chrWrites}
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
${chrChecks}    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- mirroring: write $2000=$11 and $2400=$22 ---
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$11
    STA ppuValue
    JSR writePpuByte
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$22
    STA ppuValue
    JSR writePpuByte

    ; vertical ($9000=0): 2000=11, 2800=11, 2400=22, 2C00=22
    LDA #$00
    STA $9000
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m0a
    JMP mirrorFail
m0a:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m0b
    JMP mirrorFail
m0b:
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m0c
    JMP mirrorFail
m0c:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m0d
    JMP mirrorFail
m0d:
    ; horizontal ($9000=1): 2000=11, 2400=11, 2800=22, 2C00=22
    LDA #$01
    STA $9000
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m1a
    JMP mirrorFail
m1a:
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m1b
    JMP mirrorFail
m1b:
    LDA #$2c
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$22
    JSR expectPpu
    BEQ m1c
    JMP mirrorFail
m1c:
    ; bit 1 ignored: $9000=2 selects vertical, $9000=3 horizontal
    LDA #$02
    STA $9000
    LDA #$28
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m2a
    JMP mirrorFail
m2a:
    LDA #$03
    STA $9000
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$11
    JSR expectPpu
    BEQ m3a
    JMP mirrorFail
m3a:
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- audio-NA marker for compatibility runners ---
done:
    JMP done

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

expectPpu:
    JSR readPpuByte
    STX temp
    CMP temp
    RTS

nmi:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;
}

/** Build the mapper 22 (VRC2a) test ROM: 256 KiB PRG, 128 KiB CHR. */
export function buildMapper22Rom() {
  const source = buildVrc2TestSource({ swapped: true, shifted: true, aux: 'openbus' });
  const { image } = assemble6502(source, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 32, 0x40);
  return buildInesRom(prg, buildMapper22ChrRom(), 22, true);
}

/** Build the VRC2b (mapper 23, NES 2.0 submapper 3) test ROM. */
export function buildVrc2bRom() {
  const source = buildVrc2TestSource({ swapped: false, shifted: false, aux: 'latch' });
  const { image } = assemble6502(source, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 32, 0x40);
  return buildNes2RomWithSubmapper(prg, buildSignatureChrRom(64, 0x80), 23, 3, true, 0);
}

/** Build the VRC2c (mapper 25, NES 2.0 submapper 3) test ROM with 8 KiB PRG RAM. */
export function buildVrc2cRom() {
  const source = buildVrc2TestSource({ swapped: true, shifted: false, aux: 'ram' });
  const { image } = assemble6502(source, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 32, 0x40);
  return buildNes2RomWithSubmapper(prg, buildSignatureChrRom(64, 0x80), 25, 3, true, 8192);
}

/** CHR-ROM split into `bankSize` byte banks, each filled with $80+bank. */
function buildSignatureChrBanks(banks, bankSize, signatureBase = 0x80) {
  const chr = new Uint8Array(banks * bankSize);
  for (let bank = 0; bank < banks; bank++) {
    chr.fill((signatureBase + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  return chr;
}

/** 16 KiB PRG banks: uniform signature per bank, full 16 KiB code in the last bank. */
function buildFixedLastFull16kBankPrg(image, bankCount, signatureBase) {
  const bankSize = 16384;
  if (image.length !== bankSize) {
    throw new Error(`fixed-bank 16 KiB PRG image is ${image.length} bytes, expected 16384`);
  }
  const prg = new Uint8Array(bankCount * bankSize);
  for (let bank = 0; bank < bankCount - 1; bank++) {
    prg.fill((signatureBase + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  prg.set(image, (bankCount - 1) * bankSize);
  return prg;
}

/** 128 KiB CHR-ROM for mapper 75 VRC1: 32 x 4 KiB banks marked $80+bank. */
export function buildVrc1ChrRom() {
  return buildSignatureChrBanks(32, 4096, 0x80);
}

function buildVrc1TestSource() {
  const hex = (value) => value.toString(16).padStart(2, '0');
  const ppuCheck = (hi, lo, expected) => `    LDA #$${hex(hi)}
    STA ppuAddrHi
    LDA #$${hex(lo)}
    STA ppuAddrLo
    LDX #$${hex(expected)}
    JSR checkPpu
`;
  return `
; ---------------------------------------------------------------
; PolyCore Konami VRC1 (iNES mapper 75) test ROM - original homebrew (CC0-1.0)
;
; - 128 KiB PRG (16 x 8 KiB, banks 0-14 signature $40+bank, bank 15
;   code/vectors at $E000-$FFFF), 128 KiB CHR (32 x 4 KiB marked $80+bank),
;   vertical header mirroring
; - Tests PRG banks $02/$05/$07 in the three switchable windows and the
;   fixed last bank at $E000
; - Tests 4 KiB CHR windows with the high bits from $9000 (bits 1/2) and
;   the low nibbles from $E000/$F000 (5-bit banks up to 31)
; - Tests mirroring bit 0 ($9000) vertical/horizontal while the CHR high
;   bits stay set
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 mirrorOk, $04 lastChr ($9A)
; ---------------------------------------------------------------
.equ fixedBank   $00
.equ prgOk       $01
.equ chrOk       $02
.equ mirrorOk    $03
.equ lastChr     $04
.equ ppuAddrHi   $20
.equ ppuAddrLo   $21
.equ ppuValue    $22
.equ temp        $23
.equ error       $2f

.org $E000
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; --- PRG banking ---
    LDA #$00
    STA error
    LDA fixedMarker
    STA fixedBank
    LDX #$5e
    JSR checkA
    LDA $8000
    LDX #$40
    JSR checkA
    LDA #$02
    STA $8000
    LDA $8000
    LDX #$42
    JSR checkA
    LDA #$05
    STA $A000
    LDA $A000
    LDX #$45
    JSR checkA
    LDA #$07
    STA $C000
    LDA $C000
    LDX #$47
    JSR checkA
    LDA #$ff
    STA $B000
    STA $D000
    LDA $8000
    LDX #$42
    JSR checkA
    LDA $A000
    LDX #$45
    JSR checkA
    LDA $C000
    LDX #$47
    JSR checkA
    LDA fixedMarker
    LDX #$5e
    JSR checkA
    LDA error
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR banking: low nibbles at $E000/$F000, high bits in $9000 bits 1/2 ---
    LDA #$00
    STA error
    LDA #$03
    STA $E000
    LDA #$05
    STA $F000
    LDA #$00
    STA $9000
${ppuCheck(0x00, 0x00, 0x83)}${ppuCheck(0x0f, 0xff, 0x83)}${ppuCheck(0x10, 0x00, 0x85)}${ppuCheck(0x1f, 0xff, 0x85)}    ; bit 1 sets the high bit of the $0000 window only
    LDA #$02
    STA $9000
${ppuCheck(0x00, 0x00, 0x93)}${ppuCheck(0x0f, 0xff, 0x93)}${ppuCheck(0x10, 0x00, 0x85)}    ; bit 2 sets the high bit of the $1000 window only
    LDA #$04
    STA $9000
${ppuCheck(0x00, 0x00, 0x83)}${ppuCheck(0x10, 0x00, 0x95)}${ppuCheck(0x1f, 0xff, 0x95)}    ; both high bits
    LDA #$06
    STA $9000
${ppuCheck(0x00, 0x00, 0x93)}${ppuCheck(0x10, 0x00, 0x95)}    ; low nibbles are masked and keep the high bits
    LDA #$ff
    STA $E000
    LDA #$fa
    STA $F000
${ppuCheck(0x00, 0x00, 0x9f)}${ppuCheck(0x10, 0x00, 0x9a)}    STA lastChr
    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- mirroring: $9000 bit 0 (0 vertical, 1 horizontal) with CHR high bits ---
    LDA #$00
    STA error
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$11
    STA ppuValue
    JSR writePpuByte
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$22
    STA ppuValue
    JSR writePpuByte
    ; $9000 = $06: vertical, both CHR high bits still set (CHR0 bank 31)
${ppuCheck(0x28, 0x00, 0x11)}${ppuCheck(0x2c, 0x00, 0x22)}${ppuCheck(0x00, 0x00, 0x9f)}    ; $9000 = $07: horizontal, CHR high bits unchanged
    LDA #$07
    STA $9000
${ppuCheck(0x20, 0x00, 0x11)}${ppuCheck(0x24, 0x00, 0x11)}${ppuCheck(0x28, 0x00, 0x22)}${ppuCheck(0x2c, 0x00, 0x22)}${ppuCheck(0x00, 0x00, 0x9f)}    ; $9000 = $00: vertical again and both CHR high bits cleared
    LDA #$00
    STA $9000
${ppuCheck(0x28, 0x00, 0x11)}${ppuCheck(0x2c, 0x00, 0x22)}${ppuCheck(0x00, 0x00, 0x8f)}    LDA error
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
done:
    JMP done

fixedMarker:
    .byte $5e

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

checkA:
    STX temp
    CMP temp
    BEQ checkAOk
    LDA #$01
    STA error
checkAOk:
    RTS

checkPpu:
    STX temp
    JSR readPpuByte
    CMP temp
    BEQ checkPpuOk
    LDA #$01
    STA error
checkPpuOk:
    RTS

nmi:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;
}

/** Build the mapper 75 (VRC1) test ROM: 128 KiB PRG, 128 KiB CHR. */
export function buildVrc1Rom() {
  const { image } = assemble6502(buildVrc1TestSource(), { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildVrc1ChrRom(), 75, true);
}

/** 128 KiB CHR-ROM for mapper 78 Irem: 16 x 8 KiB banks marked $80+bank. */
export function buildIremChrRom() {
  return buildSignatureChrBanks(16, 8192, 0x80);
}

function buildIremTestSource() {
  const hex = (value) => value.toString(16).padStart(2, '0');
  const ppuCheck = (hi, lo, expected) => `    LDA #$${hex(hi)}
    STA ppuAddrHi
    LDA #$${hex(lo)}
    STA ppuAddrLo
    LDX #$${hex(expected)}
    JSR checkPpu
`;
  return `
; ---------------------------------------------------------------
; PolyCore Irem (iNES mapper 78, Holy Diver board) test ROM - original homebrew (CC0-1.0)
;
; - NES 2.0 mapper 78 submapper 3 (Holy Diver): 128 KiB PRG (8 x 16 KiB,
;   banks 0-6 signature $40+bank, bank 7 code at $C000-$FFFF), 128 KiB CHR
;   (16 x 8 KiB marked $80+bank), horizontal reset mirroring
; - Bank select at $8000-$FFFF with bus conflicts: CCCC MPPP (PRG bits
;   0-2, mirroring bit 3, CHR bits 4-7); writes use busSafe (ROM byte $FF)
; - Tests PRG banks 2/5/3 at $8000 and the fixed last bank at $C000
; - Tests CHR 8 KiB banks 5/10/15 and PRG bits in the same write
; - Tests Holy Diver mirroring: bit 3 0 = horizontal, 1 = vertical
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 mirrorOk, $04 lastChr ($8F)
; ---------------------------------------------------------------
.equ fixedBank   $00
.equ prgOk       $01
.equ chrOk       $02
.equ mirrorOk    $03
.equ lastChr     $04
.equ ppuAddrHi   $20
.equ ppuAddrLo   $21
.equ ppuValue    $22
.equ temp        $23
.equ error       $2f

.org $C000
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; --- PRG banking through the bus-conflict-safe register write ---
    LDA #$00
    STA error
    LDA fixedMarker
    STA fixedBank
    LDX #$5e
    JSR checkA
    LDA $8000
    LDX #$40
    JSR checkA
    LDA #$02
    STA busSafe
    LDA $8000
    LDX #$42
    JSR checkA
    LDA #$05
    STA busSafe
    LDA $8000
    LDX #$45
    JSR checkA
    LDA #$03
    STA busSafe
    LDA $8000
    LDX #$43
    JSR checkA
    LDA fixedMarker
    LDX #$5e
    JSR checkA
    LDA error
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR banking: bits 4-7 select the 8 KiB CHR bank ---
    LDA #$00
    STA error
    LDA #$50
    STA busSafe
${ppuCheck(0x00, 0x00, 0x85)}${ppuCheck(0x1f, 0xff, 0x85)}    LDA #$a0
    STA busSafe
${ppuCheck(0x00, 0x00, 0x8a)}${ppuCheck(0x1f, 0xff, 0x8a)}    ; CHR bank 15 and PRG bank 3 (bits 0-2) in the same write
    LDA #$f3
    STA busSafe
    LDA $8000
    LDX #$43
    JSR checkA
${ppuCheck(0x00, 0x00, 0x8f)}    STA lastChr
    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- mirroring: Holy Diver bit 3 (0 horizontal, 1 vertical) ---
    LDA #$00
    STA error
    LDA #$08
    STA busSafe
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$11
    STA ppuValue
    JSR writePpuByte
    LDA #$24
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$22
    STA ppuValue
    JSR writePpuByte
    LDA #$00
    STA busSafe
${ppuCheck(0x20, 0x00, 0x11)}${ppuCheck(0x24, 0x00, 0x11)}${ppuCheck(0x28, 0x00, 0x22)}${ppuCheck(0x2c, 0x00, 0x22)}    LDA #$08
    STA busSafe
${ppuCheck(0x20, 0x00, 0x11)}${ppuCheck(0x24, 0x00, 0x22)}${ppuCheck(0x28, 0x00, 0x11)}${ppuCheck(0x2c, 0x00, 0x22)}    LDA error
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
done:
    JMP done

fixedMarker:
    .byte $5e
busSafe:
    .byte $ff, $ff, $ff, $ff

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

checkA:
    STX temp
    CMP temp
    BEQ checkAOk
    LDA #$01
    STA error
checkAOk:
    RTS

checkPpu:
    STX temp
    JSR readPpuByte
    CMP temp
    BEQ checkPpuOk
    LDA #$01
    STA error
checkPpuOk:
    RTS

nmi:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word reset
`;
}

/** Build the mapper 78 (Irem, NES 2.0 submapper 3 Holy Diver) test ROM. */
export function buildIremRom() {
  const { image } = assemble6502(buildIremTestSource(), { origin: 0xc000, fill: 0xff });
  const prg = buildFixedLastFull16kBankPrg(image, 8, 0x40);
  return buildNes2RomWithSubmapper(prg, buildIremChrRom(), 78, 3, false, 0);
}

/** BNROM (iNES mapper 34 NES 2.0 submapper 2) test source. */
function buildBnromTestSource() {
  return `
; ---------------------------------------------------------------
; PolyCore BNROM (iNES mapper 34, NES 2.0 submapper 2) test ROM - original homebrew (CC0-1.0)
;
; - NES 2.0 mapper 34 submapper 2 (BNROM): 128 KiB PRG (4 x 32 KiB,
;   marker $40+bank at $8000, identical code at $C000-$FFFF), 8 KiB CHR RAM,
;   vertical mirroring
; - Writes to $8000-$FFFF latch (write AND PRG-ROM byte) & $03; AND-type
;   bus conflicts
; - Tests bus-conflict-safe table writes (bank bytes equal the value) and
;   conflicting writes (bank marker $40/$41 masks the written value)
; - Tests unbanked CHR RAM via PPU $2006/$2007 at $0000 and $1FFF
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 conflictOk,
;   $03 chrOk
; ---------------------------------------------------------------
.equ fixedBank  $00
.equ prgOk      $01
.equ conflictOk $02
.equ chrOk      $03

.org $C000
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA fixedMarker
    STA fixedBank

    ; --- PRG banking with bus-conflict-safe table writes ---
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA #$01
    STA busSafe+1
    LDA $8000
    CMP #$41
    BNE prgFail
    LDA #$02
    STA busSafe+2
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$03
    STA busSafe+3
    LDA $8000
    CMP #$43
    BNE prgFail
    LDA #$00
    STA busSafe+0
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- AND bus conflicts: $8000 holds $40+bank ---
    LDA #$03
    STA $8000           ; bank 0: $03 & $40 = 0, stays bank 0
    LDA $8000
    CMP #$40
    BNE conflictFail
    LDA #$01
    STA busSafe+1
    LDA #$03
    STA $8000           ; bank 1: $03 & $41 = 1, stays bank 1
    LDA $8000
    CMP #$41
    BNE conflictFail
    LDA #$02
    STA $8000           ; bank 1: $02 & $41 = 0, switches to bank 0
    LDA $8000
    CMP #$40
    BNE conflictFail
    LDA #$01
    STA conflictOk
conflictFail:

    ; --- unbanked 8 KiB CHR RAM at PPU $0000 and $1FFF ---
    LDA #$00
    STA $2006
    STA $2006
    LDA #$5A
    STA $2007
    LDA #$1F
    STA $2006
    LDA #$FF
    STA $2006
    LDA #$A5
    STA $2007
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$5A
    BNE chrFail
    LDA #$1F
    STA $2006
    LDA #$FF
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$A5
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

done:
    JMP done

fixedMarker:
    .byte $5e
busSafe:
    .byte $00, $01, $02, $03

nmi:
    RTI
irq:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;
}

function buildBnromPrg(image) {
  const bankSize = 32768;
  if (image.length !== 16384) {
    throw new Error(`BNROM code image is ${image.length} bytes, expected 16384`);
  }
  const prg = new Uint8Array(4 * bankSize);
  prg.fill(0xff);
  for (let bank = 0; bank < 4; bank++) {
    prg[bank * bankSize] = (0x40 + bank) & 0xff;
    prg.set(image, bank * bankSize + 0x4000);
  }
  return prg;
}

/** Build the mapper 34 NES 2.0 submapper 2 (BNROM) test ROM. */
export function buildBnromRom() {
  const { image } = assemble6502(buildBnromTestSource(), { origin: 0xc000, fill: 0xff });
  return buildNes2RomWithSubmapper(buildBnromPrg(image), new Uint8Array(0), 34, 2, true, 0);
}

/** AVE NINA-03/06 (iNES mapper 79) test source. */
function buildNina03TestSource() {
  const hex = (value) => value.toString(16).padStart(2, '0');
  const ppuCheck = (hi, lo, expected) => `    LDA #$${hex(hi)}
    STA ppuAddrHi
    LDA #$${hex(lo)}
    STA ppuAddrLo
    LDX #$${hex(expected)}
    JSR checkPpu
`;
  return `
; ---------------------------------------------------------------
; PolyCore NINA-03/06 (iNES mapper 79) test ROM - original homebrew (CC0-1.0)
;
; - iNES mapper 79 (AVE NINA-03/06): 64 KiB PRG (2 x 32 KiB, marker
;   $50+bank at $8000, identical code at $C000-$FFFF), 64 KiB CHR
;   (8 x 8 KiB marked $80+bank), vertical mirroring
; - Register addresses matching (address & $E100) == $4100, data ....PCCC:
;   bit 3 = 32 KiB PRG bank, bits 0-2 = 8 KiB CHR bank; no bus conflicts
; - Tests bank switches via $5F00/$4500/$4300/$4100 and invalid addresses
;   ($4000/$4200/$5E00/$6000) that must not change the latch
; - Tests the $8000-$FFFF compatibility latch: same bits latched with AND
;   bus conflicts (write AND PRG-ROM byte)
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 conflictOk, $04 lastChr ($86)
; ---------------------------------------------------------------
.equ fixedBank  $00
.equ prgOk      $01
.equ chrOk      $02
.equ conflictOk $03
.equ lastChr    $04
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ error      $2f

.org $C000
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA fixedMarker
    STA fixedBank

    ; --- hardware register in expansion space: .... PCCC ---
    LDA $8000
    CMP #$50
    BNE prgFail
    LDA #$0b
    STA $5F00           ; PRG bank 1, CHR bank 3
    LDA $8000
    CMP #$51
    BNE prgFail
    LDA #$05
    STA $4500           ; PRG bank 0, CHR bank 5
    LDA $8000
    CMP #$50
    BNE prgFail
    ; Invalid register addresses must not change the latch.
    LDA #$09
    STA $4000
    STA $4200
    STA $5E00
    STA $6000
    LDA $8000
    CMP #$50
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR banks via PPU $2007 ---
    LDA #$00
    STA error
${ppuCheck(0x00, 0x00, 0x85)}${ppuCheck(0x1f, 0xff, 0x85)}    LDA #$0f
    STA $4300           ; PRG bank 1, CHR bank 7
    LDA $8000
    CMP #$51
    BNE chrFail
${ppuCheck(0x00, 0x00, 0x87)}${ppuCheck(0x1f, 0xff, 0x87)}    LDA #$00
    STA $4100
    LDA $8000
    CMP #$50
    BNE chrFail
${ppuCheck(0x00, 0x00, 0x80)}    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- $8000-$FFFF compatibility latch with AND bus conflicts ---
    LDA #$00
    STA error
    LDA #$ff
    STA safeByte        ; $FF & $02 = $02: PRG 0, CHR 2
${ppuCheck(0x00, 0x00, 0x82)}    LDA #$03
    STA conflictFour    ; $03 & $04 = $00: PRG 0, CHR 0
${ppuCheck(0x00, 0x00, 0x80)}    LDA #$07
    STA conflictSix     ; $07 & $06 = $06: PRG 0, CHR 6
${ppuCheck(0x00, 0x00, 0x86)}    LDA #$0b
    STA fullFF          ; $0B & $FF = $0B: PRG 1, CHR 3
    LDA $8000
    CMP #$51
    BNE conflictFail
${ppuCheck(0x00, 0x00, 0x83)}    LDA #$00
    STA $4300           ; back via the real register: PRG 0, CHR 0
    LDA $8000
    CMP #$50
    BNE conflictFail
${ppuCheck(0x00, 0x00, 0x80)}    LDA error
    BNE conflictFail
    LDA #$01
    STA conflictOk
conflictFail:
    LDA #$86
    STA lastChr

done:
    JMP done

fixedMarker:
    .byte $5e
safeByte:
    .byte $02
conflictFour:
    .byte $04
conflictSix:
    .byte $06
fullFF:
    .byte $ff

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

checkPpu:
    STX temp
    JSR readPpuByte
    CMP temp
    BEQ checkPpuOk
    LDA #$01
    STA error
checkPpuOk:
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
}

function buildNina03Prg(image) {
  const bankSize = 32768;
  if (image.length !== 16384) {
    throw new Error(`NINA-03/06 code image is ${image.length} bytes, expected 16384`);
  }
  const prg = new Uint8Array(2 * bankSize);
  prg.fill(0xff);
  for (let bank = 0; bank < 2; bank++) {
    prg[bank * bankSize] = (0x50 + bank) & 0xff;
    prg.set(image, bank * bankSize + 0x4000);
  }
  return prg;
}

/** 64 KiB CHR-ROM for mapper 79 NINA-03/06: 8 x 8 KiB banks marked $80+bank. */
export function buildNina03ChrRom() {
  return buildSignatureChrBanks(8, 8192, 0x80);
}

/** Build the mapper 79 (AVE NINA-03/06) test ROM. */
export function buildNina03Rom() {
  const { image } = assemble6502(buildNina03TestSource(), { origin: 0xc000, fill: 0xff });
  return buildInesRom(buildNina03Prg(image), buildNina03ChrRom(), 79, true);
}

/** 64 KiB CHR-ROM for mapper 23 VRC4: 64 x 1 KiB banks marked $80+bank. */
export function buildVrc4ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the VRC2/VRC4 (iNES mapper 23) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildVrc4Rom() {
  const { image } = assemble6502(VRC4_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildVrc4ChrRom(), 23, true);
}

/** 64 KiB CHR-ROM for mapper 24 VRC6: 64 x 1 KiB banks marked $80+bank. */
export function buildVrc6ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the VRC6a (iNES mapper 24) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildVrc6Rom() {
  const { image } = assemble6502(VRC6_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x50);
  return buildInesRom(prg, buildVrc6ChrRom(), 24, true);
}

/** 64 KiB CHR-ROM for mapper 19 Namco 163: 64 x 1 KiB banks marked $80+bank. */
export function buildNamco163ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Namco 163 (iNES mapper 19) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildNamco163Rom() {
  const { image } = assemble6502(NAMCO163_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x60);
  return buildInesRom(prg, buildNamco163ChrRom(), 19, true);
}

/**
 * Source for the NES 2.0 mapper 19 submapper 5 ROM: programs all eight
 * Namco 163 wavetable channels with different frequencies and volume 15,
 * then verifies readback and that the channel 8 phase counter advances.
 * Zero-page markers: $00 setupOk, $01 clockedOk, $02 channelCount (8),
 * $03 audioWritten.
 */
function buildNamco163EightChannelSource() {
  const waveBytes = [0x10, 0x32, 0x54, 0x76, 0x98, 0xba, 0xdc, 0xfe];
  const channelBytes = [];
  for (let ch = 0; ch < 8; ch++) {
    const freq = 0x004000 + ch * 0x002000;
    channelBytes.push(
      0x00, // frequency low
      0x00, // phase low
      (freq >> 8) & 0xff, // frequency mid
      0x00, // phase mid
      0xfc | ((freq >> 16) & 0x03), // length 4, frequency high
      0x00, // phase high
      0x00, // wave address 0
      ch === 7 ? 0x7f : 0x0f, // volume 15; $7F also sets C=7 (8 channels)
    );
  }
  const hex = (value) => `$${(value & 0xff).toString(16).padStart(2, '0')}`;
  return `
; ---------------------------------------------------------------
; PolyCore Namco 163 8-channel test ROM - original homebrew (CC0-1.0)
;
; - NES 2.0 mapper 19 submapper 5 (Namco 163, +18-19.5 dB mix),
;   128 KiB PRG (16 x 8 KiB, fixed bank 15 + code), 64 KiB CHR,
;   vertical mirroring, no external PRG RAM
; - Loads one 16-sample waveform at sound RAM $00-$07 and configures all
;   eight channel register blocks at $40-$7F with distinct 18-bit
;   frequencies, length 4 and volume 15. $7F=7F enables all eight channels.
; - Reads back the 64 channel bytes and polls channel 8 phase mid ($7B)
;   after enabling sound via $E000 bit 6 clear.
; - Zero-page markers: $00 setupOk, $01 clockedOk, $02 channelCount,
;   $03 audioWritten
; ---------------------------------------------------------------
.equ setupOk      $00
.equ clockedOk    $01
.equ channelCount $02
.equ audioWritten $03

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDX #$1F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    ; halt Namco sound while programming internal RAM
    LDA #$40
    STA $E000

    ; clear 128 bytes of sound RAM
    LDA #$80
    STA $F800
    LDX #$80
    LDA #$00
clearSoundRam:
    STA $4800
    DEX
    BNE clearSoundRam

    ; waveform at $00-$07
    LDA #$80
    STA $F800
    LDX #$00
writeWave:
    LDA waveTable,X
    STA $4800
    INX
    CPX #$08
    BNE writeWave

    ; all eight channel register blocks at $40-$7F, auto-increment
    LDA #$c0
    STA $F800
    LDX #$00
writeChannels:
    LDA channelTable,X
    STA $4800
    INX
    CPX #$40
    BNE writeChannels

    ; read back waveform and all 64 channel bytes
    LDA #$80
    STA $F800
    LDX #$00
readWave:
    LDA $4800
    CMP waveTable,X
    BNE setupFail
    INX
    CPX #$08
    BNE readWave
    LDA #$c0
    STA $F800
    LDX #$00
readChannels:
    LDA $4800
    CMP channelTable,X
    BNE setupFail
    INX
    CPX #$40
    BNE readChannels
    LDA #$01
    STA setupOk
setupFail:

    ; channel count from $7F bits 4-6 plus one
    LDA #$7f
    STA $F800
    LDA $4800
    LSR A
    LSR A
    LSR A
    LSR A
    AND #$07
    CLC
    ADC #$01
    STA channelCount

    ; enable sound: PRG bank 0 at $8000, bit 6 clear
    LDA #$00
    STA $E000
    LDA #$01
    STA audioWritten

    ; wait until channel 8 phase mid ($7B) advances after the first slice
    LDA #$7b
    STA $F800
waitClock:
    LDA $4800
    BEQ waitClock
    LDA #$01
    STA clockedOk

done:
    JMP done

waveTable:
    .byte ${waveBytes.map(hex).join(', ')}
channelTable:
${Array.from({ length: 8 }, (_, i) => `    .byte ${channelBytes.slice(i * 8, i * 8 + 8).map(hex).join(', ')}`).join('\n')}

.org $FFFA
    .word reset
    .word reset
    .word reset
`;
}

/** Build the Namco 163 8-channel NES 2.0 submapper 5 ROM. */
export function buildNamco163EightChannelRom() {
  const { image } = assemble6502(buildNamco163EightChannelSource(), { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x70);
  return buildNes2RomWithSubmapper(prg, buildNamco163ChrRom(), 19, 5, true, 0);
}

const MAPPER18_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 18 (Jaleco SS88006) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 18, 256 KiB PRG (32 x 8 KiB, banks 0-30 signature $40+bank,
;   bank 31 code/vectors fixed at $E000-$FFFF), 128 KiB CHR (128 x 1 KiB,
;   signature $80+bank), vertical header mirroring
; - Registers use nibble pairs at $x000/$x001, $x002/$x003 (A2-A11 ignored):
;   PRG0 $8000/$8001 (bank 2 and bank $12 test high nibble), PRG1 $8002/$8003
;   (bank 5), PRG2 $9000/$9001 (bank 6), PRG RAM protect $9002 (enable + write
;   allow), CHR R0-R7 $A000-$D003, IRQ reload nibbles $E000-$E003 (4-bit
;   mode reload = 4), IRQ reload/ack $F000, IRQ control $F001 (%00001001 =
;   4-bit counter + enable), mirroring $F002 (0 H, 1 V, 2 one-screen low,
;   3 one-screen high)
; - PRG RAM test: $9002=$03 write $5A to $6000; $9002=$01 (write-protected)
;   write $A5, readback must stay $5A
; - IRQ test: 4-bit countdown with reload 4; handler writes $F001=0
;   (disable + acknowledge) and increments irqCount
; - Mapper 18 has no expansion audio; $06=1 is the audio-NA marker (only the
;   optional external uPD7756 ADPCM register at $F003 exists, unused here)
; - Zero-page markers: $00 prgOk, $01 prgRamOk, $02 chrOk, $03 mirrorOk,
;   $04 irqCount, $05 irqOk, $06 audioNa, $07 lastChr
;   (expected: $01,$01,$01,$01,$01,$01,$01,$C1)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk       $00
.equ prgRamOk    $01
.equ chrOk       $02
.equ mirrorOk    $03
.equ irqCount    $04
.equ irqOk       $05
.equ audioNa     $06
.equ lastChr     $07
.equ ppuAddrHi   $20
.equ ppuAddrLo   $21
.equ ppuValue    $22
.equ temp        $23
.equ testFailed  $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    LDA #$40
    STA $4017 ; inhibit APU frame IRQ during self-test
    ; Clear 2 KiB RAM ($0000-$07FF).
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG banking: $8000 bank 2 ($42), bank $12 ($52 high nibble),
    ;     $A000 bank 5 ($45), $C000 bank 6 ($46) ---
    LDA #$02
    STA $8000
    LDA #$00
    STA $8001
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$02
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$52
    BNE prgFail
    LDA #$05
    STA $8002
    LDA #$00
    STA $8003
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$06
    STA $9000
    LDA #$00
    STA $9001
    LDA $C000
    CMP #$46
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    ; Reset the three PRG bank registers to bank 0.
    LDA #$00
    STA $8000
    STA $8001
    STA $8002
    STA $8003
    STA $9000
    STA $9001

    ; --- PRG RAM enable + write protect ($9002): W=1,R=1 then W=1,R=0 ---
    LDA #$03
    STA $9002
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE ramFail
    LDA #$01
    STA $9002
    LDA #$a5
    STA $6000
    LDA $6000
    CMP #$5a
    BNE ramFail
    LDA #$01
    STA prgRamOk
ramFail:

    ; --- CHR banking: R0=1, R1=2, R2=3, R3=4, R4=$11, R5=$21, R6=$2F, R7=$41 ---
    LDA #$01
    STA $A000
    LDA #$00
    STA $A001
    LDA #$02
    STA $A002
    LDA #$00
    STA $A003
    LDA #$03
    STA $B000
    LDA #$00
    STA $B001
    LDA #$04
    STA $B002
    LDA #$00
    STA $B003
    LDA #$01
    STA $C000
    LDA #$01
    STA $C001
    LDA #$01
    STA $C002
    LDA #$02
    STA $C003
    LDA #$0f
    STA $D000
    LDA #$02
    STA $D001
    LDA #$01
    STA $D002
    LDA #$04
    STA $D003

    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$91
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$af
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$c1
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$c1
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring: vertical=$F002 1, horizontal 0, one-screen low 2, high 3 ---
    LDA #$01
    STA $F002
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt

    ; Vertical: 2000/2800=$11, 2400/2C00=$22
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; Horizontal: 2000/2400=$11, 2800/2C00=$22
    LDA #$00
    STA $F002
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; One-screen low: all four read $11
    LDA #$02
    STA $F002
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu

    ; One-screen high: all four read $22
    LDA #$03
    STA $F002
    LDA #$20
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- 4-bit CPU-cycle IRQ: reload=4, control=%00001001 (4-bit + enable) ---
    LDA #$04
    STA $E000
    LDA #$00
    STA $E001
    STA $E002
    STA $E003
    STA $F000
    LDA #$09
    STA $F001
    LDA #$00
    STA irqCount
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:
    ; Mapper 18 has no expansion audio.
    LDA #$01
    STA audioNa
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $F001
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 128 KiB CHR-ROM for mapper 18: 128 x 1 KiB banks marked $80+bank. */
export function buildMapper18ChrRom() {
  return buildSignatureChrRom(128, 0x80);
}

/** Build the mapper 18 (Jaleco SS88006) test ROM: 256 KiB PRG, 128 KiB CHR. */
export function buildMapper18Rom() {
  const { image } = assemble6502(MAPPER18_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 32, 0x40);
  return buildInesRom(prg, buildMapper18ChrRom(), 18, true);
}

const FME7_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 69 (Sunsoft FME-7 / 5B) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 69, 128 KiB PRG (16 x 8 KiB, banks 0-14 signature $40+bank,
;   bank 15 code/vectors fixed at $E000-$FFFF), 64 KiB CHR (64 x 1 KiB,
;   signature $80+bank), vertical header mirroring
; - FME-7 registers: command at $8000-$9FFF, parameter at $A000-$BFFF.
;   Cmd 0-7: CHR banks 1,2,3,4,$11,$21,$2F,$3F; cmd 8: $6000 window
;   $C0 = RAM selected + enabled, bank 0; cmd 9/A/B: PRG banks 2/5/6 at
;   $8000/$A000/$C000; cmd C: mirroring 0 V, 1 H, 2 one-screen low,
;   3 one-screen high; cmd D: IRQ control ($81 = counter + IRQ enable,
;   any write acknowledges); cmd E/F: IRQ counter low/high = $10/$00
; - Sunsoft 5B audio ports: $C000 selects internal register (upper nibble 0),
;   $E000 writes the value. The ROM configures three tones A/B/C
;   (periods $040/$080/$0C0), noise period 31, mixer $18 (tones A/B/C on,
;   noise on C only), fixed volumes A=$0E/B=$0D, envelope enabled on C
;   (period 16, shape $08 = continue/down sawtooth). Audio registers are
;   write-only; audioWritten=$01 marks successful configuration, and the
;   JS tests verify the resulting 5B audioMix/APU mix.
; - Zero-page markers: $00 prgOk, $01 prgRamOk, $02 chrOk, $03 mirrorOk,
;   $04 irqCount, $05 irqOk, $06 audioWritten, $07 lastChr
;   (expected: $01,$01,$01,$01,$01,$01,$01,$BF)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk          $00
.equ prgRamOk       $01
.equ chrOk          $02
.equ mirrorOk       $03
.equ irqCount       $04
.equ irqOk          $05
.equ audioWritten   $06
.equ lastChr        $07
.equ ppuAddrHi      $20
.equ ppuAddrLo      $21
.equ ppuValue       $22
.equ temp           $23
.equ testFailed     $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    LDA #$40
    STA $4017 ; inhibit APU frame IRQ during self-test
    ; Clear 2 KiB RAM ($0000-$07FF).
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG banks: cmd 9/A/B = 2/5/6 -> $42/$45/$46 ---
    LDA #$09
    LDX #$02
    JSR fmeWrite
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$0a
    LDX #$05
    JSR fmeWrite
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$0b
    LDX #$06
    JSR fmeWrite
    LDA $C000
    CMP #$46
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- $6000 window: cmd 8 param $C0 = RAM selected + enabled ---
    LDA #$08
    LDX #$c0
    JSR fmeWrite
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE ramFail
    LDA #$01
    STA prgRamOk
ramFail:

    ; --- CHR banks via cmds 0-7 ---
    LDA #$00
    LDX #$01
    JSR fmeWrite
    LDA #$01
    LDX #$02
    JSR fmeWrite
    LDA #$02
    LDX #$03
    JSR fmeWrite
    LDA #$03
    LDX #$04
    JSR fmeWrite
    LDA #$04
    LDX #$11
    JSR fmeWrite
    LDA #$05
    LDX #$21
    JSR fmeWrite
    LDA #$06
    LDX #$2f
    JSR fmeWrite
    LDA #$07
    LDX #$3f
    JSR fmeWrite

    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$91
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$af
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$bf
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$bf
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring cmd C: 0 V, 1 H, 2 one-screen low, 3 high ---
    LDA #$0c
    LDX #$00
    JSR fmeWrite
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt

    ; Vertical
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; Horizontal
    LDA #$0c
    LDX #$01
    JSR fmeWrite
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; One-screen low
    LDA #$0c
    LDX #$02
    JSR fmeWrite
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu

    ; One-screen high
    LDA #$0c
    LDX #$03
    JSR fmeWrite
    LDA #$20
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- 16-bit CPU-cycle IRQ: counter $0010, cmd D $81 ---
    LDA #$0e
    LDX #$10
    JSR fmeWrite
    LDA #$0f
    LDX #$00
    JSR fmeWrite
    LDA #$00
    STA irqCount
    LDA #$0d
    LDX #$81
    JSR fmeWrite
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:

    ; --- Sunsoft 5B audio setup: tones A/B/C, noise, volumes, envelope ---
    LDA #$00
    LDX #$40
    JSR audioWrite
    LDA #$01
    LDX #$00
    JSR audioWrite
    LDA #$02
    LDX #$80
    JSR audioWrite
    LDA #$03
    LDX #$00
    JSR audioWrite
    LDA #$04
    LDX #$c0
    JSR audioWrite
    LDA #$05
    LDX #$00
    JSR audioWrite
    LDA #$06
    LDX #$1f
    JSR audioWrite
    LDA #$07
    LDX #$18
    JSR audioWrite
    LDA #$08
    LDX #$0e
    JSR audioWrite
    LDA #$09
    LDX #$0d
    JSR audioWrite
    LDA #$0a
    LDX #$1f
    JSR audioWrite
    LDA #$0b
    LDX #$10
    JSR audioWrite
    LDA #$0c
    LDX #$00
    JSR audioWrite
    LDA #$0d
    LDX #$08
    JSR audioWrite
    ; Give the tone/noise/envelope counters a short run before the marker.
    LDY #$20
soundDelay:
    DEY
    BNE soundDelay
    LDA #$01
    STA audioWritten
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$0d
    STA $8000
    LDA #$00
    STA $A000
    PLA
    RTI

fmeWrite:
    STA $8000
    STX $A000
    RTS

audioWrite:
    STA $C000
    STX $E000
    RTS

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR-ROM for mapper 69 FME-7: 64 x 1 KiB banks marked $80+bank. */
export function buildFme7ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Sunsoft FME-7/5B (iNES mapper 69) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildFme7Rom() {
  const { image } = assemble6502(FME7_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildFme7ChrRom(), 69, true);
}

const VRC7_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 85 (Konami VRC7) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 85, 128 KiB PRG (16 x 8 KiB, banks 0-14 signature $40+bank,
;   bank 15 code/vectors fixed at $E000-$FFFF), 64 KiB CHR (64 x 1 KiB,
;   signature $80+bank), vertical header mirroring
; - Register addresses: PRG0 $8000, PRG1 $8008 and $8010 (both VRC7b A3 and
;   VRC7a A4 wirings written), PRG2 $9000; CHR R0-R7 at $A000-$D000 and
;   paired $x008/$x010 for odd registers; mirroring/WRAM/sound-control
;   $E000 (bit 7 WRAM enable, bit 6 sound silence, bits 0-1 mirroring:
;   0 vertical, 1 horizontal, 2 one-screen low, 3 high); VRC IRQ latch
;   $E008 and $E010 = $E0, control $F000 = %00000110 (cycle mode + enable),
;   acknowledge $F008 and $F010
; - On the real VRC7 the FM block has 6 channels (2 operators each) and
;   eight custom-patch registers $00-$07; "8 instruments" refers to the
;   8-byte patch layout per instrument, not 8 channels. This ROM writes a
;   custom patch ($21,$21,$00,$00,$F0,$F0,$0F,$0F: multiplier 1, sustain,
;   fastest attack, 0 dB carrier) and enables all 6 channels via $9010/$9030
;   with the NESdev 6/42-cycle inter-write delays: channels 0-5 use instrument
;   0 (custom) and instruments 1-5, volume 0, octave 4, trigger set
; - Zero-page markers: $00 prgOk, $01 prgRamOk, $02 chrOk, $03 mirrorOk,
;   $04 irqCount, $05 irqOk, $06 audioWritten, $07 audioChannels ($06),
;   $08 lastChr ($BF)
;   (expected: $01,$01,$01,$01,$01,$01,$01,$06,$BF)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk             $00
.equ prgRamOk          $01
.equ chrOk             $02
.equ mirrorOk          $03
.equ irqCount          $04
.equ irqOk             $05
.equ audioWritten      $06
.equ audioChannels     $07
.equ lastChr           $08
.equ ppuAddrHi         $20
.equ ppuAddrLo         $21
.equ ppuValue          $22
.equ temp              $23
.equ testFailed        $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    LDA #$40
    STA $4017 ; inhibit APU frame IRQ during self-test
    ; Clear 2 KiB RAM ($0000-$07FF).
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG banks: $8000=2 ($42), $A000=5 ($45, both wirings), $C000=6 ($46) ---
    LDA #$02
    STA $8000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $8008
    STA $8010
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$06
    STA $9000
    LDA $C000
    CMP #$46
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- PRG RAM via $E000 bit 7 = 1 (vertical, sound not silenced) ---
    LDA #$80
    STA $E000
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE ramFail
    LDA #$01
    STA prgRamOk
ramFail:

    ; --- CHR banks R0-R7 = 1,2,3,4,$11,$21,$2F,$3F (paired writes) ---
    LDA #$01
    STA $A000
    LDA #$02
    STA $A008
    STA $A010
    LDA #$03
    STA $B000
    LDA #$04
    STA $B008
    STA $B010
    LDA #$11
    STA $C000
    LDA #$21
    STA $C008
    STA $C010
    LDA #$2f
    STA $D000
    LDA #$3f
    STA $D008
    STA $D010

    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$91
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$af
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$bf
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$bf
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring via $E000 bits 0-1: V=$80, H=$81, 1low=$82, 1high=$83 ---
    LDA #$80
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt

    ; Vertical
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; Horizontal
    LDA #$81
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; One-screen low
    LDA #$82
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu

    ; One-screen high
    LDA #$83
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- VRC cycle-mode IRQ: latch $E0, control $06, ack $F008/$F010 ---
    LDA #$e0
    STA $E008
    STA $E010
    LDA #$00
    STA irqCount
    LDA #$06
    STA $F000
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:

    ; --- VRC7 FM audio setup: sound enabled (bit 6 = 0) ---
    LDA #$80
    STA $E000
    ; Custom patch registers $00-$07 (sustain, multiplier 1, attack F, level 0).
    LDA #$00
    LDX #$21
    JSR vrc7Write
    LDA #$01
    LDX #$21
    JSR vrc7Write
    LDA #$02
    LDX #$00
    JSR vrc7Write
    LDA #$03
    LDX #$00
    JSR vrc7Write
    LDA #$04
    LDX #$f0
    JSR vrc7Write
    LDA #$05
    LDX #$f0
    JSR vrc7Write
    LDA #$06
    LDX #$0f
    JSR vrc7Write
    LDA #$07
    LDX #$0f
    JSR vrc7Write
    ; Channel frequency low registers $10-$15.
    LDA #$10
    LDX #$80
    JSR vrc7Write
    LDA #$11
    LDX #$90
    JSR vrc7Write
    LDA #$12
    LDX #$a0
    JSR vrc7Write
    LDA #$13
    LDX #$b0
    JSR vrc7Write
    LDA #$14
    LDX #$c0
    JSR vrc7Write
    LDA #$15
    LDX #$d0
    JSR vrc7Write
    ; Instrument/volume registers $30-$35: custom + instruments 1-5, volume 0.
    LDA #$30
    LDX #$00
    JSR vrc7Write
    LDA #$31
    LDX #$10
    JSR vrc7Write
    LDA #$32
    LDX #$20
    JSR vrc7Write
    LDA #$33
    LDX #$30
    JSR vrc7Write
    LDA #$34
    LDX #$40
    JSR vrc7Write
    LDA #$35
    LDX #$50
    JSR vrc7Write
    ; Octave 4, key-on trigger bit set ($20-$25 = $18).
    LDA #$20
    LDX #$18
    JSR vrc7Write
    LDA #$21
    LDX #$18
    JSR vrc7Write
    LDA #$22
    LDX #$18
    JSR vrc7Write
    LDA #$23
    LDX #$18
    JSR vrc7Write
    LDA #$24
    LDX #$18
    JSR vrc7Write
    LDA #$25
    LDX #$18
    JSR vrc7Write
    LDA #$01
    STA audioWritten
    LDA #$06
    STA audioChannels
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $F008
    STA $F010
    PLA
    RTI

; A = internal audio register, X = data; enforces NESdev 6/42-cycle delays.
vrc7Write:
    STA $9010
    NOP
    NOP
    STX $9030
    LDY #$09
vrc7Delay:
    DEY
    BNE vrc7Delay
    RTS

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR-ROM for mapper 85 VRC7: 64 x 1 KiB banks marked $80+bank. */
export function buildVrc7ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Konami VRC7 (iNES mapper 85) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildVrc7Rom() {
  const { image } = assemble6502(VRC7_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildVrc7ChrRom(), 85, true);
}

/** 16 KiB PRG banks: uniform signature per 16 KiB bank, 8 KiB code at $E000. */
function buildFixedLast16kBankPrg(image, bankCount, signatureBase) {
  const bankSize = 16384;
  if (image.length !== 8192) {
    throw new Error(`fixed-bank PRG image is ${image.length} bytes, expected 8192`);
  }
  const prg = new Uint8Array(bankCount * bankSize);
  for (let bank = 0; bank < bankCount; bank++) {
    prg.fill((signatureBase + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  prg.set(image, (bankCount - 1) * bankSize + 8192);
  return prg;
}

/** CHR-ROM whose byte value equals the 1 KiB bank index (for nametable ROM tests). */
function buildUniformChrRom(banks) {
  const chr = new Uint8Array(banks * 1024);
  for (let bank = 0; bank < banks; bank++) {
    chr.fill(bank & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

const BANDAI_FCG_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 16 (Bandai FCG / LZ93D50) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 16, 128 KiB PRG (8 x 16 KiB, banks 0-6 signature $40+bank,
;   bank 7 code/vectors at $E000 with $C000-$DFFF signature $47), 64 KiB CHR
;   (64 x 1 KiB, signature $80+bank), vertical header mirroring
; - LZ93D50 register window $8000-$800F (mapper 16 submapper 0/5):
;   CHR banks 0-7 at $8000-$8007, PRG 16 KiB bank at $8008, mirroring at
;   $8009 (0 V, 1 H, 2 one-screen low, 3 one-screen high), IRQ control
;   $800A (bit 0 enable; write also acknowledges and copies latch),
;   IRQ latch/counter low/high at $800B/$800C (%00010001 = $0011)
; - The 256-byte serial EEPROM ($800D control, $6000 read) is not exercised
;   by this ROM; the mapper JS tests cover EEPROM access and save-state data
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount,
;   $04 irqOk, $05 irqNa (0), $06 lastChr
;   (expected: $01,$01,$01,$01,$01,$00,$BF)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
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
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG 16 KiB bank: 2 -> $42, 5 -> $45, fixed last bank at $C000 = $47 ---
    LDA #$02
    STA $8008
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $8008
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $8008

    ; --- CHR 1 KiB banks: 1,2,3,4,$11,$21,$2F,$3F ---
    LDA #$01
    STA $8000
    LDA #$02
    STA $8001
    LDA #$03
    STA $8002
    LDA #$04
    STA $8003
    LDA #$11
    STA $8004
    LDA #$21
    STA $8005
    LDA #$2f
    STA $8006
    LDA #$3f
    STA $8007

    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$91
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$af
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$bf
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$bf
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring $8009: 0 V, 1 H, 2 one-screen low, 3 high ---
    LDA #$00
    STA $8009
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt

    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    LDA #$01
    STA $8009
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    LDA #$02
    STA $8009
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu

    LDA #$03
    STA $8009
    LDA #$20
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$00
    STA $8009

    ; --- IRQ: latch $0011 via $800B/$800C, enable+reload via $800A=$01 ---
    LDA #$11
    STA $800B
    LDA #$00
    STA $800C
    LDA #$00
    STA irqCount
    LDA #$01
    STA $800A
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $800A ; disable and acknowledge
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 16 Bandai FCG: 64 x 1 KiB banks marked $80+bank. */
export function buildBandaiFcgChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Bandai FCG (iNES mapper 16) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildBandaiFcgRom() {
  const { image } = assemble6502(BANDAI_FCG_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLast16kBankPrg(image, 8, 0x40);
  return buildInesRom(prg, buildBandaiFcgChrRom(), 16, true);
}

const RAMBO1_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 64 (Tengen RAMBO-1) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 64, 128 KiB PRG (16 x 8 KiB, banks 0-14 signature $40+bank,
;   bank 15 code/vectors at $E000), 64 KiB CHR (64 x 1 KiB, signature
;   $80+bank), vertical header mirroring
; - PRG registers $8000 (even bank select) / $8001 (odd data):
;   mode 0 R6=2 ($8000=$42), R7=5 ($A000=$45), RF=6 ($C000=$46);
;   mode 1 (bit 6) R6=3, RF=4 swaps $8000/$C000 -> $44/$45/$43
; - CHR: K=1 full 1 KiB mode (bit 5); R0=1, R1=2, R8=7, R9=8, R2=3,
;   R3=4, R4=5, R5=6 -> PPU $0000/$0400/$0800/$0C00/$1000/$1400/$1800/
;   $1C00 signatures $81/$87/$82/$88/$83/$84/$85/$86
; - Mirroring $A000 even: bit 0 = 0 vertical, 1 horizontal
; - IRQ: latch $C000=8, $C001=1 selects CPU-cycle mode (4-cycle prescaler)
;   and requests reload, $E001 enables; handler disables/acknowledges with
;   $E000; irqCount is expected to be 1
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount,
;   $04 irqOk, $05 irqNa (0), $06 lastChr
;   (expected: $01,$01,$01,$01,$01,$00,$86)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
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
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG mode 0: R6=2, R7=5, RF=6 ---
    LDA #$06
    STA $8000
    LDA #$02
    STA $8001
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$07
    STA $8000
    LDA #$05
    STA $8001
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$0f
    STA $8000
    LDA #$06
    STA $8001
    LDA $C000
    CMP #$46
    BNE prgFail

    ; --- PRG mode 1 (bit 6): R6=3, RF=4 -> $8000=RF=$44, $C000=R6=$43 ---
    LDA #$46
    STA $8000
    LDA #$03
    STA $8001
    LDA #$4f
    STA $8000
    LDA #$04
    STA $8001
    LDA $8000
    CMP #$44
    BNE prgFail
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$43
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$06
    STA $8000
    LDA #$00
    STA $8001
    LDA #$07
    STA $8000
    LDA #$00
    STA $8001
    LDA #$0f
    STA $8000
    LDA #$00
    STA $8001

    ; --- CHR K=1: R0=1, R1=2, R8=7, R9=8, R2=3, R3=4, R4=5, R5=6 ---
    LDA #$20
    STA $8000
    LDA #$01
    STA $8001
    LDA #$21
    STA $8000
    LDA #$02
    STA $8001
    LDA #$28
    STA $8000
    LDA #$07
    STA $8001
    LDA #$29
    STA $8000
    LDA #$08
    STA $8001
    LDA #$22
    STA $8000
    LDA #$03
    STA $8001
    LDA #$23
    STA $8000
    LDA #$04
    STA $8001
    LDA #$24
    STA $8000
    LDA #$05
    STA $8001
    LDA #$25
    STA $8000
    LDA #$06
    STA $8001

    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$87
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$88
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$86
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring $A000 even: 0 vertical, 1 horizontal ---
    LDA #$00
    STA $A000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$01
    STA $A000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- IRQ CPU-cycle mode: latch=8, $C001=1 (mode+reload), $E001 enable ---
    LDA #$08
    STA $C000
    LDA #$00
    STA irqCount
    LDA #$01
    STA $C001
    LDA #$01
    STA $E001
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $E000 ; disable and acknowledge
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 64 RAMBO-1: 64 x 1 KiB banks marked $80+bank. */
export function buildRambo1ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Tengen RAMBO-1 (iNES mapper 64) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildRambo1Rom() {
  const { image } = assemble6502(RAMBO1_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildRambo1ChrRom(), 64, true);
}

const SUNSOFT3_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 67 (Sunsoft-3) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 67, 128 KiB PRG (8 x 16 KiB, banks 0-6 signature $40+bank,
;   bank 7 code/vectors at $E000 with $C000-$DFFF signature $47), 64 KiB
;   CHR (64 x 1 KiB, signature $80+bank), vertical header mirroring
; - Registers ($x800 mirrors): PRG 16 KiB bank at $F800; four 2 KiB CHR
;   banks at $8800/$9800/$A800/$B800; mirroring $E800 (0 V, 1 H,
;   2 one-screen low, 3 one-screen high); IRQ ack $8000; IRQ load $C800
;   (write high then low byte, direct 16-bit down counter); IRQ enable
;   $D800 bit 4
; - CHR values 1,2,3,$1F select 2 KiB banks 1..31 -> 1 KiB signatures
;   $82/$83, $84/$85, $86/$87, $BE/$BF
; - IRQ: $D800=0 resets toggle, $C800 high=0/low=$20, $D800=$10 enables;
;   counter wraps $0000 -> $FFFF, pauses and raises IRQ; handler writes
;   $8000 to acknowledge; irqCount expected 1
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount,
;   $04 irqOk, $05 irqNa (0), $06 lastChr
;   (expected: $01,$01,$01,$01,$01,$00,$BF)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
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
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG 16 KiB bank: 2 -> $42, 5 -> $45, fixed last bank at $C000 = $47 ---
    LDA #$02
    STA $F800
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $F800
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $F800

    ; --- CHR 2 KiB banks: 1,2,3,$1F ---
    LDA #$01
    STA $8800
    LDA #$02
    STA $9800
    LDA #$03
    STA $A800
    LDA #$1f
    STA $B800

    LDA #$00
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$87
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$be
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$bf
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$bf
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring $E800: 0 V, 1 H, 2 one-screen low, 3 high ---
    LDA #$00
    STA $E800
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$01
    STA $E800
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$02
    STA $E800
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$03
    STA $E800
    LDA #$20
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$00
    STA $E800

    ; --- IRQ: $D800=0 resets toggle, $C800 high=0/low=$20, $D800=$10 enables ---
    LDA #$00
    STA $D800
    STA $C800
    LDA #$20
    STA $C800
    LDA #$00
    STA irqCount
    LDA #$10
    STA $D800
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $8000 ; acknowledge IRQ
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 67 Sunsoft-3: 64 x 1 KiB banks marked $80+bank. */
export function buildSunsoft3ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Sunsoft-3 (iNES mapper 67) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildSunsoft3Rom() {
  const { image } = assemble6502(SUNSOFT3_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLast16kBankPrg(image, 8, 0x40);
  return buildInesRom(prg, buildSunsoft3ChrRom(), 67, true);
}

const SUNSOFT4_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 68 (Sunsoft-4) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 68, 128 KiB PRG (8 x 16 KiB, banks 0-6 signature $40+bank,
;   bank 7 code/vectors at $E000 with $C000-$DFFF signature $47), 256 KiB
;   CHR (256 x 1 KiB, each bank filled with its bank number 0..255),
;   vertical header mirroring
; - Registers: PRG 16 KiB bank at $F000 (low nibble); four 2 KiB CHR
;   pattern banks at $8000/$9000/$A000/$B000; CHR nametable banks at
;   $C000/$D000 (D7 ignored/treated as 1 -> bank $80 | (value & $7F));
;   nametable control $E000 (bits 0-1: 0 V, 1 H, 2 one-screen low,
;   3 one-screen high; bit 4: 0 CIRAM, 1 CHR-ROM nametable mode)
; - Pattern checks: $8000=1 -> $02/$03, $9000=2 -> $04/$05,
;   $A000=3 -> $06/$07, $B000=4 -> $08/$09
; - Nametable ROM checks: $C000=5 -> bank $85 ($85), $D000=6 -> bank $86
;   ($86), $E000=$10 (vertical + CHR-ROM): $2000/$2800=$85, $2400/$2C00=$86
; - Mapper 68 has no IRQ; $05=1 is the irqNa marker and $07=1 marks the
;   nametable ROM self-test
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount (0),
;   $04 irqOk (0), $05 irqNa (1), $06 lastChr ($09), $07 ntRomOk (1)
;   (expected: $01,$01,$01,$00,$00,$01,$09,$01)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ntRomOk    $07
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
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
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG 16 KiB bank: 2 -> $42, 5 -> $45, fixed $C000 = $47 ---
    LDA #$02
    STA $F000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $F000
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $F000

    ; --- Pattern CHR 2 KiB banks: 1,2,3,4 ---
    LDA #$01
    STA $8000
    LDA #$02
    STA $9000
    LDA #$03
    STA $A000
    LDA #$04
    STA $B000

    LDA #$00
    LDY #$00
    LDX #$02
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$03
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$04
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$05
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$06
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$07
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$08
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$09
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$09
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- CIRAM mirroring $E000 bits 0-1 (bit 4 = 0) ---
    LDA #$00
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$01
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$02
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$03
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- CHR-ROM nametables: $C000=5 -> bank $85, $D000=6 -> bank $86 ---
    LDA #$00
    STA testFailed
    LDA #$05
    STA $C000
    LDA #$06
    STA $D000
    LDA #$10
    STA $E000 ; CHR-ROM nametable mode + vertical
    LDA #$20
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA testFailed
    BNE ntFail
    LDA #$01
    STA ntRomOk
ntFail:
    ; Mapper 68 has no IRQ.
    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 256 KiB CHR for mapper 68 Sunsoft-4: byte value equals 1 KiB bank number. */
export function buildSunsoft4ChrRom() {
  return buildUniformChrRom(256);
}

/** Build the Sunsoft-4 (iNES mapper 68) test ROM: 128 KiB PRG, 256 KiB CHR. */
export function buildSunsoft4Rom() {
  const { image } = assemble6502(SUNSOFT4_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLast16kBankPrg(image, 8, 0x40);
  return buildInesRom(prg, buildSunsoft4ChrRom(), 68, true);
}

const TAITO_TC0190_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 33 (Taito TC0190) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 33, 128 KiB PRG (16 x 8 KiB, banks 0-14 signature $40+bank,
;   bank 15 code/vectors at $E000 with $C000 fixed to bank 14 = $4E),
;   64 KiB CHR (64 x 1 KiB, signature $80+bank), vertical header mirroring
; - Registers (mask $A003): $8000 has mirroring in bit 6 (0 V, 1 H) and
;   8 KiB PRG bank 0 in bits 0-5; $8001 PRG bank 1 at $A000; $8002/$8003
;   2 KiB CHR banks at PPU $0000/$0800 (value = 2 KiB offset, not LSB
;   dropped); $A000-$A003 four 1 KiB CHR banks at PPU $1000-$1C00
; - PRG test: $8000=2 -> $42, $8001=5 -> $45, $C000=$4E
; - CHR test: $8002=1 -> $82/$83, $8003=3 -> $86/$87, $A000..$A003=
;   9,10,11,12 -> $89,$8A,$8B,$8C
; - Mirroring test uses bit 6 of $8000: $00 vertical, $40 horizontal
; - Mapper 33 has no IRQ; $05=1 is the irqNa marker
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount (0),
;   $04 irqOk (0), $05 irqNa (1), $06 lastChr ($8C)
;   (expected: $01,$01,$01,$00,$00,$01,$8C)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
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
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG 8 KiB banks: $8000=2 -> $42, $8001=5 -> $45, $C000=$4E ---
    LDA #$02
    STA $8000
    LDA #$05
    STA $8001
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$4e
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $8000
    STA $8001

    ; --- CHR: 2 KiB regs $8002=1, $8003=3; 1 KiB regs $A000..3 = 9..12 ---
    LDA #$01
    STA $8002
    LDA #$03
    STA $8003
    LDA #$09
    STA $A000
    LDA #$0a
    STA $A001
    LDA #$0b
    STA $A002
    LDA #$0c
    STA $A003

    LDA #$00
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$87
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$89
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$8a
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$8b
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$8c
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$8c
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring via $8000 bit 6: $00 vertical, $40 horizontal ---
    LDA #$00
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$40
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$00
    STA $8000
    ; Mapper 33 has no IRQ.
    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 33 TC0190: 64 x 1 KiB banks marked $80+bank. */
export function buildTc0190ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Taito TC0190 (iNES mapper 33) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildTc0190Rom() {
  const { image } = assemble6502(TAITO_TC0190_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildTc0190ChrRom(), 33, true);
}

const TAITO_TC0690_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 48 (Taito TC0690) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 48, 128 KiB PRG (16 x 8 KiB, banks 0-14 signature $40+bank,
;   bank 15 code/vectors at $E000 with $000 fixed to bank 14 = $4E),
;   64 KiB CHR (64 x 1 KiB, signature $80+bank), vertical header mirroring
; - Registers (mask $E003): $8000 PRG bank 0, $8001 PRG bank 1 at $A000,
;   $8002/$8003 2 KiB CHR banks (value = 2 KiB offset), $A000-$A003 four
;   1 KiB CHR banks; $E000 bit 6 mirroring (0 V, 1 H); $C000 IRQ reload
;   (written value is inverted: $FD -> latch 2), $C001 clear/reload,
;   $C002 enable, $C003 acknowledge/disable
; - PRG test: $8000=2 -> $42, $8001=5 -> $45, $C000=$4E
; - CHR test: $8002=1 -> $82/$83, $8003=3 -> $86/$87, $A000..$A003=
;   9,10,11,12 -> $89,$8A,$8B,$8C
; - IRQ test: MMC3-like PPU-A12 scanline IRQ with rendering enabled,
;   background pattern table $1000; handler writes $C003/$C001 and counts;
;   irqCount expected 1
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount,
;   $04 irqOk, $05 irqNa (0), $06 lastChr ($8C)
;   (expected: $01,$01,$01,$01,$01,$00,$8C)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ PPUSCROLL $2005
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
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
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG 8 KiB banks: $8000=2 -> $42, $8001=5 -> $45, $C000=$4E ---
    LDA #$02
    STA $8000
    LDA #$05
    STA $8001
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$4e
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $8000
    STA $8001

    ; --- CHR: 2 KiB regs $8002=1, $8003=3; 1 KiB regs $A000..3 = 9..12 ---
    LDA #$01
    STA $8002
    LDA #$03
    STA $8003
    LDA #$09
    STA $A000
    LDA #$0a
    STA $A001
    LDA #$0b
    STA $A002
    LDA #$0c
    STA $A003

    LDA #$00
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$87
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$89
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$8a
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$8b
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$8c
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$8c
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring via $E000 bit 6: $00 vertical, $40 horizontal ---
    LDA #$00
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$40
    STA $E000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$00
    STA $E000

    ; --- Scanline IRQ (PPU A12): reload $FD (inverted -> latch 2), clear, enable ---
    LDA #$00
    STA irqCount
    LDA #$10
    STA $2000 ; background pattern table $1000 so A12 toggles
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$fd
    STA $C000
    LDA #$00
    STA $C001
    LDA #$01
    STA $C002
    LDA #$1e
    STA $2001 ; enable rendering so A12 edges clock the IRQ counter
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA #$00
    STA $2001
    STA $2000
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $C003 ; acknowledge and disable
    STA $C001 ; clear/reload counter
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 48 TC0690: 64 x 1 KiB banks marked $80+bank. */
export function buildTc0690ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Taito TC0690 (iNES mapper 48) test ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildTc0690Rom() {
  const { image } = assemble6502(TAITO_TC0690_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  return buildInesRom(prg, buildTc0690ChrRom(), 48, true);
}

/** Build an iNES 1.0 ROM with explicit header flags (battery, mirroring). */
function buildInesRomWithFlags(prg, chr, mapper, options = {}) {
  const { mirroringVertical = true, battery = false, fourScreen = false } = options;
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0); // "NES\x1A"
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] =
    (mirroringVertical ? 0x01 : 0) |
    (battery ? 0x02 : 0) |
    (fourScreen ? 0x08 : 0) |
    ((mapper & 0x0f) << 4);
  header[7] = (mapper & 0xf0) | 0x00;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rimSet(rom, prg, chr);
  return rom;
}

/** Build a generic NES 2.0 ROM with submapper and optional volatile PRG RAM. */
function buildNes2RomWithSubmapper(prg, chr, mapper, submapper, mirroringVertical, prgRamSize = 0) {
  if (prg.length % 16384 !== 0) throw new Error('NES 2.0 PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('NES 2.0 CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] = ((mapper & 0x0f) << 4) | (mirroringVertical ? 0x01 : 0x00);
  header[7] = 0x08 | (mapper & 0xf0);
  header[8] = ((submapper & 0x0f) << 4) | ((mapper >> 8) & 0x0f);
  let ramShift = 0;
  if (prgRamSize > 0) {
    while ((64 << ramShift) < prgRamSize && ramShift < 15) ramShift++;
    if ((64 << ramShift) !== prgRamSize) throw new Error(`Unsupported NES 2.0 PRG-RAM size ${prgRamSize}`);
  }
  header[9] = 0;
  header[10] = ramShift & 0x0f;
  header[11] = 0;
  header[12] = 0; // NTSC
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rimSet(rom, prg, chr);
  return rom;
}

/** 128 KiB PRG for Action 53: 8 x 16 KiB banks, code duplicated into the last bank's $E000 half. */
function buildAction53Prg(image) {
  if (image.length !== 8192) throw new Error(`Action 53 image is ${image.length} bytes, expected 8192`);
  return buildFixedLast16kBankPrg(image, 8, 0x40);
}

/** 128 KiB PRG for Cheapocabra: 4 x 32 KiB banks with the same 8 KiB code at $E000. */
function buildCheapocabraPrg(image) {
  if (image.length !== 8192) throw new Error(`Cheapocabra image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(4 * 0x8000);
  for (let bank = 0; bank < 4; bank++) {
    const base = bank * 0x8000;
    prg.fill((0x40 + bank) & 0xff, base, base + 0x8000);
    prg.set(image, base + 0x6000);
  }
  return prg;
}

const UNROM512_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 30 (UNROM 512) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 30 (UNROM 512, flashable battery config), 512 KiB PRG flash
;   (32 x 16 KiB; banks 0-30 signature $40+bank, bank 31 fixed at $C000
;   with $C000 signature $5F and code at $E000), 32 KiB CHR RAM, vertical
;   header mirroring, battery bit set so the bank register lives at
;   $C000-$FFFF and $8000-$BFFF reaches the flash commands.
; - PRG test: register $C000 values 2/5/30 -> signatures $42/$45/$5E at $8000.
; - CHR-RAM test: register bits 5-6 select CHR bank 1/2; writes/reads at
;   PPU $0000 verify the two 8 KiB banks are distinct.
; - Mirroring: fixed vertical header arrangement (name tables alias as
;   2000==2800 and 2400==2C00).
; - Flash test: SST39SF040-style erase of bank 10 sector 0 and byte program
;   of bank 10 offset $123 to $5A using the documented unlock sequence at
;   $9555/$AAAA (selected via register bank 1/0). Polls Data# status (DQ7)
;   while the flash is busy after erase and after byte program, then reads back.
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 flashOk,
;   $04 flashValue ($5A), $05 irqNa (1)
;   (expected: $01,$01,$01,$01,$5A,$01)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ flashOk    $03
.equ flashValue $04
.equ irqNa      $05
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24
.equ flashRoutineLen flashRoutineEnd - flashRoutineRom

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG banking: $C000=2 -> $42, =5 -> $45, =30 -> $5E ---
    LDA #$02
    STA $C000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $C000
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA #$1e
    STA $C000
    LDA $8000
    CMP #$5e
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR RAM banks 1 and 2 via register bits 5-6 ---
    LDA #$00
    STA testFailed
    LDA #$20
    STA $C000
    LDA #$00
    LDY #$00
    LDX #$a1
    JSR writePpuAt
    LDA #$40
    STA $C000
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR writePpuAt
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR checkPpu
    LDA #$20
    STA $C000
    LDA #$00
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- fixed vertical mirroring: 2000==2800, 2400==2C00 ---
    LDA #$00
    STA $C000
    STA testFailed
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- flash sector erase (bank 10 sector 0), then program $8123 = $5A ---
    ; UNROM 512 requires the flash command/polling routine to run from RAM:
    ; while the SST39SF040 is busy, all reads from the fixed $C000 window are
    ; status bytes too. Copy the position-independent routine to $0200.
    LDX #$00
copyFlashRoutine:
    LDA flashRoutineRom,X
    STA $0200,X
    INX
    CPX #flashRoutineLen
    BNE copyFlashRoutine
    JSR $0200
    CMP #$01
    BNE flashFail
    LDA #$5a
    STA flashValue
    LDA #$01
    STA flashOk
flashFail:
    LDA #$00
    STA $C000
    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

; Position-independent flash self-test routine, copied to RAM at $0200 and
; called with JSR while all PRG flash reads return status. It erases bank 10
; sector 0, polls DQ7 until the erased $FF is readable twice, programs
; $28123 = $5A, then polls DQ7/verifies $5A twice. Returns A=1 on success.
flashRoutineRom:
    LDA #$01
    STA $C000
    LDA #$aa
    STA $9555
    LDA #$00
    STA $C000
    LDA #$55
    STA $AAAA
    LDA #$01
    STA $C000
    LDA #$80
    STA $9555
    LDA #$01
    STA $C000
    LDA #$aa
    STA $9555
    LDA #$00
    STA $C000
    LDA #$55
    STA $AAAA
    LDA #$0a
    STA $C000
    LDA #$30
    STA $8000
    LDY #$00
    LDX #$00
flashErasePoll:
    LDA $8000
    BMI flashEraseDone
flashEraseBusy:
    DEX
    BNE flashErasePoll
    DEY
    BNE flashErasePoll
    LDA #$00
    RTS
flashEraseDone:
    LDA $8000
    CMP #$ff
    BNE flashFailRam
    LDA #$01
    STA $C000
    LDA #$aa
    STA $9555
    LDA #$00
    STA $C000
    LDA #$55
    STA $AAAA
    LDA #$01
    STA $C000
    LDA #$a0
    STA $9555
    LDA #$0a
    STA $C000
    LDA #$5a
    STA $8123
    LDX #$40
flashPoll:
    LDA $8123
    BMI flashProgramBusy
    CMP #$5a
    BNE flashFailRam
    LDA $8123
    CMP #$5a
    BNE flashFailRam
    LDA #$01
    RTS
flashProgramBusy:
    DEX
    BNE flashPoll
    LDA #$00
    RTS
flashFailRam:
    LDA #$00
    RTS
flashRoutineEnd:

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** Build the UNROM 512 (iNES mapper 30, battery/flash) ROM: 512 KiB PRG, CHR RAM. */
export function buildUnrom512Rom() {
  const { image } = assemble6502(UNROM512_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLast16kBankPrg(image, 32, 0x40);
  return buildInesRomWithFlags(prg, new Uint8Array(0), 30, { mirroringVertical: true, battery: true });
}

const ACTION53_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 28 (Action 53) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 28, 128 KiB PRG (8 x 16 KiB; banks 0-6 signature $40+bank,
;   bank 7 code at $E000 with $C000 signature $47), 32 KiB CHR RAM,
;   vertical header mirroring
; - Registers: $5000-$5FFF selects $00/$01/$80/$81; value is written to
;   $8000-$FFFF. $80=$2E selects outer 128 KiB, fixed $C000, vertical;
;   $81=$03 selects the single 128 KiB outer bank so $C000 stays bank 7.
; - PRG test: inner $01=2/5/0 -> $8000 signatures $42/$45/$40; fixed $C000=$47.
; - CHR RAM test: $00=1/2 selects 8 KiB pages; writes/reads at PPU $0000.
; - Mirroring test: $80 values $2E vertical, $2F horizontal, $2D one-screen
;   upper, $2C one-screen lower; $00/$01 D4 flips the one-screen page.
; - No IRQ in Action 53; irqNa marker = 1.
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqNa,
;   $04 lastChr ($B2)
;   (expected: $01,$01,$01,$01,$B2)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqNa      $03
.equ lastChr    $04
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- configure: $80=$2E (128 KiB outer, fixed $C000, vertical), $81=$03 ---
    LDA #$80
    STA $5000
    LDA #$2e
    STA $8000
    LDA #$81
    STA $5000
    LDA #$03
    STA $8000

    ; --- PRG inner bank: $01=2 -> $42, =5 -> $45, =0 -> $40; $C000=$47 ---
    LDA #$01
    STA $5000
    LDA #$02
    STA $8000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA #$05
    STA $8000
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA #$00
    STA $8000
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR RAM pages 1 and 2 via register $00 ---
    LDA #$00
    STA $5000
    STA testFailed
    LDA #$01
    STA $8000
    LDA #$00
    LDY #$00
    LDX #$a1
    JSR writePpuAt
    LDA #$02
    STA $8000
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR writePpuAt
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR checkPpu
    LDA #$01
    STA $8000
    LDA #$00
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$b2
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:
    LDA #$00
    STA $8000

    ; --- Mirroring: vertical ($2E), horizontal ($2F), 1-screen ($2C/$2D) ---
    LDA #$80
    STA $5000
    LDA #$2e
    STA $8000
    LDA #$00
    STA testFailed
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    LDA #$2f
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu

    ; one-screen upper/lower and D4 flip
    LDA #$2d
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$44
    JSR writePpuAt
    LDA #$2c
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$33
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$00
    STA $5000
    LDA #$10
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA #$00
    STA $8000
    LDA #$20
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$80
    STA $5000
    LDA #$2e
    STA $8000
    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** Build the Action 53 (iNES mapper 28) ROM: 128 KiB PRG, 32 KiB CHR RAM. */
export function buildAction53Rom() {
  const { image } = assemble6502(ACTION53_SOURCE, { origin: 0xe000, fill: 0xff });
  return buildInesRomWithFlags(buildAction53Prg(image), new Uint8Array(0), 28, { mirroringVertical: true });
}

const CHEAPOCABRA_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 111 (Cheapocabra / GTROM) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 111, 128 KiB PRG flash (4 x 32 KiB; every bank has the same
;   code at $E000 and signature $40+bank at $8000), 32 KiB PPU RAM
;   (CHR RAM 2 x 8 KiB + nametable pages 2 x 8 KiB), 4-screen fixed
; - Register writes at $5000: GRNC PPPP = bit0-3 PRG bank, bit4 CHR page,
;   bit5 nametable page, bit6/7 LEDs (left on, bits clear)
; - PRG test: banks 1/2/3/0 -> $8000 signatures $41/$42/$43/$40.
; - CHR test: bit4 selects 8 KiB CHR page; PPU $0000 writes/reads.
; - Nametable test: 4 unique screens per page; bit5 switches to a second
;   4-screen page and back.
; - No IRQ; irqNa marker = 1.
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqNa,
;   $04 lastChr ($B2)
;   (expected: $01,$01,$01,$01,$B2)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqNa      $03
.equ lastChr    $04
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG banks 1/2/3/0 -> $41/$42/$43/$40 ---
    LDA #$01
    STA $5000
    LDA $8000
    CMP #$41
    BNE prgFail
    LDA #$02
    STA $5000
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$03
    STA $5000
    LDA $8000
    CMP #$43
    BNE prgFail
    LDA #$00
    STA $5000
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR pages 1 and 0 via bit 4 ---
    LDA #$00
    STA testFailed
    LDA #$10
    STA $5000
    LDA #$00
    LDY #$00
    LDX #$a1
    JSR writePpuAt
    LDA #$00
    STA $5000
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR writePpuAt
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR checkPpu
    LDA #$10
    STA $5000
    LDA #$00
    LDY #$00
    LDX #$a1
    JSR checkPpu
    LDA #$00
    STA $5000
    LDA testFailed
    BNE chrFail
    LDA #$b2
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- 4-screen nametables and page bit 5 ---
    LDA #$00
    STA testFailed
    STA $5000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$28
    LDY #$00
    LDX #$33
    JSR writePpuAt
    LDA #$2c
    LDY #$00
    LDX #$44
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA #$20
    STA $5000
    LDA #$20
    LDY #$00
    LDX #$55
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$66
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$55
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$66
    JSR checkPpu
    LDA #$00
    STA $5000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$00
    STA $5000
    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** Build the Cheapocabra/GTROM (iNES mapper 111) ROM: 128 KiB PRG, 32 KiB PPU RAM. */
export function buildCheapocabraRom() {
  const { image } = assemble6502(CHEAPOCABRA_SOURCE, { origin: 0xe000, fill: 0xff });
  return buildInesRomWithFlags(buildCheapocabraPrg(image), new Uint8Array(0), 111, { mirroringVertical: true });
}

/** 256 KiB PRG for Quattro: 4 blocks x 4 pages of 16 KiB; code in every block's page 3. */
function buildQuattroPrg(image) {
  if (image.length !== 8192) throw new Error(`Quattro image is ${image.length} bytes, expected 8192`);
  const license = [0x4c, 0x49, 0x43, 0x45, 0x4e, 0x53, 0x45]; // "LICENSE"
  const prg = new Uint8Array(256 * 1024);
  for (let block = 0; block < 4; block++) {
    for (let page = 0; page < 3; page++) {
      const base = (block * 4 + page) * 0x4000;
      prg.fill((0x40 + block * 4 + page) & 0xff, base, base + 0x4000);
    }
    const fixed = (block * 4 + 3) * 0x4000;
    prg.fill(0xff, fixed, fixed + 0x4000);
    prg[fixed] = (0x40 + block * 4 + 3) & 0xff;
    prg.set(license, fixed + 0x100);
    prg.set(image, fixed + 0x2000);
  }
  return prg;
}

/** 128 KiB PRG for Namco 175/340: 15 data banks filled $FF with a signature at offset 0, last bank code. */
function buildNamco210Prg(image) {
  if (image.length !== 8192) throw new Error(`Namco 210 image is ${image.length} bytes, expected 8192`);
  const prg = new Uint8Array(16 * 0x2000);
  for (let bank = 0; bank < 15; bank++) {
    const base = bank * 0x2000;
    prg.fill(0xff, base, base + 0x2000);
    prg[base] = (0x40 + bank) & 0xff;
  }
  const fixed = 15 * 0x2000;
  prg.fill(0xff, fixed, fixed + 0x2000);
  prg.set(image, fixed);
  // Register write addresses used by the ROM must read $FF in the fixed bank
  // so the sequence is also safe if a test harness enables AND bus conflicts.
  for (const offset of [0x7ff, 0xfff, 0x17ff]) {
    if (prg[fixed + offset] !== 0xff) throw new Error(`Namco 210 fixed bank offset ${offset} is not $FF`);
  }
  return prg;
}

const QUATTRO_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 232 (Camerica/Codemasters Quattro) test ROM - original homebrew (CC0-1.0)
;
; - Mapper 232, 256 KiB PRG (4 x 64 KiB blocks, each 4 x 16 KiB pages;
;   blocks 0-3, pages 0-2 signature $40+block*4+page, fixed page 3 of
;   every block contains code at $E000 plus $C000 signature and a
;   "LICENSE" marker at $C100), 8 KiB CHR RAM, vertical header mirroring
; - Block select $8000-$BFFF: bits 3-4 select 64 KiB block (values 8/16/24
;   select blocks 1/2/3); page select $C000-$FFFF: bits 0-1 select 16 KiB
;   page at $8000-$BFFF, while page 3 of the block stays fixed at $C000.
; - License/lockout latch: writes to $E000/$E001 (even/odd address)
;   toggle the Camerica CIC stun latch; the ROM ends with an even write
;   so the latch is 1 and checks the fixed page + LICENSE marker still map.
; - CHR RAM test: write/read at PPU $0000; mirroring test: fixed vertical.
; - No IRQ in mapper 232; irqNa = 1.
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 licenseOk,
;   $04 irqNa, $05 lastChr ($B2)
;   (expected: $01,$01,$01,$01,$01,$B2)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ licenseOk  $03
.equ irqNa      $04
.equ lastChr    $05
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; start from block 0 page 0
    LDA #$00
    STA $8000
    STA $C000

    ; --- PRG blocks/pages: block1 page2 -> $46, block2 page1 -> $49, block3 page0 -> $4C ---
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA $C000
    CMP #$43
    BNE prgFail
    LDA #$08
    STA $8000
    LDA $8000
    CMP #$44
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA #$02
    STA $C000
    LDA $8000
    CMP #$46
    BNE prgFail
    LDA #$10
    STA $8000
    LDA #$01
    STA $C000
    LDA $8000
    CMP #$49
    BNE prgFail
    LDA $C000
    CMP #$4b
    BNE prgFail
    LDA #$18
    STA $8000
    LDA #$00
    STA $C000
    LDA $8000
    CMP #$4c
    BNE prgFail
    LDA $C000
    CMP #$4f
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $8000
    STA $C000

    ; --- 8 KiB CHR RAM ---
    LDA #$00
    STA testFailed
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR writePpuAt
    LDA #$00
    LDY #$00
    LDX #$b2
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$b2
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- fixed vertical mirroring ---
    LDA #$00
    STA testFailed
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- LICENSE block (fixed page 3 marker) and CIC/license latch ---
    LDA #$00
    STA testFailed
    LDX #$00
licLoop:
    LDA $C100,X
    CMP licenseString,X
    BNE licFail
    INX
    CPX #$07
    BNE licLoop
    ; odd write clears the latch, final even write sets it to 1
    LDA #$00
    STA $E001
    STA $E000
    LDA $C000
    CMP #$43
    BNE licFail
    LDA #$01
    STA licenseOk
licFail:
    LDA #$00
    STA $8000
    STA $C000
    LDA #$01
    STA irqNa
done:
    JMP done

licenseString:
    .byte $4c, $49, $43, $45, $4e, $53, $45 ; LICENSE

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** Build the Quattro (iNES mapper 232) ROM: 256 KiB PRG, 8 KiB CHR RAM. */
export function buildQuattroRom() {
  const { image } = assemble6502(QUATTRO_SOURCE, { origin: 0xe000, fill: 0xff });
  return buildInesRomWithFlags(buildQuattroPrg(image), new Uint8Array(0), 232, { mirroringVertical: true });
}

const NAMCO175_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 210 (Namco 175) test ROM - original homebrew (CC0-1.0)
;
; - NES 2.0 mapper 210 submapper 1 (Namco 175), 128 KiB PRG (16 x 8 KiB;
;   banks 0-14 are $FF with signature $40+bank at offset 0, bank 15 is
;   fixed code at $E000), 64 KiB CHR (64 x 1 KiB, signature $80+bank),
;   8 KiB PRG RAM, vertical header mirroring
; - Registers are $800-byte windows decoded by address & $7800:
;   CHR banks 0-7 at $8000/$8800/.../$B800; PRG RAM enable bit 0 at
;   $C000; PRG bank 0 (+ Namco 340 mirroring bits 6-7) at $E000; PRG bank 1
;   at $E800; PRG bank 2 at $F000. Writes use offsets whose ROM byte is
;   $FF ($87FF,$8FFF,$97FF,$9FFF,$A7FF,$AFFF,$B7FF,$BFFF,$C7FF,$E7FF,
;   $EFFF,$F7FF), so the test is bus-conflict-safe as well.
; - CHR test: values 1..8 -> PPU $0000/$0400/.../$1C00 signatures $81..$88.
; - PRG test: $E7FF=2/5 -> $42/$45 at $8000; $EFFF=3 -> $43 at $A000;
;   $F7FF=4 -> $44 at $C000 (then restore banks 0/1/0).
; - WRAM: $C7FF=1 enables PRG RAM; $6000/$7FFF write/read $5A/$A5.
; - Mirroring: Namco 175 hard-wired vertical from the header.
; - No IRQ; irqNa = 1.
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 ramOk,
;   $04 irqNa, $05 lastChr ($88)
;   (expected: $01,$01,$01,$01,$01,$88)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ ramOk      $03
.equ irqNa      $04
.equ lastChr    $05
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; PRG banks 0 at $8000, 1 at $A000, 0 at $C000
    LDA #$00
    STA $E7FF
    LDA #$01
    STA $EFFF
    LDA #$00
    STA $F7FF

    ; --- CHR banks 1..8 -> $81..$88 ---
    LDA #$01
    STA $87FF
    LDA #$02
    STA $8FFF
    LDA #$03
    STA $97FF
    LDA #$04
    STA $9FFF
    LDA #$05
    STA $A7FF
    LDA #$06
    STA $AFFF
    LDA #$07
    STA $B7FF
    LDA #$08
    STA $BFFF
    LDA #$00
    STA testFailed
    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$87
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$88
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$88
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- PRG banks 0-2 ---
    LDA #$02
    STA $E7FF
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $E7FF
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA #$03
    STA $EFFF
    LDA $A000
    CMP #$43
    BNE prgFail
    LDA #$04
    STA $F7FF
    LDA $C000
    CMP #$44
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $E7FF
    LDA #$01
    STA $EFFF
    LDA #$00
    STA $F7FF

    ; --- PRG RAM enable + read/write ---
    LDA #$01
    STA $C7FF
    LDA #$5a
    STA $6000
    LDA #$a5
    STA $7FFF
    LDA $6000
    CMP #$5a
    BNE ramFail
    LDA $7FFF
    CMP #$a5
    BNE ramFail
    LDA #$01
    STA ramOk
ramFail:

    ; --- hard-wired vertical mirroring ---
    LDA #$00
    STA testFailed
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 210 Namco 175: 64 x 1 KiB banks marked $80+bank. */
export function buildNamco175ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Namco 175 (NES 2.0 mapper 210 submapper 1) ROM: 128 KiB PRG, 64 KiB CHR ROM. */
export function buildNamco175Rom() {
  const { image } = assemble6502(NAMCO175_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildNamco210Prg(image);
  const chr = buildNamco175ChrRom();
  return buildNes2RomWithSubmapper(prg, chr, 210, 1, true, 0x2000);
}

const NAMCO340_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 210 (Namco 340) test ROM - original homebrew (CC0-1.0)
;
; - NES 2.0 mapper 210 submapper 2 (Namco 340), 128 KiB PRG (16 x 8 KiB;
;   banks 0-14 are $FF with signature $40+bank at offset 0, bank 15 is
;   fixed code at $E000), 64 KiB CHR (64 x 1 KiB, signature $80+bank),
;   no PRG RAM, vertical header mirroring
; - Registers are $800-byte windows decoded by address & $7800:
;   CHR banks 0-7 at $8000/$8800/.../$B800; PRG bank 0 plus Namco 340
;   mirroring bits 6-7 at $E000 (0 single, 1 vertical, 2 single-high,
;   3 horizontal); PRG bank 1 at $E800; PRG bank 2 at $F000. Writes use
;   ROM bytes $FF ($87FF..$F7FF), so they stay safe if a harness adds
;   AND bus conflicts; real Namco 175/340 have no bus conflicts.
; - CHR test: values 1..8 -> PPU $0000/$0400/.../$1C00 signatures $81..$88.
; - PRG test: $E7FF=2/5 -> $42/$45 at $8000; $EFFF=3 -> $43 at $A000;
;   $F7FF=4 -> $44 at $C000 (then restore banks 0/1/0).
; - Mirroring test: single-lower ($00), vertical ($40), single-high ($80)
;   and horizontal ($C0) via PPU $2000/$2400/$2800/$2C00 writes/reads.
; - No IRQ; irqNa = 1; no WRAM on Namco 340.
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqNa,
;   $04 lastChr ($88); expected: $01,$01,$01,$01,$88
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqNa      $03
.equ lastChr    $04
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; PRG banks 0 at $8000, 1 at $A000, 0 at $C000 (mirroring bits 0)
    LDA #$00
    STA $E7FF
    LDA #$01
    STA $EFFF
    LDA #$00
    STA $F7FF

    ; --- CHR banks 1..8 -> $81..$88 ---
    LDA #$01
    STA $87FF
    LDA #$02
    STA $8FFF
    LDA #$03
    STA $97FF
    LDA #$04
    STA $9FFF
    LDA #$05
    STA $A7FF
    LDA #$06
    STA $AFFF
    LDA #$07
    STA $B7FF
    LDA #$08
    STA $BFFF
    LDA #$00
    STA testFailed
    LDA #$00
    LDY #$00
    LDX #$81
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$87
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$88
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$88
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- PRG banks 0-2 ---
    LDA #$02
    STA $E7FF
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$05
    STA $E7FF
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA #$03
    STA $EFFF
    LDA $A000
    CMP #$43
    BNE prgFail
    LDA #$04
    STA $F7FF
    LDA $C000
    CMP #$44
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    LDA #$00
    STA $E7FF
    LDA #$01
    STA $EFFF
    LDA #$00
    STA $F7FF

    ; --- Namco 340 mirroring register $E000 bits 6-7 ---
    LDA #$00
    STA testFailed
    ; mode 0: single-lower -> all four nametables share page 0
    LDA #$00
    STA $E7FF
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$11
    JSR checkPpu
    ; mode 1: vertical -> $2000=$2800, $2400=$2C00
    LDA #$40
    STA $E7FF
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    ; mode 2: single-high -> all four nametables share page 1
    LDA #$80
    STA $E7FF
    LDA #$20
    LDY #$00
    LDX #$33
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$33
    JSR checkPpu
    ; mode 3: horizontal -> $2000=$2400, $2800=$2C00
    LDA #$c0
    STA $E7FF
    LDA #$20
    LDY #$00
    LDX #$44
    JSR writePpuAt
    LDA #$28
    LDY #$00
    LDX #$55
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$55
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$55
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    ; restore PRG bank 0 and vertical mirroring
    LDA #$40
    STA $E7FF

    LDA #$01
    STA irqNa
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 210 Namco 340: 64 x 1 KiB banks marked $80+bank. */
export function buildNamco340ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Namco 340 (NES 2.0 mapper 210 submapper 2) ROM: 128 KiB PRG, 64 KiB CHR ROM. */
export function buildNamco340Rom() {
  const { image } = assemble6502(NAMCO340_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildNamco210Prg(image);
  const chr = buildNamco340ChrRom();
  return buildNes2RomWithSubmapper(prg, chr, 210, 2, true, 0);
}

const SUGAR215_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 215 (Sugar Softec UNL-8237) test ROM - original homebrew (CC0-1.0)
;
; NOTE: NESdev assigns Namco 175/340 to mapper 210 (submappers 1/2);
; mapper 215 is the Sugar Softec MMC3 clone with selectable register
; scrambling. This ROM tests mapper 215 as real hardware (UNL-8237):
; - Mapper 215 iNES, 128 KiB PRG (16 x 8 KiB; banks 0-14 signature
;   $40+bank, bank 15 code/vectors at $E000), 64 KiB CHR (64 x 1 KiB,
;   signature $80+bank), vertical header mirroring
; - Registers $5000 mode = 0 (use MMC3 PRG banks), $5001 outer = 0,
;   $5007 scrambling = 0 (identity pattern); MMC3-compatible registers
;   $8000/$8001 bank select/data, $A000 mirroring, $C000/$C001/$E000/$E001
;   IRQ latch/reload/disable/enable
; - PRG test: R6=2 -> $42 at $8000, R7=5 -> $45 at $A000, R6=3 -> $43,
;   $C000 fixed bank 14 -> $4E
; - CHR test: R0=2 -> $82/$83 at $0000/$0400, R1=4 -> $84/$85 at
;   $0800/$0C00, R2=3/R3=4/R4=5/R5=6 -> $83/$84/$85/$86 at $1000-$1C00
; - Mirroring: $A000=0 vertical, =1 horizontal
; - A12 scanline IRQ: latch 2, reload, enable; handler counts/acks with
;   $E000; expected irqCount=1, irqOk=1
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 mirrorOk, $03 irqCount,
;   $04 irqOk, $05 irqNa, $06 lastChr ($86)
;   (expected: $01,$01,$01,$01,$01,$00,$86)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ PPUSCROLL $2005
.equ prgOk      $00
.equ chrOk      $01
.equ mirrorOk   $02
.equ irqCount   $03
.equ irqOk      $04
.equ irqNa      $05
.equ lastChr    $06
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; Sugar Softec identity mode: mode 0, outer bank 0, scramble pattern 0
    LDA #$00
    STA $5000
    STA $5001
    STA $5007

    ; --- PRG MMC3 banks ---
    LDA #$06
    STA $8000
    LDA #$02
    STA $8001
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA $C000
    CMP #$4e
    BNE prgFail
    LDA #$07
    STA $8000
    LDA #$05
    STA $8001
    LDA $A000
    CMP #$45
    BNE prgFail
    LDA #$06
    STA $8000
    LDA #$03
    STA $8001
    LDA $8000
    CMP #$43
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:
    ; restore R6=0, R7=0
    LDA #$06
    STA $8000
    LDA #$00
    STA $8001
    LDA #$07
    STA $8000
    LDA #$00
    STA $8001

    ; --- CHR banks ---
    LDA #$00
    STA testFailed
    LDA #$00
    STA $8000
    LDA #$02
    STA $8001 ; R0=2 -> 1 KiB banks 2,3
    LDA #$01
    STA $8000
    LDA #$04
    STA $8001 ; R1=4 -> 1 KiB banks 4,5
    LDA #$02
    STA $8000
    LDA #$03
    STA $8001 ; R2=3 at $1000
    LDA #$03
    STA $8000
    LDA #$04
    STA $8001 ; R3=4 at $1400
    LDA #$04
    STA $8000
    LDA #$05
    STA $8001 ; R4=5 at $1800
    LDA #$05
    STA $8000
    LDA #$06
    STA $8001 ; R5=6 at $1C00
    LDA #$00
    LDY #$00
    LDX #$82
    JSR checkPpu
    LDA #$04
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$08
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$0c
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$10
    LDY #$00
    LDX #$83
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$84
    JSR checkPpu
    LDA #$18
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$1c
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$86
    STA lastChr
    LDA #$01
    STA chrOk
chrFail:

    ; --- Mirroring: $A000=0 vertical, =1 horizontal ---
    LDA #$00
    STA testFailed
    STA $A000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$01
    STA $A000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
    LDA #$00
    STA $A000

    ; --- A12 scanline IRQ: latch 2, reload, enable ---
    LDA #$00
    STA irqCount
    LDA #$10
    STA $2000
    LDA #$00
    STA PPUSCROLL
    STA PPUSCROLL
    LDA #$02
    STA $C000
    LDA #$00
    STA $C001
    LDA #$01
    STA $E001
    LDA #$1e
    STA $2001
    CLI
waitIrq:
    LDA irqCount
    BEQ waitIrq
    SEI
    LDA #$00
    STA $2001
    STA $2000
    LDA irqCount
    CMP #$01
    BNE irqFail
    LDA #$01
    STA irqOk
irqFail:
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA $E000
    PLA
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 64 KiB CHR for mapper 215 Sugar Softec UNL-8237: 64 x 1 KiB banks marked $80+bank. */
export function buildSugar8237ChrRom() {
  return buildSignatureChrRom(64, 0x80);
}

/** Build the Sugar Softec UNL-8237 (iNES mapper 215) ROM: 128 KiB PRG, 64 KiB CHR. */
export function buildSugar8237Rom() {
  const { image } = assemble6502(SUGAR215_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 16, 0x40);
  const chr = buildSugar8237ChrRom();
  return buildInesRomWithFlags(prg, chr, 215, { mirroringVertical: true });
}

const MMC3_4SCREEN_SOURCE = `
; ---------------------------------------------------------------
; PolyCore mapper 4 (MMC3) NES 2.0 submapper 0 4-screen test ROM - original homebrew (CC0-1.0)
;
; - NES 2.0 mapper 4 submapper 0 (Sharp MMC3), 32 KiB PRG (4 x 8 KiB;
;   banks 0-2 signature $40+bank, bank 3 code at $E000, $C000 fixed bank 2
;   signature $42), 16 KiB CHR (16 x 1 KiB, signature $80+bank), vertical
;   header mirroring, no PRG RAM
; - PRG test: R6=1 -> $41 at $8000, R7=1 -> $41 at $A000, $C000=$42
; - CHR test: R2=5 -> $85 at PPU $1000, R3=6 -> $86 at PPU $1400
; - 4-screen mirroring via $A000 bit 3: with $A000=$08 the four PPU
;   nametables $2000/$2400/$2800/$2C00 are independent; clearing bit 3
;   ($A000=$00) returns to vertical mirroring (2000==2800, 2400==2C00).
; - Zero-page markers: $00 prgOk, $01 chrOk, $02 fourOk, $03 mirrorOk
;   (expected: $01,$01,$01,$01)
; ---------------------------------------------------------------
.equ PPUSTATUS $2002
.equ PPUADDR   $2006
.equ PPUDATA   $2007
.equ prgOk      $00
.equ chrOk      $01
.equ fourOk     $02
.equ mirrorOk   $03
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ testFailed $24

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    LDA #$40
    STA $4017
    LDX #$00
    LDA #$00
clrRam:
    STA $0000,X
    STA $0100,X
    STA $0200,X
    STA $0300,X
    STA $0400,X
    STA $0500,X
    STA $0600,X
    STA $0700,X
    INX
    BNE clrRam
wait1:
    LDA PPUSTATUS
    BPL wait1
wait2:
    LDA PPUSTATUS
    BPL wait2

    ; --- PRG R6=1, R7=1; fixed $C000=$42 ---
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001
    LDA $8000
    CMP #$41
    BNE prgFail
    LDA #$07
    STA $8000
    LDA #$01
    STA $8001
    LDA $A000
    CMP #$41
    BNE prgFail
    LDA $C000
    CMP #$42
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR R2=5 at $1000, R3=6 at $1400 ---
    LDA #$00
    STA testFailed
    LDA #$02
    STA $8000
    LDA #$05
    STA $8001
    LDA #$03
    STA $8000
    LDA #$06
    STA $8001
    LDA #$10
    LDY #$00
    LDX #$85
    JSR checkPpu
    LDA #$14
    LDY #$00
    LDX #$86
    JSR checkPpu
    LDA testFailed
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- $A000 bit 3 enables four-screen nametables ---
    LDA #$00
    STA testFailed
    LDA #$08
    STA $A000
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$28
    LDY #$00
    LDX #$33
    JSR writePpuAt
    LDA #$2c
    LDY #$00
    LDX #$44
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$11
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$22
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA testFailed
    BNE fourFail
    LDA #$01
    STA fourOk
fourFail:

    ; --- clearing bit 3 returns to vertical mirroring ---
    LDA #$00
    STA testFailed
    LDA #$00
    STA $A000
    LDA #$20
    LDY #$00
    LDX #$55
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$66
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$55
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$55
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$66
    JSR checkPpu
    LDA #$2c
    LDY #$00
    LDX #$66
    JSR checkPpu
    LDA testFailed
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:
done:
    JMP done

irq:
    RTI

readPpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA PPUDATA
    LDA PPUDATA
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA PPUADDR
    LDA ppuAddrLo
    STA PPUADDR
    LDA ppuValue
    STA PPUDATA
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkOk
    LDA #$01
    STA testFailed
checkOk:
    RTS

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** 16 KiB CHR for the MMC3 4-screen ROM: 16 x 1 KiB banks marked $80+bank. */
export function buildMmc3FourScreenChrRom() {
  return buildSignatureChrRom(16, 0x80);
}

/** Build the MMC3 4-screen test ROM (NES 2.0 mapper 4 submapper 0): 32 KiB PRG, 16 KiB CHR. */
export function buildMmc3FourScreenRom() {
  const { image } = assemble6502(MMC3_4SCREEN_SOURCE, { origin: 0xe000, fill: 0xff });
  const prg = buildFixedLastBankPrg(image, 4, 0x40);
  const chr = buildMmc3FourScreenChrRom();
  return buildNes2RomWithSubmapper(prg, chr, 4, 0, true, 0);
}

/* ------------------------------------------------------------------ */
/* Round 25 test ROMs: mappers 87/89/93/113, PPU edge cases, frame IRQ */
/* ------------------------------------------------------------------ */

const MAPPER87_SOURCE = `
; ---------------------------------------------------------------
; PolyCore J87 (iNES mapper 87) test ROM - original homebrew (CC0-1.0)
;
; - 32 KiB fixed PRG (bank 0 signature $40 at $8000, bank 1 code at
;   $C000), 32 KiB CHR (4 x 8 KiB marked $80+bank), vertical mirroring
; - CHR register at $6000-$7FFF: bits 0-1 with swapped bit order
;   (write 1 -> bank 2, write 2 -> bank 1, write 3 -> bank 3)
; - No PRG RAM/register above $8000: writes to $8000-$FFFF are ignored,
;   reads at $6000-$7FFF return open bus ($60 from the operand fetch)
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 openBusOk, $04 lastChr ($80)
; ---------------------------------------------------------------
.equ fixedBank  $00
.equ prgOk      $01
.equ chrOk      $02
.equ openBusOk  $03
.equ lastChr    $04
.equ error      $2f

.org $C000
fixedMarker:
    .byte $41
.org $C010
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA fixedBankSig
    STA fixedBank

    ; fixed 32 KiB PRG: bank 0 signature at $8000, bank 1 marker at $C000
    LDA #$00
    STA error
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA $C000
    CMP #$41
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; swapped CHR bank bits and ignored writes outside $6000-$7FFF
    LDA #$00
    STA error
    JSR readChr0
    CMP #$80
    BNE chrFail
    LDA #$01
    STA $6000
    JSR readChr0
    CMP #$82
    BNE chrFail
    LDA #$02
    STA $7FFF
    JSR readChr0
    CMP #$81
    BNE chrFail
    LDA #$03
    STA $6ABC
    JSR readChr0
    CMP #$83
    BNE chrFail
    LDA #$03
    STA $8000
    STA $FFFF
    LDA #$01
    STA $5FFF
    JSR readChr0
    CMP #$83
    BNE chrFail
    LDA #$00
    STA $6001
    JSR readChr0
    CMP #$80
    BNE chrFail
    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:
    LDA #$80
    STA lastChr

    LDA $6000
    CMP #$60
    BNE openFail
    LDA #$01
    STA openBusOk
openFail:
done:
    JMP done

readChr0:
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    RTS

fixedBankSig:
    .byte $5e

nmi:
    RTI
irq:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Build the mapper 87 (J87) test ROM: 32 KiB PRG, 32 KiB CHR. */
export function buildMapper87Rom() {
  const { image } = assemble6502(MAPPER87_SOURCE, { origin: 0xc000, fill: 0xff });
  const prg = new Uint8Array(32768);
  prg.fill(0x40, 0, 16384);
  prg.set(image, 16384);
  return buildInesRom(prg, buildSignatureChrBanks(4, 8192, 0x80), 87, true);
}

/** 16 KiB PRG banks with uniform signature, $0100 table 0..255 and code in the last bank. */
function buildBanked16kWithBusTable(image, bankCount, signatureBase) {
  const bankSize = 16384;
  if (image.length !== bankSize) {
    throw new Error(`16 KiB code image is ${image.length} bytes, expected 16384`);
  }
  const prg = new Uint8Array(bankCount * bankSize);
  prg.fill(0xff);
  for (let bank = 0; bank < bankCount; bank++) {
    prg[bank * bankSize] = (signatureBase + bank) & 0xff;
  }
  prg.set(image, (bankCount - 1) * bankSize);
  // Bus-conflict test table at $9000-$90FF (bank offset $1000): byte N = N.
  for (let bank = 0; bank < bankCount; bank++) {
    for (let value = 0; value < 256; value++) {
      prg[bank * bankSize + 0x1000 + value] = value;
    }
  }
  return prg;
}

const MAPPER89_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Sunsoft-2 on Sunsoft-3 (iNES mapper 89) test ROM - original homebrew (CC0-1.0)
;
; - 128 KiB PRG (8 x 16 KiB, banks 0-6 marker $40+bank with a $00-$FF
;   bus-conflict table at $9000, bank 7 fixed code at $C000-$FFFF),
;   128 KiB CHR (16 x 8 KiB marked $80+bank), header vertical mirroring
; - Register $8000-$FFFF data CPPP MCCC with AND bus conflicts:
;   bit 7 CHR bit 3, bits 6-4 PRG bank, bit 3 mirroring (0 one-screen
;   low, 1 one-screen high), bits 0-2 CHR bits 0-2; reset one-screen low
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 mirrorOk, $04 conflictOk, $05 lastChr ($89)
; ---------------------------------------------------------------
.equ fixedBank  $00
.equ prgOk      $01
.equ chrOk      $02
.equ mirrorOk   $03
.equ conflictOk $04
.equ lastChr    $05
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ error      $2f

.org $C000
fixedMarker:
    .byte $47
.org $C010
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA fixedBankSig
    STA fixedBank

    ; --- PRG banking with bus-conflict-safe writes ---
    LDA #$00
    STA error
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA #$12
    STA $9012           ; $12 & $12 = $12: PRG 1, CHR 2, one-screen low
    LDA $8000
    CMP #$41
    BNE prgFail
    LDA #$D9
    STA $90D9           ; $D9 & $D9 = $D9: PRG 5, CHR 9, one-screen high
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA error
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR banking via PPU $2007 ---
    LDA #$00
    STA error
    LDA #$12
    STA $9012
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$82
    JSR checkPpu
    LDA #$1F
    STA ppuAddrHi
    LDA #$FF
    STA ppuAddrLo
    LDX #$82
    JSR checkPpu
    LDA #$D9
    STA $90D9
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$89
    JSR checkPpu
    LDA #$1F
    STA ppuAddrHi
    LDA #$FF
    STA ppuAddrLo
    LDX #$89
    JSR checkPpu
    LDA #$12
    STA $9012
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$82
    JSR checkPpu
    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- one-screen low (1ScA) and high (1ScB) mirroring ---
    LDA #$00
    STA error
    LDA #$12
    STA $9012           ; PRG 1, CHR 2, one-screen low
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$A5
    STA ppuValue
    JSR writePpuByte
    LDA #$1A
    STA $901A           ; PRG 1, CHR 2, one-screen high
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDA #$5A
    STA ppuValue
    JSR writePpuByte
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$5A
    JSR checkPpu
    LDA #$12
    STA $9012
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$A5
    JSR checkPpu
    LDA #$1A
    STA $901A
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$5A
    JSR checkPpu
    LDA #$12
    STA $9012
    LDA #$20
    STA ppuAddrHi
    LDA #$00
    STA ppuAddrLo
    LDX #$A5
    JSR checkPpu
    LDA error
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- AND bus conflicts ---
    LDA #$00
    STA error
    LDA #$FF
    STA $9012           ; $FF & $12 = $12: PRG 1, CHR 2 (bit 7 cleared)
    LDA $8000
    CMP #$41
    BNE conflictFail
    LDA #$61
    STA $9011           ; $61 & $11 = $01: PRG 0, CHR 1
    LDA $8000
    CMP #$40
    BNE conflictFail
    LDA #$02
    STA $9002           ; PRG 0, CHR 2, one-screen low (safe write)
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$82
    JSR checkPpu
    LDA #$FF
    STA $9012           ; $FF & $12 = $12: CHR bank 2, not bank 10
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$82
    JSR checkPpu
    LDA error
    BNE conflictFail
    LDA #$01
    STA conflictOk
conflictFail:
    LDA #$89
    STA lastChr

done:
    JMP done

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

checkPpu:
    STX temp
    JSR readPpuByte
    CMP temp
    BEQ checkPpuOk
    LDA #$01
    STA error
checkPpuOk:
    RTS

fixedBankSig:
    .byte $5e

nmi:
    RTI
irq:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Build the mapper 89 (Sunsoft-2 on Sunsoft-3) test ROM: 128 KiB PRG, 128 KiB CHR. */
export function buildMapper89Rom() {
  const { image } = assemble6502(MAPPER89_SOURCE, { origin: 0xc000, fill: 0xff });
  const prg = buildBanked16kWithBusTable(image, 8, 0x40);
  return buildInesRom(prg, buildSignatureChrBanks(16, 8192, 0x80), 89, true);
}

const MAPPER93_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Sunsoft-2 on Sunsoft-3R (iNES mapper 93) test ROM - original homebrew (CC0-1.0)
;
; - 128 KiB PRG (8 x 16 KiB, banks 0-6 marker $40+bank with a $00-$FF
;   bus-conflict table at $9000, bank 7 fixed code at $8000-$FFFF),
;   8 KiB CHR RAM (header CHR-ROM size 0), vertical mirroring
; - Register $8000-$FFFF data .PPP ...E with AND bus conflicts:
;   bits 6-4 PRG bank, bit 0 CHR-RAM enable (disabled at reset);
;   writes/reads of CHR RAM while disabled are ignored / open bus
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 conflictOk,
;   $03 chrOk, $04 lastPrg ($45)
; ---------------------------------------------------------------
.equ fixedBank  $00
.equ prgOk      $01
.equ conflictOk $02
.equ chrOk      $03
.equ lastPrg    $04
.equ ppuAddrHi  $20
.equ ppuAddrLo  $21
.equ ppuValue   $22
.equ temp       $23
.equ error      $2f

.org $C000
fixedMarker:
    .byte $47
.org $C010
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA fixedBankSig
    STA fixedBank

    ; --- PRG banking without conflicts ---
    LDA #$00
    STA error
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA $C000
    CMP #$47
    BNE prgFail
    LDA #$51
    STA $9051           ; $51 & $51 = $51: PRG 5, CHR RAM on
    LDA $8000
    CMP #$45
    BNE prgFail
    LDA #$21
    STA $9021           ; PRG 2, CHR RAM on
    LDA $8000
    CMP #$42
    BNE prgFail
    LDA #$71
    STA $9071           ; PRG 7, CHR RAM on
    LDA $8000
    CMP #$47
    BNE prgFail
    LDA #$01
    STA $9001           ; PRG 0, CHR RAM on
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA error
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- CHR RAM enable and disabled write/read protection ---
    LDA #$00
    STA error
    LDA #$00
    STA $9000           ; disable CHR RAM again (PRG test enabled it)
    ; CHR RAM is disabled: this write must be ignored.
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDA #$55
    STA ppuValue
    JSR writePpuByte
    LDA #$01
    STA $9001           ; enable CHR RAM, PRG 0
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$00
    JSR checkPpu         ; write while disabled was ignored
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDA #$5A
    STA ppuValue
    JSR writePpuByte
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$5A
    JSR checkPpu
    LDA #$1F
    STA ppuAddrHi
    LDA #$FF
    STA ppuAddrLo
    LDA #$77
    STA ppuValue
    JSR writePpuByte
    LDA #$00
    STA $9000           ; disabled, PRG 0
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDA #$33
    STA ppuValue
    JSR writePpuByte     ; must be ignored while disabled
    LDA #$1F
    STA ppuAddrHi
    LDA #$FF
    STA ppuAddrLo
    LDA #$11
    STA ppuValue
    JSR writePpuByte     ; must be ignored while disabled
    LDA #$01
    STA $9001           ; re-enable CHR RAM
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$5A
    JSR checkPpu
    LDA #$1F
    STA ppuAddrHi
    LDA #$FF
    STA ppuAddrLo
    LDX #$77
    JSR checkPpu
    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
chrFail:

    ; --- AND bus conflicts ---
    LDA #$00
    STA error
    LDA #$FF
    STA $9051           ; $FF & $51 = $51: PRG 5, CHR RAM on
    LDA $8000
    CMP #$45
    BNE conflictFail
    LDA #$41
    STA $9011           ; $41 & $11 = $01: PRG 0 (not 4), CHR RAM on
    LDA $8000
    CMP #$40
    BNE conflictFail
    LDA #$FF
    STA $9001           ; $FF & $01 = $01: PRG 0, CHR RAM on
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDX #$5A
    JSR checkPpu
    LDA error
    BNE conflictFail
    LDA #$01
    STA conflictOk
conflictFail:
    LDA #$51
    STA $9051
    LDA $8000
    STA lastPrg

done:
    JMP done

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

checkPpu:
    STX temp
    JSR readPpuByte
    CMP temp
    BEQ checkPpuOk
    LDA #$01
    STA error
checkPpuOk:
    RTS

fixedBankSig:
    .byte $5e

nmi:
    RTI
irq:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Build the mapper 93 (Sunsoft-2 on Sunsoft-3R) test ROM: 128 KiB PRG, 8 KiB CHR RAM. */
export function buildMapper93Rom() {
  const { image } = assemble6502(MAPPER93_SOURCE, { origin: 0xc000, fill: 0xff });
  const prg = buildBanked16kWithBusTable(image, 8, 0x40);
  return buildInesRom(prg, new Uint8Array(0), 93, true);
}

const MAPPER113_SOURCE = `
; ---------------------------------------------------------------
; PolyCore HES NTD-8 (iNES mapper 113) test ROM - original homebrew (CC0-1.0)
;
; - 256 KiB PRG (8 x 32 KiB, marker $40+bank at $8000, identical code
;   at $C000-$FFFF), 128 KiB CHR (16 x 8 KiB marked $80+bank), header
;   vertical mirroring
; - Register addresses matching (address & $E100) == $4100, data MCPP PCCC:
;   bit 7 mirroring (0 horizontal, 1 vertical), bits 5-3 PRG bank,
;   bit 6 + bits 0-2 CHR bank; no bus conflicts
; - Tests all eight PRG banks, all sixteen CHR banks, combined PRG/CHR/
;   mirroring writes, nametable mirroring, ignored writes at $8000-$FFFF
;   and open-bus reads in the register range
; - Zero-page markers: $00 fixedBank ($5E), $01 prgOk, $02 chrOk,
;   $03 mirrorOk, $04 latchIgnoreOk, $05 openBusOk, $06 lastChr ($8C)
; ---------------------------------------------------------------
.equ fixedBank   $00
.equ prgOk       $01
.equ chrOk       $02
.equ mirrorOk    $03
.equ latchIgnoreOk $04
.equ openBusOk   $05
.equ lastChr     $06
.equ ppuAddrHi   $20
.equ ppuAddrLo   $21
.equ ppuValue    $22
.equ temp        $23
.equ error       $2f

.org $C000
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
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA fixedBankSig
    STA fixedBank

    ; --- all eight 32 KiB PRG banks via $4100/$5100/$5F00 ---
    LDA #$00
    STA error
    LDA $8000
    CMP #$40
    BNE prgFail
    LDX #$01
prgLoop:
    TXA
    ASL A
    ASL A
    ASL A               ; bank << 3 (PRG field bits 5-3)
    STA $4100
    LDA $8000
    STA temp
    TXA
    CLC
    ADC #$40
    CMP temp
    BNE prgFail
    INX
    CPX #$08
    BNE prgLoop
    LDA #$D9
    STA $5100           ; $5100 is a valid register address
    LDA $8000
    CMP #$43
    BNE prgFail
    LDA #$F4
    STA $5F00           ; $5F00 is a valid register address
    LDA $8000
    CMP #$46
    BNE prgFail
    ; invalid addresses must not change the latch ($46 stays mapped)
    LDA #$00
    STA $4000
    STA $4200
    STA $4400
    STA $5000
    STA $5E00
    STA $6000
    STA $8000
    STA $FFFF
    LDA $8000
    CMP #$46
    BNE prgFail
    LDA #$00
    STA $4100
    LDA $8000
    CMP #$40
    BNE prgFail
    LDA error
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; --- all sixteen 8 KiB CHR banks ---
    LDA #$00
    STA error
    LDX #$00
chrLoop:
    TXA
    AND #$07
    STA temp
    TXA
    AND #$08
    ASL A
    ASL A
    ASL A               ; bit 3 -> bit 6
    ORA temp
    STA $4100
    LDA ppuAddrHi
    STA $2006
    LDA #$00
    STA $2006
    STA ppuAddrLo
    LDA $2007
    LDA $2007
    STA ppuValue
    TXA
    CLC
    ADC #$80
    CMP ppuValue
    BNE chrFail
    LDA #$1F
    STA $2006
    LDA #$FF
    STA $2006
    LDA $2007
    LDA $2007
    STA ppuValue
    TXA
    CLC
    ADC #$80
    CMP ppuValue
    BNE chrFail
    INX
    CPX #$10
    BNE chrLoop
    ; combined write: PRG 6, CHR 12, vertical mirroring ($F4)
    LDA #$F4
    STA $4100
    LDA $8000
    CMP #$46
    BNE chrFail
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$8C
    BNE chrFail
    ; PRG 3, CHR 5, horizontal mirroring ($1D)
    LDA #$1D
    STA $4100
    LDA $8000
    CMP #$43
    BNE chrFail
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$85
    BNE chrFail
    LDA error
    BNE chrFail
    LDA #$01
    STA chrOk
    LDA #$8C
    STA lastChr
chrFail:

    ; --- mirroring control: bit 7 0 = horizontal, 1 = vertical ---
    LDA #$00
    STA error
    LDA #$00
    STA $4100           ; PRG 0, CHR 0, horizontal
    LDA #$20
    LDY #$00
    LDX #$11
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$22
    JSR writePpuAt
    LDA #$28
    LDY #$00
    LDX #$33
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$22           ; horizontal: $2000 mirrors $2400
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$33
    JSR checkPpu
    LDA #$2C
    LDY #$00
    LDX #$33           ; horizontal: $2C00 mirrors $2800
    JSR checkPpu
    LDA #$80
    STA $4100           ; PRG 0, CHR 0, vertical
    LDA #$20
    LDY #$00
    LDX #$44
    JSR writePpuAt
    LDA #$24
    LDY #$00
    LDX #$55
    JSR writePpuAt
    LDA #$20
    LDY #$00
    LDX #$44
    JSR checkPpu
    LDA #$28
    LDY #$00
    LDX #$44           ; vertical: $2800 mirrors $2000
    JSR checkPpu
    LDA #$24
    LDY #$00
    LDX #$55
    JSR checkPpu
    LDA #$2C
    LDY #$00
    LDX #$55           ; vertical: $2C00 mirrors $2400
    JSR checkPpu
    LDA error
    BNE mirrorFail
    LDA #$01
    STA mirrorOk
mirrorFail:

    ; --- no $8000-$FFFF compatibility latch (unlike mapper 79) ---
    LDA #$00
    STA error
    LDA #$00
    STA $4100           ; PRG 0, CHR 0, horizontal
    LDA #$47
    STA $8000           ; would select PRG 1 with a mapper 79 latch
    STA $FFFF
    LDA #$3B
    STA $8000
    LDA #$00
    STA ppuAddrHi
    STA ppuAddrLo
    LDA ppuAddrHi
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$80
    BNE latchFail
    LDA #$01
    STA latchIgnoreOk
latchFail:

    ; --- open-bus reads in the register range ---
    LDA $5F00
    CMP #$5F
    BNE openFail
    LDA #$01
    STA openBusOk
openFail:

done:
    JMP done

readPpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA $2007
    LDA $2007
    RTS

writePpuByte:
    LDA ppuAddrHi
    STA $2006
    LDA ppuAddrLo
    STA $2006
    LDA ppuValue
    STA $2007
    RTS

writePpuAt:
    STA ppuAddrHi
    STY ppuAddrLo
    STX ppuValue
    JSR writePpuByte
    RTS

checkPpu:
    STA ppuAddrHi
    STY ppuAddrLo
    JSR readPpuByte
    STX temp
    CMP temp
    BEQ checkPpuOk
    LDA #$01
    STA error
checkPpuOk:
    RTS

fixedBankSig:
    .byte $5e

nmi:
    RTI
irq:
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Build the mapper 113 (HES NTD-8) test ROM: 256 KiB PRG, 128 KiB CHR. */
export function buildMapper113Rom() {
  const { image } = assemble6502(MAPPER113_SOURCE, { origin: 0xc000, fill: 0xff });
  const prg = new Uint8Array(8 * 32768);
  prg.fill(0xff);
  for (let bank = 0; bank < 8; bank++) {
    prg[bank * 32768] = (0x40 + bank) & 0xff;
    prg.set(image, bank * 32768 + 0x4000);
  }
  return buildInesRom(prg, buildSignatureChrBanks(16, 8192, 0x80), 113, true);
}

const PPUEDGE_SOURCE = `
; ---------------------------------------------------------------
; PolyCore PPU edge-case test ROM - original homebrew (CC0-1.0)
;
; - NROM mapper 0, 16 KiB PRG, 8 KiB CHR, vertical mirroring
; - Self-tests: $2002 low 5 bits from PPU open bus, palette $2007 read
;   top 2 bits from PPU open bus, CPU $4018 open bus, sprite-0 hit
;   suppressed while the left column is hidden and set when shown
; - Then draws a fixed static frame (palette 0F/16/2A/1E + tile
;   pattern + one sprite) with PPUMASK = $3F (greyscale + red emphasis
;   + BG/sprites + left columns shown) and loops forever
; - Zero-page markers: $00 $5E, $01 ppuOpenBusOk, $02 paletteOpenBusOk,
;   $03 cpuOpenBusOk, $04 clipNoHitOk, $05 clipHitOk, $06 sceneReady
; ---------------------------------------------------------------
.equ marker          $00
.equ ppuOpenBusOk    $01
.equ paletteOpenBusOk $02
.equ cpuOpenBusOk    $03
.equ clipNoHitOk     $04
.equ clipHitOk       $05
.equ sceneReady      $06
.equ ppuAddrHi       $20
.equ ppuAddrLo       $21
.equ ppuValue        $22
.equ temp            $23

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $2003
    STA $4010
    STA $4015
    LDA #$40
    STA $4017
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA #$5e
    STA marker

waitFirst:
    LDA $2002
    BPL waitFirst

    ; --- PPU $2002 low 5 bits from PPU open bus ---
    LDA #$1D
    STA $2005
    LDA $2002
    AND #$1F
    CMP #$1D
    BNE ppuOpenFail
    LDA #$01
    STA ppuOpenBusOk
ppuOpenFail:

    ; --- palette read: top 2 bits from PPU open bus ---
    LDA #$3F
    STA $2006
    LDA #$01
    STA $2006
    LDA #$16
    STA $2007
    LDA #$3F
    STA $2006
    LDA #$01
    STA $2006
    LDA #$C0
    STA $2000
    LDA $2007
    CMP #$D6
    BNE palOpenFail
    LDA #$01
    STA paletteOpenBusOk
palOpenFail:
    LDA #$00
    STA $2000

    ; --- CPU $4018 open bus ---
    LDA $4018
    CMP #$40
    BNE cpuOpenFail
    LDA #$01
    STA cpuOpenBusOk
cpuOpenFail:

    ; --- scene: palette, solid BG, sprite 0 in the hidden left column ---
    LDA #$3F
    STA $2006
    LDA #$00
    STA $2006
    LDX #$00
scenePal:
    LDA paletteScene,X
    STA $2007
    INX
    CPX #$20
    BNE scenePal
    LDA #$20
    STA $2006
    LDA #$00
    STA $2006
    LDA #$01
    LDY #$03
ntOuter:
    LDX #$00
ntInner:
    STA $2007
    INX
    BNE ntInner
    DEY
    BNE ntOuter
    LDX #$C0
ntRest:
    STA $2007
    DEX
    BNE ntRest
    LDA #$00
    LDX #$40
attrLoop:
    STA $2007
    DEX
    BNE attrLoop
    ; OAM: sprite 0 at X=0, Y=9 (top line 10), tile 4 (solid); hide the rest
    LDA #$00
    STA $2003
    LDA #$09
    STA $2004
    LDA #$04
    STA $2004
    LDA #$00
    STA $2004
    LDA #$00
    STA $2004
    LDA #$FF
    LDX #$FC
oamHide:
    STA $2004
    DEX
    BNE oamHide

waitClipStart:
    LDA $2002
    BPL waitClipStart
    LDA #$00
    STA $2005
    STA $2005
    LDA #$18
    STA $2001
waitClipEnd:
    LDA $2002
    BPL waitClipEnd
    AND #$40
    BNE clipWrong
    LDA #$01
    STA clipNoHitOk
clipWrong:
    LDA #$1E
    STA $2001
waitClipHit:
    LDA $2002
    BPL waitClipHit
    AND #$40
    BEQ clipMissed
    LDA #$01
    STA clipHitOk
clipMissed:

    ; --- final fixed image: greyscale + red emphasis, static tiles/sprite ---
    LDA #$00
    STA $2001
    STA $2000
    LDA #$3F
    STA $2006
    LDA #$00
    STA $2006
    LDX #$00
finalPal:
    LDA paletteFinal,X
    STA $2007
    INX
    CPX #$20
    BNE finalPal
    LDA #$20
    STA $2006
    LDA #$00
    STA $2006
    LDA #$00
    LDY #$03
ntClearOuter:
    LDX #$00
ntClearInner:
    STA $2007
    INX
    BNE ntClearInner
    DEY
    BNE ntClearOuter
    LDX #$C0
ntClearRest:
    STA $2007
    DEX
    BNE ntClearRest
    LDX #$40
attrClear:
    STA $2007
    DEX
    BNE attrClear
    LDA #$20
    STA $2006
    LDA #$01
    STA $2006
    LDA #$01
    STA $2007
    LDA #$02
    STA $2007
    LDA #$03
    STA $2007
    LDA #$04
    STA $2007
    ; OAM: sprite 0 at X=64, Y=79 (top line 80), tile 4; hide the rest
    LDA #$00
    STA $2003
    LDA #$4F
    STA $2004
    LDA #$04
    STA $2004
    LDA #$00
    STA $2004
    LDA #$40
    STA $2004
    LDA #$FF
    LDX #$FC
oamHideFinal:
    STA $2004
    DEX
    BNE oamHideFinal
    LDA #$00
    STA $2000
    STA $2005
    STA $2005
    LDA #$3F
    STA $2001
    LDA #$01
    STA sceneReady
done:
    JMP done

nmi:
    RTI
irq:
    RTI

paletteScene:
    .byte $0F, $30, $16, $12
    .byte $0F, $2A, $1A, $30
    .byte $0F, $28, $27, $30
    .byte $0F, $24, $14, $30
    .byte $0F, $16, $28, $30
    .byte $0F, $2A, $30, $12
    .byte $0F, $24, $30, $27
    .byte $0F, $30, $16, $2A

paletteFinal:
    .byte $0F, $16, $2A, $1E
    .byte $0F, $30, $16, $12
    .byte $0F, $28, $27, $30
    .byte $0F, $24, $14, $30
    .byte $0F, $2A, $30, $16
    .byte $0F, $2A, $30, $12
    .byte $0F, $24, $30, $27
    .byte $0F, $30, $16, $2A

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Build the PPU edge-case test ROM: 16 KiB PRG, 8 KiB CHR, vertical mirroring. */
export function buildPpuEdgeRom() {
  const { image } = assemble6502(PPUEDGE_SOURCE, { origin: 0xc000, fill: 0xff });
  const chr = new Uint8Array(8192);
  const tile = (index, low, high) => {
    const base = index * 16;
    for (let row = 0; row < 8; row++) {
      chr[base + row] = low;
      chr[base + 8 + row] = high;
    }
  };
  tile(1, 0xff, 0xff); // solid color 3
  tile(2, 0xaa, 0x55); // alternating color 1 / color 2
  tile(3, 0x00, 0xff); // solid color 2
  tile(4, 0xff, 0x00); // solid color 1
  return buildInesRom(image, chr, 0, true);
}

const FRAMEIRQ_SOURCE = `
; ---------------------------------------------------------------
; PolyCore APU frame-counter IRQ test ROM - original homebrew (CC0-1.0)
;
; - NROM mapper 0, 16 KiB PRG, 8 KiB CHR, PPU NMI used as frame clock
; - Frames 1-8: $4017=$00 (4-step, IRQ enabled), IRQ handler increments
;   irqCount and reads $4015 (status bit 6 visible in lastStatus)
; - Frames 9-12: $4017=$40 inhibits the IRQ (irqCount stays constant)
; - Frames 13-16: $4017=$80 (5-step mode) never raises an IRQ
; - Frames 17-20: $4017=$00 re-enables 4-step IRQs; at least 3 IRQs
; - Zero-page markers: $00 nmiCount, $01 irqCount, $02 $5E,
;   $03 stage1, $04 inhibitOk, $05 fiveStepOk, $06 reenableOk,
;   $07 finalIrq, $08 finalNmi (20), $09 lastStatus
; ---------------------------------------------------------------
.equ nmiCount   $00
.equ irqCount   $01
.equ marker     $02
.equ stage1     $03
.equ inhibitOk  $04
.equ fiveStepOk $05
.equ reenableOk $06
.equ finalIrq   $07
.equ finalNmi   $08
.equ lastStatus $09

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4010
    STA $4015
    LDA #$40
    STA $4017
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA #$5e
    STA marker

waitVblank:
    LDA $2002
    BPL waitVblank
    LDA #$80
    STA $2000          ; enable NMI as frame clock
    LDA #$00
    STA $4017          ; 4-step mode, frame IRQ enabled
    CLI
wait8:
    LDA nmiCount
    CMP #$08
    BCC wait8
    SEI
    LDA irqCount
    STA stage1
    LDA #$40
    STA $4017          ; inhibit frame IRQ
    CLI
wait12:
    LDA nmiCount
    CMP #$0C
    BCC wait12
    LDA irqCount
    CMP stage1
    BNE inhibitFail
    LDA #$01
    STA inhibitOk
inhibitFail:
    SEI
    LDA irqCount
    STA stage1
    LDA #$80
    STA $4017          ; 5-step mode: never sets the frame IRQ flag
    CLI
wait16:
    LDA nmiCount
    CMP #$10
    BCC wait16
    LDA irqCount
    CMP stage1
    BNE fiveFail
    LDA #$01
    STA fiveStepOk
fiveFail:
    SEI
    LDA irqCount
    STA stage1
    LDA #$00
    STA $4017          ; 4-step mode, frame IRQ enabled again
    CLI
wait20:
    LDA nmiCount
    CMP #$14
    BCC wait20
    LDA irqCount
    SEC
    SBC stage1
    CMP #$03
    BCC reenableFail
    LDA #$01
    STA reenableOk
reenableFail:
    SEI
    LDA #$40
    STA $4017
    LDA irqCount
    STA finalIrq
    LDA nmiCount
    STA finalNmi
done:
    CLI
    JMP done

nmi:
    INC nmiCount
    RTI

irq:
    PHA
    TXA
    PHA
    LDA $4015
    STA lastStatus
    INC irqCount
    PLA
    TAX
    PLA
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;

/** Build the APU frame-counter IRQ test ROM: 16 KiB PRG, 8 KiB CHR. */
export function buildFrameIrqRom() {
  const { image } = assemble6502(FRAMEIRQ_SOURCE, { origin: 0xc000, fill: 0xff });
  return buildInesRom(image, buildSignatureChrBanks(1, 8192, 0x80), 0, true);
}

const DMC_SOURCE = `
; ---------------------------------------------------------------
; PolyCore DMC channel test ROM - original homebrew (CC0-1.0)
;
; - NROM mapper 0, 16 KiB PRG, 8 KiB CHR
; - $4011 direct load $40 is marked before playback starts
; - 17-byte sample at $E000 ($4012=$80, $4013=$01), rate $F (54 cycles/bit)
; - Phase 1: DMC IRQ off frame IRQ ($4017=$40); the sample-end IRQ reads
;   $4015 ($80) and clears/disables DMC via $4015=$00
; - Phase 2: 4-step frame IRQ enabled while interrupts are masked, then a
;   second sample is played; the handler reads both flags ($C0), clears
;   both and reads $4015 again as $00
; - Zero-page markers: $00 $5E, $01 $A5 (direct load), $02 irqCount,
;   $03 firstStatus, $04 secondStatus, $05 dmcOk, $06 overlapOk,
;   $07 $D0 (final), $08 tempStatus, $09 clearStatus
; ---------------------------------------------------------------
.equ marker      $00
.equ directMark  $01
.equ irqCount    $02
.equ firstStatus $03
.equ secondStatus $04
.equ dmcOk       $05
.equ overlapOk   $06
.equ finalMark   $07
.equ tempStatus  $08
.equ clearStatus $09

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4010
    STA $4015
    LDA #$40
    STA $4017          ; inhibit frame IRQ during phase 1
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp

    LDA #$5e
    STA marker

    ; --- direct load $4011 = $40 ---
    LDA #$40
    STA $4011
    LDA #$a5
    STA directMark

    ; --- phase 1: sample-end DMC IRQ with frame IRQ inhibited ---
    LDA #$8f            ; IRQ on, loop off, rate $F (54 cycles/bit)
    STA $4010
    LDA #$80            ; sample address $E000 ($E000 >> 6 low byte)
    STA $4012
    LDA #$01            ; 17 bytes: (1 << 4) + 1
    STA $4013
    LDA #$10            ; enable DMC -> load DMA
    STA $4015
    CLI
waitDmcIrq:
    LDA irqCount
    BEQ waitDmcIrq
    LDA firstStatus
    AND #$c0
    CMP #$80
    BNE phase2
    LDA clearStatus
    BNE phase2
    LDA #$01
    STA dmcOk

    ; --- phase 2: DMC IRQ overlaps a pending 4-step frame IRQ ---
phase2:
    SEI
    LDA #$00
    STA $4017          ; 4-step frame IRQ enabled (3/4-cycle reset)
    ; Delay ~36,000 cycles: the frame IRQ flag sets at 29,830 cycles.
    LDY #$1c
    LDX #$00
waitFrameIrq:
    DEX
    BNE waitFrameIrq
    DEY
    BNE waitFrameIrq

    ; Start a second sample while interrupts stay masked.
    LDA #$8f
    STA $4010
    LDA #$80
    STA $4012
    LDA #$01
    STA $4013
    LDA #$10
    STA $4015
    ; Delay ~10,240 cycles: the sample IRQ sets after ~6,538 cycles.
    LDY #$08
    LDX #$00
waitSample:
    DEX
    BNE waitSample
    DEY
    BNE waitSample
    CLI
waitOverlap:
    LDA irqCount
    CMP #$02
    BCC waitOverlap
    LDA secondStatus
    AND #$c0
    CMP #$c0
    BNE phaseDone
    LDA clearStatus
    BNE phaseDone
    LDA #$01
    STA overlapOk
phaseDone:
    SEI
    LDA #$40
    STA $4017          ; inhibit further frame IRQs
    LDA #$d0
    STA finalMark
done:
    JMP done

irq:
    PHA
    TXA
    PHA
    INC irqCount
    LDA $4015
    STA tempStatus
    LDA irqCount
    CMP #$02
    BNE storeFirst
    LDA tempStatus
    STA secondStatus
    JMP irqClear
storeFirst:
    LDA tempStatus
    STA firstStatus
irqClear:
    LDA #$00
    STA $4015          ; clears the DMC IRQ flag and disables DMC
    LDA $4015          ; no frame or DMC IRQ flags remain
    STA clearStatus
    PLA
    TAX
    PLA
    RTI

.org $E000
sampleData:
    .byte $aa, $aa, $aa, $aa, $aa, $aa, $aa, $aa, $aa
    .byte $aa, $aa, $aa, $aa, $aa, $aa, $aa, $aa

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** Build the DMC channel test ROM: 16 KiB PRG, 8 KiB CHR. */
export function buildDmcRom() {
  const { image } = assemble6502(DMC_SOURCE, { origin: 0xc000, fill: 0xff });
  return buildInesRom(image, buildSignatureChrBanks(1, 8192, 0x80), 0, true);
}

const APU27_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Round 27 APU test ROM - original homebrew (CC0-1.0)
;
; - NROM mapper 0, 16 KiB PRG, 8 KiB CHR
; - 4-step frame counter: two IRQs, $4015 frame flag $40, read clears it
; - 5-step mode: no frame IRQ over two periods, immediate quarter+half
;   clock on $4017=$80 advances the pulse length counter
; - Length counter: halt flag holds the length, clearing halt expires it,
;   writing $4003 restarts it while enabled
; - Triangle linear counter control flag halts the triangle length
;   counter; clearing control (with linear reload 0) lets it expire
; - Zero-page markers:
;   $00 $5E magic, $01 irqCount (2), $02 firstStatus ($40),
;   $03 clearStatus (no $40), $04 secondStatus ($40), $05 irqOk,
;   $06 fiveStepQuietOk, $07 lengthImmediateOk, $08 lengthHaltOk,
;   $09 lengthExpireOk, $0A lengthRestartOk, $0B triangleHaltOk,
;   $0C triangleExpireOk, $0D $D0 final
; ---------------------------------------------------------------
.equ marker       $00
.equ irqCount     $01
.equ firstStatus  $02
.equ clearStatus  $03
.equ secondStatus $04
.equ irqOk        $05
.equ fiveStepOk   $06
.equ lenImmOk     $07
.equ lenHaltOk    $08
.equ lenExpireOk  $09
.equ lenRestartOk $0a
.equ triHaltOk    $0b
.equ triExpireOk  $0c
.equ finalMark    $0d

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $4010
    STA $4011
    STA $4015
    LDX #$2F
    LDA #$00
clear:
    STA $00,X
    DEX
    BPL clear
    LDA #$40
    STA $4017        ; inhibit frame IRQ
    LDA #$5e
    STA marker
    LDA #$00
    STA $4017        ; 4-step frame IRQ enabled (delayed reset)
    CLI
waitIrq:
    LDA irqCount
    CMP #$02
    BCC waitIrq
    SEI
    LDA irqCount
    CMP #$02
    BNE irqTestDone
    LDA firstStatus
    AND #$40
    BEQ irqTestDone
    LDA clearStatus
    AND #$40
    BNE irqTestDone
    LDA secondStatus
    AND #$40
    BEQ irqTestDone
    LDA #$01
    STA irqOk
irqTestDone:
    ; 5-step mode: no frame IRQ over ~90k cycles
    LDA #$80
    STA $4017
    CLI
    LDY #$46
    LDX #$00
waitFive:
    DEX
    BNE waitFive
    DEY
    BNE waitFive
    SEI
    LDA irqCount
    CMP #$02
    BNE fiveDone
    LDA #$01
    STA fiveStepOk
fiveDone:
    ; pulse1: enabled, length index 3 = 2, no halt
    LDA #$01
    STA $4015
    LDA #$00
    STA $4000
    STA $4001
    STA $4002
    LDA #$18          ; length index 3 (2), period high 0
    STA $4003
    LDA $4015
    AND #$01
    BEQ lenImmDone
    ; $4017=$80 clocks quarter+half after the 3/4-cycle reset delay:
    ; 2 -> 1 immediately, next half frame at +14914 cycles -> 0.
    LDA #$80
    STA $4017
    LDY #$0c          ; ~15.4k cycles
    LDX #$00
waitImm:
    DEX
    BNE waitImm
    DEY
    BNE waitImm
    LDA $4015
    AND #$01
    BNE lenImmDone
    LDA #$01
    STA lenImmOk
lenImmDone:
    ; length halt: halt bit holds length 2 across two frames
    LDA #$20          ; pulse1 halt, duty 0, decay 0
    STA $4000
    LDA #$18
    STA $4003
    LDA $4015
    AND #$01
    BEQ lenHaltDone
    LDY #$46
    LDX #$00
waitHalt:
    DEX
    BNE waitHalt
    DEY
    BNE waitHalt
    LDA $4015
    AND #$01
    BEQ lenHaltDone
    LDA #$01
    STA lenHaltOk
lenHaltDone:
    ; clear halt: length 2 expires after two half frames
    LDA #$00
    STA $4000
    LDY #$46
    LDX #$00
waitExpire:
    DEX
    BNE waitExpire
    DEY
    BNE waitExpire
    LDA $4015
    AND #$01
    BNE lenRestartDone
    LDA #$01
    STA lenExpireOk
    ; restart: writing $4003 while enabled reloads length index 3 = 2
    LDA #$18
    STA $4003
    LDA $4015
    AND #$01
    BEQ lenRestartDone
    LDA #$01
    STA lenRestartOk
lenRestartDone:
    ; triangle: control flag halts length counter, linear reload 0
    LDA #$04
    STA $4015
    LDA #$80          ; control=1, linear reload 0
    STA $4008
    LDA #$00
    STA $400A
    LDA #$28          ; length index 5 = 4, period high 0
    STA $400B
    LDY #$28          ; ~52k cycles: > 1 half frame
    LDX #$00
waitTriHalt:
    DEX
    BNE waitTriHalt
    DEY
    BNE waitTriHalt
    LDA $4015
    AND #$04
    BEQ triHaltDone
    LDA #$01
    STA triHaltOk
triHaltDone:
    ; clear control and reload value: next quarter clears the linear
    ; counter, length halt releases, four half frames expire the length
    LDA #$00
    STA $4008
    LDY #$46
    LDX #$00
waitTriExpire:
    DEX
    BNE waitTriExpire
    DEY
    BNE waitTriExpire
    LDA $4015
    AND #$04
    BNE triExpireDone
    LDA #$01
    STA triExpireOk
triExpireDone:
    LDA #$d0
    STA finalMark
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA $4015
    LDX irqCount
    CPX #$01
    BNE irqSecond
    STA firstStatus
    LDA $4015
    STA clearStatus
    JMP irqDone
irqSecond:
    STA secondStatus
irqDone:
    PLA
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;

/** Build the Round 27 APU test ROM: 16 KiB PRG, 8 KiB CHR. */
export function buildApu27Rom() {
  const { image } = assemble6502(APU27_SOURCE, { origin: 0xc000, fill: 0xff });
  return buildInesRom(image, buildSignatureChrBanks(1, 8192, 0x80), 0, true);
}

const INPUT27_SOURCE = `
; ---------------------------------------------------------------
; PolyCore Round 27 input test ROM - original homebrew (CC0-1.0)
;
; - NROM mapper 0, 16 KiB PRG, 8 KiB CHR
; - Re-strobes $4016 and reads both ports 24 times per pass, storing
;   each serial bit in zero page: $20-$37 = $4016 stream, $40-$57 =
;   $4017 stream. Works with a Four Score (player 1+3 on $4016,
;   player 2+4 on $4017, signature byte) or standard controllers.
; - $01/$02 hold the raw bytes read from $4016/$4017 after the 24 bits.
; - Does not touch PPU registers so tests can preload a picture for the
;   Zapper light-sense reads.
; ---------------------------------------------------------------
.equ JOY1     $4016
.equ JOY2     $4017
.equ marker   $00
.equ raw4016  $01
.equ raw4017  $02
.equ buf4016  $20
.equ buf4017  $40

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$5e
    STA marker
main:
    LDA #$01
    STA JOY1
    LDA #$00
    STA JOY1
    LDX #$00
readLoop:
    LDA JOY1
    AND #$01
    STA buf4016,X
    LDA JOY2
    AND #$01
    STA buf4017,X
    INX
    CPX #$18
    BNE readLoop
    LDA JOY1
    STA raw4016
    LDA JOY2
    STA raw4017
    JMP main

.org $FFFA
    .word reset
    .word reset
    .word reset
`;

/** Build the Round 27 input test ROM (opaque white tile 1 for Zapper tests). */
export function buildInput27Rom() {
  const { image } = assemble6502(INPUT27_SOURCE, { origin: 0xc000, fill: 0xff });
  const chr = new Uint8Array(8192);
  // Tile 1: solid colour 1 in every row (low bitplane $FF, high plane 0).
  for (let row = 0; row < 8; row++) chr[16 + row] = 0xff;
  return buildInesRom(image, chr, 0, true);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const outDir = join(ROOT, 'tests', 'roms');
  mkdirSync(outDir, { recursive: true });
  const roms = [
    ['polycore-demo.nes', buildDemoRom()],
    ['polycore-mmc1-scroll.nes', buildMmc1Rom()],
    ['polycore-mmc3.nes', buildMmc3Rom()],
    ['polycore-scroll-y.nes', buildScrollYRom()],
    ['polycore-apu-timing.nes', buildApuTimingRom()],
    ['polycore-mmc5.nes', buildMmc5Rom()],
    ['polycore-mmc5a.nes', buildMmc5aRom()],
    ['polycore-mapper6.nes', buildMapper6Rom()],
    ['polycore-axrom.nes', buildAxromRom()],
    ['polycore-mmc2.nes', buildMmc2Rom()],
    ['polycore-mmc4.nes', buildMmc4Rom()],
    ['polycore-colordreams.nes', buildColorDreamsRom()],
    ['polycore-gxrom.nes', buildGxromRom()],
    ['polycore-camerica.nes', buildCamericaRom()],
    ['polycore-sprite0.nes', buildSprite0Rom()],
    ['polycore-example.nes', buildExampleRom()],
    ['polycore-round11.nes', buildRound11Rom()],
    ['polycore-round12.nes', buildRound12Rom()],
    ['polycore-vrc4.nes', buildVrc4Rom()],
    ['polycore-mapper22.nes', buildMapper22Rom()],
    ['polycore-vrc2b.nes', buildVrc2bRom()],
    ['polycore-vrc2c.nes', buildVrc2cRom()],
    ['polycore-vrc6.nes', buildVrc6Rom()],
    ['polycore-namco163.nes', buildNamco163Rom()],
    ['polycore-namco163-8ch.nes', buildNamco163EightChannelRom()],
    ['polycore-mapper18.nes', buildMapper18Rom()],
    ['polycore-fme7.nes', buildFme7Rom()],
    ['polycore-vrc7.nes', buildVrc7Rom()],
    ['polycore-bandai-fcg.nes', buildBandaiFcgRom()],
    ['polycore-rambo1.nes', buildRambo1Rom()],
    ['polycore-sunsoft3.nes', buildSunsoft3Rom()],
    ['polycore-sunsoft4.nes', buildSunsoft4Rom()],
    ['polycore-tc0190.nes', buildTc0190Rom()],
    ['polycore-tc0690.nes', buildTc0690Rom()],
    ['polycore-unrom512.nes', buildUnrom512Rom()],
    ['polycore-action53.nes', buildAction53Rom()],
    ['polycore-cheapocabra.nes', buildCheapocabraRom()],
    ['polycore-quattro.nes', buildQuattroRom()],
    ['polycore-namco175.nes', buildNamco175Rom()],
    ['polycore-namco340.nes', buildNamco340Rom()],
    ['polycore-sugar8237.nes', buildSugar8237Rom()],
    ['polycore-mmc3-4screen.nes', buildMmc3FourScreenRom()],
    ['polycore-vrc1.nes', buildVrc1Rom()],
    ['polycore-irem.nes', buildIremRom()],
    ['polycore-bnrom.nes', buildBnromRom()],
    ['polycore-nina03.nes', buildNina03Rom()],
    ['polycore-mapper87.nes', buildMapper87Rom()],
    ['polycore-mapper89.nes', buildMapper89Rom()],
    ['polycore-mapper93.nes', buildMapper93Rom()],
    ['polycore-mapper113.nes', buildMapper113Rom()],
    ['polycore-ppuedge.nes', buildPpuEdgeRom()],
    ['polycore-frameirq.nes', buildFrameIrqRom()],
    ['polycore-dmc.nes', buildDmcRom()],
    ['polycore-apu27.nes', buildApu27Rom()],
    ['polycore-input27.nes', buildInput27Rom()],
    ...ROUND28_SMALL_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND28_MMC3_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND28_JY_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND28_MULTICART_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND29_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND30_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND31_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND32_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND33_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND34_ROMS.map(([name, build]) => [name, build()]),
    ...ROUND36_ROMS.map(([name, build]) => [name, build()]),
  ];
  for (const [name, rom] of roms) {
    const outPath = join(outDir, name);
    writeFileSync(outPath, rom);
    console.log(`Wrote ${outPath} (${rom.length} bytes, ${rom.length / 1024} KiB)`);
  }
}
