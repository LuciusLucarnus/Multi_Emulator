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
}
