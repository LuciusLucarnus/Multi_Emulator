#!/usr/bin/env node
/**
 * Builds PolyCore's Round-48 PSX CD-audio/DMA4 self-test programs into
 * tests/psx/programs/:
 * - cd-xa.hex: XA-ADPCM playback (Setmode 048h, Setfilter file1/ch1, ReadN
 *   from LBA0), SPU CD input enabled (AVOL 0x80), capture ring read back by
 *   DMA4 (SPU RAM 000..7FFh -> RAM 80020000h). The program sums the 512
 *   captured left/right samples and compares them with the generator
 *   reference constants from psx-r48-cd-images.js (decoded samples of the
 *   XA stream). It then switches the subheader filter to file1/ch2 (mono
 *   stream from LBA4), plays again and compares the mono reference sums.
 *   Log at 8001F000h:
 *     00 pass word (1 = all checks)   04 marker 600Dh
 *     08/0C XA1 captured sums L/R      10/14 XA1 expected sums L/R
 *     18/1C XA2 captured sums L/R      20/24 XA2 expected sums L/R
 * - cd-cdda.hex: CD-DA playback (Setmode 01h, Setloc LBA16, ReadN) from
 *   track 2, same capture/DMA4/sum check against the generator's CD-DA PCM
 *   reference; then Mute (capture ring sums become 0), then Demute (sums
 *   match the reference window again).
 *   Log: 00 pass word, 04 marker 600Dh, 08/0C CDDA sums L/R, 10/14 expected,
 *        18/1C muted sums L/R, 20/24 demuted sums L/R, 28/2C demuted expected.
 * - dma4.hex: DMA4 RAM->SPU-RAM block transfer (BS=4 x BA=3 words, TSA 300h)
 *   and burst transfer (8 words, TSA 320h), SPU->RAM readback via DMA4,
 *   MADR/BCR readback, DICR channel-4 flag/master enable and INTC source 3.
 *   Log: 00 pass word, 04 marker 600Dh, 08 mismatch count,
 *        0C MADR after block, 10 BCR after block, 14 DICR after transfer,
 *        18 DICR after flag clear, 1C I_STAT.3 before clear,
 *        20..2C block readback words 0/11, 30/34 burst readback words 0/7.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';
import {
  round48XaReferenceStream,
  round48CddaReferenceStream,
  ROUND48_XA_STREAMS,
  ROUND48_LBA,
} from './psx-r48-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND48_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND48_ORIGIN = 0x80000000;
export const ROUND48_LOG_BASE = 0x8001f000;
export const ROUND48_MARKER_VALUE = 0x600d;
export const ROUND48_CAPTURE_RAM = 0x80020000;
export const ROUND48_CAPTURE_L_RAM = 0x80020000;
export const ROUND48_CAPTURE_R_RAM = 0x80020100;

// Delay-loop iterations (3 CPU cycles per iteration). Calibrated so the SPU
// capture ring (512 frames) holds a complete 512-frame reference window.
export const ROUND48_XA_DELAY_ITERS = 140000;
export const ROUND48_CDDA_DELAY_ITERS = 140000;
export const ROUND48_MUTE_DELAY_ITERS = 140000;

// Capture window offsets inside the reference streams (frame index of the
// first frame in the 512-frame capture ring at the calibrated read time).
export const ROUND48_XA1_WINDOW = 253;
export const ROUND48_XA2_WINDOW = 212;
export const ROUND48_CDDA1_WINDOW = 254;
export const ROUND48_CDDA2_WINDOW = 1278;

function h32(value) {
  return (value >>> 0).toString(16).padStart(8, '0');
}

function windowSums(stream, startFrame, count = 512) {
  let l = 0;
  let r = 0;
  const frames = stream.length / 2;
  for (let i = 0; i < count; i++) {
    const f = (startFrame + i) % frames;
    l = (l + stream[f * 2]) | 0;
    r = (r + stream[f * 2 + 1]) | 0;
  }
  return { l: l >>> 0, r: r >>> 0 };
}

export function round48XaExpectedSums() {
  const stereo = round48XaReferenceStream(ROUND48_XA_STREAMS.stereo37800File1Ch1).frames;
  const mono = round48XaReferenceStream(ROUND48_XA_STREAMS.mono37800File1Ch2).frames;
  return {
    xa1: windowSums(stereo, ROUND48_XA1_WINDOW, 128),
    xa2: windowSums(mono, ROUND48_XA2_WINDOW, 128),
  };
}

export function round48CddaExpectedSums() {
  const cdda = round48CddaReferenceStream(
    Array.from({ length: ROUND48_LBA.CDDA_END - ROUND48_LBA.CDDA_START + 1 },
      (_, i) => ROUND48_LBA.CDDA_START + i),
  );
  return {
    cdda1: windowSums(cdda, ROUND48_CDDA1_WINDOW, 128),
    cdda2: windowSums(cdda, ROUND48_CDDA2_WINDOW, 128),
  };
}

function gpuFillLines(colorWord) {
  return `
  li $s5, 0xbf801810
  sw $zero, 4($s5)
  li $t0, 0x03000000
  sw $t0, 4($s5)
  li $t0, 0x05000000
  sw $t0, 4($s5)
  li $t0, 0x08000001
  sw $t0, 4($s5)
  li $t0, 0x06c58258
  sw $t0, 4($s5)
  li $t0, 0x07040010
  sw $t0, 4($s5)
  li $t0, 0xe3000000
  sw $t0, 0($s5)
  li $t0, 0xe403bd3f
  sw $t0, 0($s5)
  li $t0, 0xe1000000
  sw $t0, 0($s5)
  li $t0, 0x${h32(colorWord)}
  sw $t0, 0($s5)
  sw $zero, 0($s5)
  li $t0, 0x00f00140
  sw $t0, 0($s5)
`;
}

const CD_HELPERS = `
_cd_push:                     ; $a0 = parameter byte -> PARAMETER FIFO
  li $t0, 0xbf801800
  sb $zero, 0($t0)
  sb $a0, 2($t0)
  jr $ra
  nop
_cd_delay:                    ; $a0 = iterations; drains HINTSTS when pending
  li $t0, 0xbf801800
_cd_delay_loop:
  li $t1, 1
  sb $t1, 0($t0)
  lbu $t2, 3($t0)
  nop
  andi $t2, $t2, 7
  beq $t2, $zero, _cd_delay_none
  nop
  li $t1, 7
  sb $t1, 3($t0)
_cd_delay_none:
  addiu $a0, $a0, -1
  bne $a0, $zero, _cd_delay_loop
  nop
  sb $zero, 0($t0)
  jr $ra
  nop
_cd_do:                       ; $a0 = command, $a1 = delay iterations
  li $t0, 0xbf801800
  sb $zero, 0($t0)
  sb $a0, 1($t0)
  move $a0, $a1
  j _cd_delay
  nop
_delay:                       ; $a0 = iterations (3 cycles each)
  addiu $a0, $a0, -1
  bne $a0, $zero, _delay
  nop
  jr $ra
  nop
_dma_capture:                 ; capture 128-frame window -> 80020000h/80020100h
  ; Round 49: DMA4 is timed; capture ring keeps running. Read the safe
  ; sub-window frames 256..383 (bytes 200h..2FFh / 600h..6FFh, 64 words per
  ; side = 512 cycles < one 768-cycle sample period, away from write pos).
  li $t0, 0xbf801c00
  li $t1, 0x40
  sh $t1, 0x1a6($t0)          ; TSA = 40h (byte 200h, left frames 256..383)
  li $t1, 0xc031
  sh $t1, 0x1aa($t0)          ; enable+unmute+CD enable, DMA read mode
  li $t2, 0xbf8010f0
  li $t3, 0x076d4321
  sw $t3, 0($t2)              ; DPCR: channel 4 enable (nibble4 = Dh)
  li $t2, 0xbf801080
  li $t3, 0x80020000
  sw $t3, 0x40($t2)           ; MADR4 left destination
  li $t3, 0x00010040
  sw $t3, 0x44($t2)           ; BCR4: BS=64 words, BA=1
  li $t3, 0x01000200
  sw $t3, 0x48($t2)           ; CHCR4: start, block mode, SPU->RAM
  move $t9, $ra               ; keep _dma_capture return address
  jal _dma4_wait              ; Round 49: DMA4 is timed, wait for CHCR.24=0
  nop
  li $t0, 0xbf801c00
  li $t1, 0xc0
  sh $t1, 0x1a6($t0)          ; TSA = C0h (byte 600h, right frames 256..383)
  li $t1, 0xc031
  sh $t1, 0x1aa($t0)
  li $t2, 0xbf801080
  li $t3, 0x80020100
  sw $t3, 0x40($t2)           ; MADR4 right destination
  li $t3, 0x00010040
  sw $t3, 0x44($t2)
  li $t3, 0x01000200
  sw $t3, 0x48($t2)
  jal _dma4_wait
  nop
  move $ra, $t9
  jr $ra
  nop
_dma4_wait:                   ; poll CHCR4 start bit (bit24) until clear
  li $t0, 0xbf801080
_dma4_wait_loop:
  lw $t1, 0x48($t0)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  bne $t1, $zero, _dma4_wait_loop
  nop
  jr $ra
  nop
_sum128:                      ; $a0 = buffer (64 words = 128 int16), sum -> $v0
  li $v0, 0
  li $t0, 64
_sum128_loop:
  lw $t1, 0($a0)
  nop
  sll $t2, $t1, 16
  sra $t2, $t2, 16
  addu $v0, $v0, $t2
  sra $t2, $t1, 16
  addu $v0, $v0, $t2
  addiu $a0, $a0, 4
  addiu $t0, $t0, -1
  bne $t0, $zero, _sum128_loop
  nop
  jr $ra
  nop
`;

function spuCdInitLines() {
  return `
  li $s1, 0xbf801c00
  li $t0, 0xc001
  sh $t0, 0x1aa($s1)          ; SPUCNT: enable + unmute + CD audio enable
  li $t0, 0x0080
  sh $t0, 0x1b0($s1)          ; AVOLL = 80h (100 %)
  sh $t0, 0x1b2($s1)          ; AVOLR = 80h (100 %)
  li $t0, 0x3fff
  sh $t0, 0x180($s1)          ; MVOLL
  sh $t0, 0x182($s1)          ; MVOLR
  sh $t0, 0x1b8($s1)          ; MVOLXL
  sh $t0, 0x1ba($s1)          ; MVOLXR
`;
}

function cdParam(value) {
  return `  li $a0, 0x${(value & 0xff).toString(16)}\n  jal _cd_push\n  nop\n`;
}

function cdDo(command, delay = 40) {
  return `  li $a0, 0x${(command & 0xff).toString(16)}\n  li $a1, ${delay}\n  jal _cd_do\n  nop\n`;
}

export function buildRound48XaSource() {
  const sums = round48XaExpectedSums();
  return `; PolyCore Round 48 XA-ADPCM self-test: cd-xa
; Plays XA stereo 37.8 kHz file1/ch1 from LBA0, captures L/R via SPU
; capture buffers + DMA4 and compares the 512-frame sums against the
; generator reference; switches Setfilter to file1/ch2 (mono LBA4) and
; checks the mono reference.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000200
_main:
  li $s7, 0x8001f000
${gpuFillLines(0x02203040)}
${spuCdInitLines()}
  ; Init, Setmode 48h (XA filter + XA-ADPCM), Setfilter file1/ch1, Setloc 00:02:00
${cdDo(0x0a, 100)}${cdParam(0x48)}${cdDo(0x0e, 40)}${cdParam(1)}${cdParam(1)}${cdDo(0x0d, 40)}${cdParam(0)}${cdParam(2)}${cdParam(0)}${cdDo(0x02, 40)}${cdDo(0x06, 100)}
  li $a0, ${ROUND48_XA_DELAY_ITERS}
  jal _delay
  nop
  jal _dma_capture
  nop
  li $a0, 0x80020000
  jal _sum128
  nop
  sw $v0, 0x08($s7)           ; XA1 captured L
  li $a0, 0x80020100
  jal _sum128
  nop
  sw $v0, 0x0c($s7)           ; XA1 captured R
  li $t0, 0x${h32(sums.xa1.l)}
  sw $t0, 0x10($s7)
  li $t0, 0x${h32(sums.xa1.r)}
  sw $t0, 0x14($s7)
  ; --- channel switch: Setfilter file1/ch2, Setloc LBA4 (00:02:04), ReadN ---
${cdParam(1)}${cdParam(2)}${cdDo(0x0d, 40)}${cdParam(0)}${cdParam(2)}${cdParam(4)}${cdDo(0x02, 40)}${cdDo(0x06, 100)}
  li $a0, ${ROUND48_XA_DELAY_ITERS}
  jal _delay
  nop
  jal _dma_capture
  nop
  li $a0, 0x80020000
  jal _sum128
  nop
  sw $v0, 0x18($s7)           ; XA2 captured L (mono)
  li $a0, 0x80020100
  jal _sum128
  nop
  sw $v0, 0x1c($s7)           ; XA2 captured R (mono = L)
  li $t0, 0x${h32(sums.xa2.l)}
  sw $t0, 0x20($s7)
  li $t0, 0x${h32(sums.xa2.r)}
  sw $t0, 0x24($s7)
  ; --- checks: pass word = 1 only if both captured pairs equal expected ---
  li $t0, 0
  lw $t1, 0x08($s7)
  nop
  lw $t2, 0x10($s7)
  nop
  bne $t1, $t2, _xa_fail
  nop
  lw $t1, 0x0c($s7)
  nop
  lw $t2, 0x14($s7)
  nop
  bne $t1, $t2, _xa_fail
  nop
  lw $t1, 0x18($s7)
  nop
  lw $t2, 0x20($s7)
  nop
  bne $t1, $t2, _xa_fail
  nop
  lw $t1, 0x1c($s7)
  nop
  lw $t2, 0x24($s7)
  nop
  bne $t1, $t2, _xa_fail
  nop
  li $t0, 1
_xa_fail:
  sw $t0, 0x00($s7)
  li $t0, 0x600d
  sw $t0, 0x04($s7)
_halt:
  j _halt
  nop
.org 0x80000800
${CD_HELPERS}
`;
}

export function buildRound48CddaSource() {
  const sums = round48CddaExpectedSums();
  return `; PolyCore Round 48 CD-DA self-test: cd-cdda
; Plays track 2 audio from LBA16 (Setmode 01h, Setloc 00:02:16, ReadN),
; compares captured L/R sums with the generator PCM reference, then checks
; that Mute zeroes the capture ring and Demute restores the reference.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000200
_main:
  li $s7, 0x8001f000
${gpuFillLines(0x02304020)}
${spuCdInitLines()}
  ; Init, Setmode 01h (CDDA), Setloc 00:02:16 (LBA16), ReadN
${cdDo(0x0a, 100)}${cdParam(0x01)}${cdDo(0x0e, 40)}${cdParam(0)}${cdParam(2)}${cdParam(0x16)}${cdDo(0x02, 40)}${cdDo(0x06, 100)}
  li $a0, ${ROUND48_CDDA_DELAY_ITERS}
  jal _delay
  nop
  jal _dma_capture
  nop
  li $a0, 0x80020000
  jal _sum128
  nop
  sw $v0, 0x08($s7)
  li $a0, 0x80020100
  jal _sum128
  nop
  sw $v0, 0x0c($s7)
  li $t0, 0x${h32(sums.cdda1.l)}
  sw $t0, 0x10($s7)
  li $t0, 0x${h32(sums.cdda1.r)}
  sw $t0, 0x14($s7)
  ; --- Mute: wait >512 frames, capture ring must be zero ---
${cdDo(0x0b, 40)}
  li $a0, ${ROUND48_MUTE_DELAY_ITERS}
  jal _delay
  nop
  jal _dma_capture
  nop
  li $a0, 0x80020000
  jal _sum128
  nop
  sw $v0, 0x18($s7)
  li $a0, 0x80020100
  jal _sum128
  nop
  sw $v0, 0x1c($s7)
  ; --- Demute: wait again, captured sums match the reference window ---
${cdDo(0x0c, 40)}
  li $a0, ${ROUND48_CDDA_DELAY_ITERS}
  jal _delay
  nop
  jal _dma_capture
  nop
  li $a0, 0x80020000
  jal _sum128
  nop
  sw $v0, 0x20($s7)
  li $a0, 0x80020100
  jal _sum128
  nop
  sw $v0, 0x24($s7)
  li $t0, 0x${h32(sums.cdda2.l)}
  sw $t0, 0x28($s7)
  li $t0, 0x${h32(sums.cdda2.r)}
  sw $t0, 0x2c($s7)
  ; --- checks ---
  li $t0, 0
  lw $t1, 0x08($s7)
  nop
  lw $t2, 0x10($s7)
  nop
  bne $t1, $t2, _cdda_fail
  nop
  lw $t1, 0x0c($s7)
  nop
  lw $t2, 0x14($s7)
  nop
  bne $t1, $t2, _cdda_fail
  nop
  lw $t1, 0x18($s7)
  nop
  bne $t1, $zero, _cdda_fail
  nop
  lw $t1, 0x1c($s7)
  nop
  bne $t1, $zero, _cdda_fail
  nop
  lw $t1, 0x20($s7)
  nop
  lw $t2, 0x28($s7)
  nop
  bne $t1, $t2, _cdda_fail
  nop
  lw $t1, 0x24($s7)
  nop
  lw $t2, 0x2c($s7)
  nop
  bne $t1, $t2, _cdda_fail
  nop
  li $t0, 1
_cdda_fail:
  sw $t0, 0x00($s7)
  li $t0, 0x600d
  sw $t0, 0x04($s7)
_halt:
  j _halt
  nop
.org 0x80000800
${CD_HELPERS}
`;
}

export function buildRound48Dma4Source() {
  const pattern = [
    0x11223344, 0x55667788, 0x99aabbcc, 0xddeeff00, 0x0badf00d, 0xcafebabe,
    0x0f1e2d3c, 0x4b5a6978, 0x8796a5b4, 0xc3d2e1f0, 0x13579bdf, 0x2468ace0,
  ];
  const burst = [0x01020304, 0x05060708, 0x090a0b0c, 0x0d0e0f10, 0x11121314, 0x15161718, 0x191a1b1c, 0x1d1e1f20];
  const patternLines = (base, values) => values.map((value, i) => `  li $t0, 0x${h32(value)}\n  sw $t0, ${i * 4}(${base})`).join('\n');
  return `; PolyCore Round 48 DMA4 self-test: dma4
; Transfers RAM -> SPU RAM in block mode (BS=4 x BA=3 words, TSA 300h) and
; burst mode (8 words, TSA 320h), reads SPU RAM back via DMA4, checks
; MADR/BCR/DICR/INTC source 3 and every transferred word.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000200
_main:
  li $s7, 0x8001f000
${gpuFillLines(0x02402030)}
  li $s1, 0xbf801c00          ; SPU base
  li $s2, 0xbf801080          ; DMA base
  li $s3, 0xbf801070          ; INTC base
  ; ---- DMA4 registers: DPCR channel 4 enable, DICR master + ch4 mask ----
  li $t0, 0x076d4321
  sw $t0, 0x70($s2)           ; DPCR: nibble4 = Dh (enable + priority 5)
  li $t0, 0x00900000
  sw $t0, 0x74($s2)           ; DICR: master enable bit23 + ch4 mask bit20
  ; ---- source patterns in RAM ----
  li $s4, 0x80021000
${patternLines('$s4', pattern)}
  li $s6, 0x80021100
${patternLines('$s6', burst)}
  ; ---- block mode RAM->SPU: BS=4 words x BA=3 = 12 words at TSA 300h ----
  li $t0, 0x300
  sh $t0, 0x1a6($s1)          ; TSA = 300h (byte address 1800h)
  li $t0, 0xc021
  sh $t0, 0x1aa($s1)          ; SPUCNT: enable+unmute, DMA write mode (2)
  li $t0, 0x80021000
  sw $t0, 0x40($s2)           ; MADR4
  li $t0, 0x00030004
  sw $t0, 0x44($s2)           ; BCR4: BS=4, BA=3
  li $t0, 0x01000201
  sw $t0, 0x48($s2)           ; CHCR4: start, block mode, RAM->SPU
  jal _dma4_wait
  nop
  lw $t0, 0x40($s2)
  nop
  sw $t0, 0x0c($s7)           ; MADR after transfer (advanced 48)
  lw $t0, 0x44($s2)
  nop
  sw $t0, 0x10($s7)           ; BCR after transfer (BS=4, BA=0)
  lw $t0, 0x74($s2)
  nop
  sw $t0, 0x14($s7)           ; DICR: flag ch4 + master flag
  lw $t0, 0($s3)
  nop
  andi $t0, $t0, 8
  sw $t0, 0x1c($s7)           ; I_STAT.3 (DMA IRQ pending)
  li $t0, 0x10900000
  sw $t0, 0x74($s2)           ; clear ch4 flag (write 1 to bit28)
  lw $t0, 0x74($s2)
  nop
  sw $t0, 0x18($s7)
  ; ---- read 12 words back: SPU 1800h -> RAM 80021200h ----
  li $t0, 0x300
  sh $t0, 0x1a6($s1)
  li $t0, 0xc031
  sh $t0, 0x1aa($s1)          ; DMA read mode (3)
  li $t0, 0x80021200
  sw $t0, 0x40($s2)
  li $t0, 0x0001000c
  sw $t0, 0x44($s2)           ; BS=12, BA=1
  li $t0, 0x01000200
  sw $t0, 0x48($s2)
  jal _dma4_wait
  nop
  ; ---- compare 12 words against pattern at 80021000h ----
  li $a0, 0x80021000
  li $a1, 0x80021200
  jal _compare12
  nop
  move $s0, $v0               ; mismatch count (block)
  nop
  ; ---- burst mode RAM->SPU: 8 words at TSA 320h ----
  li $t0, 0x320
  sh $t0, 0x1a6($s1)
  li $t0, 0xc021
  sh $t0, 0x1aa($s1)
  li $t0, 0x80021100
  sw $t0, 0x40($s2)
  li $t0, 8
  sw $t0, 0x44($s2)           ; BC=8
  li $t0, 0x01000001
  sw $t0, 0x48($s2)           ; burst mode, RAM->SPU
  jal _dma4_wait
  nop
  ; ---- burst read back 8 words: SPU 1900h -> RAM 80021300h ----
  li $t0, 0x320
  sh $t0, 0x1a6($s1)
  li $t0, 0xc031
  sh $t0, 0x1aa($s1)
  li $t0, 0x80021300
  sw $t0, 0x40($s2)
  li $t0, 8
  sw $t0, 0x44($s2)
  li $t0, 0x01000000
  sw $t0, 0x48($s2)           ; burst mode, SPU->RAM
  jal _dma4_wait
  nop
  li $a0, 0x80021100
  li $a1, 0x80021300
  li $a2, 8
  jal _compareN
  nop
  addu $s0, $s0, $v0
  sw $s0, 0x08($s7)           ; total mismatch count
  li $t4, 0x80021200
  lw $t0, 0($t4)
  nop
  sw $t0, 0x20($s7)           ; block readback word 0
  lw $t0, 0x2c($t4)
  nop
  sw $t0, 0x24($s7)           ; block readback word 11
  li $t4, 0x80021300
  lw $t0, 0($t4)
  nop
  sw $t0, 0x28($s7)           ; burst readback word 0
  lw $t0, 0x1c($t4)
  nop
  sw $t0, 0x2c($s7)           ; burst readback word 7
  ; ---- checks: 0 mismatches, expected MADR/BCR/DICR/INTC values ----
  li $t9, 0
  bne $s0, $zero, _dma_finish
  nop
  lw $t0, 0x0c($s7)
  nop
  li $t1, 0x00021030
  bne $t0, $t1, _dma_finish
  nop
  lw $t0, 0x10($s7)
  nop
  li $t1, 0x00000004
  bne $t0, $t1, _dma_finish
  nop
  lw $t0, 0x14($s7)
  nop
  li $t1, 0x90900000
  bne $t0, $t1, _dma_finish
  nop
  lw $t0, 0x18($s7)
  nop
  li $t1, 0x00900000
  bne $t0, $t1, _dma_finish
  nop
  lw $t0, 0x1c($s7)
  nop
  li $t1, 8
  bne $t0, $t1, _dma_finish
  nop
  li $t9, 1
_dma_finish:
  sw $t9, 0x00($s7)
  li $t0, 0x600d
  sw $t0, 0x04($s7)
_halt:
  j _halt
  nop
_dma4_wait:                   ; poll CHCR4 start bit (bit24) until clear
  li $t0, 0xbf801080
_dma4_wait_loop:
  lw $t1, 0x48($t0)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  bne $t1, $zero, _dma4_wait_loop
  nop
  jr $ra
  nop
_compare12:
  li $a2, 12
  j _compareN
  nop
_compareN:                    ; $a0=src, $a1=dst, $a2=word count; $v0=mismatches
  li $v0, 0
_cmp_loop:
  lw $t0, 0($a0)
  nop
  lw $t1, 0($a1)
  nop
  beq $t0, $t1, _cmp_same
  nop
  addiu $v0, $v0, 1
_cmp_same:
  addiu $a0, $a0, 4
  addiu $a1, $a1, 4
  addiu $a2, $a2, -1
  bne $a2, $zero, _cmp_loop
  nop
  jr $ra
  nop
`;
}

export const ROUND48_TEST_SOURCES = Object.freeze({
  'cd-xa.hex': { origin: ROUND48_ORIGIN, source: buildRound48XaSource() },
  'cd-cdda.hex': { origin: ROUND48_ORIGIN, source: buildRound48CddaSource() },
  'dma4.hex': { origin: ROUND48_ORIGIN, source: buildRound48Dma4Source() },
});

export function buildRound48TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND48_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R48 test: ${filename}`,
    });
  }
  return built;
}

export function writeRound48TestBinaries(outputDir = ROUND48_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound48TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const result = writeRound48TestBinaries();
  for (const item of result.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${result.written.length} Round-48 PSX programs to ${result.outputDir}`);
}
