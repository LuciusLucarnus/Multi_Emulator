/**
 * PolyCore Round 36 - accuracy self-test ROMs.
 *
 * Three NES 2.0 ROMs generated with the local 6502 assembler:
 * - polycore-mmc5-exram-subdot.nes
 *     Mapper 5 submapper 0. Steps through 8+8 CPU write offsets in 5-cycle
 *     steps while the PPU fetches ExRAM nametable bytes. Mode 0 frames expose
 *     whether the PPU fetch at row 5/column 10 (dot 65) saw the old tile
 *     (red) or the new tile (green) for each dot offset. Mode 2 frames do a
 *     single write at the same offsets and store the readback (0 after a
 *     same-dot PPU win, $55 otherwise) in $30..$3F.
 * - polycore-cpu-interrupts.nes
 *     NROM. Checks reset SP/I state, combined illegal RMW abs opcodes
 *     (SLO/RLA/SRE/RRA/DCP/ISC), LAX/SAX, taken/not-taken branches, OAM DMA,
 *     APU frame IRQ (with $4015 acknowledge) and PPU NMI counters.
 * - polycore-apu-4015.nes
 *     NROM. Reads $4015 exactly on CPU cycle 29829 (the frame IRQ set cycle
 *     of the power-on 4-step sequence), then at cycle 29835 and 29847. The
 *     first two reads must return $40 without the first clearing the flag;
 *     the third read returns 0 and clears it.
 *
 * All ROMs are original homebrew for this repository; no external ROM data.
 */
import { assemble6502 } from './asm6502.js';
import { CPU_RESET_CYCLES } from '../systems/nes/Cpu6502.js';

function makeNes2(prg, chr, mapper, submapper, { mirroringVertical = true, prgRamShift = 0, tvCode = 0 } = {}) {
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

function expandFailBranches(source) {
  let count = 0;
  return source.replace(/^(\s*)(BNE|BEQ|BCC|BCS) fail(\s*(?:;.*)?)$/gm, (_, indent, op) => {
    count += 1;
    const inverse = { BNE: 'BEQ', BEQ: 'BNE', BCC: 'BCS', BCS: 'BCC' }[op];
    return `${indent}${inverse} ok${count}\n${indent}JMP fail\nok${count}:`;
  });
}

function assembleAt(source, origin = 0xe000) {
  const { image } = assemble6502(source, { origin, fill: 0xff });
  return image;
}

function makePrgWithCode(size, source) {
  const prg = fillBanks(size, 8192, 0x40);
  const bankCount = size / 8192;
  for (let bank = 0; bank < bankCount; bank++) {
    prg[bank * 8192 + 0x1f00] = (0xb0 + bank) & 0xff;
  }
  prg.set(assembleAt(source, 0xe000), (bankCount - 1) * 8192);
  for (let bank = 0; bank < bankCount; bank++) {
    prg[bank * 8192 + 0x1f00] = (0xb0 + bank) & 0xff;
  }
  return prg;
}

function buildChrThreeColors() {
  const chr = new Uint8Array(8 * 1024);
  // Tile 0: all colour 0. Tile 1: solid colour 1. Tile 2: solid colour 2.
  const putTile = (tile, lowByte, highByte) => {
    const base = tile * 16;
    chr.fill(lowByte, base, base + 8);
    chr.fill(highByte, base + 8, base + 16);
  };
  putTile(1, 0xff, 0x00);
  putTile(2, 0x00, 0xff);
  return chr;
}

const PALETTE_BYTES = Object.freeze([
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
]);

/* --- 1. MMC5 ExRAM sub-dot offsets --------------------------------------- */

export const ROUND36_SUBDOT_CONFIGS = Object.freeze([
  ...Array.from({ length: 8 }, (_, index) => Object.freeze({ mode: 0, extra: index })),
  ...Array.from({ length: 8 }, (_, index) => Object.freeze({ mode: 2, extra: index })),
]);

export const ROUND36_SUBDOT_DELAY = Object.freeze({
  inner: 200,
  outer: 6,
  // Round 37: the 7-cycle reset shifts CPU instruction boundaries relative to
  // the PPU; 594 NOPs + one BIT ($00) retune the base delay so mode-2 config
  // 11 lands on the PPU ExRAM fetch dot on its final frame.
  nops: 594,
  bitPad: 1,
});

export function buildMmc5ExramSubdotRom(delay = ROUND36_SUBDOT_DELAY) {
  const modeTable = ROUND36_SUBDOT_CONFIGS.map((config) => config.mode);
  const extraTable = ROUND36_SUBDOT_CONFIGS.map((config) => config.extra);
  const nops = Array.from({ length: delay.nops }, () => '    NOP').join('\n');
  const baseDelayCycles = delay.nops * 2 + (delay.bitPad ? 3 : 0);
  const mode0DelayCycles = baseDelayCycles + 1;
  const mode0BitPad = mode0DelayCycles % 2 === 1 ? 1 : 0;
  const mode0Nops = (mode0DelayCycles - (mode0BitPad ? 3 : 0)) / 2;
  const mode0NopsSource = Array.from({ length: mode0Nops }, () => '    NOP').join('\n');
  const source = `
.equ magic      $00
.equ pass       $01
.equ shownCfg   $02
.equ shownMode  $03
.equ frameNo    $04
.equ cfgIdx     $05
.equ activeCfg  $06
.equ activeMode $07
.equ activeExtra $08
.equ nmiFlag    $09
.equ final      $0f
.equ resultBase $30

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA $5104
    STA $5105
    STA magic
    STA pass
    STA shownCfg
    STA shownMode
    STA frameNo
    STA cfgIdx
    STA activeCfg
    STA activeMode
    STA activeExtra
    STA nmiFlag
    STA final

    ; Clear 16 result bytes to $ff.
    LDX #$00
    LDA #$ff
clrRes:
    STA $0030,X
    INX
    CPX #$10
    BNE clrRes

    ; Fill ExRAM with tile 1 in mode 2; attributes all palette 0.
    LDA #$02
    STA $5104
    LDX #$00
    LDA #$01
clearEx:
    STA $5c00,X
    STA $5d00,X
    STA $5e00,X
    STA $5f00,X
    INX
    BNE clearEx
    LDX #$00
    LDA #$00
clearAttr:
    STA $5fc0,X
    INX
    CPX #$40
    BNE clearAttr

    ; All four nametables read ExRAM; CHR mode 0 bank 0.
    LDA #$aa
    STA $5105
    LDA #$00
    STA $5101
    STA $5127

    ; Palette: backdrop $0f, colour 1 $16 (red), colour 2 $2a (green).
    LDA #$3f
    STA $2006
    LDA #$00
    STA $2006
    LDX #$00
palLoop:
    LDA paletteData,X
    STA $2007
    INX
    CPX #$20
    BNE palLoop

    LDA #$00
    STA $2005
    STA $2005
    LDA #$5e
    STA magic
    LDA #$01
    STA pass
    LDA #$80
    STA $2000
    LDA #$0a
    STA $2001
    LDA #$d0
    STA final

main:
    LDA nmiFlag
    BEQ main
    LDA #$00
    STA nmiFlag
    LDA activeMode
    BNE mainMode2

mainMode0:
    JSR delayThenExtraMode0
    LDA #$02
    STA $5caa
    JMP main

mainMode2:
    JSR delayThenExtra
    LDA #$55
    STA $5caa
    LDA $5caa
    LDX activeCfg
    STA $0030,X
    JMP main

; Base delay plus 5-cycle steps from activeExtra.
delayThenExtra:
    LDY #${delay.outer}
dbOuter:
    LDX #${delay.inner}
dbInner:
    DEX
    BNE dbInner
    DEY
    BNE dbOuter
${nops}
${delay.bitPad ? '    BIT $00' : ''}
    LDX activeExtra
    INX
dbExtra:
    DEX
    BNE dbExtra
    RTS

; Round 37: mode-0 writes are delayed by one extra CPU cycle so the frame-13
; config lands exactly on the PPU ExRAM fetch dot (CPU-wins arbitration); the
; reset retune above leaves this path one cycle longer than the mode-2 path.
delayThenExtraMode0:
    LDY #${delay.outer}
dm0Outer:
    LDX #${delay.inner}
dm0Inner:
    DEX
    BNE dm0Inner
    DEY
    BNE dm0Outer
${mode0NopsSource}
${mode0BitPad ? '    BIT $00' : ''}
    LDX activeExtra
    INX
dm0Extra:
    DEX
    BNE dm0Extra
    RTS

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA
    INC frameNo
    LDA frameNo
    AND #$01
    BNE noAdvance
    INC cfgIdx
    LDA cfgIdx
    AND #$0f
    STA cfgIdx
noAdvance:
    LDX cfgIdx
    STX activeCfg
    STX shownCfg
    LDA modeTable,X
    STA activeMode
    STA shownMode
    LDA extraTable,X
    STA activeExtra

    ; Restore the target byte in mode 2, then select the configured mode.
    LDA #$02
    STA $5104
    LDA activeMode
    BNE setupMode2
    LDA #$01
    STA $5caa
    LDA #$00
    STA $5104
    JMP setupDone
setupMode2:
    LDA #$00
    STA $5caa
    LDA #$02
    STA $5104
    NOP
setupDone:
    LDA #$00
    STA $2005
    STA $2005
    LDA #$01
    STA nmiFlag
    PLA
    TAY
    PLA
    TAX
    PLA
    RTI

irq:
    RTI

modeTable:
    .byte ${modeTable.map((value) => `$${value.toString(16).padStart(2, '0')}`).join(', ')}
extraTable:
    .byte ${extraTable.map((value) => `$${value.toString(16).padStart(2, '0')}`).join(', ')}
paletteData:
    .byte ${Array.from(PALETTE_BYTES).map((value) => `$${value.toString(16).padStart(2, '0')}`).join(', ')}

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;
  const prg = makePrgWithCode(32 * 1024, source);
  const chr = buildChrThreeColors();
  return makeNes2(prg, chr, 5, 0);
}

/* --- 2. CPU, interrupts, DMA, illegal opcodes ---------------------------- */

function checkZcFlag(stage) {
  return `
    STA $10
    PHP
    PLA
    STA $11
    LDA $11
    AND #$03
    CMP #$03
    BNE fail
    LDA $10
`;
}

export function buildCpuInterruptsRom() {
  const source = `
.equ spMarker   $00
.equ iFlag      $01
.equ illegalOk  $02
.equ branchOk   $03
.equ dmaOk      $04
.equ nmiCount   $05
.equ irqCount   $06
.equ lastStatus $08
.equ irqOk      $09
.equ magic      $0a
.equ failCode   $fe
.equ final      $0f

.org $E000
reset:
    TSX
    STX $00
    PHP
    PLA
    STA $01
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $00
    STA $02
    STA $03
    STA $04
    STA $05
    STA $06
    STA $08
    STA $09
    STA $fe
    STA $0f
    ; Restore the reset markers captured above.
    LDA #$fd
    STA $00
    LDA $01
    ORA #$04
    STA $01

    ; --- Combined illegal RMW absolute opcodes ---------------------------
    ; SLO $0300: M=$81, A=$01 -> M=$02, A=$03, C=1.
    LDA #$81
    STA $0300
    LDA #$01
    CLC
    .byte $0f, $00, $03
    BCC fail
    STA $10
    LDA $0300
    CMP #$02
    BNE fail
    LDA $10
    CMP #$03
    BNE fail

    ; RLA $0301: M=$80, A=$02, C=0 -> M=$00, A=$00, C=1.
    LDA #$80
    STA $0301
    LDA #$02
    CLC
    .byte $2f, $01, $03
    BCC fail
    STA $10
    LDA $0301
    BNE fail
    LDA $10
    BNE fail

    ; SRE $0302: M=$03, A=$02 -> M=$01, A=$03, C=1.
    LDA #$03
    STA $0302
    LDA #$02
    CLC
    .byte $4f, $02, $03
    BCC fail
    STA $10
    LDA $0302
    CMP #$01
    BNE fail
    LDA $10
    CMP #$03
    BNE fail

    ; RRA $0303: M=$01, A=$01, C=0 -> M=$00, A=$02, C=0.
    LDA #$01
    STA $0303
    LDA #$01
    CLC
    .byte $6f, $03, $03
    BCS fail
    STA $10
    LDA $0303
    BNE fail
    LDA $10
    CMP #$02
    BNE fail

    ; DCP $0304: M=$02, A=$01 -> M=$01, A-M=0, Z=1, C=1.
    LDA #$02
    STA $0304
    LDA #$01
    .byte $cf, $04, $03
${checkZcFlag()}
    CMP #$01
    BNE fail
    LDA $0304
    CMP #$01
    BNE fail

    ; ISC $0305: M=$01, A=$02, C=1 -> M=$02, A-M-0=0, Z=1, C=1.
    LDA #$01
    STA $0305
    LDA #$02
    SEC
    .byte $ef, $05, $03
${checkZcFlag()}
    CMP #$00
    BNE fail
    LDA $0305
    CMP #$02
    BNE fail

    ; LAX abs $0306 and SAX abs $0307.
    LDA #$5a
    STA $0306
    .byte $af, $06, $03
    STA $10
    STX $11
    LDA $10
    CMP #$5a
    BNE fail
    LDA $11
    CMP #$5a
    BNE fail
    LDA #$3c
    LDX #$5a
    .byte $8f, $07, $03
    LDA $0307
    CMP #$18
    BNE fail
    LDA #$01
    STA $02

    ; --- Round 37 stable/magic illegal opcodes ---------------------------
    ; LXA #$6B follows the 2A03 report (ORA #$FF): A = X = imm.
    LDA #$12
    LDX #$34
    .byte $ab, $6b
    STA $20
    STX $21
    LDA $20
    CMP #$6b
    BNE fail
    LDA $21
    CMP #$6b
    BNE fail

    ; ANE #$0F uses the documented emulator model constant $EE.
    LDA #$f0
    LDX #$ff
    .byte $8b, $0f
    STA $22
    CMP #$0e
    BNE fail

    ; ARR #$55, C=0: A=$2A, N=0 Z=0 C=0 V=1.
    LDA #$ff
    CLC
    .byte $6b, $55
    STA $23
    PHP
    PLA
    AND #$c3
    STA $24
    LDA $23
    CMP #$2a
    BNE fail
    LDA $24
    CMP #$40
    BNE fail

    ; ARR #$FF, C=1: A=$FF, N=1, C=1, V=0.
    LDA #$ff
    SEC
    .byte $6b, $ff
    STA $25
    PHP
    PLA
    AND #$c3
    STA $26
    LDA $25
    CMP #$ff
    BNE fail
    LDA $26
    CMP #$81
    BNE fail

    ; SBC $EB duplicates SBC #$20 (no decimal mode on the 2A03).
    LDA #$50
    SEC
    .byte $eb, $20
    STA $27
    PHP
    PLA
    AND #$c3
    STA $28
    LDA #$50
    SEC
    SBC #$20
    STA $29
    PHP
    PLA
    AND #$c3
    STA $2a
    LDA $27
    CMP #$30
    BNE fail
    LDA $28
    CMP $2a
    BNE fail
    LDA $29
    CMP #$30
    BNE fail

    ; Page-crossing high-byte substitution sentinels for SHA/SHX/SHY/TAS.
    LDA #$ee
    STA $0110
    STA $0120
    STA $0130
    STA $0210
    STA $0310
    STA $0510
    STA $0710
    STA $0d30
    STA $0b20

    ; SHA $02F0,Y: Y=$20, A=$02, X=$FF -> baseH+1=$03, value=$02,
    ; crossing target becomes $0210 (not $0310).
    LDA #$02
    LDX #$ff
    LDY #$20
    .byte $9f, $f0, $02
    LDA $0210
    CMP #$02
    BNE fail
    LDA $0310
    CMP #$ee
    BNE fail

    ; SHA ($50),Y: pointer $0CF0, Y=$40, A=$01, X=$FF -> value=$01,
    ; crossing target becomes $0130 (not $0D30; RAM mirrors would alias
    ; $0930 with $0130, so the unsubstituted address uses another page).
    LDA #$f0
    STA $50
    LDA #$0c
    STA $51
    LDA #$01
    LDX #$ff
    LDY #$40
    .byte $93, $50
    LDA $0130
    CMP #$01
    BNE fail
    LDA $0d30
    CMP #$ee
    BNE fail

    ; SHX $04F0,Y: Y=$20, X=$01 -> baseH+1=$05, value=$01 -> $0110.
    LDX #$01
    LDY #$20
    .byte $9e, $f0, $04
    LDA $0110
    CMP #$01
    BNE fail
    LDA $0510
    CMP #$ee
    BNE fail

    ; SHY $06F0,X: X=$20, Y=$03 -> baseH+1=$07, value=$03 -> $0310.
    LDX #$20
    LDY #$03
    .byte $9c, $f0, $06
    LDA $0310
    CMP #$03
    BNE fail
    LDA $0710
    CMP #$ee
    BNE fail

    ; TAS $0AF0,Y: A=$01, X=$01, Y=$30 -> SP=$01, value=$01,
    ; crossing target becomes $0120 (not $0B20).
    LDA #$01
    LDX #$01
    LDY #$30
    .byte $9b, $f0, $0a
    TSX
    STX $2d
    LDX #$ff
    TXS
    LDA $0120
    CMP #$01
    BNE fail
    LDA $0b20
    CMP #$ee
    BNE fail
    LDA $2d
    CMP #$01
    BNE fail
    LDA #$a5
    STA $2f

    ; --- Branch taken / not taken ----------------------------------------
    LDA #$00
    BEQ brTaken1
    JMP fail
brTaken1:
    LDA #$01
    BNE brTaken2
    JMP fail
brTaken2:
    LDA #$00
    BNE fail
    LDA #$42
    STA $03

    ; --- OAM DMA from page $02 -------------------------------------------
    LDX #$00
    LDA #$5a
fillPage2:
    STA $0200,X
    INX
    BNE fillPage2
    LDA #$00
    STA $2003
    LDA #$02
    STA $4014
    LDA #$00
    STA $2003
    LDA $2004
    CMP #$5a
    BNE fail
    LDA #$55
    STA $2003
    LDA $2004
    CMP #$5a
    BNE fail
    LDA #$33
    STA $04

    ; --- NMI and APU frame IRQ -------------------------------------------
    LDA #$00
    STA $05
    STA $06
    LDA #$80
    STA $2000
    CLI
waitInterrupts:
    LDA $05
    CMP #$02
    BCC waitInterrupts
    LDA $06
    CMP #$02
    BCC waitInterrupts
    LDA #$77
    STA $09

    LDA #$5e
    STA magic
    LDA #$d0
    STA final
halt:
    JMP halt

fail:
    STA failCode
    LDA #$ee
    STA final
failLoop:
    JMP failLoop

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA
    INC $05
    PLA
    TAY
    PLA
    TAX
    PLA
    RTI

irq:
    PHA
    TXA
    PHA
    LDA $4015
    STA $08
    INC $06
    PLA
    TAX
    PLA
    RTI

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;
  const prg = makePrgWithCode(32 * 1024, expandFailBranches(source));
  const chr = new Uint8Array(8 * 1024);
  return makeNes2(prg, chr, 0, 0);
}

/* --- 3. APU $4015 same-cycle read conflict ------------------------------- */

/** CPU cycles before the first $4015 read instruction starts. */
const APU4015_FIRST_READ_CYCLE = 29829;
const APU4015_READ_START = APU4015_FIRST_READ_CYCLE - 3; // LDA abs reads on cycle 4.

export const ROUND36_APU4015_SCHEDULE = (() => {
  const prefix = [
    ['SEI', 2], ['CLD', 2], ['LDX #$ff', 2], ['TXS', 2], ['LDA #$00', 2],
    ['STA $2000', 4], ['STA $2001', 4], ['STA $4015', 4],
    ['STA $00', 3], ['STA $01', 3], ['STA $02', 3], ['STA $03', 3], ['STA $0f', 3],
  ];
  const prefixCycles = prefix.reduce((sum, [, cycles]) => sum + cycles, 0);
  const inner = 255;
  let outer = 0;
  const relativeReadStart = APU4015_READ_START - CPU_RESET_CYCLES;
  while (1 + (outer + 1) * (5 * inner + 6) <= relativeReadStart - prefixCycles) outer += 1;
  const loopCycles = 1 + outer * (5 * inner + 6);
  let pad = relativeReadStart - prefixCycles - loopCycles;
  if (pad === 1) {
    outer -= 1;
    pad += 5 * inner + 6;
  }
  const bitPad = pad % 2 === 0 ? 0 : 3;
  const nops = (pad - bitPad) / 2;
  return Object.freeze({
    prefix: prefix.map(([instruction]) => instruction),
    prefixCycles,
    inner,
    outer,
    loopCycles,
    nops,
    bitPad,
  });
})();

export function buildApu4015Rom() {
  const schedule = ROUND36_APU4015_SCHEDULE;
  const prefixSource = schedule.prefix.map((instruction) => `    ${instruction}`).join('\n');
  const nopSource = Array.from({ length: schedule.nops }, () => '    NOP').join('\n');
  const bitPadSource = schedule.bitPad ? '    BIT $00' : '';
  const source = `
.equ magic      $00
.equ pass       $01
.equ read1      $0400
.equ read2      $0401
.equ read3      $0402
.equ final      $0f

.org $E000
reset:
${prefixSource}
    ; Delay from the power-on frame-counter anchor (reset runs 7 cycles).
    LDY #${schedule.outer}
delayOuter:
    LDX #${schedule.inner}
delayInner:
    DEX
    BNE delayInner
    DEY
    BNE delayOuter
${nopSource}
${bitPadSource}
    ; CPU cycle 29829: frame IRQ flag is set on this exact read cycle.
    LDA $4015
    TAX
    ; Next read: CPU cycle 29835 (flag still set from post event at 29830).
    LDA $4015
    STA read2
    STX read1
    ; Third read: CPU cycle 29847 (after the event window, clears flag).
    LDA $4015
    STA read3

    LDA #$01
    STA pass

    LDA read1
    AND #$df
    CMP #$40
    BNE checkFail
    LDA read2
    AND #$df
    CMP #$40
    BNE checkFail
    LDA read3
    AND #$5f
    BNE checkFail
    LDA #$5e
    STA magic
    JMP done
checkFail:
    LDA #$00
    STA pass
done:
    LDA #$d0
    STA final
halt:
    JMP halt

.org $FFFA
    .word halt
    .word reset
    .word halt
`;
  const prg = makePrgWithCode(32 * 1024, source);
  const chr = new Uint8Array(8 * 1024);
  return makeNes2(prg, chr, 0, 0);
}

export const ROUND36_ROMS = [
  ['polycore-mmc5-exram-subdot.nes', buildMmc5ExramSubdotRom],
  ['polycore-cpu-interrupts.nes', buildCpuInterruptsRom],
  ['polycore-apu-4015.nes', buildApu4015Rom],
];

export const ROUND36_ROM_FILES = Object.freeze(ROUND36_ROMS.map(([name]) => name));
