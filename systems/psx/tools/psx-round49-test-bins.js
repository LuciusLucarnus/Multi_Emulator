#!/usr/bin/env node
/**
 * Builds PolyCore's Round-49 PSX self-test programs into tests/psx/programs/:
 * - edcecc-error.hex: ReadN LBA0 (valid EDC/ECC) and LBA5 (flipped payload
 *   byte -> EDC and ECC bad). Logs DataReady status bytes, GetlocL headers
 *   and pass word; error sector sets status bit0 (CDROM_STATUS.ERROR).
 * - subchannel-q.hex: ReadN LBA6, GetlocP (Q bytes 1..8: track/index/rel/abs)
 *   and GetlocL (header+subheader), checks them against the image layout.
 * - ring-overflow.hex: ReadN LBA0, leaves DataReady unacknowledged long enough
 *   for the 8-sector ring to overrun; after ack the next presented sector has
 *   skipped LBA1 (GetlocL header frame > 1).
 * - dma3.hex: ReadN LBA0 (setmode 0, 2048 bytes), starts DMA3 block transfer
 *   (BS=256 x BA=2) before BFRD (waits for CD FIFO), BFRD resumes it; checks
 *   CHCR/MADR/BCR/DICR and the 512-word checksum of the copied payload.
 * - dma4-timing.hex: starts a timed DMA4 block write (BS=4 x BA=2), checks
 *   CHCR.24 is still set immediately after the start write, makes a CPU RAM
 *   access during the transfer (bus conflict), waits for completion and reads
 *   the 8 words back via DMA4 burst to verify the data.
 * All programs log to 8001F000h: +00 pass word (1=all checks), +04 marker
 * 600Dh, then program-specific values. Each fills the framebuffer with its own
 * colour.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';
import {
  ROUND49_IMAGE_PATH,
  ROUND49_IMAGE_TRACKS,
  ROUND49_LBA,
  round49Lba0WordSum,
} from './psx-r49-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND49_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND49_ORIGIN = 0x80000000;
export const ROUND49_LOG_BASE = 0x8001f000;
export const ROUND49_MARKER_VALUE = 0x600d;
export const ROUND49_IMAGE_PATH_EXPORT = ROUND49_IMAGE_PATH;
export { ROUND49_IMAGE_TRACKS };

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
  li $t0, 0x${h32(colorWord)}
  sw $t0, 0($s5)
  sw $zero, 0($s5)
  li $t0, 0x00f00140
  sw $t0, 0($s5)
`;
}

const HELPERS = `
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
_cd_send:                     ; $a0 = command (params pushed before)
  li $t0, 0xbf801800
  sb $zero, 0($t0)
  sb $a0, 1($t0)
  jr $ra
  nop
_cd_wait:                     ; poll HINTSTS type, return in $v0 (does not clear)
  li $t0, 0xbf801800
_cd_wait_loop:
  li $t1, 1
  sb $t1, 0($t0)
  lbu $v0, 3($t0)
  nop
  andi $v0, $v0, 7
  bne $v0, $zero, _cd_wait_done
  nop
  b _cd_wait_loop
  nop
_cd_wait_done:
  sb $zero, 0($t0)
  jr $ra
  nop
_cd_result:                   ; read 8 result bytes (bank 0) -> 8001f080h
  li $t0, 0xbf801800
  sb $zero, 0($t0)
  li $t1, 0x8001f080
  li $t2, 8
_cd_result_loop:
  lbu $t3, 1($t0)
  nop
  sb $t3, 0($t1)
  addiu $t1, $t1, 1
  addiu $t2, $t2, -1
  bne $t2, $zero, _cd_result_loop
  nop
  jr $ra
  nop
_cd_clear:                    ; write CLRINT 7 in bank 1, return to bank 0
  li $t0, 0xbf801800
  li $t1, 1
  sb $t1, 0($t0)
  li $t1, 7
  sb $t1, 3($t0)
  sb $zero, 0($t0)
  jr $ra
  nop
_delay:                       ; $a0 = iterations (3 cycles each)
  addiu $a0, $a0, -1
  bne $a0, $zero, _delay
  nop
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
`;

function cdParam(value) {
  return `  li $a0, 0x${(value & 0xff).toString(16)}\n  jal _cd_push\n  nop\n`;
}

function cdDo(command, delay = 40) {
  return `  li $a0, 0x${(command & 0xff).toString(16)}\n  li $a1, ${delay}\n  jal _cd_do\n  nop\n`;
}

function cdInit(setmode = 0) {
  return `${cdDo(0x0a, 120)}${cdParam(setmode)}${cdDo(0x0e, 60)}\n`;
}

function cdReadAt(lba) {
  return `${cdParam(0)}${cdParam(2)}${cdParam(lba)}${cdDo(0x02, 140)}\n`;
}

function cdStartRead() {
  return `  li $a0, 0x06\n  jal _cd_send\n  nop\n`;
}

function cdWait(offsetForType = null) {
  const store = offsetForType === null ? '' : `  sw $v0, 0x${offsetForType.toString(16)}($s7)\n`;
  return `  jal _cd_wait\n  nop\n${store}  jal _cd_result\n  nop\n  jal _cd_clear\n  nop\n`;
}

function cdGetLoc(command, resultOffset = null) {
  const store = resultOffset === null
    ? ''
    : `  li $t4, 0x8001f080\n  lw $t0, 0($t4)\n  nop\n  sw $t0, 0x${resultOffset.toString(16)}($s7)\n  lw $t0, 4($t4)\n  nop\n  sw $t0, 0x${(resultOffset + 4).toString(16)}($s7)\n`;
  return `  li $a0, 0x${command.toString(16)}\n  jal _cd_send\n  nop\n${cdWait()}${store}`;
}

function program(source) {
  return `; PolyCore Round 49 self-test\n.org 0x80000000\n_start:\n  j _main\n  nop\n.org 0x80000200\n_main:\n  li $s7, 0x8001f000\n${gpuFillLines(source.color)}\n${source.body}\n.org 0x80000800\n${HELPERS}\n`;
}

export function buildRound49EdcEccSource() {
  const body = `${cdInit(0)}
  ; ---- valid LBA0 ----
${cdReadAt(0)}${cdStartRead()}${cdWait()}${cdWait(0x08)}
  li $t4, 0x8001f080
  lbu $t0, 0($t4)
  nop
  sw $t0, 0x0c($s7)           ; valid DataReady status (expect 22h)
${cdGetLoc(0x10, 0x10)}
  ; ---- stop, then read corrupt LBA5 ----
${cdDo(0x09, 140)}${cdReadAt(5)}${cdStartRead()}${cdWait()}${cdWait(0x1c)}
  li $t4, 0x8001f080
  lbu $t0, 0($t4)
  nop
  sw $t0, 0x20($s7)           ; corrupt DataReady status (expect 23h)
${cdGetLoc(0x10, 0x24)}
  ; ---- checks: valid status bit0=0, corrupt status bit0=1, headers match ----
  li $t0, 1
  lw $t1, 0x0c($s7)
  nop
  andi $t1, $t1, 1
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x20($s7)
  nop
  andi $t1, $t1, 1
  beq $t1, $zero, _fail
  nop
  lw $t1, 0x10($s7)           ; GetlocL LBA0: 00 02 00 01
  nop
  li $t2, 0x01000200
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x14($s7)
  nop
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x24($s7)           ; GetlocL LBA5: 00 02 05 01
  nop
  li $t2, 0x01050200
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x28($s7)
  nop
  bne $t1, $zero, _fail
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
  return program({ color: 0x02304050, body });
}

export function buildRound49SubchannelQSource() {
  // LBA6: GetlocP bytes [01,01,00,00,06,00,02,06], GetlocL [00,02,06,02,01,01,08,00].
  const body = `${cdInit(0)}
${cdReadAt(ROUND49_LBA.FORM1_START)}${cdStartRead()}${cdWait()}${cdWait(0x08)}
${cdGetLoc(0x11, 0x10)}
${cdGetLoc(0x10, 0x18)}
  li $t0, 1
  lw $t1, 0x10($s7)           ; GetlocP first 4 bytes 01 01 00 00
  nop
  li $t2, 0x00000101
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x14($s7)           ; GetlocP last 4 bytes 06 00 02 06
  nop
  li $t2, 0x06020006
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x18($s7)           ; GetlocL header+subheader first word 02 06 02 00
  nop
  li $t2, 0x02060200
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x1c($s7)           ; 01 01 08 00
  nop
  li $t2, 0x00080101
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
  return program({ color: 0x02405060, body });
}

export function buildRound49RingOverflowSource() {
  const body = `${cdInit(0)}
${cdReadAt(0)}${cdStartRead()}${cdWait()}${cdWait(0x08)}
  li $t4, 0x8001f080
  lbu $t0, 0($t4)
  nop
  sw $t0, 0x0c($s7)           ; first DataReady status (LBA0)
  ; Leave the next DataReady pending while the ring prefetches and overruns.
  li $a0, 2600
  jal _delay
  nop
  ; Acknowledge the pending DataReady (LBA1) without reading.
${cdWait(0x10)}
  ; Next presentation comes from the overrun ring (LBA > 1).
  jal _cd_wait
  nop
  sw $v0, 0x14($s7)           ; IRQ type (expect 1 DataReady)
  jal _cd_result
  nop
  jal _cd_clear
  nop
  li $t4, 0x8001f080
  lbu $t0, 0($t4)
  nop
  sw $t0, 0x18($s7)           ; overrun DataReady status
${cdGetLoc(0x10, 0x20)}
  li $t0, 1
  lw $t1, 0x0c($s7)           ; first status bit0 clear
  nop
  andi $t1, $t1, 1
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x14($s7)
  nop
  li $t2, 1
  bne $t1, $t2, _fail
  nop
  li $t4, 0x8001f080          ; GetlocL LBA > 1 means BCD frame byte > 01
  lbu $t1, 2($t4)
  nop
  sltiu $t1, $t1, 2
  bne $t1, $zero, _fail
  nop
  lbu $t1, 3($t4)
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
  return program({ color: 0x02506070, body });
}

export function buildRound49Dma3Source() {
  const sum = round49Lba0WordSum();
  const body = `${cdInit(0)}
${cdReadAt(ROUND49_LBA.MODE1_START)}${cdStartRead()}${cdWait()}${cdWait(0x08)}
  li $s2, 0xbf801080          ; DMA base
  li $t0, 0x076dc321
  sw $t0, 0x70($s2)           ; DPCR: channel 3 enable (nibble3 = Dh)
  li $t0, 0x00880000
  sw $t0, 0x74($s2)           ; DICR: master enable + ch3 mask
  li $t0, 0x00030000
  sw $t0, 0x30($s2)           ; MADR3 -> RAM 80030000h
  li $t0, 0x00020100
  sw $t0, 0x34($s2)           ; BCR3: BS=256 words x BA=2 blocks
  li $t0, 0x01000200
  sw $t0, 0x38($s2)           ; CHCR3: start, block mode, CD->RAM
  lw $t0, 0x38($s2)           ; FIFO empty yet: CHCR.24 stays set
  nop
  sw $t0, 0x10($s7)
  ; BFRD loads the 2048-byte sector view; DRQSTS resumes DMA3.
  li $t0, 0xbf801800
  sb $zero, 0($t0)
  li $t1, 0x80
  sb $t1, 3($t0)              ; HCHPCTL BFRD=1
  nop
  lw $t0, 0x38($s2)
  nop
  sw $t0, 0x14($s7)           ; CHCR3 after completion
  lw $t0, 0x30($s2)
  nop
  sw $t0, 0x18($s7)           ; MADR3 after transfer
  lw $t0, 0x34($s2)
  nop
  sw $t0, 0x1c($s7)           ; BCR3 after transfer (BS=256, BA=0)
  lw $t0, 0x74($s2)
  nop
  sw $t0, 0x20($s7)           ; DICR flag ch3 + master
  ; 512-word checksum of RAM 80030000h
  li $t4, 0x80030000
  li $t1, 0
  li $t2, 512
_sum_loop:
  lw $t3, 0($t4)
  nop
  addu $t1, $t1, $t3
  addiu $t4, $t4, 4
  addiu $t2, $t2, -1
  bne $t2, $zero, _sum_loop
  nop
  sw $t1, 0x24($s7)           ; captured checksum
  li $t0, 0x${h32(sum)}
  sw $t0, 0x28($s7)           ; expected checksum
  li $t0, 1
  lw $t1, 0x10($s7)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  beq $t1, $zero, _fail
  nop
  lw $t1, 0x14($s7)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x18($s7)
  nop
  li $t2, 0x00030800
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x1c($s7)
  nop
  li $t2, 0x00000100
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x20($s7)
  nop
  li $t2, 0x88880000
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x24($s7)
  nop
  lw $t2, 0x28($s7)
  nop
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
  return program({ color: 0x02607080, body });
}

export function buildRound49Dma4TimingSource() {
  const pattern = [0x11223344, 0x55667788, 0x99aabbcc, 0xddeeff00, 0x0badf00d, 0xcafebabe, 0x0f1e2d3c, 0x4b5a6978];
  const patternLines = pattern.map((value, i) => `  li $t0, 0x${h32(value)}\n  sw $t0, ${i * 4}($s4)`).join('\n');
  const compareLines = pattern.map((value, i) => `  lw $t1, ${i * 4}($s6)\n  nop\n  li $t2, 0x${h32(value)}\n  bne $t1, $t2, _mismatch_${i}\n  nop`).join('\n');
  const mismatchLabels = pattern.map((_, i) => `_mismatch_${i}:\n  addiu $s0, $s0, 1`).join('\n');
  const body = `  li $s1, 0xbf801c00          ; SPU base
  li $s2, 0xbf801080          ; DMA base
  li $s4, 0x80021000
${patternLines}
  li $t0, 0x076d4321
  sw $t0, 0x70($s2)           ; DPCR channel 4 enable
  li $t0, 0x302
  sh $t0, 0x1a6($s1)          ; TSA = 302h? byte 1810h -> use 300h
  li $t0, 0x300
  sh $t0, 0x1a6($s1)          ; TSA = 300h (byte 1800h)
  li $t0, 0xc021
  sh $t0, 0x1aa($s1)          ; SPUCNT enable + DMA write mode
  li $t0, 0x80021000
  sw $t0, 0x40($s2)           ; MADR4
  li $t0, 0x00020004
  sw $t0, 0x44($s2)           ; BCR4: BS=4 words x BA=2 blocks (request mode)
  li $t0, 0x01000201
  sw $t0, 0x48($s2)           ; CHCR4: start, block mode, RAM->SPU
  lw $t0, 0x48($s2)           ; timed: start bit is still set now
  nop
  sw $t0, 0x08($s7)           ; immediate CHCR4
  lw $t0, 0($s4)              ; CPU RAM access during DMA4 -> bus conflict
  nop
  sw $t0, 0x0c($s7)           ; value read during conflict window
  jal _dma4_wait
  nop
  lw $t0, 0x48($s2)
  nop
  sw $t0, 0x10($s7)           ; CHCR4 after completion
  lw $t0, 0x40($s2)
  nop
  sw $t0, 0x14($s7)           ; MADR4 after transfer
  lw $t0, 0x44($s2)
  nop
  sw $t0, 0x18($s7)           ; BCR4 after transfer
  ; ---- DMA4 burst readback 8 words SPU 1800h -> RAM 80021300h ----
  li $t0, 0x300
  sh $t0, 0x1a6($s1)          ; TSA back to 1800h
  li $t0, 0xc031
  sh $t0, 0x1aa($s1)          ; DMA read mode
  li $t0, 0x80021300
  sw $t0, 0x40($s2)
  li $t0, 8
  sw $t0, 0x44($s2)           ; burst: BC=8 words
  li $t0, 0x01000000
  sw $t0, 0x48($s2)           ; start, burst, SPU->RAM
  jal _dma4_wait
  nop
  li $s0, 0
  li $s6, 0x80021300
${compareLines}
  b _done_compare
  nop
${mismatchLabels}
_done_compare:
  sw $s0, 0x1c($s7)           ; mismatch count (expect 0)
  li $t0, 1
  lw $t1, 0x08($s7)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  beq $t1, $zero, _fail
  nop
  lw $t1, 0x10($s7)
  nop
  srl $t1, $t1, 24
  andi $t1, $t1, 1
  bne $t1, $zero, _fail
  nop
  lw $t1, 0x14($s7)           ; MADR after 8 words: 80021020h -> 00021020
  nop
  li $t2, 0x00021020
  bne $t1, $t2, _fail
  nop
  lw $t1, 0x18($s7)           ; BCR after: BS=4, BA=0
  nop
  li $t2, 0x00000004
  bne $t1, $t2, _fail
  nop
  bne $s0, $zero, _fail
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
  return program({ color: 0x02708090, body });
}

export const ROUND49_TEST_SOURCES = Object.freeze({
  'edcecc-error.hex': buildRound49EdcEccSource,
  'subchannel-q.hex': buildRound49SubchannelQSource,
  'ring-overflow.hex': buildRound49RingOverflowSource,
  'dma3.hex': buildRound49Dma3Source,
  'dma4-timing.hex': buildRound49Dma4TimingSource,
});

export function buildRound49TestBinaries() {
  const out = {};
  for (const [name, build] of Object.entries(ROUND49_TEST_SOURCES)) {
    const source = build();
    const assembled = assembleMips(source, { origin: ROUND49_ORIGIN, title: `PolyCore PSX R49 test: ${name}` });
    out[name] = {
      source,
      hex: `# PolyCore PSX R49 test: ${name}\n@${(ROUND49_ORIGIN >>> 0).toString(16)}\n${assembled.words.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('\n')}\n`,
      origin: assembled.origin,
      words: assembled.words,
    };
  }
  return out;
}

export function writeRound49TestBinaries(outDir = ROUND49_OUT_DIR) {
  mkdirSync(outDir, { recursive: true });
  const binaries = buildRound49TestBinaries();
  for (const [name, entry] of Object.entries(binaries)) {
    writeFileSync(join(outDir, name), entry.hex);
  }
  return binaries;
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const binaries = writeRound49TestBinaries();
  console.log(`Wrote ${Object.keys(binaries).length} Round-49 hex programs to ${ROUND49_OUT_DIR}`);
}
