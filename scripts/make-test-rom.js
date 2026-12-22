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
 *
 * The ROMs are original work created for this repository (CC0-1.0 / public domain).
 * No copyrighted ROMs are used or downloaded.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble6502 } from './asm6502.js';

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
  ];
  for (const [name, rom] of roms) {
    const outPath = join(outDir, name);
    writeFileSync(outPath, rom);
    console.log(`Wrote ${outPath} (${rom.length} bytes, ${rom.length / 1024} KiB)`);
  }
}
