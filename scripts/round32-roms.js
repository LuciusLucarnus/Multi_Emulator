/**
 * PolyCore Round 32 – self-test ROMs for MMC3 IRQ revisions and NES 2.0
 * Byte-12 timing (NTSC/PAL/Dendy).
 *
 * MMC3 revision ROMs (NES 2.0 mapper 4, 128 KiB PRG, 64 KiB CHR):
 * - polycore-mmc3-rev-a.nes   submapper 4 (NEC MMC3A, old-style IRQ)
 * - polycore-mmc3-rev-b.nes   submapper 0 (Sharp MMC3B, new-style IRQ)
 * - polycore-mmc3-rev-c.nes   submapper 2 (MMC3C hard-wired mirroring)
 * - polycore-mmc3-mcacc.nes   submapper 3 (Acclaim MC-ACC, A12 falling edges)
 * Each ROM enables rendering, plays a pulse tone and services continuous
 * scanline IRQs with $C000/$C001/$E001 while updating a signature in RAM.
 *
 * Timing ROMs (NES 2.0 mapper 0, 32 KiB PRG, 8 KiB CHR):
 * - polycore-timing-ntsc.nes  byte 12 = 0
 * - polycore-timing-pal.nes   byte 12 = 1
 * - polycore-timing-dendy.nes byte 12 = 3
 * A free-running 16-bit loop counter is sampled by the NMI handler for the
 * first 32 frames; the per-frame delta reflects the CPU cycles per frame
 * (NTSC ~29780.7, PAL ~33247.5, Dendy 35464).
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

function makeNes2(prg, chr, mapper, submapper, { mirroringVertical = true, tvCode = 0 } = {}) {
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
  header[10] = 0;
  header[11] = 0;
  header[12] = tvCode & 0xff;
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

function mmc3RevisionSource(latch) {
  return `
.equ magic    $00
.equ pass1    $01
.equ pass2    $02
.equ final    $03
.equ irqCount $10

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA magic
    STA pass1
    STA pass2
    STA final
    STA irqCount
    LDA #$5e
    STA magic
    ; Pulse 1 tone so audio samples are active during save-state checks.
    LDA #$01
    STA $4015
    LDA #$bc
    STA $4000
    LDA #$f1
    STA $4001
    LDA #$80
    STA $4002
    LDA #$08
    STA $4003
    ; MMC3 bank setup: R6=0, R7=1, CHR R0-R5=2..7, vertical mirroring.
    LDA #$06
    STA $8000
    LDA #$00
    STA $8001
    LDA #$07
    STA $8000
    LDA #$01
    STA $8001
    LDX #$00
bankLoop:
    STX $8000
    TXA
    CLC
    ADC #$02
    STA $8001
    INX
    CPX #$06
    BNE bankLoop
    LDA #$00
    STA $a000
    ; Rendering on: BG at $1000, sprites at $0000 -> A12 toggles once a line
    ; (for MC-ACC on falling edges through its /8 prescaler).
    LDA #$10
    STA $2000
    LDA #$1e
    STA $2001
    LDA #$${latch.toString(16).padStart(2, '0')}
    STA $c000
    LDA #$01
    STA $c001
    STA $e001
    LDA #$01
    STA pass1
    CLI
forever:
    NOP
    JMP forever

irq:
    PHA
    INC irqCount
    LDA irqCount
    CMP #$01
    BNE notFirst
    LDA #$01
    STA pass2
notFirst:
    LDA irqCount
    CMP #$10
    BCC keepRunning
    LDA #$d0
    STA final
keepRunning:
    LDA #$${latch.toString(16).padStart(2, '0')}
    STA $c000
    LDA #$01
    STA $c001
    STA $e001
    PLA
    RTI

irqNmi:
    RTI

.org $FFFA
    .word irqNmi, reset, irq
`;
}

/** Build a NES 2.0 MMC3 revision self-test ROM (submapper 0/2/3/4). */
export function buildMmc3RevisionRom(submapper, latch = 8) {
  const prg = fillBanks(128 * 1024, 8192, 0x40);
  prg.set(assembleAt(mmc3RevisionSource(latch), 0xe000), 15 * 8192);
  const chr = fillBanks(64 * 1024, 1024, 0x20);
  return makeNes2(prg, chr, 4, submapper, { mirroringVertical: true });
}

export function buildMmc3RevARom() {
  return buildMmc3RevisionRom(4, 8);
}

export function buildMmc3RevBRom() {
  return buildMmc3RevisionRom(0, 8);
}

export function buildMmc3RevCRom() {
  return buildMmc3RevisionRom(2, 8);
}

export function buildMmc3McAccRom() {
  return buildMmc3RevisionRom(3, 8);
}

function timingSource() {
  return `
.equ magic $00
.equ pass1 $01
.equ final $02
.equ frame $10

.org $E000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA magic
    STA pass1
    STA final
    STA frame
    LDA #$5e
    STA magic
    LDA #$01
    STA pass1
    LDA #$80
    STA $2000
loop:
    INC $0200
    BNE loop
    INC $0201
    JMP loop

nmi:
    PHA
    TXA
    PHA
    LDA frame
    CMP #$20
    BCS noSnap
    ASL A
    TAX
    LDA $0200
    STA $30,X
    LDA $0201
    STA $31,X
noSnap:
    INC frame
    LDA frame
    CMP #60
    BNE nmiDone
    LDA #$d0
    STA final
nmiDone:
    PLA
    TAX
    PLA
    RTI

irq:
    RTI

.org $FFFA
    .word nmi, reset, irq
`;
}

/** Build a NES 2.0 mapper 0 timing ROM with the given byte-12 TV code. */
export function buildTimingRom(tvCode) {
  const prg = new Uint8Array(32 * 1024).fill(0xff);
  prg.set(assembleAt(timingSource(), 0xe000), 0x6000);
  const chr = new Uint8Array(8192).fill(0x00);
  return makeNes2(prg, chr, 0, 0, { mirroringVertical: true, tvCode });
}

export function buildTimingNtscRom() {
  return buildTimingRom(0);
}

export function buildTimingPalRom() {
  return buildTimingRom(1);
}

export function buildTimingDendyRom() {
  return buildTimingRom(3);
}

export const ROUND32_ROMS = [
  ['polycore-mmc3-rev-a.nes', buildMmc3RevARom],
  ['polycore-mmc3-rev-b.nes', buildMmc3RevBRom],
  ['polycore-mmc3-rev-c.nes', buildMmc3RevCRom],
  ['polycore-mmc3-mcacc.nes', buildMmc3McAccRom],
  ['polycore-timing-ntsc.nes', buildTimingNtscRom],
  ['polycore-timing-pal.nes', buildTimingPalRom],
  ['polycore-timing-dendy.nes', buildTimingDendyRom],
];

export const ROUND32_ROM_FILES = Object.freeze(ROUND32_ROMS.map(([name]) => name));
