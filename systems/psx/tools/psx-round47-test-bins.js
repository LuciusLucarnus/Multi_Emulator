#!/usr/bin/env node
/**
 * Builds PolyCore's Round-47 PSX test programs into tests/psx/programs/.
 *
 * Both programs are self-written MIPS test programs (no foreign ROM/BIOS):
 * - dbg-irq.hex: interrupt order and counter log. It triggers GPU IRQ1
 *   (GP0(1Fh)), starts T0 dotclock, T1 hblank and T2 sysclk/8 with compare
 *   repeat, masks I_STAT bits 0,1,4,5,6 and waits with IEc=0 until the VBlank
 *   at line 240 raises I_STAT.0. Then it records I_STAT, the three timer
 *   counters and GPUSTAT.24, enables IEc and lets the handler acknowledge one
 *   source per entry in priority order (0 VBlank, 1 GPU, 4 Timer0, 5 Timer1,
 *   6 Timer2), logging the pending mask and source index per entry.
 *   Log layout at 8001F000h:
 *     00 pass word (1)              04 marker 600Dh
 *     08 I_STAT at VBlank exit      0C T0 counter at exit
 *     10 T1 counter at exit         14 T2 counter at exit
 *     18 GPUSTAT & 01000000h        1C handler entry count (5)
 *     20 + n*4 source index         40 + n*4 pending I_STAT mask
 * - dbg-cpuot.hex: builds a 16-slot reverse-linked OT at 80014000h only with
 *   CPU stores (slot0 00FFFFFFh, slots 1..15 chain links), writes packets A
 *   (red 20x20 at 50,50 -> 400 px) and B (green 10x10 at 60,60 -> 100 px),
 *   then overwrites OT slots 11 and 7 with CPU stores to point at the packet
 *   headers. The CPU walks the OT and sends the packet data words to GP0
 *   (no DMA at all): written pixels 500, visible 400, DMA blocks 0, OT source
 *   'cpu', base 14000h, slot count 16, used slots [7, 11].
 *   Log: 00 pass word 1, 04 marker 600Dh.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND47_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND47_ORIGIN = 0x80000000;
export const ROUND47_LOG_BASE = 0x8001f000;
export const ROUND47_MARKER_VALUE = 0x600d;
export const ROUND47_OT_ADDR = 0x80014000;
export const ROUND47_PACKET_A_ADDR = 0x80014100;
export const ROUND47_PACKET_B_ADDR = 0x80014120;

const ROUND47_IRQ_SOURCE = `; PolyCore Round 47 interrupt order/counter test: dbg-irq
; VBlank (line 240) + GPU IRQ1 + Timer0 dotclock + Timer1 hblank + Timer2
; sysclk/8 become pending while IEc=0; the handler then acks one source per
; entry in priority order 0,1,4,5,6 and logs pending masks and counters.
.org 0x80000000
_start:
  j _main
  nop

.org 0x80000080
_irq_handler:
  mfc0 $t9, $14             ; EPC saved for jr/rfe return
  nop
  li $k0, 0xbf801070        ; INTC base
  lw $k1, 0($k0)            ; pending I_STAT
  nop
  li $t0, 0x8001f000        ; log base
  lw $t1, 0x1c($t0)         ; entry count
  nop
  sll $t2, $t1, 2
  addu $t2, $t0, $t2
  sw $k1, 0x40($t2)         ; pending mask at entry
  li $t3, 0                 ; source index
  li $t2, 1                 ; bit mask
_find_bit:
  and $t5, $k1, $t2
  bne $t5, $zero, _found_bit
  nop
  sll $t2, $t2, 1
  addiu $t3, $t3, 1
  j _find_bit
  nop
_found_bit:
  sll $t5, $t1, 2
  addu $t5, $t0, $t5
  sw $t3, 0x20($t5)         ; source index at entry
  li $t6, 0x7ff
  xor $t6, $t6, $t2         ; 1s everywhere except the serviced bit
  sw $t6, 0($k0)            ; acknowledge only this source
  li $t7, 1
  bne $t3, $t7, _skip_gpu_ack
  nop
  li $t7, 0xbf801810        ; GPU base for GP1(02h) IRQ acknowledge
  li $t6, 0x02000000
  sw $t6, 4($t7)
_skip_gpu_ack:
  addiu $t1, $t1, 1
  sw $t1, 0x1c($t0)         ; entry count++
  jr $t9
  rfe                       ; RFE in the JR delay slot

.org 0x80000200
_main:
  li $s7, 0x8001f000        ; log base
  sw $zero, 0x1c($s7)       ; entry count = 0
  li $s5, 0xbf801810        ; GPU base
  li $t0, 0x1f000000        ; GP0(1Fh): GPU IRQ1, GPUSTAT.24=1
  sw $t0, 0($s5)
  li $s1, 0xbf801100        ; timer base
  li $t0, 20000
  sw $t0, 8($s1)            ; T0 TARGET = 20000 (~101k cycles period)
  li $t0, 0x0158            ; EXTC (dotclock) | ZRET | CMP | REPT
  sw $t0, 4($s1)            ; T0 MODE
  li $t0, 10
  sw $t0, 0x18($s1)         ; T1 TARGET = 10 (~26k cycles period)
  li $t0, 0x0158            ; EXTC (hblank) | ZRET | CMP | REPT
  sw $t0, 0x14($s1)         ; T1 MODE
  li $t0, 30000
  sw $t0, 0x28($s1)         ; T2 TARGET = 30000 (~240k cycles period)
  li $t0, 0x0258            ; PSCL sysclk/8 | ZRET | CMP | REPT
  sw $t0, 0x24($s1)         ; T2 MODE
  li $s2, 0xbf801070        ; INTC base
  li $t0, 0x73              ; enable VBlank, GPU, Timer0/1/2
  sw $t0, 4($s2)            ; I_MASK
_wait_vblank:
  lw $t0, 0($s2)            ; poll I_STAT.0 (VBlank at line 240)
  nop
  andi $t1, $t0, 1
  beq $t1, $zero, _wait_vblank
  nop
  sw $t0, 8($s7)            ; I_STAT at VBlank exit
  lw $t1, 0($s1)
  nop
  sw $t1, 12($s7)           ; T0 current
  lw $t1, 0x10($s1)
  nop
  sw $t1, 16($s7)           ; T1 current
  lw $t1, 0x20($s1)
  nop
  sw $t1, 20($s7)           ; T2 current
  lw $t1, 4($s5)            ; GPUSTAT
  nop
  li $t2, 0x01000000
  and $t1, $t1, $t2
  sw $t1, 24($s7)           ; GPUSTAT.24 GPU IRQ flag before ack
  li $t0, 0x0401            ; Status.IEc + IM2
  mtc0 $t0, $12
  nop
_wait_handlers:
  lw $t0, 0x1c($s7)
  nop
  li $t1, 5
  bne $t0, $t1, _wait_handlers
  nop
  li $t0, 1
  sw $t0, 0($s7)            ; pass word
  li $t0, 0x600d
  sw $t0, 4($s7)            ; marker
_halt:
  j _halt
  nop
`;

const ROUND47_CPUOT_SOURCE = `; PolyCore Round 47 CPU-written OT test: dbg-cpuot
; CPU stores build the 16-slot OT at 80014000h and packets A/B; CPU traversal
; sends the packets to GP0 (no DMA). Used slots 7 and 11, 500 written pixels.
.org 0x80000000
_start:
  j _main
  nop

.org 0x80000200
_main:
  li $s7, 0x8001f000        ; log base
  li $s5, 0xbf801810        ; GPU base
  sw $zero, 4($s5)          ; GP1(00h) reset
  li $t0, 0x03000000
  sw $t0, 4($s5)            ; display on
  li $t0, 0x05000000
  sw $t0, 4($s5)            ; display start 0,0
  li $t0, 0x08000001
  sw $t0, 4($s5)            ; 320x240
  li $t0, 0x06c58258
  sw $t0, 4($s5)            ; display range
  li $t0, 0x07040010
  sw $t0, 4($s5)            ; display range
  li $t0, 0xe3000000
  sw $t0, 0($s5)            ; draw area top-left 0,0
  li $t0, 0xe403bd3f
  sw $t0, 0($s5)            ; draw area bottom-right 319,239
  li $t0, 0xe1000000
  sw $t0, 0($s5)            ; draw mode
  li $t0, 0x02101010
  sw $t0, 0($s5)            ; fill colour dark grey
  sw $zero, 0($s5)          ; position 0,0
  li $t0, 0x00f00140
  sw $t0, 0($s5)            ; size 320x240
  li $s3, 0x80014000        ; OT base (KSEG0)
  li $t0, 0x00ffffff
  sw $t0, 0($s3)            ; slot 0 terminator
  li $t1, 1
  li $t2, 16
  li $t3, 0x00ffffff
_build_ot:
  sll $t4, $t1, 2
  addu $t5, $s3, $t4
  addiu $t6, $t5, -4
  and $t6, $t6, $t3         ; previous slot address (low 24 bits)
  sw $t6, 0($t5)
  addiu $t1, $t1, 1
  bne $t1, $t2, _build_ot
  nop
  ; packet A at 80014100h: DC=3, next slot 10 (14028h), red 20x20 at (50,50)
  li $t2, 0x80014100
  li $t0, 0x03014028
  sw $t0, 0($t2)
  li $t0, 0x600000ff
  sw $t0, 4($t2)
  li $t0, 0x00320032
  sw $t0, 8($t2)
  li $t0, 0x00140014
  sw $t0, 12($t2)
  ; packet B at 80014120h: DC=3, next slot 6 (14018h), green 10x10 at (60,60)
  li $t2, 0x80014120
  li $t0, 0x03014018
  sw $t0, 0($t2)
  li $t0, 0x6000ff00
  sw $t0, 4($t2)
  li $t0, 0x003c003c
  sw $t0, 8($t2)
  li $t0, 0x000a000a
  sw $t0, 12($t2)
  ; CPU stores place packet pointers in OT slots 11 and 7
  li $t1, 0x00014100
  sw $t1, 0x2c($s3)         ; slot 11
  li $t1, 0x00014120
  sw $t1, 0x1c($s3)         ; slot 7
  ; CPU walks the OT from slot 15 and sends packet data words to GP0
  li $s4, 0x8001403c        ; slot 15
  li $s0, 0x80000000
  li $s1, 0x00ffffff
_traverse:
  lw $t1, 0($s4)
  nop
  and $t2, $t1, $s1         ; next node pointer
  beq $t2, $s1, _done
  nop
  srl $t3, $t1, 24          ; DC data word count
  addiu $t4, $s4, 4
  li $t5, 0
_word_loop:
  beq $t5, $t3, _next_node
  nop
  lw $t6, 0($t4)
  nop
  sw $t6, 0($s5)            ; send packet data word to GP0
  addiu $t4, $t4, 4
  addiu $t5, $t5, 1
  j _word_loop
  nop
_next_node:
  or $s4, $t2, $s0          ; KSEG0 alias of next node pointer
  j _traverse
  nop
_done:
  li $t0, 1
  sw $t0, 0($s7)            ; pass word
  li $t0, 0x600d
  sw $t0, 4($s7)            ; marker
_halt:
  j _halt
  nop
`;

export const ROUND47_TEST_SOURCES = Object.freeze({
  'dbg-irq.hex': { origin: ROUND47_ORIGIN, source: ROUND47_IRQ_SOURCE },
  'dbg-cpuot.hex': { origin: ROUND47_ORIGIN, source: ROUND47_CPUOT_SOURCE },
});

export function buildRound47TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND47_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R47 test: ${filename}`,
    });
  }
  return built;
}

export function writeRound47TestBinaries(outputDir = ROUND47_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound47TestBinaries();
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
  const result = writeRound47TestBinaries();
  for (const item of result.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${result.written.length} Round-47 PSX programs to ${result.outputDir}`);
}
