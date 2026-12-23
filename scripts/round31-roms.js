/**
 * Round 31 self-test ROMs for save-state v2 and the last approximate mappers.
 *
 * - polycore-savestate-midframe.nes: NROM ROM with sprite-0-hit-driven
 *   mid-frame scroll/PPUADDR writes, OAM DMA every frame and active APU
 *   channels, used to save a state in the middle of a visible scanline.
 * - polycore-savestate-dmc.nes: NROM ROM with looping DMC sample playback
 *   (ramp sample at $C000), pulse sweep/envelope, triangle and noise; used to
 *   save a state in the middle of a DMC sample and compare 300 frames.
 * - polycore-savestate-irq.nes: MMC3 ROM with continuous scanline IRQs
 *   (reload + acknowledge in the handler), bank switching and scrolling;
 *   used to save a state while a mapper IRQ is pending.
 * - polycore-vrc7-fm.nes: NES 2.0 mapper 85 submapper 2 (VRC7a) exercising
 *   the OPLL core: all six channels, custom and built-in patches, feedback,
 *   volume changes, key-off/on and the $0F test register.
 * - polycore-mapper247-banking.nes: mapper 247 fallback exercise: all four
 *   32 KiB PRG banks, all four 8 KiB CHR banks, nibble wrap and PRG RAM.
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

function makeNes2(prg, chr, mapper, submapper, { mirroringVertical = true } = {}) {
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
  header[12] = 0;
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
    STA $4015
    STA magic
${clears}
    LDA #$5e
    STA magic
`;
}

function ending(finalMarker, irqLabel = 'irq') {
  return `done:
    LDA #$d0
    STA $${finalMarker.toString(16).padStart(2, '0')}
loop:
    JMP loop
${irqLabel}:
    RTI

.org $FFFA
    .word reset, reset, ${irqLabel}
`;
}

/** Source for the mid-frame save-state ROM (NROM, sprite-0 split + PPU writes). */
function sourceSavestateMidframe() {
  return `
.equ magic  $00
.equ pass1  $01
.equ final  $02
.equ frame  $10

.org $E000
${prologue(1)}
    ; Init palette, clear OAM page (sprites off-screen) and set up sprite 0.
    LDA #$3f
    STA $2006
    LDA #$00
    STA $2006
    LDX #$00
palLoop:
    LDA palette,X
    STA $2007
    INX
    CPX #$20
    BNE palLoop

    LDX #$00
    LDA #$f0
oamClear:
    STA $0200,X
    INX
    BNE oamClear
    LDA #40
    STA $0200          ; sprite 0 Y
    LDA #$00
    STA $0201          ; tile 0
    STA $0202          ; attributes
    LDA #50
    STA $0203          ; X

    ; Pulse 1 tone: duty 2, length halt, constant volume 12, sweep on.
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
    LDA #$00
    STA frame
    LDA #$1e
    STA $2001          ; show background and sprites
    LDA #$01
    STA pass1

forever:
waitVbl:
    LDA $2002
    BPL waitVbl
    ; Restore top-of-frame scroll and transfer OAM (mid-frame-safe each frame).
    LDA #$00
    STA $2005
    STA $2005
    LDA #$02
    STA $4014
    LDA #$20
    STA $2006
    LDA #$00
    STA $2006
    LDA frame
    STA $2007
    ; Wait for sprite 0 hit, then change scroll/PPUADDR during visible frame.
waitClear:
    LDA $2002
    AND #$40
    BNE waitClear
waitHit:
    LDA $2002
    AND #$40
    BEQ waitHit
    LDA frame
    CLC
    ADC #$08
    STA $2005
    LDA #$00
    STA $2005
    LDA #$24
    STA $2006
    LDA frame
    STA $2006
    LDA #$a5
    STA $2007
    LDA $2002          ; reset the address/read latch mid-frame
    INC frame
    LDX #$60
delay:
    DEX
    BNE delay
    JMP forever

palette:
    .byte $0f, $00, $10, $20, $0f, $16, $26, $36
    .byte $0f, $0a, $1a, $2a, $0f, $12, $22, $32
    .byte $0f, $00, $10, $20, $0f, $16, $26, $36
    .byte $0f, $0a, $1a, $2a, $0f, $12, $22, $32
${ending(2)}
`;
}

/** Build the mid-frame save-state ROM. */
export function buildSavestateMidframeRom() {
  const prg = fillBanks(32 * 1024, 8192, 0x40);
  prg.set(assembleAt(sourceSavestateMidframe(), 0xe000), 3 * 8192);
  const chr = new Uint8Array(8192).fill(0xff);
  return makeInes(prg, chr, 0, { mirroringVertical: true });
}

/** Source for the mid-DMC save-state ROM (NROM with looping DMC + APU channels). */
function sourceSavestateDmc() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ final  $03

.org $E000
${prologue(2)}
    ; Pulse 1: duty 2, length halt, constant volume 15, sweep period 7 shift 1.
    LDA #$bf
    STA $4000
    LDA #$f1
    STA $4001
    LDA #$80
    STA $4002
    LDA #$08
    STA $4003
    ; Pulse 2: duty 1, envelope decay off (halt + constant 10).
    LDA #$7a
    STA $4004
    LDA #$f5
    STA $4005
    LDA #$40
    STA $4006
    LDA #$08
    STA $4007
    ; Triangle: length halt, linear counter reload, medium period.
    LDA #$ff
    STA $4008
    LDA #$80
    STA $400a
    LDA #$08
    STA $400b
    ; Noise: constant volume 12, short LFSR period $0a.
    LDA #$3c
    STA $400c
    LDA #$0a
    STA $400e
    LDA #$08
    STA $400f
    LDA #$01
    STA pass1
    ; DMC: loop enabled, IRQ off, rate index 15 (33,144 Hz), sample at $C000,
    ; length register 4 -> 65 bytes; direct load + enable starts playback.
    LDA #$4f
    STA $4010
    LDA #$40
    STA $4011
    LDA #$00
    STA $4012
    LDA #$04
    STA $4013
    LDA #$1f
    STA $4015
    LDA #$01
    STA pass2
    LDA #$d0
    STA $03
done:
    JMP done
irq:
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

/** Build the mid-DMC save-state ROM. */
export function buildSavestateDmcRom() {
  const prg = fillBanks(32 * 1024, 8192, 0x40);
  prg.set(assembleAt(sourceSavestateDmc(), 0xe000), 3 * 8192);
  // DMC sample at CPU $C000 (PRG offset $4000): 65-byte triangle ramp.
  const sample = [];
  for (let i = 0; i < 65; i++) {
    const phase = i < 33 ? i : 64 - i;
    sample.push((phase * 4) & 0x7f);
  }
  prg.set(Uint8Array.from(sample), 0x4000);
  const chr = fillBanks(8192, 8192, 0x20);
  return makeInes(prg, chr, 0, { mirroringVertical: true });
}

/** Source for the pending mapper IRQ save-state ROM (MMC3 continuous IRQ). */
function sourceSavestateIrq() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ final  $03
.equ irqCount $10
.equ scrollX  $11

.org $E000
${prologue(2)}
    ; Pulse 1 tone so audio samples are non-silent alongside the IRQs.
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
    ; MMC3 bank setup: R6=0, R7=1, R0=2, R1=3, R2=4, R3=5, R4=6, R5=7.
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
    STA $a000         ; vertical mirroring
    LDA #$00
    STA irqCount
    STA scrollX
    LDA #$1e
    STA $2001         ; rendering on -> PPU pattern fetches clock A12
    LDA #$14
    STA $c000         ; IRQ latch = 20
    LDA #$01
    STA $c001         ; reload counter
    STA $e001         ; enable IRQ
    LDA #$01
    STA pass1
    CLI
forever:
    LDA scrollX
    STA $2005
    LDA #$00
    STA $2005
    LDA #$10
    STA $2000          ; background pattern table at $1000 -> A12 edges
    JMP forever

irq:
    PHA
    INC irqCount
    LDA irqCount
    CMP #$01
    BNE skipPass
    LDA #$01
    STA pass2
    LDA #$d0
    STA $03
skipPass:
    LDA irqCount
    AND #$07
    ASL A
    ASL A
    ASL A
    STA scrollX
    ; Switch CHR bank register 0 to irqCount & 7 and reload the IRQ counter.
    LDA #$00
    STA $8000
    LDA irqCount
    AND #$07
    STA $8001
    LDA #$01
    STA $c001         ; reload latch on next clock
    STA $e001         ; acknowledge pending and keep IRQ enabled
    PLA
    RTI

irqNmi:
    RTI

.org $FFFA
    .word irqNmi, reset, irq
`;
}

/** Build the pending mapper IRQ save-state ROM. */
export function buildSavestateIrqRom() {
  const prg = fillBanks(128 * 1024, 8192, 0x40);
  prg.set(assembleAt(sourceSavestateIrq(), 0xe000), 15 * 8192);
  const chr = fillBanks(64 * 1024, 1024, 0x20);
  return makeInes(prg, chr, 4, { mirroringVertical: true });
}

/** Source for the VRC7a OPLL exercise ROM (all 6 channels, patches, test reg). */
function sourceVrc7Fm() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ final  $03

.org $E000
${prologue(2)}
    ; Enable PRG RAM, vertical mirroring, audio on (bit 6 = 0).
    LDA #$80
    STA $E000
    ; Custom patch 0: sustain, ML1, feedback 7, attack/decay fast, SL/RR.
    LDA #$00
    LDX #$21
    JSR vrc7Write
    LDA #$01
    LDX #$21
    JSR vrc7Write
    LDA #$02
    LDX #$0a
    JSR vrc7Write
    LDA #$03
    LDX #$07
    JSR vrc7Write
    LDA #$04
    LDX #$f0
    JSR vrc7Write
    LDA #$05
    LDX #$f0
    JSR vrc7Write
    LDA #$06
    LDX #$2f
    JSR vrc7Write
    LDA #$07
    LDX #$0f
    JSR vrc7Write
    ; Frequencies $10-$15.
    LDA #$10
    LDX #$80
    JSR vrc7Write
    LDA #$11
    LDX #$90
    JSR vrc7Write
    LDA #$12
    LDX #$a0
    JSR vrc7Write
    LDA #$13
    LDX #$b0
    JSR vrc7Write
    LDA #$14
    LDX #$c0
    JSR vrc7Write
    LDA #$15
    LDX #$d0
    JSR vrc7Write
    ; Instrument/volume $30-$35: custom + patches 1-5, varied volumes.
    LDA #$30
    LDX #$00
    JSR vrc7Write
    LDA #$31
    LDX #$12
    JSR vrc7Write
    LDA #$32
    LDX #$21
    JSR vrc7Write
    LDA #$33
    LDX #$33
    JSR vrc7Write
    LDA #$34
    LDX #$40
    JSR vrc7Write
    LDA #$35
    LDX #$51
    JSR vrc7Write
    ; Key on all six channels: octave 4, fnum bit 8 = 1, trigger bit 4 ($19).
    LDA #$20
    LDX #$19
    JSR vrc7Write
    LDA #$21
    LDX #$19
    JSR vrc7Write
    LDA #$22
    LDX #$19
    JSR vrc7Write
    LDA #$23
    LDX #$19
    JSR vrc7Write
    LDA #$24
    LDX #$19
    JSR vrc7Write
    LDA #$25
    LDX #$19
    JSR vrc7Write
    LDA #$01
    STA pass1
    ; Let the envelopes settle, then vary volume on channels 1/3.
    LDX #$20
wait1:
    JSR delay
    DEX
    BNE wait1
    LDA #$31
    LDX #$15
    JSR vrc7Write
    LDA #$33
    LDX #$3f
    JSR vrc7Write
    ; LFO reset bit 1 for a few samples, then clear it.
    LDA #$0f
    LDX #$02
    JSR vrc7Write
    LDX #$04
wait2:
    JSR delay
    DEX
    BNE wait2
    LDA #$0f
    LDX #$00
    JSR vrc7Write
    ; Key-off channel 5, then key-on again (release/attack path).
    LDA #$25
    LDX #$09
    JSR vrc7Write
    LDX #$10
wait3:
    JSR delay
    DEX
    BNE wait3
    LDA #$25
    LDX #$19
    JSR vrc7Write
    ; Restore channel 1 volume and leave all six channels playing.
    LDA #$31
    LDX #$12
    JSR vrc7Write
    LDA #$01
    STA pass2
    LDA #$d0
    STA $03
done:
    JMP done
irq:
    RTI

delay:
    LDY #$09
delayLoop:
    DEY
    BNE delayLoop
    RTS

; A = internal audio register, X = data; enforces NESdev 6/42-cycle windows.
vrc7Write:
    STA $9010
    NOP
    NOP
    STX $9030
    JSR delay
    RTS

.org $FFFA
    .word reset, reset, irq
`;
}

/** Build the VRC7a OPLL exercise ROM (NES 2.0 mapper 85 submapper 2). */
export function buildVrc7FmRom() {
  const prg = fillBanks(128 * 1024, 8192, 0x40);
  prg.set(assembleAt(sourceVrc7Fm(), 0xe000), 15 * 8192);
  const chr = fillBanks(64 * 1024, 1024, 0x80);
  return makeNes2(prg, chr, 85, 2, { mirroringVertical: true });
}

/** Source for the mapper 247 fallback banking/PRG-RAM ROM. */
function sourceMapper247Banking() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ pass4  $04
.equ final  $05

.org $C000
${prologue(4)}
    ; Bank 0 default: PRG byte $40, CHR first byte $80.
    LDA $8000
    CMP #$40
    BNE done
    JSR readChr0
    CMP #$80
    BNE done
    LDA #$01
    STA pass1
    ; Switch low nibble 1/2/3/0 and read each PRG bank's $8000 marker.
    LDA #$01
    STA $8000
    LDA $8000
    CMP #$41
    BNE done
    LDA #$02
    STA $8000
    LDA $8000
    CMP #$42
    BNE done
    LDA #$03
    STA $8000
    LDA $8000
    CMP #$43
    BNE done
    LDA #$00
    STA $8000
    LDA $8000
    CMP #$40
    BNE done
    LDA #$01
    STA pass2
    ; High nibble selects CHR banks 1-3 (low nibble stays 0).
    LDA #$10
    STA $8000
    JSR readChr0
    CMP #$81
    BNE done
    LDA #$20
    STA $8000
    JSR readChr0
    CMP #$82
    BNE done
    LDA #$30
    STA $8000
    JSR readChr0
    CMP #$83
    BNE done
    LDA #$01
    STA pass3
    ; PRG RAM persists across bank switches; nibbles wrap modulo 4.
    LDA #$5a
    STA $6123
    LDA #$f7          ; low 7 mod 4 = 3, high 15 mod 4 = 3
    STA $8000
    LDA $8000
    CMP #$43
    BNE done
    JSR readChr0
    CMP #$83
    BNE done
    LDA $6123
    CMP #$5a
    BNE done
    LDA #$01
    STA pass4
    JMP done
readChr0:
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    RTS
${ending(5)}
`;
}

/** Build the mapper 247 fallback banking/PRG-RAM ROM. */
export function buildMapper247BankingRom() {
  const prg = fillBanks(4 * 32768, 32768, 0x40);
  const image = assembleAt(sourceMapper247Banking(), 0xc000);
  for (let bank = 0; bank < 4; bank++) {
    prg.set(image, bank * 32768 + 0x4000);
  }
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  return makeInes(prg, chr, 247, { mirroringVertical: true });
}

export const ROUND31_ROMS = [
  ['polycore-savestate-midframe.nes', buildSavestateMidframeRom],
  ['polycore-savestate-dmc.nes', buildSavestateDmcRom],
  ['polycore-savestate-irq.nes', buildSavestateIrqRom],
  ['polycore-vrc7-fm.nes', buildVrc7FmRom],
  ['polycore-mapper247-banking.nes', buildMapper247BankingRom],
];
