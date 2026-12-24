#!/usr/bin/env node
/**
 * Builds PolyCore's own PSX R3000A test binaries into tests/psx/bins/*.hex.
 * All sources are written here; no foreign ROMs, BIOS or disc images are used.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';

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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
  li $s3, 0x1F801080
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
  li $s0, 0x1F801810
  li $s1, 0x1F801810
  li $s3, 0x1F801080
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
}
