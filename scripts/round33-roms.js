/**
 * PolyCore Round 33 – MMC5 (mapper 5) self-test ROMs.
 *
 * Seven NES 2.0 MMC5 (submapper 0) ROMs cover every Round 33 feature point:
 * - polycore-mmc5-memory.nes      PRG modes 0-3, PRG-RAM 64 KiB banking and
 *                                 write protection, CHR modes 0-3, ExRAM 1 KiB
 * - polycore-mmc5-nametables.nes  four nametable sources, fill mode and
 *                                 extended attributes (8x8 tiles)
 * - polycore-mmc5-graphics.nes    8x16 sprites ($5120-$5127), vertical split
 *                                 with right-side transition and split scroll
 * - polycore-mmc5-audio.nes       two pulses, frame sequencer, $5010/$5011/
 *                                 $5015 PCM DAC and IRQ status
 * - polycore-mmc5-irq.nes         scanline IRQ target/status/ack and NMI
 * - polycore-mmc5-multiplier.nes  8x8 multiplier and $5204 bit 7 read/clear
 * - polycore-mmc5-savestate.nes   continuous split/CHR/IRQ/audio state for
 *                                 mid-frame and mid-IRQ save-state round trips
 *
 * All ROMs are original homebrew generated with the local 6502 assembler.
 */
import { assemble6502 } from './asm6502.js';

const PALETTE_BYTES = Object.freeze([
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x27, 0x30, 0x11,
  0x0f, 0x1a, 0x21, 0x02,
  0x0f, 0x14, 0x24, 0x18,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x27, 0x30, 0x11,
  0x0f, 0x1a, 0x21, 0x02,
  0x0f, 0x14, 0x24, 0x18,
]);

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

/**
 * 64 KiB CHR image: every 1 KiB bank fills all tiles with a solid colour
 * derived from the bank and tile index, so rendered pixels reveal the
 * selected CHR bank. The final byte of each 1 KiB bank holds its signature
 * (0x80 + bank) for register/self-test reads at offset $3FF.
 */
function buildChrSolid(kilobytes = 64) {
  const bytes = new Uint8Array(kilobytes * 1024);
  for (let bank = 0; bank < kilobytes; bank++) {
    for (let tile = 0; tile < 64; tile++) {
      const color = 1 + ((bank + tile) % 3);
      const base = bank * 1024 + tile * 16;
      bytes.fill((color & 1) ? 0xff : 0x00, base, base + 8);
      bytes.fill((color & 2) ? 0xff : 0x00, base + 8, base + 16);
    }
    bytes[bank * 1024 + 1023] = (0x80 + bank) & 0xff;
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

function paletteBytes() {
  return PALETTE_BYTES.map((value) => `    .byte $${value.toString(16).padStart(2, '0')}`).join('\n');
}

function ppuHelpers() {
  return `
; Write A to PPU address X:Y (preserves no registers).
ppuWriteAt:
    PHA
    STX $2006
    STY $2006
    PLA
    STA $2007
    RTS

; Read one byte from PPU address X:Y into A (PPU read buffer dummy first).
readPpuAt:
    STX $2006
    STY $2006
    LDA $2007
    LDA $2007
    RTS

; Load the 32-byte palette from paletteData into $3F00-$3F1F.
loadPalette:
    LDA #$3f
    STA $2006
    LDA #$00
    STA $2006
    LDX #$00
paletteLoop:
    LDA paletteData,X
    STA $2007
    INX
    CPX #$20
    BNE paletteLoop
    RTS

; Clear both nametables (2 KiB CIRAM) through PPUDATA.
clearNametables:
    LDA #$20
    STA $2006
    LDA #$00
    STA $2006
    LDX #$08
    LDY #$00
    LDA #$00
clearNtLoop:
    STA $2007
    INY
    BNE clearNtLoop
    DEX
    BNE clearNtLoop
    RTS

; Write 0xF0 to all 256 OAM bytes to park unused sprites off-screen.
clearOam:
    LDA #$00
    STA $2003
    LDX #$00
    LDA #$f0
clearOamLoop:
    STA $2004
    INX
    BNE clearOamLoop
    RTS

; Clear 1 KiB ExRAM at $5C00-$5FFF (CPU must already be in ExRAM mode 2).
clearExram:
    LDX #$00
    LDA #$00
clearExramLoop:
    STA $5c00,X
    STA $5d00,X
    STA $5e00,X
    STA $5f00,X
    INX
    BNE clearExramLoop
    RTS
`;
}

/* --- 1. Memory ----------------------------------------------------------- */

function sourceMemory() {
  return `
.equ magic  $00
.equ pass1  $01
.equ final  $0f
.equ tmp    $10

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA final
    LDA #$5e
    STA magic

    ; --- PRG mode 0: 32 KiB bank from $5117, bottom two bits ignored ---
    LDA #$00
    STA $5100
    LDA #$04
    STA $5117
    LDA $9f00
    CMP #$b4
    BNE done
    LDA $bf00
    CMP #$b5
    BNE done
    LDA $df00
    CMP #$b6
    BNE done
    LDA $ff00
    CMP #$b7
    BNE done

    ; --- PRG mode 1: 16 KiB+16 KiB; bit 7 set selects ROM at $5115 ---
    ; Preload $5117=6 while still in mode 0 (bits 0-1 ignored there) so
    ; switching to mode 1 keeps bank 7 at $E000.
    LDA #$06
    STA $5117
    LDA #$01
    STA $5100
    LDA #$80
    STA $5115
    LDA #$06
    STA $5117
    LDA $9f00
    CMP #$b0
    BNE done
    LDA $bf00
    CMP #$b1
    BNE done
    LDA $df00
    CMP #$b6
    BNE done
    LDA $ff00
    CMP #$b7
    BNE done

    ; --- PRG mode 2: 16 KiB + 8 KiB + 8 KiB ---
    ; Preload $5117=7 in mode 1 (maps bank 7 at $E000) before switching.
    LDA #$07
    STA $5117
    LDA #$02
    STA $5100
    LDA #$80
    STA $5115
    LDA #$84
    STA $5116
    LDA #$07
    STA $5117
    LDA $9f00
    CMP #$b0
    BNE done
    LDA $bf00
    CMP #$b1
    BNE done
    LDA $df00
    CMP #$b4
    BNE done
    LDA $ff00
    CMP #$b7
    BNE done

    ; --- PRG mode 3: four 8 KiB banks; $5117 stays ROM bank 7 ---
    LDA #$03
    STA $5100
    LDA #$80
    STA $5114
    LDA #$81
    STA $5115
    LDA #$82
    STA $5116
    LDA #$07
    STA $5117
    LDA $9f00
    CMP #$b0
    BNE done
    LDA $bf00
    CMP #$b1
    BNE done
    LDA $df00
    CMP #$b2
    BNE done
    LDA $ff00
    CMP #$b7
    BNE done

    ; --- PRG-RAM 64 KiB: write protection and bank $5113 ---
    LDA #$02
    STA $5102
    LDA #$01
    STA $5103
    LDA #$05
    STA $5113
    LDA #$5a
    STA $6000
    LDA #$a5
    STA $7fff
    LDA #$06
    STA $5113
    LDA $6000
    CMP #$00
    BNE done
    LDA #$05
    STA $5113
    LDA $6000
    CMP #$5a
    BNE done
    LDA $7fff
    CMP #$a5
    BNE done

    ; Wrong protect value -> writes ignored.
    LDA #$00
    STA $5102
    LDA #$11
    STA $6000
    LDA $6000
    CMP #$5a
    BNE done
    LDA #$02
    STA $5102

    ; PRG-RAM in the $8000-$DFFF window (mode 3, bit 7 clear).
    LDA #$02
    STA $5114
    LDA #$69
    STA $8000
    LDA #$80
    STA $5114
    LDA #$02
    STA $5113
    LDA $6000
    CMP #$69
    BNE done
    LDA #$03
    STA $5116
    LDA #$a5
    STA $c000
    LDA #$82
    STA $5116
    LDA #$03
    STA $5113
    LDA $6000
    CMP #$a5
    BNE done
    LDA #$00
    STA $5113

    ; --- CHR mode 0: 8 KiB from $5127 (set A) ---
    LDA #$00
    STA $5101
    LDA #$01
    STA $5127
    LDX #$03
    LDY #$ff
    JSR readPpuAt
    CMP #$88
    BNE done
    LDA #$00
    STA $5127
    LDX #$03
    LDY #$ff
    JSR readPpuAt
    CMP #$80
    BNE done

    ; --- CHR mode 1: 4 KiB from $5123 ---
    LDA #$01
    STA $5101
    LDA #$02
    STA $5123
    LDX #$03
    LDY #$ff
    JSR readPpuAt
    CMP #$88
    BNE done

    ; --- CHR mode 2: 2 KiB from $5121, bit 8 from $5130.0 ---
    LDA #$02
    STA $5101
    LDA #$00
    STA $5130
    LDA #$05
    STA $5121
    LDX #$03
    LDY #$ff
    JSR readPpuAt
    CMP #$8a
    BNE done

    ; --- CHR mode 3: 1 KiB from $5120, upper bits from $5130 ---
    LDA #$03
    STA $5101
    LDA #$01
    STA $5130
    LDA #$05
    STA $5120
    LDX #$03
    LDY #$ff
    JSR readPpuAt
    CMP #$85
    BNE done
    LDA #$00
    STA $5130

    ; --- ExRAM 1 KiB CPU access: mode 2 read/write, mode 3 read-only ---
    LDA #$02
    STA $5104
    LDA #$12
    STA $5c00
    LDA #$34
    STA $5fff
    LDA $5c00
    CMP #$12
    BNE done
    LDA $5fff
    CMP #$34
    BNE done
    LDA #$03
    STA $5104
    LDA #$99
    STA $5c00
    LDA $5c00
    CMP #$12
    BNE done

    LDA #$01
    STA pass1

done:
    LDA #$d0
    STA final
loop:
    JMP loop
irq:
    RTI

${ppuHelpers()}
paletteData:
${paletteBytes()}
.org $FFFA
    .word reset, reset, irq
`;
}

export function buildMmc5MemoryRom() {
  const prg = makePrgWithCode(64 * 1024, sourceMemory());
  const chr = buildChrSolid(64);
  return makeNes2(prg, chr, 5, 0, { prgRamShift: 10 });
}

/* --- 2. Nametables, extended attributes, fill mode ----------------------- */

function sourceNametables() {
  return `
.equ magic  $00
.equ pass1  $01
.equ final  $0f
.equ tmp    $10

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA final
    LDA #$5e
    STA magic

    ; Nametable map: page 0 CIRAM0, page 1 CIRAM1, page 2 ExRAM,
    ; page 3 fill mode = %11 10 01 00 = $E4.
    LDA #$e4
    STA $5105
    LDA #$5a
    STA $5106
    LDA #$02
    STA $5107
    LDA #$00
    STA $5104

    LDA #$11
    LDX #$20
    LDY #$00
    JSR ppuWriteAt
    LDA #$22
    LDX #$24
    LDY #$00
    JSR ppuWriteAt
    LDA #$33
    LDX #$28
    LDY #$00
    JSR ppuWriteAt
    LDA #$77
    LDX #$2c
    LDY #$00
    JSR ppuWriteAt

    LDX #$20
    LDY #$00
    JSR readPpuAt
    CMP #$11
    BNE done
    LDX #$24
    LDY #$00
    JSR readPpuAt
    CMP #$22
    BNE done
    LDX #$28
    LDY #$00
    JSR readPpuAt
    CMP #$33
    BNE done
    LDX #$2c
    LDY #$00
    JSR readPpuAt
    CMP #$5a
    BNE done
    LDX #$2f
    LDY #$c0
    JSR readPpuAt
    CMP #$aa
    BNE done

    ; ExRAM mode 2 sees the byte written through page 2; mode 3 can only read.
    LDA #$02
    STA $5104
    LDA $5c00
    CMP #$33
    BNE done
    LDA #$03
    STA $5104
    LDA #$aa
    STA $5c00
    LDA $5c00
    CMP #$33
    BNE done

    ; Prepare extended-attribute tile/palette bytes:
    ; offset 0: palette 2, 4 KiB bank 5; offset 1: palette 1, bank 7.
    LDA #$02
    STA $5104
    LDA #$85
    STA $5c00
    LDA #$47
    STA $5c01
    LDA #$00
    STA $5105
    JSR clearNametables
    JSR loadPalette
    ; Put tile 1 at nametable offset 1 (address $2001).
    LDA #$20
    STA $2006
    LDA #$01
    STA $2006
    LDA #$01
    STA $2007

    ; Extended attribute mode with $5130 bit 0 set.
    LDA #$01
    STA $5130
    LDA #$01
    STA $5104
    LDA #$00
    STA $2000
    STA $2005
    STA $2005
    LDA #$0a
    STA $2001

    LDA #$01
    STA pass1

done:
    LDA #$d0
    STA final
loop:
    JMP loop
irq:
    RTI

${ppuHelpers()}
paletteData:
${paletteBytes()}
.org $FFFA
    .word reset, reset, irq
`;
}

export function buildMmc5NametablesRom() {
  const prg = makePrgWithCode(32 * 1024, sourceNametables());
  const chr = buildChrSolid(64);
  return makeNes2(prg, chr, 5, 0);
}

/* --- 3. 8x16 sprites, vertical split, split scroll ------------------------ */

function sourceGraphics() {
  return `
.equ magic  $00
.equ pass1  $01
.equ final  $0f

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA final
    LDA #$5e
    STA magic

    ; CHR mode 3 (1 KiB): $5120-$5127 for sprites and $5128-$512B for
    ; background when 8x16 sprites are active.
    LDA #$03
    STA $5101
    LDA #$00
    STA $5130
    LDA #$01
    STA $5120
    LDA #$02
    STA $5121
    LDA #$05
    STA $5122
    LDA #$00
    STA $5128
    STA $5129
    STA $512a
    STA $512b

    ; ExRAM mode 2: clear 1 KiB, set attribute table to palette 3, put
    ; tile 1 in row 1 columns 16-31 (visible through $5201=8).
    LDA #$02
    STA $5104
    JSR clearExram
    LDX #$00
    LDA #$ff
graphicsAttr:
    STA $5fc0,X
    INX
    CPX #$40
    BNE graphicsAttr
    LDA #$01
    LDX #$30
graphicsRow:
    STA $5c00,X
    INX
    CPX #$40
    BNE graphicsRow

    ; Right-side split at tile 16, split scroll 8, split CHR bank 2.
    LDA #$d0
    STA $5200
    LDA #$08
    STA $5201
    LDA #$02
    STA $5202
    LDA #$00
    STA $5104

    ; Normal CIRAM nametable tile 0 and palette 0 attributes.
    LDA #$00
    STA $5105
    JSR clearNametables
    JSR loadPalette

    ; OAM: park all sprites, then place three 8x16 sprites (tile $00,
    ; $40, $80) to exercise $5120/$5121/$5122 and top/bottom tile rows.
    JSR clearOam
    LDA #$00
    STA $2003
    LDX #$00
graphicsOam:
    LDA spriteData,X
    STA $2004
    INX
    CPX #$0c
    BNE graphicsOam

    LDA #$00
    STA $2005
    STA $2005
    LDA #$20
    STA $2000
    LDA #$1e
    STA $2001

    LDA #$01
    STA pass1

done:
    LDA #$d0
    STA final
loop:
    JMP loop
irq:
    RTI

spriteData:
    .byte 40, $00, 0, 20
    .byte 40, $40, 1, 50
    .byte 40, $80, 2, 80

${ppuHelpers()}
paletteData:
${paletteBytes()}
.org $FFFA
    .word reset, reset, irq
`;
}

export function buildMmc5GraphicsRom() {
  const prg = makePrgWithCode(32 * 1024, sourceGraphics());
  const chr = buildChrSolid(64);
  return makeNes2(prg, chr, 5, 0);
}

/* --- 4. Audio: pulses, frame sequencer, PCM ------------------------------- */

function sourceAudio() {
  return `
.equ magic     $00
.equ pass1     $01
.equ final     $0f
.equ statusOn  $04
.equ statusOff $05
.equ pcmFirst  $06
.equ pcmAck    $07
.equ pcmToggle $10

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA final
    STA statusOn
    STA statusOff
    STA pcmFirst
    STA pcmAck
    LDA #$5e
    STA magic

    ; Both pulse length counters: enable and load, status $5015 = 3.
    LDA #$03
    STA $5015
    LDA #$08
    STA $5003
    LDA #$08
    STA $5007
    LDA $5015
    STA statusOn
    CMP #$03
    BNE done
    LDA #$00
    STA $5015
    LDA $5015
    STA statusOff
    CMP #$00
    BNE done

    ; Final pulse configuration: both enabled and halted, $5001 ignored.
    LDA #$03
    STA $5015
    LDA #$3f
    STA $5000
    LDA #$ff
    STA $5001
    LDA #$80
    STA $5002
    LDA #$08
    STA $5003
    LDA #$7f
    STA $5004
    LDA #$40
    STA $5006
    LDA #$08
    STA $5007

    ; PCM write mode IRQ: zero write trips IRQ, leaves DAC at $80; $5010
    ; read reports and acknowledges the trip.
    LDA #$80
    STA $5010
    LDA #$80
    STA $5011
    LDA #$00
    STA $5011
    LDA $5010
    STA pcmFirst
    CMP #$80
    BNE done
    LDA $5010
    STA pcmAck
    CMP #$00
    BNE done
    LDA #$00
    STA $5010

    ; PCM read mode: a read from $8000-$BFFF updates the DAC.
    LDA #$01
    STA $5010
    LDA $8000
    LDA #$00
    STA $5010
    LDA #$80
    STA $5011
    LDA #$80
    STA pcmToggle

    LDA #$01
    STA pass1
    LDA #$d0
    STA final

audioLoop:
    LDA pcmToggle
    EOR #$40
    STA pcmToggle
    STA $5011
    LDX #$40
audioDelay:
    DEX
    BNE audioDelay
    JMP audioLoop

done:
    LDA #$d0
    STA final
doneLoop:
    JMP doneLoop
irq:
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

export function buildMmc5AudioRom() {
  const prg = makePrgWithCode(32 * 1024, sourceAudio());
  const chr = new Uint8Array(8192);
  return makeNes2(prg, chr, 5, 0);
}

/* --- 5. Scanline IRQ ----------------------------------------------------- */

function sourceIrq() {
  return `
.equ magic         $00
.equ pass1         $01
.equ statusFirst   $02
.equ statusSecond  $03
.equ irqStatus     $04
.equ final         $0f
.equ irqCount      $10
.equ frameCount    $20

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA statusFirst
    STA statusSecond
    STA irqStatus
    STA final
    STA irqCount
    STA frameCount
    LDA #$5e
    STA magic

    LDA #$80
    STA $2000         ; NMI on
    LDA #$08
    STA $2001         ; background rendering on

    ; First detect a pending flag with the IRQ output disabled.
    LDA #$03
    STA $5203
    LDA #$00
    STA $5204
pollPending:
    LDA $5204
    STA statusFirst
    AND #$80
    BEQ pollPending
    LDA $5204
    STA statusSecond
    LDA statusFirst
    CMP #$c0
    BNE done
    LDA statusSecond
    CMP #$40
    BNE done

    ; Enable scanline IRQ at target 80 and service three frames.
    LDA #$50
    STA $5203
    LDA #$80
    STA $5204
    CLI
waitIrqCount:
    LDA irqCount
    CMP #$03
    BCC waitIrqCount
    LDA irqStatus
    CMP #$c0
    BNE done
    LDA #$01
    STA pass1
    LDA #$d0
    STA final
mainLoop:
    JMP mainLoop

done:
    LDA #$d0
    STA final
doneLoop:
    JMP doneLoop

nmi:
    INC frameCount
    RTI

irq:
    PHA
    LDA $5204
    STA irqStatus
    INC irqCount
    PLA
    RTI

.org $FFFA
    .word nmi, reset, irq
`;
}

export function buildMmc5IrqRom() {
  const prg = makePrgWithCode(32 * 1024, sourceIrq());
  const chr = new Uint8Array(8192);
  return makeNes2(prg, chr, 5, 0);
}

/* --- 6. Multiplier and $5204 bit 7 read/clear ---------------------------- */

function sourceMultiplier() {
  return `
.equ magic         $00
.equ pass1         $01
.equ statusFirst   $02
.equ statusSecond  $03
.equ final         $0f
.equ low1          $04
.equ high1         $05
.equ low2          $06
.equ high2         $07
.equ tmp           $10

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA statusFirst
    STA statusSecond
    STA final
    STA low1
    STA high1
    STA low2
    STA high2
    LDA #$5e
    STA magic

    LDA #173
    STA $5205
    LDA #211
    STA $5206
    LDA $5205
    STA low1
    CMP #$97
    BNE done
    LDA $5206
    STA high1
    CMP #$8e
    BNE done

    LDA #$ff
    STA $5205
    LDA #$ff
    STA $5206
    LDA $5205
    STA low2
    CMP #$01
    BNE done
    LDA $5206
    STA high2
    CMP #$fe
    BNE done

    LDA #$00
    STA $5205
    LDA #$12
    STA $5206
    LDA $5205
    CMP #$00
    BNE done
    LDA $5206
    CMP #$00
    BNE done

    ; Keep 173*211 in the multiplier registers and exercise $5204 bit 7.
    LDA #173
    STA $5205
    LDA #211
    STA $5206
    LDA #$08
    STA $2001
    LDA #$02
    STA $5203
    LDA #$00
    STA $5204
pollPending:
    LDA $5204
    STA tmp
    AND #$80
    BEQ pollPending
    LDA $5204
    STA statusSecond
    LDA tmp
    STA statusFirst
    CMP #$c0
    BNE done
    LDA statusSecond
    CMP #$40
    BNE done

    LDA #$01
    STA pass1

done:
    LDA #$d0
    STA final
loop:
    JMP loop
irq:
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

export function buildMmc5MultiplierRom() {
  const prg = makePrgWithCode(32 * 1024, sourceMultiplier());
  const chr = new Uint8Array(8192);
  return makeNes2(prg, chr, 5, 0);
}

/* --- 7. Save-state stress ROM -------------------------------------------- */

function sourceSaveState() {
  return `
.equ magic       $00
.equ pass1       $01
.equ final       $0f
.equ frameCount  $20
.equ irqCount    $21
.equ irqStatus   $22

.org $E000
reset:
    SEI
    CLD
    LDX #$ff
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $2000
    STA $2001
    STA $4015
    STA $5015
    STA magic
    STA pass1
    STA final
    STA frameCount
    STA irqCount
    STA irqStatus
    LDA #$5e
    STA magic

    ; PRG-RAM bank 2 writable and continuously updated by the main loop.
    LDA #$02
    STA $5102
    LDA #$01
    STA $5103
    LDA #$02
    STA $5113
    LDA #$5a
    STA $6000

    ; ExRAM tile/attribute table for a right-side split.
    LDA #$02
    STA $5104
    JSR clearExram
    LDX #$00
    LDA #$ff
saveAttr:
    STA $5fc0,X
    INX
    CPX #$40
    BNE saveAttr
    LDA #$01
    LDX #$28
saveRow:
    STA $5c00,X
    INX
    CPX #$40
    BNE saveRow

    ; CHR mode 3 with independent sprite/background banks.
    LDA #$03
    STA $5101
    LDA #$00
    STA $5130
    LDA #$01
    STA $5120
    LDA #$02
    STA $5121
    LDA #$05
    STA $5122
    LDA #$00
    STA $5128
    STA $5129
    STA $512a
    STA $512b

    ; Split right at tile 8, scroll updated each NMI, CHR bank 2.
    LDA #$c8
    STA $5200
    LDA #$00
    STA $5201
    LDA #$02
    STA $5202
    LDA #$00
    STA $5104

    LDA #$00
    STA $5105
    JSR clearNametables
    JSR loadPalette
    JSR clearOam

    ; Audio: both pulses, PCM DAC non-zero.
    LDA #$03
    STA $5015
    LDA #$3f
    STA $5000
    LDA #$c0
    STA $5002
    LDA #$08
    STA $5003
    LDA #$7f
    STA $5004
    LDA #$80
    STA $5006
    LDA #$08
    STA $5007
    LDA #$00
    STA $5010
    LDA #$80
    STA $5011

    ; Scanline IRQ every frame, NMI active, 8x16 sprites.
    LDA #$3c
    STA $5203
    LDA #$80
    STA $5204
    LDA #$00
    STA $2005
    STA $2005
    LDA #$a0
    STA $2000
    LDA #$1e
    STA $2001
    CLI
    LDA #$01
    STA pass1

mainLoop:
    INC $6000
    JMP mainLoop

nmi:
    PHA
    INC frameCount
    LDA frameCount
    AND #$0f
    STA $5201
    LDA frameCount
    AND #$01
    ORA #$02
    STA $5202
    PLA
    RTI

irq:
    PHA
    LDA $5204
    STA irqStatus
    INC irqCount
    LDA frameCount
    AND #$3f
    ORA #$80
    STA $5011
    LDA irqCount
    CMP #$03
    BCC irqDone
    LDA #$d0
    STA final
irqDone:
    PLA
    RTI

done:
    LDA #$d0
    STA final
doneLoop:
    JMP doneLoop

${ppuHelpers()}
paletteData:
${paletteBytes()}
.org $FFFA
    .word nmi, reset, irq
`;
}

export function buildMmc5SaveStateRom() {
  const prg = makePrgWithCode(64 * 1024, sourceSaveState());
  const chr = buildChrSolid(64);
  return makeNes2(prg, chr, 5, 0, { prgRamShift: 10 });
}

export const ROUND33_ROMS = [
  ['polycore-mmc5-memory.nes', buildMmc5MemoryRom],
  ['polycore-mmc5-nametables.nes', buildMmc5NametablesRom],
  ['polycore-mmc5-graphics.nes', buildMmc5GraphicsRom],
  ['polycore-mmc5-audio.nes', buildMmc5AudioRom],
  ['polycore-mmc5-irq.nes', buildMmc5IrqRom],
  ['polycore-mmc5-multiplier.nes', buildMmc5MultiplierRom],
  ['polycore-mmc5-savestate.nes', buildMmc5SaveStateRom],
];

export const ROUND33_ROM_FILES = Object.freeze(ROUND33_ROMS.map(([name]) => name));
