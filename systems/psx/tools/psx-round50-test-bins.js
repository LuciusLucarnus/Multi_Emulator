#!/usr/bin/env node
/**
 * Builds PolyCore's Round-50 PSX self-test programs into tests/psx/programs/:
 * - mdec-decode.hex: uploads the standard scale table and quant tables via
 *   MDEC(3)/(2), decodes a 24bpp colour macroblock through DMA0 -> MDEC ->
 *   DMA1 (16x16 raster reorder inside a 24-halfword x 16-row upload) into
 *   VRAM, decodes an 8bpp and a 4bpp monochrome block through MDEC0 reads,
 *   and finally sends a truncated stream that must set the model error flag
 *   (status bit22). The VRAM excerpt (24x16 halfwords) is the test golden
 *   hash source; sums and status words are logged for exact checks.
 * - cd-shell-door.hex: opens the shell through model hook 1F801060h, checks
 *   the door error IRQ (INT5, status 10h|01h, error 80h), Getstat door bit
 *   while open (stays 10h), command while open (INT5 80h), close latch
 *   (10h once, then motor 02h after model spin-up), Pause ACK/Complete
 *   (22h -> 02h), MotorOn while motor on (INT5 20h), Stop (02h -> 00h),
 *   Standby from off (INT3 00h -> INT2 02h after spin-up), and a SeekL with
 *   distance-dependent delay.
 * - memcard-roundtrip.hex: JOY byte protocol on port 1: GetID with flag 08h,
 *   write sector 0010h (128-byte pattern + XOR checksum, flag clears to 00h),
 *   read it back and compare payload/checksum/end byte 47h; then port 2
 *   (no card) returns FFh for 81h/52h with no /ACK (JOY_STAT.7 clear).
 *
 * All programs log to 8001F000h: +00 pass word (1=all checks), +04 marker
 * 600Dh, then program-specific values. Each fills the framebuffer with its
 * own solid colour.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';
import {
  decodeMdecStream,
  bytesToMdecWords,
  scaleTableToMdecWords,
  MDEC_STANDARD_SCALE_TABLE,
  MDEC_OUTPUT_DEPTH,
} from '../Mdec.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND50_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND50_ORIGIN = 0x80000000;
export const ROUND50_LOG_BASE = 0x8001f000;
export const ROUND50_MARKER_VALUE = 0x600d;

function h32(value) {
  return (value >>> 0).toString(16).padStart(8, '0');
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
  li $t0, 0x${h32(0x02000000 | (colorWord & 0xffffff))}
  sw $t0, 0($s5)
  sw $zero, 0($s5)
  li $t0, 0x01400140
  sw $t0, 0($s5)
`;
}

function program(title, color, body, helpers, data = '') {
  return `; PolyCore Round 50 self-test: ${title}
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000200
_main:
  li $s7, 0x8001f000
${gpuFillLines(color)}
${body}
.org 0x80001000
${helpers}
${data}
`;
}

function wordData(org, words, label = '') {
  const lines = [];
  for (let i = 0; i < words.length; i += 8) {
    const chunk = words.slice(i, i + 8).map((word) => `0x${h32(word)}`);
    lines.push(`  .word ${chunk.join(', ')}`);
  }
  return `.org 0x${h32(org)}\n${label ? `${label}:\n` : ''}${lines.join('\n')}\n`;
}

// ---- MDEC program ----------------------------------------------------------

function rleBlock(dc, ac) {
  const halfwords = [((1 & 0x3f) << 10) | (dc & 0x3ff)];
  for (const [run, level] of ac) halfwords.push(((run & 0x3f) << 10) | (level & 0x3ff));
  halfwords.push(0xfe00);
  return halfwords;
}

function packHalfwords(halfwords) {
  const copy = halfwords.slice();
  if (copy.length % 2 === 1) copy.push(0xfe00);
  const words = [];
  for (let i = 0; i < copy.length; i += 2) {
    words.push(((copy[i] & 0xffff) | ((copy[i + 1] & 0xffff) << 16)) >>> 0);
  }
  return words;
}

const MDEC_QT = new Uint8Array(64).fill(16);
const MDEC_SCALE = Int16Array.from(MDEC_STANDARD_SCALE_TABLE, (v) => (v >= 0x8000 ? v - 0x10000 : v));
const MDEC_STREAM24_HALF = [
  ...rleBlock(8, [[0, 4]]),
  ...rleBlock(-6, [[0, -3]]),
  ...rleBlock(10, [[0, 6], [0, -3]]),
  ...rleBlock(14, [[1, 5], [1, -4]]),
  ...rleBlock(18, [[0, 7], [2, -5]]),
  ...rleBlock(22, [[1, 8], [0, 4], [1, -6]]),
];
const MDEC_STREAM8_HALF = rleBlock(8, [[0, 5], [1, -3], [2, 4]]);
const MDEC_STREAM4_HALF = rleBlock(-4, [[0, 6], [0, -4]]);
const MDEC_STREAM24_WORDS = packHalfwords(MDEC_STREAM24_HALF);
const MDEC_STREAM8_WORDS = packHalfwords(MDEC_STREAM8_HALF);
const MDEC_STREAM4_WORDS = packHalfwords(MDEC_STREAM4_HALF);
const MDEC_BAD_WORD = 0x00010c08; // halfwords 0c08h, 0001h: no EOB/padding -> truncated

function mdecReference(halfwords, depth) {
  const copy = halfwords.slice();
  if (copy.length % 2 === 1) copy.push(0xfe00);
  const result = decodeMdecStream(Uint16Array.from(copy), {
    depth,
    signed: false,
    bit15: false,
    qtY: MDEC_QT,
    qtUV: MDEC_QT,
    scale: MDEC_SCALE,
  });
  return { ...result, words: result.words.map((word) => word >>> 0) };
}

const MDEC_REF24 = mdecReference(MDEC_STREAM24_HALF, MDEC_OUTPUT_DEPTH.BPP24);
const MDEC_REF8 = mdecReference(MDEC_STREAM8_HALF, MDEC_OUTPUT_DEPTH.BPP8);
const MDEC_REF4 = mdecReference(MDEC_STREAM4_HALF, MDEC_OUTPUT_DEPTH.BPP4);
const MDEC_SUM8 = MDEC_REF8.words.reduce((sum, word) => (sum + word) >>> 0, 0) >>> 0;
const MDEC_SUM4 = MDEC_REF4.words.reduce((sum, word) => (sum + word) >>> 0, 0) >>> 0;

export const ROUND50_MDEC = Object.freeze({
  stream24Words: MDEC_STREAM24_WORDS.length,
  stream8Words: MDEC_STREAM8_WORDS.length,
  stream4Words: MDEC_STREAM4_WORDS.length,
  sum8: MDEC_SUM8,
  sum4: MDEC_SUM4,
  output24: Object.freeze(MDEC_REF24.words),
  output8: Object.freeze(MDEC_REF8.words),
  output4: Object.freeze(MDEC_REF4.words),
  vramRegion: Object.freeze({ x: 0, y: 0, width: 24, height: 16, halfwords: 384 }),
});

export function buildRound50MdecSource() {
  const scaleWords = scaleTableToMdecWords(MDEC_STANDARD_SCALE_TABLE);
  const quantWords = bytesToMdecWords([...MDEC_QT, ...MDEC_QT]);
  const data = `${wordData(0x80002000, scaleWords, 'scale_table')}${wordData(0x80002080, quantWords, 'quant_tables')}${wordData(0x80002100, MDEC_STREAM24_WORDS, 'stream24')}${wordData(0x80002140, MDEC_STREAM8_WORDS, 'stream8')}${wordData(0x80002160, MDEC_STREAM4_WORDS, 'stream4')}${wordData(0x80002180, [MDEC_BAD_WORD], 'stream_bad')}`;
  const helpers = `
_mdec_tables:
  li $t0, 0xbf801820
  li $t1, 0x60000000
  sw $t1, 0($t0)              ; MDEC(3) set scale table
  li $t2, 0x80002000
  li $t3, 32
_mdec_scale_loop:
  lw $t4, 0($t2)
  nop
  sw $t4, 0($t0)
  addiu $t2, $t2, 4
  addiu $t3, $t3, -1
  bne $t3, $zero, _mdec_scale_loop
  nop
  li $t1, 0x40000001
  sw $t1, 0($t0)              ; MDEC(2) set quant tables (Y+UV)
  li $t2, 0x80002080
  li $t3, 32
_mdec_quant_loop:
  lw $t4, 0($t2)
  nop
  sw $t4, 0($t0)
  addiu $t2, $t2, 4
  addiu $t3, $t3, -1
  bne $t3, $zero, _mdec_quant_loop
  nop
  jr $ra
  nop
_dma_wait:                    ; $a0 = CHCR offset (08h/18h/28h)
  li $t0, 0xbf801080
  addu $t0, $t0, $a0
_dma_wait_loop:
  lw $t1, 0($t0)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  bne $t1, $zero, _dma_wait_loop
  nop
  jr $ra
  nop
`;
  const body = `
  li $s2, 0xbf801080          ; DMA base
  li $s3, 0xbf801810          ; GPU base
  li $s4, 0xbf801820          ; MDEC base
  li $t0, 0x80000000
  sw $t0, 4($s4)              ; MDEC reset
  lw $t0, 4($s4)
  nop
  sw $t0, 0x08($s7)           ; +08 reset status (expect 80040000h)
  li $t0, 0x60000000
  sw $t0, 4($s4)              ; MDEC1 enable Data-In/Data-Out
  jal _mdec_tables
  nop
  li $t0, 0x07654ba9
  sw $t0, 0x70($s2)           ; DPCR channels 0,1,2 enabled
  li $t0, 0x00830000
  sw $t0, 0x74($s2)           ; DICR ch0/ch1 masks + master
  ; ---- 24bpp colour macroblock via DMA0 -> MDEC -> DMA1 ----
  li $t0, 0x${h32(0x30000000 | MDEC_STREAM24_WORDS.length)}
  sw $t0, 0($s4)              ; Decode 24bpp, unsigned, N words
  li $t0, 0x80002100
  sw $t0, 0x00($s2)           ; D0_MADR = stream24
  li $t0, 0x${h32(0x00010000 | MDEC_STREAM24_WORDS.length)}
  sw $t0, 0x04($s2)           ; D0_BCR BS=N x BA=1
  li $t0, 0x01000201
  sw $t0, 0x08($s2)           ; D0_CHCR start, block, RAM->MDEC
  li $a0, 0x08
  jal _dma_wait
  nop
  lw $t0, 0x08($s2)
  nop
  sw $t0, 0x0c($s7)           ; +0c CHCR0 after completion
  lw $t0, 4($s4)
  nop
  sw $t0, 0x10($s7)           ; +10 status with DREQ1/output ready
  li $t0, 0x80030000
  sw $t0, 0x10($s2)           ; D1_MADR = RAM 80030000h
  li $t0, 0x000100c0
  sw $t0, 0x14($s2)           ; D1_BCR BS=192 x BA=1
  li $t0, 0x01000200
  sw $t0, 0x18($s2)           ; D1_CHCR start, block, MDEC->RAM
  li $a0, 0x18
  jal _dma_wait
  nop
  lw $t0, 0x18($s2)
  nop
  sw $t0, 0x14($s7)           ; +14 CHCR1 after completion
  lw $t0, 0x10($s2)
  nop
  sw $t0, 0x18($s7)           ; +18 MADR1 after 192 words
  lw $t0, 0x74($s2)
  nop
  sw $t0, 0x1c($s7)           ; +1c DICR flags ch0+ch1
  lw $t0, 4($s4)
  nop
  sw $t0, 0x20($s7)           ; +20 status after output drained
  ; upload 3 header words + 192 raster words (195 words) via DMA2 to GP0
  li $t0, 0x8002fff4
  li $t1, 0xa0000000
  sw $t1, 0($t0)              ; GP0 A0h image load
  sw $zero, 4($t0)            ; dest (0,0)
  li $t1, 0x00100018
  sw $t1, 8($t0)              ; width 24 halfwords, height 16
  li $t0, 0x04000002
  sw $t0, 4($s3)              ; GP1(04h) DMA direction FIFO
  li $t0, 0x0002fff4
  sw $t0, 0x20($s2)           ; D2_MADR header at 8002FFF4h
  li $t0, 0x000100c3
  sw $t0, 0x24($s2)           ; D2_BCR BS=195 x BA=1
  li $t0, 0x01000201
  sw $t0, 0x28($s2)           ; D2_CHCR start, block, RAM->GPU
  li $a0, 0x28
  jal _dma_wait
  nop
  ; ---- 8bpp mono block through CPU writes and MDEC0 reads ----
  li $t0, 0x${h32(0x28000000 | MDEC_STREAM8_WORDS.length)}
  sw $t0, 0($s4)
  li $t0, 0x80002140
  lw $t1, 0($t0)
  nop
  sw $t1, 0($s4)
  lw $t1, 4($t0)
  nop
  sw $t1, 0($s4)
  ${MDEC_STREAM8_WORDS.length > 2 ? 'lw $t1, 8($t0)\n  nop\n  sw $t1, 0($s4)' : ''}
  lw $t0, 4($s4)
  nop
  sw $t0, 0x24($s7)           ; +24 status after 8bpp decode
  li $t0, 0xbf801820
  li $t1, 0
  li $t2, 16
_sum8_loop:
  lw $t3, 0($t0)
  nop
  addu $t1, $t1, $t3
  addiu $t2, $t2, -1
  bne $t2, $zero, _sum8_loop
  nop
  sw $t1, 0x28($s7)           ; +28 8bpp output word sum
  ; ---- 4bpp mono block through CPU writes and MDEC0 reads ----
  li $t0, 0x${h32(0x20000000 | MDEC_STREAM4_WORDS.length)}
  sw $t0, 0($s4)
  li $t0, 0x80002160
  lw $t1, 0($t0)
  nop
  sw $t1, 0($s4)
  lw $t1, 4($t0)
  nop
  sw $t1, 0($s4)
  lw $t0, 4($s4)
  nop
  sw $t0, 0x2c($s7)           ; +2c status after 4bpp decode
  li $t0, 0xbf801820
  li $t1, 0
  li $t2, 8
_sum4_loop:
  lw $t3, 0($t0)
  nop
  addu $t1, $t1, $t3
  addiu $t2, $t2, -1
  bne $t2, $zero, _sum4_loop
  nop
  sw $t1, 0x30($s7)           ; +30 4bpp output word sum
  ; ---- malformed stream: truncated block must set model error bit22 ----
  li $t0, 0x28000001
  sw $t0, 0($s4)
  li $t0, 0x${h32(MDEC_BAD_WORD)}
  sw $t0, 0($s4)
  lw $t0, 4($s4)
  nop
  sw $t0, 0x34($s7)           ; +34 status with error flag bit22
  ; ---- self checks ----
  li $t0, 1
  lw $t1, 0x08($s7)
  nop
  li $t2, 0x80040000
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x10($s7)
  nop
  li $t2, 0x0c04ffff
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x20($s7)
  nop
  li $t2, 0x8404ffff
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x28($s7)
  nop
  li $t2, 0x${h32(MDEC_SUM8)}
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x30($s7)
  nop
  li $t2, 0x${h32(MDEC_SUM4)}
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x24($s7)
  nop
  li $t2, 0x0a04ffff
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x2c($s7)
  nop
  li $t2, 0x0804ffff
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x34($s7)
  nop
  li $t2, 0x0a44ffff
  bne $t1, $t2, _fail
  nop
  b _pass
  nop
_fail:
  li $t0, 0
_pass:
  sw $t0, 0x00($s7)
  li $t0, 0x600d
  sw $t0, 0x04($s7)
_halt:
  j _halt
  nop
`;
  return program('mdec-decode.hex', 0x03405060, body, helpers, data);
}

// ---- CD shell/door program -------------------------------------------------

const CD_HELPERS = `
_cd_push:
  li $t0, 0xbf801000
  addiu $t0, $t0, 0x0800
  sb $zero, 0($t0)
  sb $a0, 2($t0)
  jr $ra
  nop
_cd_send:
  li $t0, 0xbf801000
  addiu $t0, $t0, 0x0800
  sb $zero, 0($t0)
  sb $a0, 1($t0)
  jr $ra
  nop
_cd_event:                    ; poll HINTSTS, read 8 result bytes to 8001F080h,
                              ; clear IRQ, return IRQ type in $v0
  li $t0, 0xbf801000
  addiu $t0, $t0, 0x0800
_cd_ev_wait:
  li $t1, 1
  sb $t1, 0($t0)
  lbu $t2, 3($t0)
  nop
  andi $t2, $t2, 7
  beq $t2, $zero, _cd_ev_wait
  nop
  li $t3, 0x8001f200
  li $t4, 8
_cd_ev_read:
  lbu $t5, 1($t0)
  nop
  sb $t5, 0($t3)
  addiu $t3, $t3, 1
  addiu $t4, $t4, -1
  bne $t4, $zero, _cd_ev_read
  nop
  li $t1, 1
  sb $t1, 0($t0)
  li $t1, 7
  sb $t1, 3($t0)
  sb $zero, 0($t0)
  move $v0, $t2
  jr $ra
  nop
_delay:
  addiu $a0, $a0, -1
  bne $a0, $zero, _delay
  nop
  jr $ra
  nop
`;

function cdPush(value) {
  return `  li $a0, 0x${(value & 0xff).toString(16)}\n  jal _cd_push\n  nop\n`;
}

function cdSend(command) {
  return `  li $a0, 0x${(command & 0xff).toString(16)}\n  jal _cd_send\n  nop\n`;
}

function cdEvent(storeType, storeResult = null) {
  let text = '  jal _cd_event\n  nop\n';
  if (storeType !== null) text += `  sw $v0, 0x${storeType.toString(16)}($s7)\n`;
  if (storeResult !== null) {
    text += `  li $t4, 0x8001f200\n  lbu $t0, 0($t4)\n  nop\n  sw $t0, 0x${storeResult.toString(16)}($s7)\n`;
  }
  return text;
}

function cdEventWord(storeType, storeResult) {
  return `  jal _cd_event\n  nop\n  sw $v0, 0x${storeType.toString(16)}($s7)\n  li $t4, 0x8001f200\n  lw $t0, 0($t4)\n  nop\n  sw $t0, 0x${storeResult.toString(16)}($s7)\n`;
}

export function buildRound50CdShellDoorSource() {
  const body = `
  ; ---- Init: ACK 3 then Complete 2 ----
${cdSend(0x0a)}${cdEvent(0x08, 0x0c)}${cdEvent(0x10, 0x14)}
  ; ---- open shell via model hook 1F801060h write 1: INT5 status|01,80h ----
  li $t0, 0xbf801060
  li $t1, 1
  sb $t1, 0($t0)
${cdEventWord(0x18, 0x1c)}
  ; ---- Getstat while open: shell bit 10h, stays set on second Getstat ----
${cdSend(0x01)}${cdEvent(0x20, 0x24)}${cdSend(0x01)}${cdEvent(0x28, 0x2c)}
  ; ---- Setmode while open: INT5 status|01, error 80h ----
${cdPush(0)}${cdSend(0x0e)}${cdEventWord(0x30, 0x34)}
  ; ---- close shell (latch) and wait spin-up ----
  li $t0, 0xbf801060
  li $t1, 2
  sb $t1, 0($t0)
${cdSend(0x01)}${cdEvent(0x38, 0x3c)}
  li $a0, 600
  jal _delay
  nop
${cdSend(0x01)}${cdEvent(0x40, 0x44)}
  ; ---- Setmode 0, Setloc LBA0, ReadN and Pause transition ----
${cdPush(0)}${cdSend(0x0e)}${cdEvent(null)}
${cdPush(0)}${cdPush(2)}${cdPush(0)}${cdSend(0x02)}${cdEvent(null)}
${cdSend(0x06)}${cdEvent(null)}${cdEvent(null)}${cdSend(0x09)}${cdEvent(0x48, 0x4c)}${cdEvent(0x50, 0x54)}
  ; ---- MotorOn while motor on: INT5 status|01, error 20h ----
${cdSend(0x07)}${cdEventWord(0x58, 0x5c)}
  ; ---- Stop: ACK 02h then Complete 00h ----
${cdSend(0x08)}${cdEvent(0x60, 0x64)}${cdEvent(0x68, 0x6c)}
  ; ---- Standby/MotorOn from off: ACK 00h then Complete 02h after spin-up ----
${cdSend(0x07)}${cdEvent(0x70, 0x74)}${cdEvent(0x78, 0x7c)}
  ; ---- Setloc LBA10 and SeekL (distance-dependent seek delay) ----
${cdPush(0)}${cdPush(2)}${cdPush(0x10)}${cdSend(0x02)}${cdEvent(null)}
${cdSend(0x15)}${cdEvent(0x80, 0x84)}${cdEvent(0x88, 0x8c)}
  ; ---- self checks ----
  li $t0, 1
  lw $t1, 0x08($s7)
  nop
  li $t2, 3
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x0c($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x10($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x14($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x18($s7)
  nop
  li $t2, 5
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x1c($s7)
  nop
  li $t2, 0x00008011
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x24($s7)
  nop
  li $t2, 0x10
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x2c($s7)
  nop
  li $t2, 0x10
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x30($s7)
  nop
  li $t2, 5
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x34($s7)
  nop
  li $t2, 0x00008011
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x3c($s7)
  nop
  li $t2, 0x10
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x40($s7)
  nop
  li $t2, 3
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x44($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x48($s7)
  nop
  li $t2, 3
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x4c($s7)
  nop
  li $t2, 0x22
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x50($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x54($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x58($s7)
  nop
  li $t2, 5
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x5c($s7)
  nop
  li $t2, 0x00002003
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x60($s7)
  nop
  li $t2, 3
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x64($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x68($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x6c($s7)
  nop
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x70($s7)
  nop
  li $t2, 3
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x74($s7)
  nop
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x78($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x7c($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x80($s7)
  nop
  li $t2, 3
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x88($s7)
  nop
  li $t2, 2
  bne $t1, $t2, _fail
  nop
  b _pass
  nop
_fail:
  li $t0, 0
_pass:
  sw $t0, 0x00($s7)
  li $t0, 0x600d
  sw $t0, 0x04($s7)
_halt:
  j _halt
  nop
`;
  return program('cd-shell-door.hex', 0x04405061, body, CD_HELPERS);
}

// ---- Memory card roundtrip program ----------------------------------------

const MEMCARD_HELPERS = `
_joy_sel1:
  li $t0, 0xbf801040
  li $t1, 0x0003             ; TXEN + SELECT, port 1
  sh $t1, 0x0a($t0)
  jr $ra
  nop
_joy_sel2:
  li $t0, 0xbf801040
  li $t1, 0x2003             ; port 2 select
  sh $t1, 0x0a($t0)
  jr $ra
  nop
_joy_off:
  li $t0, 0xbf801040
  sh $zero, 0x0a($t0)
  jr $ra
  nop
_joy_check:                   ; $a0 = tx, $a1 = expected; mismatch count in $s0
  li $t0, 0xbf801040
  sb $a0, 0($t0)
_joy_check_poll:
  lhu $t1, 4($t0)
  nop
  andi $t1, $t1, 2
  beq $t1, $zero, _joy_check_poll
  nop
  lbu $v0, 0($t0)
  nop
  bne $v0, $a1, _joy_check_mismatch
  nop
  jr $ra
  nop
_joy_check_mismatch:
  addiu $s0, $s0, 1
  jr $ra
  nop
_delay:
  addiu $a0, $a0, -1
  bne $a0, $zero, _delay
  nop
  jr $ra
  nop
`;

function joyCheck(tx, expected, comment = '') {
  return `  li $a0, 0x${(tx & 0xff).toString(16)}\n  li $a1, 0x${(expected & 0xff).toString(16)}\n  jal _joy_check\n  nop${comment ? `\n  ; ${comment}` : ''}\n`;
}

export const ROUND50_MEMCARD = Object.freeze({
  sector: 0x0010,
  patternLength: 128,
  patternFormula: '((i * 3) + 0x40) & 0xff',
  checksumFormula: '(sector >> 8) ^ (sector & 0xff) ^ XOR(pattern bytes)',
});

/** Compute the pattern bytes and XOR checksum used by memcard-roundtrip.hex. */
export function round50MemcardPattern() {
  const sector = ROUND50_MEMCARD.sector;
  const bytes = [];
  let checksum = ((sector >>> 8) ^ (sector & 0xff)) & 0xff;
  for (let i = 0; i < 128; i++) {
    const value = ((i * 3) + 0x40) & 0xff;
    bytes.push(value);
    checksum ^= value;
  }
  return { bytes, checksum: checksum & 0xff };
}

export function buildRound50MemcardSource() {
  const { checksum } = round50MemcardPattern();
  const idBytes = [0x5a, 0x5d, 0x5c, 0x5d, 0x04, 0x00, 0x00, 0x80];
  const body = `
  li $s0, 0                   ; mismatch count
  li $s7, 0x8001f000
  jal _joy_sel1
  nop
  ; ---- GetID: flag 08h (new card) + fixed Sony ID bytes ----
${joyCheck(0x81, 0xff)}
${joyCheck(0x53, 0x08)}
  sw $v0, 0x08($s7)           ; +08 flag before write (08h)
${idBytes.map((byte) => joyCheck(0x00, byte)).join('')}
  jal _joy_off
  nop
  ; ---- build 128-byte pattern at 80003000h and XOR checksum in $s1 ----
  li $s2, 0x80003000
  li $s1, 0x10                ; checksum start = addrMSB ^ addrLSB (00h ^ 10h)
  li $t3, 0
  li $t6, 128
_pat_loop:
  addu $t4, $t3, $t3
  addu $t4, $t4, $t3
  addiu $t4, $t4, 0x40
  andi $t4, $t4, 0xff
  addu $t5, $s2, $t3
  sb $t4, 0($t5)
  xor $s1, $s1, $t4
  addiu $t3, $t3, 1
  bne $t3, $t6, _pat_loop
  nop
  sw $s1, 0x10($s7)           ; +10 expected checksum
  jal _joy_sel1
  nop
  ; ---- write sector 0010h ----
${joyCheck(0x81, 0xff)}
${joyCheck(0x57, 0x08)}
${joyCheck(0x00, 0x5a)}
${joyCheck(0x00, 0x5d)}
${joyCheck(0x00, 0x00)}
${joyCheck(0x10, 0x00)}
  li $t3, 0
  li $t6, 128
_write_loop:
  addu $t5, $s2, $t3
  lbu $a0, 0($t5)
  nop
  move $a1, $a0               ; card echoes the write data byte (model)
  jal _joy_check
  nop
  addiu $t3, $t3, 1
  bne $t3, $t6, _write_loop
  nop
  move $a0, $s1
  move $a1, $s1
  jal _joy_check
  nop
${joyCheck(0x00, 0x5c)}
${joyCheck(0x00, 0x5d)}
${joyCheck(0x00, 0x47)}
  sw $v0, 0x14($s7)           ; +14 write end byte (47h)
  jal _joy_off
  nop
  ; ---- GetID again: flag bit3 cleared -> 00h ----
  jal _joy_sel1
  nop
${joyCheck(0x81, 0xff)}
${joyCheck(0x53, 0x00)}
  sw $v0, 0x18($s7)           ; +18 flag after write (00h)
  jal _joy_off
  nop
  ; ---- read sector 0010h back ----
  jal _joy_sel1
  nop
${joyCheck(0x81, 0xff)}
${joyCheck(0x52, 0x00)}
${joyCheck(0x00, 0x5a)}
${joyCheck(0x00, 0x5d)}
${joyCheck(0x00, 0x00)}
${joyCheck(0x10, 0x00)}
${joyCheck(0x00, 0x5c)}
${joyCheck(0x00, 0x5d)}
${joyCheck(0x00, 0x00)}
${joyCheck(0x00, 0x10)}
  li $t3, 0
  li $t6, 128
_read_loop:
  addu $t5, $s2, $t3
  lbu $a1, 0($t5)
  nop
  li $a0, 0
  jal _joy_check
  nop
  addiu $t3, $t3, 1
  bne $t3, $t6, _read_loop
  nop
  li $a0, 0
  move $a1, $s1
  jal _joy_check
  nop
  li $a0, 0
  li $a1, 0x47
  jal _joy_check
  nop
  sw $v0, 0x1c($s7)           ; +1c read end byte (47h)
  jal _joy_off
  nop
  ; ---- missing card on port 2: 81h/52h -> FFh, no /ACK ----
  jal _joy_sel2
  nop
  li $a0, 60                  ; let the previous card /ACK pulse expire
  jal _delay
  nop
${joyCheck(0x81, 0xff)}
  sw $v0, 0x20($s7)           ; +20 missing card response (FFh)
  li $t0, 0xbf801040
  lhu $t0, 4($t0)
  nop
  sw $t0, 0x24($s7)           ; +24 JOY_STAT after missing transfer
  li $t0, 0xbf801040
  lhu $t1, 4($t0)
  nop
  andi $t1, $t1, 0x80
  bne $t1, $zero, _mc_fail    ; ACK must not go low without a card
  nop
${joyCheck(0x52, 0xff)}
  jal _joy_off
  nop
  ; ---- self checks ----
  li $t0, 1
  bne $s0, $zero, _mc_fail
  nop
  lw $t1, 0x08($s7)
  nop
  li $t2, 0x08
  bne $t1, $t2, _mc_fail
  nop
  lw $t1, 0x14($s7)
  nop
  li $t2, 0x47
  bne $t1, $t2, _mc_fail
  nop
  lw $t1, 0x18($s7)
  nop
  bne $t1, $zero, _mc_fail
  nop
  lw $t1, 0x1c($s7)
  nop
  li $t2, 0x47
  bne $t1, $t2, _mc_fail
  nop
  lw $t1, 0x20($s7)
  nop
  li $t2, 0xff
  bne $t1, $t2, _mc_fail
  nop
  lw $t1, 0x24($s7)
  nop
  andi $t1, $t1, 0x80
  bne $t1, $zero, _mc_fail
  nop
  b _pass
  nop
_mc_fail:
  li $t0, 0
_pass:
  sw $t0, 0x00($s7)
  sw $s0, 0x28($s7)           ; +28 mismatch count
  li $t0, 0x600d
  sw $t0, 0x04($s7)
_halt:
  j _halt
  nop
`;
  return program('memcard-roundtrip.hex', 0x04506172, body, MEMCARD_HELPERS);
}

export const ROUND50_TEST_SOURCES = Object.freeze({
  'mdec-decode.hex': buildRound50MdecSource,
  'cd-shell-door.hex': buildRound50CdShellDoorSource,
  'memcard-roundtrip.hex': buildRound50MemcardSource,
});

export function buildRound50TestBinaries() {
  const out = {};
  for (const [name, build] of Object.entries(ROUND50_TEST_SOURCES)) {
    const source = build();
    const assembled = assembleMips(source, { origin: ROUND50_ORIGIN, title: `PolyCore PSX R50 test: ${name}` });
    out[name] = {
      source,
      hex: `# PolyCore PSX R50 test: ${name}\n@${(ROUND50_ORIGIN >>> 0).toString(16)}\n${assembled.words.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('\n')}\n`,
      origin: assembled.origin,
      words: assembled.words,
    };
  }
  return out;
}

export function writeRound50TestBinaries(outDir = ROUND50_OUT_DIR) {
  mkdirSync(outDir, { recursive: true });
  const binaries = buildRound50TestBinaries();
  for (const [name, entry] of Object.entries(binaries)) {
    writeFileSync(join(outDir, name), entry.hex);
  }
  return binaries;
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const binaries = writeRound50TestBinaries();
  console.log(`Wrote ${Object.keys(binaries).length} Round-50 hex programs to ${ROUND50_OUT_DIR}`);
  console.log(`MDEC sums: 8bpp=${MDEC_SUM8.toString(16)} 4bpp=${MDEC_SUM4.toString(16)}`);
  console.log(`memcard checksum: ${round50MemcardPattern().checksum.toString(16)}`);
}
