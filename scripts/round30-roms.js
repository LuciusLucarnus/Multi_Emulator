/**
 * Round 30 self-test ROMs for the last approximate NES mappers.
 *
 * - polycore-mapper19-audio.nes: Namco 163 $5800 read bit 7 (pin 22),
 *   sound update cadence with $E000 bit 6 halt, sound RAM auto-increment
 *   wrapping at $7F->$00.
 * - polycore-fme7-512k.nes: 512 KiB FME-7 with 6-bit PRG banking (banks
 *   32-63), ignored 5B audio ports and CPU-cycle IRQ on an audio-less board.
 * - polycore-vrc7b.nes: NES 2.0 mapper 85 submapper 1 (VRC7b), PRG/CHR
 *   banking, ignored FM audio writes and VRC IRQ in cycle mode.
 * - polycore-mmc5-scanline.nes: NES 2.0 mapper 5 submapper 0 (MMC5), real
 *   PPU nametable-read scanline detection, $5204 status/ack, $FFFA vector
 *   read reset and pending IRQ with the IRQ output disabled.
 *
 * All ROMs are original homebrew generated with the local 6502 assembler.
 */
import { assemble6502 } from './asm6502.js';

function makeInes(prg, chr, mapper, { mirroringVertical = true } = {}) {
  if (prg.length % 16384 !== 0) throw new Error('PRG size must be a multiple of 16 KiB');
  if (chr.length % 8192 !== 0) throw new Error('CHR size must be a multiple of 8 KiB');
  const header = new Uint8Array(16);
  header.set([0x4e, 0x45, 0x53, 0x1a], 0);
  header[4] = prg.length / 16384;
  header[5] = chr.length / 8192;
  header[6] = (mirroringVertical ? 0x01 : 0x00) | ((mapper & 0x0f) << 4);
  header[7] = mapper & 0xf0;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

function makeNes2(prg, chr, mapper, submapper, { mirroringVertical = true, prgRamShift = 0 } = {}) {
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
  header[8] = ((mapper >> 8) & 0x0f) | ((submapper & 0x0f) << 4);
  header[9] = ((prgBanks >> 8) & 0x0f) | (((chrBanks >> 8) & 0x0f) << 4);
  header[10] = prgRamShift & 0x0f;
  header[11] = 0;
  header[12] = 0; // NTSC
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set(header, 0);
  rom.set(prg, 16);
  rom.set(chr, 16 + prg.length);
  return rom;
}

function fillBanks(length, unitSize, baseByte) {
  if (length % unitSize !== 0) throw new Error('length must be a multiple of the unit size');
  const bytes = new Uint8Array(length);
  const banks = length / unitSize;
  for (let bank = 0; bank < banks; bank++) {
    bytes.fill((baseByte + bank) & 0xff, bank * unitSize, (bank + 1) * unitSize);
  }
  return bytes;
}

function expandFarBranches(source) {
  let count = 0;
  return source.replace(/^(\s*)(BNE|BEQ) done(\s*(?:;.*)?)$/gm, (_, indent, op) => {
    count += 1;
    const inverse = op === 'BNE' ? 'BEQ' : 'BNE';
    return `${indent}${inverse} ok${count}\n${indent}JMP done\nok${count}:`;
  });
}

function assembleAt(source, origin) {
  const { image } = assemble6502(expandFarBranches(source), { origin, fill: 0xff });
  return image;
}

function prologue(markerCount) {
  const clears = Array.from({ length: markerCount }, (_, i) => `    STA pass${i + 1}`).join('\n');
  return `reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA magic
${clears}
    LDA #$5e
    STA magic
`;
}

function ending(finalMarker) {
  return `done:
    LDA #$d0
    STA $${finalMarker.toString(16).padStart(2, '0')}
loop:
    JMP loop
irq:
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

/** Source for the mapper 19 pin-22/read/audio update self-test. */
function sourceMapper19() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ final  $04
.equ tmp    $10

.org $E000
${prologue(3)}
    ; --- pass1: $5800 read bit 7 reflects pin 22, not IRQ enable ---
    LDA #$00
    STA $E000         ; pin 22 input direction, sound enabled
    LDA #$05
    STA $5800         ; counter high = 5, IRQ enable = 0
    LDA $5800
    AND #$7f
    CMP #$05
    BNE done
    LDA $5800
    AND #$80
    BNE done          ; pin 22 is tied to GND on commercial boards
    LDA #$85
    STA $5800         ; write enable bit 7 = 1
    LDA $5800
    AND #$80
    BNE done          ; read bit 7 is still pin 22 (0), not enable
    LDA #$00
    STA $5000         ; acknowledge / clear low byte
    STA $5800         ; disable IRQ, clear high byte
    LDA #$01
    STA pass1

    ; --- pass2: sound update every 15 cycles and $E000 bit 6 halt ---
    LDA #$00
    STA $F800         ; sound RAM address 0, no auto-increment
    LDA #$f0
    STA $4800         ; waveform sample 0 = 0, sample 1 = 15
    LDA #$f8          ; auto-increment, start at channel 8 registers $78-$7F
    STA $F800
    LDA #$01
    STA $4800         ; $78 frequency low = 1
    LDA #$00
    STA $4800         ; $79 phase low
    STA $4800         ; $7a frequency mid
    STA $4800         ; $7b phase mid
    STA $4800         ; $7c length 256 / frequency high
    STA $4800         ; $7d phase high
    STA $4800         ; $7e wave address
    LDA #$0f
    STA $4800         ; $7f channel count 1 / volume 15
    LDA #$40
    STA $E000         ; halt sound output, pin 22 input
    LDX #$0c
waitHalt1:
    DEX
    BNE waitHalt1     ; 60 cycles halted
    LDA #$79
    STA $F800
    LDA $4800
    STA tmp           ; caught phase low byte
    LDX #$0c
waitHalt2:
    DEX
    BNE waitHalt2     ; another 60 cycles: phase must not move
    LDA #$79
    STA $F800
    LDA $4800
    CMP tmp
    BNE done
    LDA #$00
    STA $E000         ; resume sound updates
    LDX #$14
waitRun:
    DEX
    BNE waitRun       ; 100 cycles, about six channel updates
    LDA #$79
    STA $F800
    LDA $4800
    CMP tmp
    BEQ done          ; phase must have advanced after resume
    LDA #$01
    STA pass2

    ; --- pass3: sound RAM address auto-increment wraps at $7F -> $00 ---
    LDA #$ff          ; auto-increment, start at $7F
    STA $F800
    LDA #$a5
    STA $4800         ; writes $7F, address wraps to $00
    LDA #$5a
    STA $4800         ; writes $00, address becomes $01
    LDA #$7f
    STA $F800
    LDA $4800
    CMP #$a5
    BNE done
    LDA #$00
    STA $F800
    LDA $4800
    CMP #$5a
    BNE done
    LDA #$01
    STA pass3
${ending(4)}`;
}

/** Build the Round 30 mapper 19 audio/IRQ test ROM. */
export function buildMapper19AudioRom() {
  const image = assembleAt(sourceMapper19(), 0xe000);
  const prg = fillBanks(16 * 8192, 8192, 0x40);
  prg.set(image, 15 * 8192);
  const chr = fillBanks(64 * 1024, 1024, 0x20);
  return makeInes(prg, chr, 19, { mirroringVertical: true });
}

/** Source for the 512 KiB FME-7 (no 5B audio) self-test. */
function sourceFme7Large() {
  return `
.equ magic    $00
.equ pass1    $01
.equ pass2    $02
.equ pass3    $03
.equ final    $04
.equ irqCount $10

.org $E000
${prologue(3)}
    LDA #$00
    STA irqCount
    ; --- pass1: 6-bit PRG bank registers reach banks 32-63 ---
    LDA #$09
    STA $8000
    LDA #$20
    STA $A000         ; $8000 = bank 32
    LDA $9f00
    CMP #$60
    BNE done
    LDA #$09
    STA $8000
    LDA #$3f
    STA $A000         ; $8000 = bank 63
    LDA $9f00
    CMP #$7f
    BNE done
    LDA #$01
    STA pass1

    ; --- pass2: 5B audio ports are ignored on a 512 KiB FME-7 ---
    LDA #$09
    STA $8000
    LDA #$20
    STA $A000
    LDA #$00
    STA $C000         ; register select
    LDA #$0f
    STA $E000         ; data
    LDA #$07
    STA $C000
    LDA #$3f
    STA $E000
    LDA $9f00         ; bank register unchanged
    CMP #$60
    BNE done
    LDA #$01
    STA pass2

    ; --- pass3: CPU-cycle IRQ still operates without audio ---
    LDA #$0e
    STA $8000
    LDA #$10
    STA $A000         ; counter low = $10
    LDA #$0f
    STA $8000
    LDA #$00
    STA $A000         ; counter high = 0
    LDA #$0d
    STA $8000
    LDA #$81
    STA $A000         ; enable counter + IRQ
    CLI
    LDX #$60
waitIrq:
    LDA irqCount
    BNE gotIrq
    DEX
    BNE waitIrq
    JMP done
gotIrq:
    SEI
    LDA irqCount
    CMP #$01
    BNE done
    LDA #$01
    STA pass3

done:
    LDA #$d0
    STA $04
loop:
    JMP loop
irq:
    PHA
    INC irqCount
    LDA #$0d
    STA $8000
    LDA #$00
    STA $A000         ; disable counter and acknowledge IRQ
    PLA
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

/** Build the Round 30 512 KiB FME-7 test ROM. */
export function buildFme7LargeRom() {
  const image = assembleAt(sourceFme7Large(), 0xe000);
  const prg = fillBanks(64 * 8192, 8192, 0x40);
  prg.set(image, 63 * 8192);
  for (let bank = 0; bank < 64; bank++) {
    prg[bank * 8192 + 0x1f00] = (0x40 + bank) & 0xff;
  }
  const chr = new Uint8Array(8192);
  chr.fill(0x80);
  return makeInes(prg, chr, 69, { mirroringVertical: true });
}

/** Source for the NES 2.0 VRC7b (submapper 1, silent) self-test. */
function sourceVrc7b() {
  return `
.equ magic    $00
.equ pass1    $01
.equ pass2    $02
.equ pass3    $03
.equ final    $04
.equ irqCount $10

.org $E000
${prologue(3)}
    LDA #$00
    STA irqCount
    ; --- pass1: PRG/CHR banking on a VRC7b board ---
    LDA #$01
    STA $8000         ; bank 1 at $8000
    LDA #$02
    STA $8010         ; A4 wiring for $8008: bank 2 at $A000
    LDA #$03
    STA $9000         ; bank 3 at $C000
    LDA $8100
    CMP #$41
    BNE done
    LDA $a100
    CMP #$42
    BNE done
    LDA $c100
    CMP #$43
    BNE done
    LDA #$05
    STA $a000         ; CHR window 0 = bank 5
    LDA #$06
    STA $a008         ; CHR window 1 = bank 6
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007         ; buffer fill
    LDA $2007
    CMP #$85
    BNE done
    LDA #$04
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$86
    BNE done
    LDA #$01
    STA pass1

    ; --- pass2: FM register writes are ignored on VRC7b ---
    LDA #$30
    STA $9010
    LDA #$00
    STA $9030
    LDA #$00
    STA $9010
    LDA #$21
    STA $9030
    LDA #$01
    STA $9010
    LDA #$21
    STA $9030
    LDA #$10
    STA $9010
    LDA #$18
    STA $9030
    LDA #$20
    STA $9010
    LDA #$19
    STA $9030
    LDA #$30
    STA $9010
    LDA #$00
    STA $9030
    LDA #$01
    STA pass2

    ; --- pass3: VRC IRQ works in cycle mode on VRC7b ---
    LDA #$10
    STA $e008         ; latch = $10
    LDA #$06          ; cycle mode, enable, ack-off
    STA $f000
    CLI
    LDX #$60
waitIrq:
    LDA irqCount
    BNE gotIrq
    DEX
    BNE waitIrq
    JMP done
gotIrq:
    SEI
    LDA irqCount
    CMP #$01
    BNE done
    LDA #$01
    STA pass3

done:
    LDA #$d0
    STA $04
loop:
    JMP loop
irq:
    PHA
    INC irqCount
    LDA #$00
    STA $f000         ; disable IRQ
    STA $f008         ; acknowledge
    PLA
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

/** Build the Round 30 VRC7b test ROM (NES 2.0 mapper 85 submapper 1). */
export function buildVrc7bRom() {
  const image = assembleAt(sourceVrc7b(), 0xe000);
  const prg = fillBanks(16 * 8192, 8192, 0x40);
  prg.set(image, 15 * 8192);
  const chr = fillBanks(64 * 1024, 1024, 0x80);
  return makeNes2(prg, chr, 85, 1, { mirroringVertical: true });
}

/** Source for the MMC5 real-PPU scanline-detection self-test. */
function sourceMmc5Scanline() {
  return `
.equ magic    $00
.equ pass1    $01
.equ pass2    $02
.equ final    $03
.equ irqCount $10
.equ status1  $11
.equ status2  $12
.equ status3  $13

.org $E000
${prologue(2)}
    LDA #$00
    STA irqCount
    STA status1
    STA status2
    STA status3
    ; --- pass1: real PPU scanline snoop IRQ at target 4, $5204 status,
    ;     $FFFA reset ---
    LDA #$04
    STA $5203
    LDA #$80
    STA $5204         ; enable scanline IRQ
    LDA #$08
    STA $2001         ; background rendering on
    CLI
    LDX #$60
waitIrq:
    LDA irqCount
    BNE gotIrq
    DEX
    BNE waitIrq
    JMP done
gotIrq:
    SEI
    LDA status1
    CMP #$c0          ; pending + in-frame
    BNE done
    LDA status2
    CMP #$40          ; acknowledged, still in-frame
    BNE done
    LDA status3
    CMP #$00          ; $FFFA vector read reset in-frame
    BNE done
    LDA #$01
    STA pass1

    ; --- pass2: pending bit raises even when the IRQ output is disabled ---
    LDA #$00
    STA $5204         ; IRQ output off
    LDA #$03
    STA $5203         ; target 3 after the vector-read reset
    LDX #$60
waitPending:
    LDA $5204
    AND #$80
    BNE pendingSeen
    DEX
    BNE waitPending
    JMP done
pendingSeen:
    LDA $5204         ; read clears pending, in-frame remains
    STA status2
    AND #$80
    BNE done
    LDA status2
    AND #$40
    BEQ done
    LDA #$01
    STA pass2

done:
    LDA #$d0
    STA $03
loop:
    JMP loop
irq:
    PHA
    LDA $5204
    STA status1       ; first read: pending + in-frame ($C0)
    LDA $5204
    STA status2       ; pending cleared, in-frame still set ($40)
    LDA $fffa         ; vector read resets in-frame/counter
    LDA $5204
    STA status3       ; reset: $00
    LDA #$00
    STA $5203         ; disable further compare IRQs
    INC irqCount
    PLA
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

/** Build the Round 30 MMC5 scanline-snoop test ROM (NES 2.0 submapper 0). */
export function buildMmc5ScanlineRom() {
  const image = assembleAt(sourceMmc5Scanline(), 0xe000);
  const prg = fillBanks(32 * 1024, 8192, 0x40);
  prg.set(image, 3 * 8192);
  const chr = new Uint8Array(8192);
  return makeNes2(prg, chr, 5, 0, { mirroringVertical: true });
}

export const ROUND30_ROMS = [
  ['polycore-mapper19-audio.nes', buildMapper19AudioRom],
  ['polycore-fme7-512k.nes', buildFme7LargeRom],
  ['polycore-vrc7b.nes', buildVrc7bRom],
  ['polycore-mmc5-scanline.nes', buildMmc5ScanlineRom],
];
