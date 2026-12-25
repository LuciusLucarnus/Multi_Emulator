#!/usr/bin/env node
/**
 * Builds PolyCore's own PSX R3000A test binaries into tests/psx/bins/*.hex.
 * All sources are written here; no foreign ROMs, BIOS or disc images are used.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';
import { SPU_REVERB_PRESETS } from '../Spu.js';
import { writeRound43TestBinaries } from './psx-gte-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const OUT_DIR = join(ROOT, 'tests', 'psx', 'bins');

export const TEST_SOURCES = {
  'alu.hex': {
    origin: 0x80010000,
    source: `
; ALU / shifts / logical / SLT checks; results stored at 0x80010800.
_start:
  addiu $t0, $zero, -1        ; 0xFFFFFFFF
  ori $t1, $zero, 0x1234
  sll $t2, $t1, 4             ; 0x00012340
  srl $t3, $t0, 28            ; 0x0000000F
  sra $t4, $t0, 28            ; 0xFFFFFFFF
  lui $t5, 0x8000             ; 0x80000000
  addiu $s0, $t5, 5           ; 0x80000005
  slt $s1, $t5, $zero         ; 1 (signed)
  sltu $s2, $t5, $zero        ; 0 (unsigned)
  sltiu $s3, $t1, -1          ; 1 (imm 0xFFFFFFFF unsigned)
  xor $s4, $t0, $t1           ; 0xFFFFEDCB
  nor $s5, $zero, $zero       ; 0xFFFFFFFF
  subu $s6, $zero, $t1        ; 0xFFFFEDCC
  and $s7, $t0, $t1           ; 0x00001234
  ori $t6, $zero, 4
  lui $t7, 0x8000
  srlv $a0, $t7, $t6          ; 0x08000000
  srav $a1, $t7, $t6          ; 0xF8000000
  sllv $a2, $t1, $t6          ; 0x00012340
  add $a3, $t1, $t1           ; 0x00002468
  li $k0, 0x80010800
  sw $t0, 0($k0)
  sw $t1, 4($k0)
  sw $t2, 8($k0)
  sw $t3, 12($k0)
  sw $t4, 16($k0)
  sw $t5, 20($k0)
  sw $s0, 24($k0)
  sw $s1, 28($k0)
  sw $s2, 32($k0)
  sw $s3, 36($k0)
  sw $s4, 40($k0)
  sw $s5, 44($k0)
  sw $s6, 48($k0)
  sw $s7, 52($k0)
  sw $a0, 56($k0)
  sw $a1, 60($k0)
  sw $a2, 64($k0)
  sw $a3, 68($k0)
  li $t9, 0x80010900
  li $t8, 0x600d
  sw $t8, 0($t9)
_halt:
  j _halt
  nop
`,
  },
  'branches.hex': {
    origin: 0x80010000,
    source: `
; Branch delay slots, link registers, J/JAL/JR/JALR/BAL; expected $t2 = 0x7FFF.
_start:
  ori $t0, $zero, 5
  ori $t1, $zero, 5
  ori $t2, $zero, 0
  beq $t0, $t1, beq_taken
  addiu $t2, $t2, 1           ; delay slot: +1 = 1
  addiu $t2, $t2, 100         ; skipped
beq_taken:
  bne $t0, $t1, bad           ; not taken
  addiu $t2, $t2, 2           ; delay slot: +2 = 3
  bne $t0, $t1, bad           ; still not taken
  addiu $t2, $t2, 4           ; +4 = 7
  blez $t0, bad               ; 5 <= 0 false
  addiu $t2, $t2, 8           ; +8 = 15
  bgtz $t0, bgtz_taken        ; taken
  addiu $t2, $t2, 16          ; +16 = 31
  addiu $t2, $t2, 1000        ; skipped
bgtz_taken:
  addiu $t2, $t2, 32          ; +32 = 63
  addiu $t3, $zero, -1
  bltz $t3, bltz_taken        ; taken
  addiu $t2, $t2, 64          ; +64 = 127
  addiu $t2, $t2, 1000        ; skipped
bltz_taken:
  bgez $t3, bad               ; -1 >= 0 false
  addiu $t2, $t2, 128         ; +128 = 255
  jal sub_func
  addiu $t2, $t2, 256         ; jal delay slot: +256 = 511
  j after_sub
  nop
sub_func:
  addiu $t2, $t2, 512         ; +512 = 1023
  jalr $zero, $ra             ; return, rd=$zero keeps $ra
  addiu $t2, $t2, 1024        ; delay slot: +1024 = 2047
after_sub:
  bal link_func
  addiu $t2, $t2, 2048        ; bal delay slot: +2048 = 4095
  j after_link
  nop
link_func:
  addiu $t2, $t2, 4096        ; +4096 = 8191
  jalr $zero, $ra
  addiu $t2, $t2, 8192        ; +8192 = 16383
after_link:
  li $t4, jr_target
  jr $t4
  addiu $t2, $t2, 16384       ; jr delay slot: +16384 = 32767
  addiu $t2, $t2, 0x1000      ; skipped
jr_target:
  li $k0, 0x80010800
  sw $t2, 0($k0)
  li $t8, 0x600d
  sw $t8, 4($k0)
_halt:
  j _halt
  nop
bad:
  li $t2, 0x0bad
  li $k0, 0x80010800
  sw $t2, 0($k0)
  j _halt
  nop
`,
  },
  'loaddelay.hex': {
    origin: 0x80010000,
    source: `
; Load delay, load cancelling, in-flight LWL/LWR merge, unaligned/byte/half access.
; Results are stored at 0x80010500 and memory at base 0x80010400.
_start:
  li $s0, 0x80010400
  li $k0, 0x80010500
  li $t0, 0x44332211
  sw $t0, 0($s0)
  li $t0, 0x88776655
  sw $t0, 4($s0)
  li $t0, 0xaabbccdd
  sw $t0, 0x10($s0)
  li $t0, 0x80ff7f01
  sw $t0, 0x50($s0)

  ; 1. Plain load delay: t1 sees old t0=0, t2 sees loaded value.
  lw $t0, 0($s0)
  addu $t1, $t0, $zero
  sw $t1, 0($k0)             ; stores t1=0 (old t0 before delay landed)
  addu $t2, $t0, $zero

  ; 2. Store in delay slot uses old t3=0; loaded value arrives afterwards.
  lw $t3, 4($s0)
  sw $t3, 0x20($s0)
  addu $t4, $t3, $zero
  lw $t5, 0x20($s0)
  nop

  ; 3. Write in delay slot cancels the load.
  lw $t6, 0($s0)
  addiu $t6, $zero, 0x77

  ; 4. Two loads to same register: first cancelled, second arrives.
  lw $t7, 0($s0)
  lw $t7, 4($s0)
  addu $s1, $t7, $zero
  addu $s2, $t7, $zero

  ; 5. Unaligned little-endian word at base+1: bytes 22 33 44 55 => 0x55443322.
  li $s3, 0x80010401
  lwl $t8, 3($s3)
  lwr $t8, 0($s3)
  nop

  ; 6. LWL merges with an in-flight load to the same register.
  lw $t9, 0x10($s0)
  lwl $t9, 3($s3)
  nop

  ; 7. Signed/unsigned byte/half loads (consecutive loads target different regs).
  lb $a0, 0x50($s0)
  lbu $a1, 0x52($s0)
  lb $a2, 0x52($s0)
  lh $a3, 0x52($s0)
  lhu $v0, 0x52($s0)
  nop

  ; 8. Byte/half store into 0x30.
  li $t0, 0x44332211
  sw $t0, 0x30($s0)
  li $t1, 0xab
  sb $t1, 0x31($s0)
  li $t1, 0xbeef
  sh $t1, 0x32($s0)
  lw $s4, 0x30($s0)
  nop

  ; 9. SWL/SWR unaligned store of 0x55667788 at base+0x41.
  sw $zero, 0x40($s0)
  sw $zero, 0x44($s0)
  li $t1, 0x55667788
  li $s5, 0x80010441
  swl $t1, 3($s5)
  swr $t1, 0($s5)
  lwl $s6, 3($s5)
  lwr $s6, 0($s5)
  nop

  sw $t2, 4($k0)
  sw $t3, 8($k0)
  sw $t4, 12($k0)
  sw $t5, 16($k0)
  sw $t6, 20($k0)
  sw $s1, 24($k0)
  sw $s2, 28($k0)
  sw $t8, 32($k0)
  sw $t9, 36($k0)
  sw $a0, 40($k0)
  sw $a1, 44($k0)
  sw $a2, 48($k0)
  sw $a3, 52($k0)
  sw $v0, 56($k0)
  sw $s4, 60($k0)
  sw $s6, 64($k0)
  lw $t0, 0x40($s0)
  lw $t1, 0x44($s0)
  nop
  sw $t0, 68($k0)
  sw $t1, 72($k0)
  lw $t0, 0x20($s0)
  nop
  sw $t0, 76($k0)
  li $t0, 0x600d
  sw $t0, 80($k0)
_halt:
  j _halt
  nop
`,
  },
  'muldiv.hex': {
    origin: 0x80010000,
    source: `
; Signed/unsigned multiply, divide and edge cases; results at 0x80010600.
_start:
  li $t0, -7
  li $t1, 3
  mult $t0, $t1
  mfhi $s0                  ; 0xFFFFFFFF
  mflo $s1                  ; 0xFFFFFFEB
  li $t0, 0xffffffff
  li $t1, 2
  multu $t0, $t1
  mfhi $s2                  ; 1
  mflo $s3                  ; 0xFFFFFFFE
  li $t0, 0x80000000
  mult $t0, $t1
  mfhi $s4                  ; 0xFFFFFFFF
  mflo $s5                  ; 0
  li $t0, -10
  li $t1, 3
  div $t0, $t1
  mfhi $s6                  ; 0xFFFFFFFF
  mflo $s7                  ; 0xFFFFFFFD
  li $t0, 0xffffffff
  li $t1, 0x10
  divu $t0, $t1
  mfhi $t2                  ; 0x0000000F
  mflo $t3                  ; 0x0FFFFFFF
  li $t0, 5
  div $t0, $zero
  mfhi $a0                  ; 5
  mflo $a1                  ; 0xFFFFFFFF
  li $t0, -2
  div $t0, $zero
  mfhi $a2                  ; 0xFFFFFFFE
  mflo $a3                  ; 1
  li $t0, 0x80000000
  li $t1, -1
  div $t0, $t1
  mfhi $v0                  ; 0
  mflo $v1                  ; 0x80000000
  li $t0, 5
  divu $t0, $zero
  mfhi $t4                  ; 5
  mflo $t5                  ; 0xFFFFFFFF
  li $t6, 0x12345678
  mthi $t6
  li $t6, 0x9abcdef0
  mtlo $t6
  mfhi $t7                  ; 0x12345678
  mflo $t8                  ; 0x9ABCDEF0
  li $k0, 0x80010600
  sw $s0, 0($k0)
  sw $s1, 4($k0)
  sw $s2, 8($k0)
  sw $s3, 12($k0)
  sw $s4, 16($k0)
  sw $s5, 20($k0)
  sw $s6, 24($k0)
  sw $s7, 28($k0)
  sw $t2, 32($k0)
  sw $t3, 36($k0)
  sw $a0, 40($k0)
  sw $a1, 44($k0)
  sw $a2, 48($k0)
  sw $a3, 52($k0)
  sw $v0, 56($k0)
  sw $v1, 60($k0)
  sw $t4, 64($k0)
  sw $t5, 68($k0)
  sw $t7, 72($k0)
  sw $t8, 76($k0)
  li $t9, 0x600d
  sw $t9, 80($k0)
_halt:
  j _halt
  nop
`,
  },
  'exceptions.hex': {
    origin: 0x80000000,
    source: `
; Exception handler at 0x80000080, main at 0x80000100, log at 0x80000200.
; Log: +0x08 count, +0x0c done marker, +0x10 extra, entries at +0x40 (cause, epc).
.org 0x80000000
_reset:
  j _main
  nop
.org 0x80000080
_handler:
  mfc0 $k0, $13
  nop
  mfc0 $k1, $14
  nop
  lw $t3, 8($t2)
  nop
  sll $t4, $t3, 3
  addu $t4, $t4, $t2
  sw $k0, 0x40($t4)
  sw $k1, 0x44($t4)
  addiu $t3, $t3, 1
  sw $t3, 8($t2)
  srl $t5, $k0, 31          ; BD bit -> 1 if exception in delay slot
  sll $t5, $t5, 2           ; 0 or 4
  addiu $k1, $k1, 4
  addu $k1, $k1, $t5
  jr $k1
  nop
.org 0x80000100
_main:
  li $t2, 0x80000200
  mtc0 $zero, $12           ; Status = 0 (BEV = 0, interrupts off)
  nop
syscall_site:
  syscall
  nop
break_site:
  break
  nop
  li $t0, 0x7fffffff
  li $t6, 1
add_site:
  add $t0, $t0, $t6
  nop
reserved_site:
  .word 0xfc000000
  nop
delay_branch_site:
  beq $zero, $zero, delay_target
  syscall                   ; exception in taken branch delay slot
delay_target:
  nop
not_taken_branch_site:
  bne $zero, $zero, bad_target
  syscall                   ; exception in not-taken branch delay slot
  nop
  li $t7, 0x600d
  sw $t7, 0x0c($t2)
  li $t1, 0x1234
  sw $t1, 0x10($t2)
_halt:
  j _halt
  nop
bad_target:
  li $t0, 0x0bad
  sw $t0, 0x0c($t2)
  j _halt
  nop
`,
  },
};

export function buildTestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R3000A test: ${filename}`,
    });
  }
  return built;
}

/** Round 39 GPU/DMA programs. Own code only; kept outside tests/psx/bins. */
export const ROUND39_TEST_SOURCES = {
  'gpu-fill.hex': {
    origin: 0x80010000,
    source: `
; Fill Rect: full red 320x240 + green 16x16. Draw area (0,0)-(0,0) and mask
; bits 0/1 are set on purpose to show fill ignores both.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)             ; GP1(00) reset
  li $t0, 0xE3000000           ; draw area TL (0,0)
  sw $t0, 0($s0)
  li $t0, 0xE4000000           ; draw area BR (0,0)
  sw $t0, 0($s0)
  li $t0, 0xE6000003           ; mask set + check
  sw $t0, 0($s0)
  li $t0, 0x020000FF           ; fill red
  sw $t0, 0($s0)
  sw $zero, 0($s0)             ; pos (0,0)
  li $t0, 0x00F00140           ; 320x240
  sw $t0, 0($s0)
  li $t0, 0x0200FF00           ; fill green
  sw $t0, 0($s0)
  li $t0, 0x00100010           ; pos (16,16)
  sw $t0, 0($s0)
  sw $t0, 0($s0)               ; size 16x16
  li $t0, 0x03000000           ; GP1(03) display enable
  sw $t0, 4($s1)
  li $t0, 0x05000000           ; GP1(05) display start (0,0)
  sw $t0, 4($s1)
  li $t0, 0x08000001           ; GP1(08) 320x240 NTSC
  sw $t0, 4($s1)
  li $t0, 0x06C58258           ; GP1(06) horizontal range NTSC/320
  sw $t0, 4($s1)
  li $t0, 0x07040010           ; GP1(07) vertical range
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
`,
  },
  'gpu-line.hex': {
    origin: 0x80010000,
    source: `
; Lines: flat red (20,30)-(300,200) and Gouraud red->green (40,60)-(280,160).
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)
  li $t0, 0xE3000000
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F           ; draw area (0,0)-(319,239)
  sw $t0, 0($s0)
  li $t0, 0x02101010
  sw $t0, 0($s0)
  sw $zero, 0($s0)
  li $t0, 0x00F00140
  sw $t0, 0($s0)
  li $t0, 0xE1000200           ; dither on
  sw $t0, 0($s0)
  li $t0, 0x400000FF           ; flat line red
  sw $t0, 0($s0)
  li $t0, 0x001E0014           ; v1 (20,30)
  sw $t0, 0($s0)
  li $t0, 0x00C8012C           ; v2 (300,200)
  sw $t0, 0($s0)
  li $t0, 0x500000FF           ; Gouraud line, colour1 red
  sw $t0, 0($s0)
  li $t0, 0x003C0028           ; v1 (40,60)
  sw $t0, 0($s0)
  li $t0, 0x0000FF00           ; colour2 green
  sw $t0, 0($s0)
  li $t0, 0x00A00118           ; v2 (280,160)
  sw $t0, 0($s0)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
`,
  },
  'gpu-rect.hex': {
    origin: 0x80010000,
    source: `
; Rectangles: variable yellow, 16x16 blue, 1x1 white, 8x8 red, additive red semi.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)
  li $t0, 0xE3000000
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F
  sw $t0, 0($s0)
  li $t0, 0x02101010
  sw $t0, 0($s0)
  sw $zero, 0($s0)
  li $t0, 0x00F00140
  sw $t0, 0($s0)
  li $t0, 0xE1000000           ; E1 = 0
  sw $t0, 0($s0)
  li $t0, 0x6000FFFF           ; variable rect, yellow, opaque
  sw $t0, 0($s0)
  li $t0, 0x00280028           ; (40,40)
  sw $t0, 0($s0)
  li $t0, 0x003C0064           ; 100x60
  sw $t0, 0($s0)
  li $t0, 0x78FF0000           ; 16x16 blue
  sw $t0, 0($s0)
  li $t0, 0x002800B4           ; (180,40)
  sw $t0, 0($s0)
  li $t0, 0x68FFFFFF           ; 1x1 white
  sw $t0, 0($s0)
  li $t0, 0x003200FA           ; (250,50)
  sw $t0, 0($s0)
  li $t0, 0x700000FF           ; 8x8 red
  sw $t0, 0($s0)
  li $t0, 0x00320104           ; (260,50)
  sw $t0, 0($s0)
  li $t0, 0xE1000020           ; ABR=1 additive
  sw $t0, 0($s0)
  li $t0, 0x620000FF           ; semi-transparent additive red rect
  sw $t0, 0($s0)
  li $t0, 0x0078003C           ; (60,120)
  sw $t0, 0($s0)
  li $t0, 0x00320050           ; 80x50
  sw $t0, 0($s0)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
`,
  },
  'gpu-tri-flat.hex': {
    origin: 0x80010000,
    source: `
; Flat triangle (red, moved by draw offset 10,5) and flat quad (green, Z order).
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)
  li $t0, 0xE3000000
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F
  sw $t0, 0($s0)
  li $t0, 0x02101010
  sw $t0, 0($s0)
  sw $zero, 0($s0)
  li $t0, 0x00F00140
  sw $t0, 0($s0)
  li $t0, 0xE1000000           ; E1 = 0, dither off
  sw $t0, 0($s0)
  li $t0, 0xE500280A           ; draw offset X=10, Y=5
  sw $t0, 0($s0)
  li $t0, 0x200000FF           ; flat triangle red
  sw $t0, 0($s0)
  li $t0, 0x000F000A           ; (10,15) -> (20,20)
  sw $t0, 0($s0)
  li $t0, 0x0019006E           ; (110,25) -> (120,30)
  sw $t0, 0($s0)
  li $t0, 0x0069001E           ; (30,105) -> (40,110)
  sw $t0, 0($s0)
  li $t0, 0x2800FF00           ; flat quad green (Z order)
  sw $t0, 0($s0)
  li $t0, 0x000F0082           ; (130,15) -> (140,20)
  sw $t0, 0($s0)
  li $t0, 0x000F00D2           ; (210,15) -> (220,20)
  sw $t0, 0($s0)
  li $t0, 0x00550082           ; (130,85) -> (140,90)
  sw $t0, 0($s0)
  li $t0, 0x005500D2           ; (210,85) -> (220,90)
  sw $t0, 0($s0)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
`,
  },
  'gpu-tri-gouraud.hex': {
    origin: 0x80010000,
    source: `
; Gouraud triangle untextured, dither on: red/green/blue and a darker dither test.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)
  li $t0, 0xE3000000
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F
  sw $t0, 0($s0)
  li $t0, 0x02000000           ; black background
  sw $t0, 0($s0)
  sw $zero, 0($s0)
  li $t0, 0x00F00140
  sw $t0, 0($s0)
  li $t0, 0xE1000200           ; dither on
  sw $t0, 0($s0)
  li $t0, 0x300000FF           ; Gouraud triangle, v0 red
  sw $t0, 0($s0)
  li $t0, 0x00140014           ; v0 (20,20)
  sw $t0, 0($s0)
  li $t0, 0x0000FF00           ; v1 green
  sw $t0, 0($s0)
  li $t0, 0x0028012C           ; v1 (300,40)
  sw $t0, 0($s0)
  li $t0, 0x00FF0000           ; v2 blue
  sw $t0, 0($s0)
  li $t0, 0x00DC00A0           ; v2 (160,220)
  sw $t0, 0($s0)
  li $t0, 0x30404040           ; second Gouraud triangle, dark colours
  sw $t0, 0($s0)
  li $t0, 0x008C0028           ; v0 (40,140)
  sw $t0, 0($s0)
  li $t0, 0x00408040           ; v1 (R=40h,G=80h,B=40h)
  sw $t0, 0($s0)
  li $t0, 0x00A0008C           ; v1 (140,160)
  sw $t0, 0($s0)
  li $t0, 0x00804040           ; v2 (R=40h,G=40h,B=80h)
  sw $t0, 0($s0)
  li $t0, 0x00DC003C           ; v2 (60,220)
  sw $t0, 0($s0)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
`,
  },
  'gpu-sprite-textured.hex': {
    origin: 0x80010000,
    source: `
; Textured sprites: own 8x8 4-bit texture + own 16-entry CLUT uploaded to VRAM.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)
  li $t0, 0xE3000000
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F
  sw $t0, 0($s0)
  li $t0, 0xE1000000           ; E1 = 0: tpage 0, 4-bit, ABR=0
  sw $t0, 0($s0)
  li $t0, 0x02101010
  sw $t0, 0($s0)
  sw $zero, 0($s0)
  li $t0, 0x00F00140
  sw $t0, 0($s0)
  li $t0, 0xA0000000           ; CPU->VRAM copy
  sw $t0, 0($s0)
  sw $zero, 0($s0)             ; dest (0,0)
  li $t0, 0x00080002           ; 2 halfwords x 8 rows
  sw $t0, 0($s0)
  la $a0, tex_data
  li $a1, 8
_tex_loop:
  lw $t0, 0($a0)
  nop
  sw $t0, 0($s0)
  addiu $a0, $a0, 4
  addiu $a1, $a1, -1
  bne $a1, $zero, _tex_loop
  nop
  li $t0, 0xA0000000
  sw $t0, 0($s0)
  li $t0, 0x00080010           ; CLUT dest (16,8)
  sw $t0, 0($s0)
  li $t0, 0x00010010           ; 16 halfwords x 1 row
  sw $t0, 0($s0)
  la $a0, clut_data
  li $a1, 8
_clut_loop:
  lw $t0, 0($a0)
  nop
  sw $t0, 0($s0)
  addiu $a0, $a0, 4
  addiu $a1, $a1, -1
  bne $a1, $zero, _clut_loop
  nop
  li $t0, 0x64808080           ; sprite modulated, neutral 80h
  sw $t0, 0($s0)
  li $t0, 0x00280028           ; (40,40)
  sw $t0, 0($s0)
  li $t0, 0x02010000           ; CLUT attr 0201h, UV (0,0)
  sw $t0, 0($s0)
  li $t0, 0x00080008           ; 8x8
  sw $t0, 0($s0)
  li $t0, 0x66808080           ; semi-transparent textured sprite (ABE)
  sw $t0, 0($s0)
  li $t0, 0x00280050           ; (80,40)
  sw $t0, 0($s0)
  li $t0, 0x02010000
  sw $t0, 0($s0)
  li $t0, 0x00080008
  sw $t0, 0($s0)
  li $t0, 0x65000000           ; raw textured sprite
  sw $t0, 0($s0)
  li $t0, 0x00280078           ; (120,40)
  sw $t0, 0($s0)
  li $t0, 0x02010000
  sw $t0, 0($s0)
  li $t0, 0x00080008
  sw $t0, 0($s0)
  li $t0, 0xE1001000           ; E1: X flip on
  sw $t0, 0($s0)
  li $t0, 0x65000000           ; raw textured sprite, flipped X
  sw $t0, 0($s0)
  li $t0, 0x002800A0           ; (160,40)
  sw $t0, 0($s0)
  li $t0, 0x02010007           ; UV (7,0)
  sw $t0, 0($s0)
  li $t0, 0x00080008
  sw $t0, 0($s0)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
.org 0x80011000
tex_data:
  .word 0x87654020, 0x98765432, 0xA9876543, 0xBA987654
  .word 0xCBA98765, 0xDCBA9876, 0xEDCBA987, 0xFEDCBA98
clut_data:
  .word 0x001F0000, 0x7C0003E0, 0x7C1F03FF, 0x7FFF7FE0
  .word 0x21044210, 0x1CE70C63, 0x3DEF2D6B, 0x801F5294
`,
  },
  'gpu-mask.hex': {
    origin: 0x80010000,
    source: `
; Mask bits: PBW=1 red 64x64, then PBC=1 green 128x128, then fill blue 16x16
; at (40,40) overwrites masked pixels because fill ignores PBC.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  sw $zero, 4($s1)
  li $t0, 0xE3000000
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F
  sw $t0, 0($s0)
  li $t0, 0x02000000
  sw $t0, 0($s0)
  sw $zero, 0($s0)
  li $t0, 0x00F00140
  sw $t0, 0($s0)
  li $t0, 0xE6000001           ; mask: set bit15, accept unmasked
  sw $t0, 0($s0)
  li $t0, 0x600000FF           ; red rect (mask bit set)
  sw $t0, 0($s0)
  li $t0, 0x00200020           ; (32,32)
  sw $t0, 0($s0)
  li $t0, 0x00400040           ; 64x64
  sw $t0, 0($s0)
  li $t0, 0xE6000002           ; mask: write bit15=0, check masked pixels
  sw $t0, 0($s0)
  li $t0, 0x6000FF00           ; green rect, clipped by mask
  sw $t0, 0($s0)
  sw $zero, 0($s0)             ; (0,0)
  li $t0, 0x00800080           ; 128x128
  sw $t0, 0($s0)
  li $t0, 0x02FF0000           ; fill blue
  sw $t0, 0($s0)
  li $t0, 0x00280028           ; (40,40)
  sw $t0, 0($s0)
  li $t0, 0x00100010           ; 16x16
  sw $t0, 0($s0)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $s2, 0x8001F000
  li $t0, 0x600D
  sw $t0, 0($s2)
_halt:
  j _halt
  nop
`,
  },
  'dma-block.hex': {
    origin: 0x80010000,
    source: `
; DMA channel 2 block mode: 6 words (fill red 320x240 + yellow rect 100x60).
; Results stored at 0x8001F000: CHCR, DICR, MADR, marker 600Dh.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  li $s3, 0xbf801080
  sw $zero, 4($s1)             ; GPU reset
  li $t0, 0x04000002           ; GP1(04) DMA direction WFEP
  sw $t0, 4($s1)
  li $t0, 0x07654B21           ; DPCR reset + ch2 master enable
  sw $t0, 0x70($s3)
  li $t0, 0x00840000           ; DICR: bit23 master + ch2 mask bit18
  sw $t0, 0x74($s3)
  li $t0, 0xE3000000           ; draw area TL (0,0)
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F           ; draw area BR (319,239)
  sw $t0, 0($s0)
  li $t0, 0x00012000           ; D2_MADR physical source
  sw $t0, 0x20($s3)
  li $t0, 0x00010006           ; D2_BCR: BA=1, BS=6
  sw $t0, 0x24($s3)
  li $t0, 0x01000201           ; D2_CHCR: start, block mode, RAM->GPU
  sw $t0, 0x28($s3)
  lw $t0, 0x28($s3)
  lw $t1, 0x74($s3)
  lw $t2, 0x20($s3)
  nop
  nop
  li $s2, 0x8001F000
  sw $t0, 0($s2)
  sw $t1, 4($s2)
  sw $t2, 8($s2)
  li $t0, 0x03000000           ; display enable
  sw $t0, 4($s1)
  li $t0, 0x05000000           ; display start (0,0)
  sw $t0, 4($s1)
  li $t0, 0x08000001           ; 320x240 NTSC
  sw $t0, 4($s1)
  li $t0, 0x06C58258           ; horizontal range
  sw $t0, 4($s1)
  li $t0, 0x07040010           ; vertical range
  sw $t0, 4($s1)
  li $t0, 0x600D
  sw $t0, 12($s2)
_halt:
  j _halt
  nop
.org 0x80012000
dma_data:
  .word 0x020000FF, 0x00000000, 0x00F00140
  .word 0x6000FFFF, 0x00280028, 0x003C0064
`,
  },
  'dma-linked-list.hex': {
    origin: 0x80010000,
    source: `
; DMA channel 6 builds a 4-entry OT at 0x80014000, packets are inserted, then
; channel 2 linked-list mode sends Fill + Rect. Results at 0x8001F000.
_start:
  li $s0, 0xbf801810
  li $s1, 0xbf801810
  li $s3, 0xbf801080
  sw $zero, 4($s1)
  li $t0, 0x04000002           ; GP1(04) DMA direction WFEP
  sw $t0, 4($s1)
  li $t0, 0x0F654B21           ; DPCR: ch2 + ch6 master enable
  sw $t0, 0x70($s3)
  li $t0, 0x00C40000           ; DICR: bit23 + ch2 (bit18) + ch6 (bit22) mask
  sw $t0, 0x74($s3)
  li $t0, 0xE3000000           ; draw area TL (0,0)
  sw $t0, 0($s0)
  li $t0, 0xE403BD3F           ; draw area BR (319,239)
  sw $t0, 0($s0)
  li $t0, 0x0001400C           ; D6_MADR last OT entry (physical)
  sw $t0, 0x60($s3)
  li $t0, 0x00000004           ; D6_BCR: 4 entries
  sw $t0, 0x64($s3)
  li $t0, 0x11000002           ; D6_CHCR: start + trigger, bit1 fixed
  sw $t0, 0x68($s3)
  li $t0, 0x8001400C           ; insert packet 1 (fill) at ot[3]
  lw $t1, 0($t0)
  nop
  li $t2, 0x03000000           ; DC=3
  or $t2, $t2, $t1
  li $t3, 0x80014100
  sw $t2, 0($t3)
  li $t4, 0x020000FF           ; fill red
  sw $t4, 4($t3)
  sw $zero, 8($t3)
  li $t4, 0x00F00140
  sw $t4, 12($t3)
  li $t4, 0x00014100
  sw $t4, 0($t0)
  li $t0, 0x80014008           ; insert packet 2 (rect) at ot[2]
  lw $t1, 0($t0)
  nop
  li $t2, 0x03000000           ; DC=3 (rect command + vertex + size)
  or $t2, $t2, $t1
  li $t3, 0x80014120
  sw $t2, 0($t3)
  li $t4, 0x6000FF00           ; untextured rect green
  sw $t4, 4($t3)
  li $t4, 0x00280028           ; (40,40)
  sw $t4, 8($t3)
  li $t4, 0x003C0064           ; 100x60
  sw $t4, 12($t3)
  li $t4, 0x00014120
  sw $t4, 0($t0)
  li $t0, 0x0001400C           ; D2_MADR: start at ot[3] (physical)
  sw $t0, 0x20($s3)
  sw $zero, 0x24($s3)          ; D2_BCR unused in list mode
  li $t0, 0x01000401           ; D2_CHCR: start, linked list, RAM->GPU
  sw $t0, 0x28($s3)
  lw $t0, 0x28($s3)
  lw $t1, 0x74($s3)
  lw $t2, 0x20($s3)
  nop
  nop
  li $s2, 0x8001F000
  sw $t0, 0($s2)
  sw $t1, 4($s2)
  sw $t2, 8($s2)
  li $t0, 0x03000000
  sw $t0, 4($s1)
  li $t0, 0x05000000
  sw $t0, 4($s1)
  li $t0, 0x08000001
  sw $t0, 4($s1)
  li $t0, 0x06C58258
  sw $t0, 4($s1)
  li $t0, 0x07040010
  sw $t0, 4($s1)
  li $t0, 0x600D
  sw $t0, 12($s2)
_halt:
  j _halt
  nop
.org 0x80014000
ot_data:
  .word 0, 0, 0, 0
`,
  },
};

export const ROUND39_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');

export function buildRound39TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND39_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R39 GPU/DMA test: ${filename}`,
    });
  }
  return built;
}

export function writeRound39TestBinaries(outputDir = ROUND39_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound39TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

// ---------------------------------------------------------------------------
// Round 40: timer / INTC / pad controller test programs.
// Layout: reset jump at 0x80000000, IRQ handler at 0x80000080, main at
// 0x80000200, log at 0x8001F000, stack top at 0x8001E000. The IRQ handler
// saves/restores EPC via $k1, acknowledges the INTC source and leaves with
// RFE in the JR delay slot. All programs draw a full-screen GP0 fill derived
// from their log values, so the existing framebuffer golden-hash mechanism
// covers both CPU/IRQ behaviour and GPU output.
// ---------------------------------------------------------------------------
const ROUND40_MARKER = 0x600d;

const ROUND40_TIMER_IRQ_HANDLER = `
_irq_handler:
  mfc0 $k1, $14              ; EPC
  nop
  addiu $sp, $sp, -4
  sw $k1, 0($sp)
  lui $k0, 0xbf80
  ori $k0, $k0, 0x1070        ; I_STAT
  li $k1, 0x7BF               ; all valid bits 1 except Timer2 bit6=0
  sw $k1, 0($k0)              ; write 0 clears bit6, write 1 leaves others
  lui $k0, 0x8002
  lw $k1, -0x1000($k0)         ; irqCount
  nop
  addiu $k1, $k1, 1
  sw $k1, -0x1000($k0)
  lw $k1, 0($sp)
  nop
  addiu $sp, $sp, 4
  jr $k1
  rfe
`;

const ROUND40_PAD_IRQ_HANDLER = `
_irq_handler:
  mfc0 $k1, $14              ; EPC
  nop
  addiu $sp, $sp, -4
  sw $k1, 0($sp)
  lui $k0, 0xbf80
  ori $k0, $k0, 0x1040        ; SIO0 base
  li $k1, 0x77F               ; all valid bits 1 except Pad bit7=0
  sw $k1, 0x30($k0)           ; I_STAT.7 cleared (1F801070)
  lhu $k1, 0x0A($k0)          ; JOY_CTRL
  nop
  ori $k1, $k1, 0x0010        ; ACK/IRQ clear (CTRL.4)
  sh $k1, 0x0A($k0)
  lui $k0, 0x8002
  lw $k1, -0x1000($k0)         ; padIrqCount
  nop
  addiu $k1, $k1, 1
  sw $k1, -0x1000($k0)
  lw $k1, 0($sp)
  nop
  addiu $sp, $sp, 4
  jr $k1
  rfe
`;

const ROUND40_GPU_FILL_TAIL = `
  ; Fill the 320x240 screen with the colour in $t0 (0x02BBGGRR).
  li $s1, 0xbf801810
  sw $zero, 4($s1)            ; GP1(00) reset
  sw $t0, 0($s1)              ; GP0 fill colour
  sw $zero, 0($s1)            ; position (0,0)
  li $t1, 0x00F00140          ; 320x240
  sw $t1, 0($s1)
  li $t1, 0x03000000          ; display enable
  sw $t1, 4($s1)
  li $t1, 0x05000000          ; display start (0,0)
  sw $t1, 4($s1)
  li $t1, 0x08000001          ; 320x240 NTSC
  sw $t1, 4($s1)
  li $t1, 0x06C58258          ; horizontal range
  sw $t1, 4($s1)
  li $t1, 0x07040010          ; vertical range
  sw $t1, 4($s1)
`;

const ROUND40_TIMER_IRQ_HANDLER_IRQCOUNT_18 = ROUND40_TIMER_IRQ_HANDLER
  .replace('lw $k1, -0x1000($k0)', 'lw $k1, -0xFE8($k0)') // 0x8001F018 relative to 0x80020000
  .replace('sw $k1, -0x1000($k0)', 'sw $k1, -0xFE8($k0)');

export const ROUND40_TEST_SOURCES = {
  'timer-compare-irq.hex': {
    origin: 0x80000000,
    source: `
; Timer2 (IRQ6) compare IRQ, repeat pulse mode, ZRET=1, sysclk.
; Target=60: handler runs 3 times; MODE read shows EQUF then clears it.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000080
${ROUND40_TIMER_IRQ_HANDLER}
.org 0x80000200
_main:
  li $sp, 0x8001E000
  li $s0, 0xbf801000
  li $s2, 0x8001F000
  sw $zero, 0($s2)            ; irqCount = 0
  sw $zero, 0x70($s0)         ; I_STAT = 0 (write 0 clears all)
  li $t0, 0x40
  sw $t0, 0x74($s0)           ; I_MASK = Timer2 (bit6)
  li $t0, 60
  sw $t0, 0x128($s0)          ; T2 TARGET = 60
  li $t0, 0x58                ; ZRET | CMP | REPT, sysclk
  sw $t0, 0x124($s0)          ; T2 MODE
  li $t0, 0x0401              ; Status.IM2 + IEc
  mtc0 $t0, $12
  nop
_wait:
  lw $t1, 0($s2)
  nop
  li $t2, 3
  sltu $t3, $t1, $t2
  bne $t3, $zero, _wait
  nop
  sw $zero, 0x74($s0)         ; mask off further timer IRQs
  lw $t4, 0x124($s0)          ; MODE read: EQUF set, clears EQUF/OVFF
  nop
  lw $t5, 0x124($s0)          ; second read: EQUF cleared
  nop
  lw $t6, 0x120($s0)          ; running counter snapshot
  nop
  sw $t4, 4($s2)
  sw $t5, 8($s2)
  sw $t6, 12($s2)
  ; Colour: R = count<<4, G = mode1 low byte, B = mode2 low byte.
  lw $t0, 0($s2)
  nop
  sll $t0, $t0, 4
  lw $t1, 4($s2)
  nop
  andi $t1, $t1, 0xff
  sll $t1, $t1, 8
  or $t0, $t0, $t1
  lw $t1, 8($s2)
  nop
  andi $t1, $t1, 0xff
  sll $t1, $t1, 16
  or $t0, $t0, $t1
  li $t1, 0x02000000
  or $t0, $t0, $t1
${ROUND40_GPU_FILL_TAIL}
  li $t0, ${ROUND40_MARKER}
  sw $t0, 0x10($s2)
_halt:
  j _halt
  nop
`,
  },
  'timer-repeat-off.hex': {
    origin: 0x80000000,
    source: `
; Timer2 one-shot (REPT=0) compare IRQ: first event increments irqCount to
; 1, later target events over many periods must not IRQ. A MODE write
; re-arms one-shot and the second event increments to 2, then silence again.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000080
${ROUND40_TIMER_IRQ_HANDLER}
.org 0x80000200
_main:
  li $sp, 0x8001E000
  li $s0, 0xbf801000
  li $s2, 0x8001F000
  sw $zero, 0($s2)            ; irqCount = 0
  sw $zero, 0x70($s0)
  li $t0, 0x40
  sw $t0, 0x74($s0)           ; I_MASK Timer2
  li $t0, 30
  sw $t0, 0x128($s0)          ; T2 TARGET = 30
  li $t0, 0x18                ; ZRET | CMP, REPT=0 (one-shot pulse)
  sw $t0, 0x124($s0)
  li $t0, 0x0401
  mtc0 $t0, $12
  nop
_wait1:
  lw $t1, 0($s2)
  nop
  li $t2, 1
  sltu $t3, $t1, $t2
  bne $t3, $zero, _wait1
  nop
  sw $t1, 0x14($s2)           ; countAfterFirst = 1
  ; Wait ~200 cycles (several target periods of 32 cycles).
  li $t4, 60
_delay1:
  addiu $t4, $t4, -1
  bne $t4, $zero, _delay1
  nop
  lw $t5, 0($s2)              ; still 1
  nop
  sw $t5, 4($s2)
  li $t0, 0x18                ; MODE write re-arms one-shot
  sw $t0, 0x124($s0)
_wait2:
  lw $t1, 0($s2)
  nop
  li $t2, 2
  sltu $t3, $t1, $t2
  bne $t3, $zero, _wait2
  nop
  sw $t1, 8($s2)
  li $t4, 60
_delay2:
  addiu $t4, $t4, -1
  bne $t4, $zero, _delay2
  nop
  lw $t5, 0($s2)              ; still 2
  nop
  sw $t5, 12($s2)
  ; Colour: R = countAfterWait<<4, G = countAfterRearm<<4, B = countAfterWait2<<4.
  lw $t0, 4($s2)
  nop
  sll $t0, $t0, 4
  lw $t1, 8($s2)
  nop
  sll $t1, $t1, 4
  sll $t1, $t1, 8
  or $t0, $t0, $t1
  lw $t1, 12($s2)
  nop
  sll $t1, $t1, 4
  sll $t1, $t1, 16
  or $t0, $t0, $t1
  li $t1, 0x02000000
  or $t0, $t0, $t1
${ROUND40_GPU_FILL_TAIL}
  li $t0, ${ROUND40_MARKER}
  sw $t0, 0x10($s2)
_halt:
  j _halt
  nop
`,
  },
  'intc-ack.hex': {
    origin: 0x80000000,
    source: `
; INTC semantics on I_STAT/I_MASK at the same bit positions:
; write 1 to I_STAT = no change (does not clear, does not set); write 0
; clears; write 1 to I_MASK enables/sets; bits 11-15 read 0. Then Timer2
; compare repeat IRQs reach the handler and it acknowledges I_STAT.6.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000080
${ROUND40_TIMER_IRQ_HANDLER_IRQCOUNT_18}
.org 0x80000200
_main:
  li $sp, 0x8001E000
  li $s0, 0xbf801000
  li $s2, 0x8001F000
  sw $zero, 0x70($s0)         ; I_STAT = 0
  li $t0, 0x40
  sw $t0, 0x74($s0)           ; I_MASK bit6
  li $t0, 60
  sw $t0, 0x128($s0)          ; T2 TARGET = 60
  li $t0, 0x58                ; repeat compare, sysclk
  sw $t0, 0x124($s0)
_poll:
  lw $t1, 0x70($s0)
  nop
  andi $t2, $t1, 0x40
  beq $t2, $zero, _poll
  nop
  li $t0, 0x08                ; MODE without CMP/OVFL stops further events
  sw $t0, 0x124($s0)
  lw $t1, 0x70($s0)           ; statSet = 0x40
  nop
  sw $t1, 0($s2)
  li $t0, 0xFFFFFFFF
  sw $t0, 0x70($s0)           ; write all 1: I_STAT unchanged
  lw $t1, 0x70($s0)
  nop
  sw $t1, 4($s2)
  li $t0, 0x7BF
  sw $t0, 0x70($s0)           ; write 0 at bit6: clears bit6 only
  lw $t1, 0x70($s0)
  nop
  sw $t1, 8($s2)
  li $t0, 0x40
  sw $t0, 0x70($s0)           ; write 1 at cleared bit6: does not set
  lw $t1, 0x70($s0)
  nop
  sw $t1, 12($s2)
  li $t0, 0xFFFFFFFF
  sw $t0, 0x74($s0)           ; I_MASK: bits 0-10 valid
  lw $t1, 0x74($s0)
  nop
  sw $t1, 16($s2)
  li $t0, 0x40
  sw $t0, 0x74($s0)           ; I_MASK bit6 only
  lw $t1, 0x74($s0)
  nop
  sw $t1, 20($s2)
  sw $zero, 0x70($s0)         ; clear I_STAT before enabling CPU IRQs
  sw $zero, 24($s2)           ; irqCount = 0
  li $t0, 60
  sw $t0, 0x128($s0)
  li $t0, 0x58
  sw $t0, 0x124($s0)
  li $t0, 0x0401
  mtc0 $t0, $12
  nop
_wait:
  lw $t1, 24($s2)
  nop
  li $t2, 2
  sltu $t3, $t1, $t2
  bne $t3, $zero, _wait
  nop
  sw $zero, 0x74($s0)         ; mask off further timer IRQs
  lw $t1, 24($s2)
  nop
  sw $t1, 24($s2)
  ; Colour: R = statSet&FF, G = irqCount<<4, B = maskAll&FF.
  lw $t0, 0($s2)
  nop
  andi $t0, $t0, 0xff
  lw $t1, 24($s2)
  nop
  sll $t1, $t1, 4
  sll $t1, $t1, 8
  or $t0, $t0, $t1
  lw $t1, 16($s2)
  nop
  andi $t1, $t1, 0xff
  sll $t1, $t1, 16
  or $t0, $t0, $t1
  li $t1, 0x02000000
  or $t0, $t0, $t1
${ROUND40_GPU_FILL_TAIL}
  li $t0, ${ROUND40_MARKER}
  sw $t0, 0x1C($s2)
_halt:
  j _halt
  nop
`,
  },
  'pad-query.hex': {
    origin: 0x80000000,
    source: `
; Digital pad query on port 1: send 01 42 00 00 00, receive FF 41 5A
; <buttons lo> <buttons hi>. The test kernel attaches a pad with buttons
; 0xFFFE (Select pressed), so the fixed response bytes are FF 41 5A FE FF.
; IRQ7 fires on the four ACKed bytes (not on the last), the handler clears
; I_STAT.7 then JOY_CTRL.4, and a DR write while Select is off is ignored.
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000080
${ROUND40_PAD_IRQ_HANDLER}
.org 0x80000200
_main:
  li $sp, 0x8001E000
  li $s0, 0xbf801040          ; SIO0 base
  li $s2, 0x8001F000
  sw $zero, 0($s2)            ; padIrqCount = 0
  sw $zero, 0x30($s0)         ; I_STAT = 0 (1F801070)
  li $t0, 0x80
  sw $t0, 0x34($s0)           ; I_MASK bit7 (1F801074)
  li $t0, 0x0088
  sh $t0, 0x0E($s0)           ; JOY_BAUD = 0x0088
  li $t0, 0x000D
  sh $t0, 0x08($s0)           ; JOY_MODE = 0x000D
  li $t0, 0x1003              ; TXEN | SELECT | ACK IRQ enable
  sh $t0, 0x0A($s0)           ; JOY_CTRL
  li $t0, 0x0401              ; Status.IM2 + IEc
  mtc0 $t0, $12
  nop
  li $t0, 0x01
  sb $t0, 0($s0)
  jal _wait_rx
  nop
  lbu $t1, 0($s0)
  nop
  sw $t1, 4($s2)
  li $t0, 0x42
  sb $t0, 0($s0)
  jal _wait_rx
  nop
  lbu $t1, 0($s0)
  nop
  sw $t1, 8($s2)
  li $t0, 0x00
  sb $t0, 0($s0)
  jal _wait_rx
  nop
  lbu $t1, 0($s0)
  nop
  sw $t1, 12($s2)
  li $t0, 0x00
  sb $t0, 0($s0)
  jal _wait_rx
  nop
  lbu $t1, 0($s0)
  nop
  sw $t1, 16($s2)
  li $t0, 0x00
  sb $t0, 0($s0)
  jal _wait_rx
  nop
  lbu $t1, 0($s0)
  nop
  sw $t1, 20($s2)
  li $t4, 40                   ; let any last ACK/IRQ settle
_delay1:
  addiu $t4, $t4, -1
  bne $t4, $zero, _delay1
  nop
  li $t0, 0x1001              ; TXEN | ACK IRQ, Select off
  sh $t0, 0x0A($s0)
  li $t0, 0x01
  sb $t0, 0($s0)              ; must be ignored (Select inactive)
  li $t4, 50
_delay2:
  addiu $t4, $t4, -1
  bne $t4, $zero, _delay2
  nop
  lhu $t1, 0x04($s0)          ; JOY_STAT
  nop
  andi $t1, $t1, 0x02         ; RXRDY must be 0
  sw $t1, 24($s2)
  lw $t1, 0($s2)              ; final pad IRQ count (must stay 4)
  nop
  sw $t1, 0($s2)
  lhu $t1, 0x0E($s0)
  nop
  sw $t1, 28($s2)
  lhu $t1, 0x08($s0)
  nop
  sw $t1, 32($s2)
  lhu $t1, 0x0A($s0)
  nop
  sw $t1, 36($s2)
  ; Colour: R = rx1 (0x41), G = rx3 (0xFE), B = irqCount<<4 (0x40).
  lw $t0, 8($s2)
  nop
  andi $t0, $t0, 0xff
  lw $t1, 16($s2)
  nop
  andi $t1, $t1, 0xff
  sll $t1, $t1, 8
  or $t0, $t0, $t1
  lw $t1, 0($s2)
  nop
  sll $t1, $t1, 4
  sll $t1, $t1, 16
  or $t0, $t0, $t1
  li $t1, 0x02000000
  or $t0, $t0, $t1
${ROUND40_GPU_FILL_TAIL}
  li $t0, ${ROUND40_MARKER}
  sw $t0, 0x28($s2)
_halt:
  j _halt
  nop
_wait_rx:
  lhu $t8, 0x04($s0)
  nop
  andi $t8, $t8, 0x02
  beq $t8, $zero, _wait_rx
  nop
  jr $ra
  nop
`,
  },
};

export const ROUND40_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');

export function buildRound40TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND40_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R40 timer/INTC/pad test: ${filename}`,
    });
  }
  return built;
}

export function writeRound40TestBinaries(outputDir = ROUND40_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound40TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

// ---------------------------------------------------------------------------
// Round 41: CD-ROM test programs.
// Layout: reset jump 0x80000000, IRQ2 handler at 0x80000080 (clears I_STAT.2
// and counts IRQs at 0x8001F000), main at 0x80000200, response log at
// 0x8001F040 (each response = HINTSTS type byte + RESULT bytes), marker at
// 0x8001F004. Programs attach the synthetic image from tools/psx-cd-images.js
// in the test harness; no foreign data is used. Helper subroutines never use
// load-delay slots unsafely (a nop follows every lbu/lw/mfc0 before use).
// ---------------------------------------------------------------------------
const ROUND41_CD_IRQ_HANDLER = `
_irq_handler:
  mfc0 $k1, $14              ; EPC
  nop
  addiu $sp, $sp, -4
  sw $k1, 0($sp)
  lui $k0, 0xbf80
  ori $k0, $k0, 0x1070        ; I_STAT
  li $k1, 0x7FB               ; all valid bits 1 except CD-ROM bit2=0
  sw $k1, 0($k0)
  lui $k0, 0x8002
  lw $k1, -0x1000($k0)        ; irqCount at 0x8001F000
  nop
  addiu $k1, $k1, 1
  sw $k1, -0x1000($k0)
  lw $k1, 0($sp)
  nop
  addiu $sp, $sp, 4
  jr $k1
  rfe
`;

const ROUND41_CD_HELPERS = `
_push_param:                  ; $a0 = parameter byte
  li $t0, 0xbf801800
  sb $zero, 0($t0)            ; bank 0
  sb $a0, 2($t0)              ; PARAMETER FIFO
  jr $ra
  nop
_start_cmd:                   ; $a0 = command byte (params already pushed)
  li $t0, 0xbf801800
  sb $zero, 0($t0)            ; bank 0
  sb $a0, 1($t0)              ; COMMAND
  jr $ra
  nop
_resp:                        ; $a0 = RESULT byte count (>=1); wait/log/ack
  li $t0, 0xbf801800
  li $t1, 1
  sb $t1, 0($t0)              ; bank 1 -> HINTSTS at offset 3
_resp_wait:
  lbu $t2, 3($t0)
  nop
  andi $t2, $t2, 7            ; HINTSTS bits 5-7 read 1; type is bits 0-2
  beq $t2, $zero, _resp_wait
  nop
  sb $t2, 0($s1)              ; log type byte
  addiu $s1, $s1, 1
  move $t4, $a0
_resp_read:
  lbu $t3, 1($t0)             ; RESULT FIFO readable in every bank
  nop
  sb $t3, 0($s1)
  addiu $s1, $s1, 1
  addiu $t4, $t4, -1
  bne $t4, $zero, _resp_read
  nop
  li $t1, 7
  sb $t1, 3($t0)              ; HCLRCTL 07h (bank 1): clear type + drain result
  jr $ra
  nop
_copy_data:                   ; $a0 = destination, $a1 = byte count; BFRD then copy
  li $t0, 0xbf801800
  sb $zero, 0($t0)            ; bank 0
  li $t1, 0x80
  sb $t1, 3($t0)              ; HCHPCTL: BFRD=1
  move $t2, $a0
  move $t3, $a1
_copy_loop:
  lbu $t4, 2($t0)             ; RDDATA
  nop
  sb $t4, 0($t2)
  addiu $t2, $t2, 1
  addiu $t3, $t3, -1
  bne $t3, $zero, _copy_loop
  nop
  jr $ra
  nop
`;

function r41Hex(value, width = 2) {
  return (value & 0xff).toString(16).padStart(width, '0');
}

function r41Param(value) {
  return `  li $a0, 0x${r41Hex(value)}\n  jal _push_param\n  nop\n`;
}

function r41Resp(count = 1) {
  return `  li $a0, ${count}\n  jal _resp\n  nop\n`;
}

function r41Cmd(command, resultCount = 1, params = []) {
  return params.map(r41Param).join('')
    + `  li $a0, 0x${r41Hex(command)}\n  jal _start_cmd\n  nop\n`
    + r41Resp(resultCount);
}

function r41Copy(dest, count) {
  return `  li $a0, 0x${(dest >>> 0).toString(16)}\n  li $a1, ${count}\n  jal _copy_data\n  nop\n`;
}

function r41StartMain() {
  return `
_main:
  li $sp, 0x8001E000
  li $s0, 0xbf801800          ; CD-ROM base
  li $s1, 0x8001F040          ; response log pointer
  li $s2, 0x8001F000          ; irqCount at +0, marker at +4
  sw $zero, 0($s2)
  li $t0, 0xbf801070          ; I_STAT / I_MASK
  sw $zero, 0($t0)
  li $t1, 0x04                ; I_MASK bit2 = CD-ROM
  sw $t1, 4($t0)
  li $t0, 0xbf801800
  li $t1, 1
  sb $t1, 0($t0)              ; bank 1
  li $t1, 0x1F
  sb $t1, 2($t0)              ; HINTMSK bits 0-4
  sb $zero, 0($t0)            ; bank 0
  li $t1, 0x0401              ; Status.IM2 + IEc
  mtc0 $t1, $12
  nop
`;
}

const ROUND41_PAUSE_AFTER_COPY = `${r41Resp(1)}  li $a0, 0x09\n  jal _start_cmd\n  nop\n${r41Resp(1)}${r41Resp(1)}`;

function r41Finish() {
  return `  ; Colour: R = (irqCount<<4)&FF, G = first log byte (type 3), B = log length.
  lw $t0, 0($s2)
  nop
  sll $t0, $t0, 4
  andi $t0, $t0, 0xff
  lbu $t1, 0x40($s2)
  nop
  sll $t1, $t1, 8
  or $t0, $t0, $t1
  li $t2, 0x8001F040
  subu $t1, $s1, $t2
  andi $t1, $t1, 0xff
  sll $t1, $t1, 16
  or $t0, $t0, $t1
  li $t1, 0x02000000
  or $t0, $t0, $t1
${ROUND40_GPU_FILL_TAIL}
  li $t0, ${ROUND40_MARKER}
  sw $t0, 4($s2)
_halt:
  j _halt
  nop
  ; Dead compatibility words for the unchanged frontend R35 CD-ROM detector
  ; (it scans for LUI 1F80h + ORI/ADDIU 1800h-1803h). Real accesses use KSEG1
  ; (BF801800h); these two words sit after the halt loop and never execute.
  .word 0x3c1f1f80
  .word 0x37ff1800
`;
}

function r41Program(body) {
  return `
.org 0x80000000
_start:
  j _main
  nop
.org 0x80000080
${ROUND41_CD_IRQ_HANDLER}
${ROUND41_CD_HELPERS}
.org 0x80000200
${r41StartMain()}
${body}
${r41Finish()}`;
}

export const ROUND41_TEST_SOURCES = {
  'cdrom-commands.hex': {
    origin: 0x80000000,
    source: r41Program(`
; CD-ROM command responses via IRQ2 handler (clears I_STAT.2 only): Init,
; Getstat, Test 20h, Getparam/Setmode/Setfilter, GetTN/GetTD, Mute/Demute,
; Setloc/SeekL/GetlocL/GetlocP, GetID, Stop, Getstat after Stop.
  ${r41Cmd(0x0a, 1)}${r41Resp(1)}  ${r41Cmd(0x01, 1)}  ${r41Cmd(0x19, 4, [0x20])}  ${r41Cmd(0x0f, 5)}  ${r41Cmd(0x0e, 1, [0x00])}  ${r41Cmd(0x0d, 1, [0x03, 0x02])}  ${r41Cmd(0x0f, 5)}  ${r41Cmd(0x13, 3)}  ${r41Cmd(0x14, 3, [0x01])}  ${r41Cmd(0x14, 3, [0x02])}  ${r41Cmd(0x14, 3, [0x00])}  ${r41Cmd(0x14, 2, [0x03])}  ${r41Cmd(0x0b, 1)}  ${r41Cmd(0x0c, 1)}  ${r41Cmd(0x02, 1, [0x00, 0x02, 0x02])}  ${r41Cmd(0x15, 1)}${r41Resp(1)}  ${r41Cmd(0x10, 8)}  ${r41Cmd(0x11, 8)}  ${r41Cmd(0x1a, 1)}${r41Resp(8)}  ${r41Cmd(0x08, 1)}${r41Resp(1)}  ${r41Cmd(0x01, 1)}`),
  },
  'cdrom-read-mode1.hex': {
    origin: 0x80000000,
    source: r41Program(`
; Read Mode1 sector LBA0 as 2048 data bytes (Setmode 00h): Init, Setmode,
; Setloc 00:02:00, ReadN ACK + DataReady, BFRD copy 2048 bytes to
; 0x80030000, consume next pending DataReady (LBA1), Pause.
  ${r41Cmd(0x0a, 1)}${r41Resp(1)}  ${r41Cmd(0x0e, 1, [0x00])}  ${r41Cmd(0x02, 1, [0x00, 0x02, 0x00])}  ${r41Cmd(0x06, 1)}  ${r41Resp(1)}${r41Copy(0x80030000, 2048)}${ROUND41_PAUSE_AFTER_COPY}`),
  },
  'cdrom-read-form2-whole.hex': {
    origin: 0x80000000,
    source: r41Program(`
; Form2 2328 (Setmode 10h) from LBA4 to 0x80030000; whole 2340 (Setmode 20h)
; from LBA2 to 0x80031000 with header/subheader logged at 0x8001F020/24;
; XA filter (Setmode 08h, Setfilter 3,2) from LBA6: realtime LBA6 rejected,
; non-realtime LBA7 delivered as 2048 bytes to 0x80032000; Pause after each.
  ${r41Cmd(0x0a, 1)}${r41Resp(1)}  ; --- Form2 2328 (LBA4) ---
  ${r41Cmd(0x0e, 1, [0x10])}  ${r41Cmd(0x02, 1, [0x00, 0x02, 0x04])}  ${r41Cmd(0x06, 1)}  ${r41Resp(1)}${r41Copy(0x80030000, 2328)}${ROUND41_PAUSE_AFTER_COPY}  ; --- whole 2340 (LBA2, Mode2 Form1) ---
  ${r41Cmd(0x0e, 1, [0x20])}  ${r41Cmd(0x02, 1, [0x00, 0x02, 0x02])}  ${r41Cmd(0x06, 1)}  ${r41Resp(1)}${r41Copy(0x80031000, 2340)}  li $t0, 0x80031000
  lw $t1, 0($t0)              ; header bytes [00 02 02 02] as little-endian word
  nop
  sw $t1, 0x20($s2)
  lw $t1, 4($t0)              ; subheader bytes [01 01 08 00]
  nop
  sw $t1, 0x24($s2)
${ROUND41_PAUSE_AFTER_COPY}  ; --- XA filter flow (LBA6 realtime rejected, LBA7 delivered) ---
  ${r41Cmd(0x0e, 1, [0x08])}  ${r41Cmd(0x0d, 1, [0x03, 0x02])}  ${r41Cmd(0x02, 1, [0x00, 0x02, 0x06])}  ${r41Cmd(0x1b, 1)}  ${r41Resp(1)}${r41Copy(0x80032000, 2048)}${ROUND41_PAUSE_AFTER_COPY}`),
  },
  'cdrom-error-paths.hex': {
    origin: 0x80000000,
    source: r41Program(`
; CD-ROM error paths: unknown command, wrong parameter counts, invalid BCD
; fields, SeekL beyond disc (06h,10h), SeekL/ReadN on audio without CDDA
; (06h,04h), GetlocL without data sector (03h,80h), invalid GetTD track,
; Stop + Getstat after Stop.
  ${r41Cmd(0x0a, 1)}${r41Resp(1)}  ${r41Cmd(0xff, 2)}  ${r41Cmd(0x19, 2, [0x20, 0x00])}  ${r41Cmd(0x19, 2, [0x21])}  ${r41Cmd(0x02, 2, [0x1a, 0x00, 0x00])}  ${r41Cmd(0x02, 2, [0x00, 0x60, 0x00])}  ${r41Cmd(0x02, 2, [0x00, 0x00, 0x75])}  ${r41Cmd(0x02, 1, [0x00, 0x04, 0x00])}  ${r41Cmd(0x15, 1)}${r41Resp(2)}  ${r41Cmd(0x02, 1, [0x00, 0x03, 0x00])}  ${r41Cmd(0x15, 1)}${r41Resp(2)}  ${r41Cmd(0x02, 1, [0x00, 0x03, 0x00])}  ${r41Cmd(0x06, 1)}${r41Resp(2)}  ${r41Cmd(0x10, 2)}  ${r41Cmd(0x14, 2, [0x03])}  ${r41Cmd(0x13, 2, [0x01])}  ${r41Cmd(0x08, 1)}${r41Resp(1)}  ${r41Cmd(0x01, 1)}`),
  },
};

export const ROUND41_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');

export function buildRound41TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND41_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R41 CD-ROM test: ${filename}`,
    });
  }
  return built;
}

export function writeRound41TestBinaries(outputDir = ROUND41_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound41TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

// ---------------------------------------------------------------------------
// Round 42: SPU test programs.
// Layout: reset jump at 0x80000000, optional SPU IRQ9 handler at 0x80000080,
// main at 0x80000200, log at 0x8001F000 (marker 600Dh at log+4), stack top
// 0x8001E000. All programs upload their ADPCM blocks through TSA/DATA and
// leave a voice (or a reverb tail) running at halt so the test harness can
// hash 300 stereo frames after clearing pre-halt samples.
// ---------------------------------------------------------------------------
let r42Id = 0;
const r42Hex = (value) => `0x${(value >>> 0).toString(16)}`;

function r42Block(header, flags, nibble) {
  const bytes = [header & 0xff, flags & 0xff];
  for (let i = 0; i < 14; i++) bytes.push(nibble & 0xff);
  const halfwords = [];
  for (let i = 0; i < 16; i += 2) halfwords.push((bytes[i] | (bytes[i + 1] << 8)) & 0xffff);
  return halfwords;
}

function r42RampBlock(header, flags) {
  const pattern = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const bytes = [header & 0xff, flags & 0xff];
  for (let i = 0; i < 14; i++) {
    const lo = pattern[(i * 2) % 16];
    const hi = pattern[(i * 2 + 1) % 16];
    bytes.push((hi << 4) | lo);
  }
  const halfwords = [];
  for (let i = 0; i < 16; i += 2) halfwords.push((bytes[i] | (bytes[i + 1] << 8)) & 0xffff);
  return halfwords;
}

function r42UploadSpu(tsa, halfwords, { stop = true } = {}) {
  let out = `  li $t0, 0xbf801C00\n  li $t1, 0xC000\n  sh $t1, 0x1AA($t0)          ; SPUCNT stop, enable, unmute\n  li $t1, ${r42Hex(tsa)}\n  sh $t1, 0x1A6($t0)          ; TSA\n`;
  for (const hw of halfwords) {
    out += `  li $t1, ${r42Hex(hw)}\n  sh $t1, 0x1A8($t0)          ; DATA FIFO\n`;
  }
  const id = ++r42Id;
  out += `  li $t1, 0x8010\n  sh $t1, 0x1AA($t0)          ; Manual Write\n_spuwait_${id}:\n  lhu $t2, 0x1AE($t0)\n  nop\n  andi $t2, $t2, 0x400\n  bne $t2, $zero, _spuwait_${id}\n  nop\n`;
  if (stop) out += `  li $t1, 0xC000\n  sh $t1, 0x1AA($t0)          ; Stop\n`;
  return out;
}

function r42VoiceRegs(voice, { ssa, pitch = 0x1000, adsr1 = 0x000f, adsr2 = 0x1fc0, volL = 0x3fff, volR = 0x3fff } = {}) {
  const b = voice * 0x10;
  return `  li $t0, 0xbf801C00
  li $t1, ${r42Hex(volL)}
  sh $t1, ${r42Hex(b)}($t0)          ; voice ${voice} VOLL
  li $t1, ${r42Hex(volR)}
  sh $t1, ${r42Hex(b + 2)}($t0)          ; voice ${voice} VOLR
  li $t1, ${r42Hex(pitch)}
  sh $t1, ${r42Hex(b + 4)}($t0)          ; voice ${voice} PITCH
  li $t1, ${r42Hex(ssa)}
  sh $t1, ${r42Hex(b + 6)}($t0)          ; voice ${voice} SSA
  li $t1, ${r42Hex(adsr1)}
  sh $t1, ${r42Hex(b + 8)}($t0)          ; voice ${voice} ADSR1
  li $t1, ${r42Hex(adsr2)}
  sh $t1, ${r42Hex(b + 10)}($t0)          ; voice ${voice} ADSR2
`;
}

function r42SpuInit() {
  return `  li $sp, 0x8001E000
  li $s2, 0x8001F000
  sw $zero, 0($s2)
  li $t0, 0xbf801C00
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)          ; SPUCNT enable+unmute, transfer stop
  li $t1, 0x3FFF
  sh $t1, 0x180($t0)          ; main volume L
  sh $t1, 0x182($t0)          ; main volume R
  li $t3, 0                   ; pass mask
`;
}

function r42Delay(iterations) {
  const id = ++r42Id;
  return `  li $t6, ${iterations}
_delay_${id}:
  addiu $t6, $t6, -1
  bne $t6, $zero, _delay_${id}
  nop
`;
}

function r42WaitBusyClear() {
  const id = ++r42Id;
  return `_waitbusy_${id}:
  lhu $t2, 0x1AE($t0)
  nop
  andi $t2, $t2, 0x400
  bne $t2, $zero, _waitbusy_${id}
  nop
`;
}

function r42ReadSpuRam(tsa, count, logOffset, { stop = true } = {}) {
  let out = `  li $t0, 0xbf801C00
  li $t1, ${r42Hex(tsa)}
  sh $t1, 0x1A6($t0)          ; TSA
  li $t1, 0xC030
  sh $t1, 0x1AA($t0)          ; DMA read mode, enable, unmute
`;
  for (let i = 0; i < count; i++) {
    const id = ++r42Id;
    out += `_dmawait_${id}:
  lhu $t7, 0x1AE($t0)
  nop
  andi $t7, $t7, 0x100
  beq $t7, $zero, _dmawait_${id}
  nop
  lhu $t4, 0x1A8($t0)
  nop
  sh $t4, ${r42Hex(logOffset + i * 2)}($s2)
`;
  }
  if (stop) out += `  li $t1, 0xC000\n  sh $t1, 0x1AA($t0)          ; Stop\n`;
  return out;
}

function r42CheckEqual(logOffset, expected, bit) {
  const id = ++r42Id;
  return `  lw $t4, ${r42Hex(logOffset)}($s2)
  nop
  li $t5, ${r42Hex(expected)}
  bne $t4, $t5, _chk_${id}
  nop
  ori $t3, $t3, ${r42Hex(1 << bit)}
_chk_${id}:
`;
}

function r42CheckMask(logOffset, mask, expected, bit) {
  const id = ++r42Id;
  return `  lw $t4, ${r42Hex(logOffset)}($s2)
  nop
  andi $t4, $t4, ${r42Hex(mask)}
  li $t5, ${r42Hex(expected)}
  bne $t4, $t5, _chk_${id}
  nop
  ori $t3, $t3, ${r42Hex(1 << bit)}
_chk_${id}:
`;
}

function r42CheckNonzero(logOffset, bit) {
  const id = ++r42Id;
  return `  lw $t4, ${r42Hex(logOffset)}($s2)
  nop
  beq $t4, $zero, _chk_${id}
  nop
  ori $t3, $t3, ${r42Hex(1 << bit)}
_chk_${id}:
`;
}

function r42CheckHwEqual(offA, offB, bit) {
  const id = ++r42Id;
  return `  lhu $t4, ${r42Hex(offA)}($s2)
  nop
  lhu $t5, ${r42Hex(offB)}($s2)
  nop
  bne $t4, $t5, _chk_${id}
  nop
  ori $t3, $t3, ${r42Hex(1 << bit)}
_chk_${id}:
`;
}

function r42CheckHwDiffer(offA, offB, bit) {
  const id = ++r42Id;
  return `  lhu $t4, ${r42Hex(offA)}($s2)
  nop
  lhu $t5, ${r42Hex(offB)}($s2)
  nop
  beq $t4, $t5, _chk_${id}
  nop
  ori $t3, $t3, ${r42Hex(1 << bit)}
_chk_${id}:
`;
}

function r42CheckArraysDiffer(offA, offB, words, bit) {
  const id = ++r42Id;
  let out = `  li $t4, 0\n`;
  for (let i = 0; i < words; i++) {
    out += `  lw $t5, ${r42Hex(offA + i * 4)}($s2)
  nop
  lw $t6, ${r42Hex(offB + i * 4)}($s2)
  nop
  xor $t5, $t5, $t6
  or $t4, $t4, $t5
`;
  }
  out += `  beq $t4, $zero, _chk_${id}
  nop
  ori $t3, $t3, ${r42Hex(1 << bit)}
_chk_${id}:
`;
  return out;
}

function r42Finish() {
  return `  sw $t3, 0($s2)
  andi $t0, $t3, 0xff
  sll $t0, $t0, 16            ; B = pass mask
  lw $t4, 0x08($s2)
  nop
  andi $t4, $t4, 0xff
  sll $t5, $t4, 3
  andi $t5, $t5, 0xf8
  andi $t4, $t4, 0xf8
  xor $t4, $t4, $t5          ; fold low 5 bits into 3..7 (GPU fill drops bits 0..2)
  sll $t4, $t4, 8
  or $t0, $t0, $t4            ; G = folded log+8 low byte
  lw $t4, 0x0C($s2)
  nop
  andi $t4, $t4, 0xff
  sll $t5, $t4, 3
  andi $t5, $t5, 0xf8
  andi $t4, $t4, 0xf8
  xor $t4, $t4, $t5
  or $t0, $t0, $t4            ; R = folded log+0x0C low byte
  lui $t1, 0x0200
  or $t0, $t0, $t1
${ROUND40_GPU_FILL_TAIL}
  li $t0, ${ROUND40_MARKER}
  sw $t0, 4($s2)
_halt:
  j _halt
  nop
`;
}

const ROUND42_POLL_ENVX = `
_poll_envx:
  li $t5, 60000
_poll_loop:
  lhu $t2, 0x0C($t0)
  nop
  bne $t2, $t1, _poll_done
  nop
  addiu $t5, $t5, -1
  bne $t5, $zero, _poll_loop
  nop
  li $t2, 0xEEEE
_poll_done:
  jr $ra
  nop
`;

const ROUND42_SPU_IRQ_HANDLER = `
_irq_handler:
  mfc0 $k1, $14              ; EPC
  nop
  addiu $sp, $sp, -8
  sw $k1, 0($sp)
  lui $k0, 0xbf80
  ori $k0, $k0, 0x1C00        ; SPU base
  lhu $k1, 0x1AE($k0)         ; STATX snapshot with IRQ9 flag
  nop
  sw $k1, 4($sp)
  lhu $k1, 0x1AA($k0)         ; SPUCNT
  nop
  andi $k1, $k1, 0xFFBF       ; clear IRQ9 enable bit6
  sh $k1, 0x1AA($k0)
  lw $k1, 4($sp)
  nop
  lui $k0, 0x8002
  sw $k1, -0xFC0($k0)         ; log+0x40 = STATX snapshot
  lui $k0, 0xbf80
  ori $k0, $k0, 0x1070        ; I_STAT
  li $k1, 0x5FF               ; all valid bits 1 except SPU bit9=0
  sw $k1, 0($k0)
  lui $k0, 0x8002
  lw $k1, -0x1000($k0)        ; irqCount
  nop
  addiu $k1, $k1, 1
  sw $k1, -0x1000($k0)
  lw $k1, 0($sp)
  nop
  addiu $sp, $sp, 8
  jr $k1
  rfe
`;

function r42Wrap(body, { irq = false, helpers = '' } = {}) {
  return `
.org 0x80000000
_start:
  j _main
  nop
${irq ? `.org 0x80000080\n${ROUND42_SPU_IRQ_HANDLER}` : ''}
.org 0x80000200
_main:
${r42SpuInit()}
${body}
${r42Finish()}
${helpers}`;
}

const R42_FREEZE = { adsr1: 0x000f, adsr2: 0x1fc0 };

function r42AdsrBody() {
  let out = `  ${r42UploadSpu(0x0400, r42Block(0x00, 0x07, 0x11))}
${r42VoiceRegs(0, { ssa: 0x0400, ...R42_FREEZE })}
  li $t1, 0x0001
  sh $t1, 0x188($t0)          ; KON voice 0
  li $t1, 0
`;
  for (const off of [0x08, 0x0c, 0x10, 0x14]) {
    out += `  jal _poll_envx
  nop
  sw $t2, ${r42Hex(off)}($s2)
  addu $t1, $t2, $zero
`;
  }
  out += `${r42Delay(1500)}
  li $t0, 0xbf801C00
  lhu $t2, 0x0C($t0)
  nop
  sw $t2, 0x18($s2)          ; sustain holds
${r42Delay(1500)}
  li $t0, 0xbf801C00
  lhu $t2, 0x0C($t0)
  nop
  sw $t2, 0x1C($s2)          ; sustain still holds
  li $t1, 0x0001
  sh $t1, 0x18C($t0)          ; KOFF voice 0
  li $t1, 0x3FFF
  jal _poll_envx
  nop
  sw $t2, 0x20($s2)          ; release underflow FFFF
  addu $t1, $t2, $zero
  jal _poll_envx
  nop
  sw $t2, 0x24($s2)          ; release reaches 0000
${r42Delay(1200)}
  li $t0, 0xbf801C00
  lhu $t2, 0x0C($t0)
  nop
  sw $t2, 0x28($s2)          ; stays 0000 (negative)
  lhu $t2, 0x1C($t0)         ; voice 1 ENVX, never keyed
  nop
  sw $t2, 0x2C($s2)          ; must be 0 (negative)
  ; checks: attack 3800,7000,7FFF, decay/sustain 3FFF, release FFFF->0
${r42CheckEqual(0x08, 0x3800, 0)}
${r42CheckEqual(0x0c, 0x7000, 1)}
${r42CheckEqual(0x10, 0x7fff, 2)}
${r42CheckEqual(0x14, 0x3fff, 3)}
${r42CheckEqual(0x18, 0x3fff, 4)}
${r42CheckEqual(0x1c, 0x3fff, 5)}
${r42CheckEqual(0x20, 0xffff, 6)}
${r42CheckEqual(0x24, 0x0000, 7)}
${r42CheckEqual(0x28, 0x0000, 8)}
${r42CheckEqual(0x2c, 0x0000, 9)}
  ; leave a sustained tone running for the 300-frame audio hash
  li $t1, 0x0001
  sh $t1, 0x188($t0)
${r42Delay(4000)}
`;
  return out;
}

function r42LoopBody() {
  return `  ${r42UploadSpu(0x0400, [
    ...r42Block(0x00, 0x07, 0x22), // looped tone (distinct from spu-adsr)
    ...r42Block(0x00, 0x05, 0x33),
    ...r42Block(0x00, 0x00, 0x44),
  ])}
${r42VoiceRegs(0, { ssa: 0x0400, ...R42_FREEZE })}
${r42VoiceRegs(1, { ssa: 0x0402, ...R42_FREEZE })}
${r42VoiceRegs(2, { ssa: 0x0404, ...R42_FREEZE })}
  li $t1, 0x0003
  sh $t1, 0x188($t0)          ; KON voices 0 and 1
${r42Delay(18000)}
  li $t0, 0xbf801C00
  lhu $t1, 0x19C($t0)
  nop
  sw $t1, 0x08($s2)          ; ENDX0
  lhu $t1, 0x19E($t0)
  nop
  sw $t1, 0x0C($s2)          ; ENDX1
  lhu $t1, 0x0E($t0)
  nop
  sw $t1, 0x10($s2)          ; voice 0 LSAX
  lhu $t1, 0x1E($t0)
  nop
  sw $t1, 0x14($s2)          ; voice 1 LSAX
  lhu $t1, 0x0C($t0)
  nop
  sw $t1, 0x18($s2)          ; voice 0 ENVX (loop voice stays on)
  lhu $t1, 0x1C($t0)
  nop
  sw $t1, 0x1C($s2)          ; voice 1 ENVX (End+Mute -> 0)
  lhu $t1, 0x2C($t0)
  nop
  sw $t1, 0x20($s2)          ; voice 2 ENVX unkeyed (negative)
${r42CheckMask(0x08, 0x0007, 0x0003, 0)}
${r42CheckEqual(0x10, 0x0400, 1)}
${r42CheckNonzero(0x18, 2)}
${r42CheckEqual(0x14, 0x0402, 3)}
${r42CheckEqual(0x1C, 0x0000, 4)}
${r42CheckEqual(0x20, 0x0000, 5)}
${r42CheckEqual(0x0C, 0x0000, 6)}
${r42CheckEqual(0x18, 0x3fff, 7)}
`;
}

function r42NoiseBody() {
  return `  ${r42UploadSpu(0x0400, r42Block(0x00, 0x07, 0x11))}
${r42VoiceRegs(1, { ssa: 0x0400, ...R42_FREEZE })}
${r42VoiceRegs(3, { ssa: 0x0400, ...R42_FREEZE })}
  li $t0, 0xbf801C00
  li $t1, 0xFF00
  sh $t1, 0x1AA($t0)          ; enable+unmute, noise shift 15, step 3
  li $t1, 0x0002
  sh $t1, 0x194($t0)          ; NON0 voice 1 = noise
  li $t1, 0x000A
  sh $t1, 0x188($t0)          ; KON voices 1 and 3
${r42Delay(16000)}
  li $t0, 0xbf801C00
  lhu $t1, 0x194($t0)
  nop
  sw $t1, 0x08($s2)          ; NON0 readback
  lhu $t1, 0x19C($t0)
  nop
  sw $t1, 0x0C($s2)          ; ENDX0
  lhu $t1, 0x1C($t0)
  nop
  sw $t1, 0x10($s2)          ; ENVX voice 1 (noise)
  lhu $t1, 0x3C($t0)
  nop
  sw $t1, 0x14($s2)          ; ENVX voice 3 (ADPCM)
${r42ReadSpuRam(0x0108, 16, 0x40)}
${r42ReadSpuRam(0x0188, 8, 0x80)}
${r42CheckEqual(0x08, 0x0002, 0)}
${r42CheckMask(0x0C, 0x000A, 0x000A, 1)}
${r42CheckEqual(0x10, 0x3fff, 2)}
${r42CheckEqual(0x14, 0x3fff, 3)}
${r42CheckHwDiffer(0x40, 0x42, 4)}
${r42CheckHwEqual(0x88, 0x8A, 5)}
${r42CheckNonzero(0x88, 6)}
`;
}

function r42PitchBody() {
  return `  ${r42UploadSpu(0x0400, r42RampBlock(0x00, 0x07))}
${r42VoiceRegs(0, { ssa: 0x0400, ...R42_FREEZE })}
${r42VoiceRegs(1, { ssa: 0x0400, ...R42_FREEZE })}
${r42VoiceRegs(3, { ssa: 0x0400, ...R42_FREEZE })}
  li $t0, 0xbf801C00
  li $t1, 0x0002
  sh $t1, 0x190($t0)          ; PMON0 voice 1 modulated by voice 0
  li $t1, 0x000B
  sh $t1, 0x188($t0)          ; KON voices 0, 1 and 3
${r42Delay(14000)}
  li $t0, 0xbf801C00
  lhu $t1, 0x04($t0)
  nop
  sw $t1, 0x08($s2)          ; PITCH0 readback
  lhu $t1, 0x190($t0)
  nop
  sw $t1, 0x0C($s2)          ; PMON0 readback
  lhu $t1, 0x0C($t0)
  nop
  sw $t1, 0x10($s2)          ; ENVX voice 0
  lhu $t1, 0x19C($t0)
  nop
  sw $t1, 0x14($s2)          ; ENDX0
${r42ReadSpuRam(0x0108, 16, 0x40)}
${r42ReadSpuRam(0x0188, 16, 0x80)}
${r42CheckEqual(0x08, 0x1000, 0)}
${r42CheckEqual(0x0C, 0x0002, 1)}
${r42CheckNonzero(0x10, 2)}
${r42CheckMask(0x14, 0x000B, 0x000B, 3)}
${r42CheckNonzero(0x40, 4)}
${r42CheckNonzero(0x80, 5)}
${r42CheckArraysDiffer(0x40, 0x80, 4, 6)}
`;
}

function r42ReverbBody() {
  const hall = SPU_REVERB_PRESETS.Hall;
  let regs = '';
  for (let i = 0; i < hall.registers.length; i++) {
    regs += `  li $t1, ${r42Hex(hall.registers[i])}\n  sh $t1, ${r42Hex(0x1c0 + i * 2)}($t0)          ; reverb reg ${i}\n`;
  }
  return `  ${r42UploadSpu(0x0400, r42Block(0x00, 0x05, 0x77))}
  li $t0, 0xbf801C00
${regs}  li $t1, ${r42Hex(hall.esa)}
  sh $t1, 0x1A2($t0)          ; ESA (Hall work area)
  li $t1, 0x3FFF
  sh $t1, 0x184($t0)          ; EVOLL
  sh $t1, 0x186($t0)          ; EVOLR
  li $t1, 0xC080
  sh $t1, 0x1AA($t0)          ; enable+unmute, reverb master, stop
${r42VoiceRegs(0, { ssa: 0x0400, ...R42_FREEZE })}
  li $t1, 0x0001
  sh $t1, 0x198($t0)          ; EON0 voice 0
  sh $t1, 0x188($t0)          ; KON voice 0
${r42Delay(20000)}
  li $t0, 0xbf801C00
  lhu $t1, 0x19C($t0)
  nop
  sw $t1, 0x08($s2)          ; ENDX0 (loop end)
  lhu $t1, 0x0C($t0)
  nop
  sw $t1, 0x0C($s2)          ; ENVX0 (voice auto-stopped by End+Mute)
  lhu $t1, 0x1A2($t0)
  nop
  sw $t1, 0x10($s2)          ; ESA readback
  lhu $t1, 0x184($t0)
  nop
  sw $t1, 0x14($s2)          ; EVOLL readback
  lhu $t1, 0x1C0($t0)
  nop
  sw $t1, 0x18($s2)          ; reverb reg 0 (FB_SRC_A)
  lhu $t1, 0x1FC($t0)
  nop
  sw $t1, 0x20($s2)          ; reverb reg 30 (IN_COEF L)
  lhu $t1, 0x1AA($t0)
  nop
  sw $t1, 0x1C($s2)          ; SPUCNT readback
  li $t1, 0
  sh $t1, 0x184($t0)
  lhu $t2, 0x184($t0)
  nop
  sw $t2, 0x24($s2)
  li $t1, 0x3FFF
  sh $t1, 0x184($t0)
  lhu $t2, 0x184($t0)
  nop
  sw $t2, 0x28($s2)
${r42CheckMask(0x08, 0x0001, 0x0001, 0)}
${r42CheckEqual(0x0C, 0x0000, 1)}
${r42CheckEqual(0x10, hall.esa, 2)}
${r42CheckEqual(0x14, 0x3FFF, 3)}
${r42CheckEqual(0x18, hall.registers[0], 4)}
${r42CheckEqual(0x20, hall.registers[30], 5)}
${r42CheckMask(0x1C, 0x0080, 0x0080, 6)}
${r42CheckEqual(0x24, 0x0000, 7)}
${r42CheckEqual(0x28, 0x3FFF, 8)}
`;
}

function r42TransferBody() {
  let out = `  li $t0, 0xbf801C00
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
  li $t1, 0x0500
  sh $t1, 0x1A6($t0)
`;
  for (let i = 0; i < 40; i++) {
    out += `  li $t1, ${r42Hex(0x1100 + i)}\n  sh $t1, 0x1A8($t0)\n`;
  }
  out += `  li $t1, 0x8010
  sh $t1, 0x1AA($t0)          ; Manual Write
  lhu $t2, 0x1AE($t0)
  nop
  sw $t2, 0x08($s2)          ; STATX snapshot with Transfer Busy
${r42WaitBusyClear()}
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
  lhu $t2, 0x1A6($t0)
  nop
  sw $t2, 0x0C($s2)          ; TSA readback stays 0500h
  li $t1, 0x0600
  sh $t1, 0x1A6($t0)
`;
  for (let i = 0; i < 8; i++) {
    out += `  li $t1, ${r42Hex(0xA001 + i)}\n  sh $t1, 0x1A8($t0)\n`;
  }
  out += `  li $t1, 0x8010
  sh $t1, 0x1AA($t0)
${r42WaitBusyClear()}
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
${r42ReadSpuRam(0x0500, 4, 0x40)}
${r42ReadSpuRam(0x0600, 8, 0x50)}
  li $t0, 0xbf801C00
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
  li $t1, 0x0640
  sh $t1, 0x1A6($t0)
  li $t1, 0xC020
  sh $t1, 0x1AA($t0)          ; DMA Write mode
  lhu $t2, 0x1AE($t0)
  nop
  sw $t2, 0x10($s2)          ; STATX DMA Write request
`;
  for (let i = 0; i < 4; i++) {
    out += `  li $t1, ${r42Hex(0xB001 + i)}\n  sh $t1, 0x1A8($t0)\n`;
  }
  out += `${r42WaitBusyClear()}
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
${r42ReadSpuRam(0x0640, 4, 0x60)}
  li $t0, 0xbf801C00
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
  li $t1, 0x0600
  sh $t1, 0x1A6($t0)
  li $t1, 0xC030
  sh $t1, 0x1AA($t0)          ; DMA Read mode
_dmafull:
  lhu $t2, 0x1AE($t0)
  nop
  andi $t2, $t2, 0x100
  beq $t2, $zero, _dmafull
  nop
  lhu $t2, 0x1AE($t0)
  nop
  sw $t2, 0x14($s2)          ; STATX DMA Read request
`;
  for (let i = 0; i < 8; i++) {
    const id = ++r42Id;
    out += `_dmard_${id}:
  lhu $t2, 0x1AE($t0)
  nop
  andi $t2, $t2, 0x100
  beq $t2, $zero, _dmard_${id}
  nop
  lhu $t2, 0x1A8($t0)
  nop
  sh $t2, ${r42Hex(0x70 + i * 2)}($s2)
`;
  }
  out += `  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
${r42CheckMask(0x08, 0x0410, 0x0410, 0)}
${r42CheckEqual(0x0C, 0x0500, 1)}
${r42CheckMask(0x10, 0x02A0, 0x02A0, 2)}
${r42CheckMask(0x14, 0x01B0, 0x01B0, 3)}
${r42CheckEqual(0x40, 0x11011100, 4)}
${r42CheckEqual(0x50, 0xA002A001, 5)}
${r42CheckEqual(0x5C, 0xA008A007, 6)}
${r42CheckEqual(0x60, 0xB002B001, 7)}
${r42CheckEqual(0x70, 0xA002A001, 8)}
${r42CheckEqual(0x7C, 0xA008A007, 9)}
  ${r42UploadSpu(0x0700, r42Block(0x00, 0x07, 0x66))}
${r42VoiceRegs(0, { ssa: 0x0700, ...R42_FREEZE })}
  li $t1, 0x0001
  sh $t1, 0x188($t0)
${r42Delay(4000)}
`;
  return out;
}

function r42IrqBody() {
  return `  ${r42UploadSpu(0x0400, r42Block(0x00, 0x07, 0x55))}
${r42VoiceRegs(0, { ssa: 0x0400, ...R42_FREEZE })}
  li $t0, 0xbf801C00
  li $t1, 0x0400
  sh $t1, 0x1A4($t0)          ; IRQA = voice 0 block
  li $t1, 0x0600
  sh $t1, 0x1A6($t0)          ; TSA elsewhere
  lui $a0, 0xbf80
  ori $a0, $a0, 0x1070        ; I_STAT / I_MASK
  li $a1, 0x5FF
  sw $a1, 0($a0)              ; clear pending I_STAT bits (SPU bit9=0)
  li $a1, 0x0200
  sw $a1, 4($a0)              ; I_MASK bit9
  li $a1, 0x0401
  mtc0 $a1, $12               ; Status IM2 + IEc
  nop
  li $t1, 0x0001
  sh $t1, 0x188($t0)          ; KON voice 0
  li $t1, 0xC040
  sh $t1, 0x1AA($t0)          ; enable+unmute+IRQ9 enable
  li $t5, 60000
_wait_irq:
  lw $t2, 0($s2)
  nop
  bne $t2, $zero, _irq_seen
  nop
  addiu $t5, $t5, -1
  bne $t5, $zero, _wait_irq
  nop
_irq_seen:
  li $t0, 0xbf801C00
  lw $t2, 0($s2)
  nop
  sw $t2, 0x08($s2)          ; irqCount
  lw $t2, 0x40($s2)
  nop
  sw $t2, 0x0C($s2)          ; handler STATX snapshot (IRQ9 flag)
  lhu $t2, 0x1AA($t0)
  nop
  sw $t2, 0x10($s2)          ; SPUCNT after handler (bit6 cleared)
  lui $a0, 0xbf80
  ori $a0, $a0, 0x1070
  lw $t2, 0($a0)
  nop
  andi $t2, $t2, 0x200
  sw $t2, 0x14($s2)          ; I_STAT.9 after handler
  lw $t2, 4($a0)
  nop
  sw $t2, 0x18($s2)          ; I_MASK
  li $a1, 0x5FF
  sw $a1, 0($a0)              ; clear I_STAT.9
  sw $zero, 4($a0)            ; I_MASK = 0
  li $t1, 0xC040
  sh $t1, 0x1AA($t0)          ; re-enable IRQ9
  li $t1, 0x0400
  sh $t1, 0x1A6($t0)          ; TSA = IRQA triggers late RAM IRQ
${r42Delay(1000)}
  li $t0, 0xbf801C00
  lui $a0, 0xbf80
  ori $a0, $a0, 0x1070
  lw $t2, 0($s2)
  nop
  sw $t2, 0x1C($s2)          ; irqCount must still be 1
  lhu $t2, 0x1AE($t0)
  nop
  andi $t2, $t2, 0x40
  sw $t2, 0x20($s2)          ; STATX.IRQ9 flag set
  lw $t2, 0($a0)
  nop
  andi $t2, $t2, 0x200
  sw $t2, 0x24($s2)          ; I_STAT.9 set while masked
  lw $t2, 4($a0)
  nop
  sw $t2, 0x28($s2)          ; I_MASK = 0
  lhu $t2, 0x0C($t0)
  nop
  sw $t2, 0x2C($s2)          ; voice 0 ENVX still running
  li $t1, 0xC000
  sh $t1, 0x1AA($t0)
  li $a1, 0x5FF
  sw $a1, 0($a0)
${r42CheckEqual(0x08, 0x00000001, 0)}
${r42CheckMask(0x0C, 0x0040, 0x0040, 1)}
${r42CheckEqual(0x10, 0xC000, 2)}
${r42CheckEqual(0x14, 0x0000, 3)}
${r42CheckEqual(0x18, 0x0200, 4)}
${r42CheckEqual(0x1C, 0x00000001, 5)}
${r42CheckEqual(0x20, 0x0040, 6)}
${r42CheckEqual(0x24, 0x0200, 7)}
${r42CheckEqual(0x28, 0x0000, 8)}
${r42CheckEqual(0x2C, 0x3fff, 9)}
`;
}

export const ROUND42_TEST_SOURCES = {
  'spu-adsr.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42AdsrBody(), { helpers: ROUND42_POLL_ENVX }),
  },
  'spu-loop.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42LoopBody()),
  },
  'spu-noise.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42NoiseBody()),
  },
  'spu-pitch.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42PitchBody()),
  },
  'spu-reverb.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42ReverbBody()),
  },
  'spu-transfer.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42TransferBody()),
  },
  'spu-irq.hex': {
    origin: 0x80000000,
    source: r42Wrap(r42IrqBody(), { irq: true }),
  },
};

export const ROUND42_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');

export function buildRound42TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND42_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R42 SPU test: ${filename}`,
    });
  }
  return built;
}

export function writeRound42TestBinaries(outputDir = ROUND42_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound42TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

export function writeTestBinaries(outputDir = OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildTestBinaries();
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
  const { written, outputDir } = writeTestBinaries();
  for (const item of written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${written.length} PSX test binaries to ${outputDir}`);
  const round39 = writeRound39TestBinaries();
  for (const item of round39.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round39.written.length} PSX Round 39 programs to ${round39.outputDir}`);
  const round40 = writeRound40TestBinaries();
  for (const item of round40.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round40.written.length} PSX Round 40 programs to ${round40.outputDir}`);
  const round41 = writeRound41TestBinaries();
  for (const item of round41.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round41.written.length} PSX Round 41 programs to ${round41.outputDir}`);
  const round42 = writeRound42TestBinaries();
  for (const item of round42.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round42.written.length} PSX Round 42 programs to ${round42.outputDir}`);
  const round43 = writeRound43TestBinaries();
  for (const item of round43.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round43.written.length} PSX Round 43 GTE programs to ${round43.outputDir}`);
}
