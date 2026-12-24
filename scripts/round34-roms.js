/**
 * PolyCore Round 34 - MMC5 ExRAM arbitration and split-scroll measurement ROMs.
 *
 * Two NES 2.0 MMC5 (submapper 0) ROMs:
 * - polycore-mmc5-exram-arbitration.nes
 *     Runs CPU ExRAM writes against PPU attribute fetches in modes 0 and 2.
 *     Mode 0 uses single writes (CPU wins: writes persist). Mode 2 uses a
 *     read-modify-write increment loop (PPU wins: same-dot conflicts revert
 *     the write, so increment losses are visible in mode2Result). The screen
 *     backdrop is green on the display phase when the expected rule result
 *     occurred, red when it did not.
 * - polycore-mmc5-split.nes
 *     Steps through a table of 10 split configurations (right/left, threshold
 *     T=0/1/8/16/31, fine X 0/3/5/7, coarse X 64, split scroll wrap 239/240)
 *     and exposes the active config index in RAM. Normal CIRAM tiles are red;
 *     split tiles use ExRAM palette 1 and alternate three colours by row%3.
 *
 * All ROMs are original homebrew generated with the local 6502 assembler.
 */
import { assemble6502 } from './asm6502.js';

const PALETTE_BYTES = Object.freeze([
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x27, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
  0x0f, 0x16, 0x2a, 0x12,
]);

export const ROUND34_SPLIT_CONFIGS = Object.freeze([
  Object.freeze({ scx: 0, right: true, threshold: 16, scroll: 0, bank: 1 }),
  Object.freeze({ scx: 3, right: true, threshold: 8, scroll: 1, bank: 1 }),
  Object.freeze({ scx: 0, right: false, threshold: 8, scroll: 2, bank: 1 }),
  Object.freeze({ scx: 5, right: false, threshold: 16, scroll: 239, bank: 1 }),
  Object.freeze({ scx: 7, right: true, threshold: 1, scroll: 0, bank: 1 }),
  Object.freeze({ scx: 0, right: false, threshold: 31, scroll: 8, bank: 1 }),
  Object.freeze({ scx: 0, right: true, threshold: 0, scroll: 8, bank: 1 }),
  Object.freeze({ scx: 64, right: true, threshold: 16, scroll: 0, bank: 1 }),
  Object.freeze({ scx: 0, right: false, threshold: 16, scroll: 239, bank: 1 }),
  Object.freeze({ scx: 2, right: true, threshold: 8, scroll: 239, bank: 1 }),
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
 * 64 KiB CHR image: every 1 KiB bank fills all tiles with solid colour
 * derived from (bank + tile) % 3. Tile 0 in bank 0 is colour 1 (normal CIRAM),
 * bank 1 tiles 0/1/2 are colours 2/3/1 (split region with ExRAM palette 1).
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

function hexByte(value) {
  return `$${value.toString(16).padStart(2, '0')}`;
}

function formatByteTable(label, bytes) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = Array.from(bytes.slice(i, i + 16)).map(hexByte).join(', ');
    lines.push(`    .byte ${chunk}`);
  }
  return `${label}:\n${lines.join('\n')}`;
}

function formatPalette() {
  const lines = [];
  for (let i = 0; i < PALETTE_BYTES.length; i += 16) {
    lines.push(`    .byte ${PALETTE_BYTES.slice(i, i + 16).map(hexByte).join(', ')}`);
  }
  return lines.join('\n');
}

/* --- 1. ExRAM arbitration ------------------------------------------------ */

export function buildMmc5ArbitrationRom() {
  const source = `
.equ magic      $00
.equ pass       $01
.equ final      $0f
.equ frameNo    $10
.equ state      $11
.equ action     $12
.equ nmiFlag    $13
.equ colorTmp   $14
.equ mode0Res   $20
.equ mode2Res   $21
.equ mode0Runs  $22
.equ mode2Runs  $23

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
    STA final
    STA mode0Res
    STA mode2Res
    STA mode0Runs
    STA mode2Runs
    STA frameNo
    STA state
    STA action
    STA nmiFlag
    LDA #$5e
    STA magic
    LDA #$01
    STA pass

    ; Clear CIRAM nametable 0/attributes with all nametables mapped to it.
    LDA #$20
    STA $2006
    LDA #$00
    STA $2006
    LDY #$04
    LDX #$00
    LDA #$00
clearNt:
    STA $2007
    INX
    BNE clearNt
    DEY
    BNE clearNt

    ; Clear ExRAM in mode 2 and map nametable 0 to ExRAM (source 2).
    LDA #$02
    STA $5104
    LDX #$00
    LDA #$00
clearEx:
    STA $5c00,X
    STA $5d00,X
    STA $5e00,X
    STA $5f00,X
    INX
    BNE clearEx
    LDA #$02
    STA $5105

    ; Palette: backdrop $0F, palette 0/1 colour 1 values for the result screen.
    LDA #$3f
    STA $2006
    LDA #$00
    STA $2006
    LDA #$0f
    LDX #$20
palLoop:
    STA $2007
    DEX
    BNE palLoop

    LDA #$80
    STA $2000
    LDA #$0a
    STA $2001

main:
    LDA nmiFlag
    BEQ main
    LDA #$00
    STA nmiFlag
    LDA action
    BEQ main
    CMP #$01
    BEQ doMode0
    JMP doMode2

doMode0:
    ; Clear the target attribute byte while rendering is in vblank.
    LDA #$02
    STA $5104
    LDA #$00
    STA $5fc0
    JSR delayVisible
    LDA #$00
    STA $5104
    ; 512 single writes to ExRAM $5FC0 (attribute byte for the top-left
    ; quadrant, fetched by the PPU during scanlines 0-31).
    LDY #$02
    LDA #$55
m0Outer:
    LDX #$00
m0Inner:
    STA $5fc0
    NOP
    STA $5fc0
    DEX
    BNE m0Inner
    DEY
    BNE m0Outer
    ; Read ExRAM back in mode 2: CPU-wins leaves $55 in place.
    LDA #$02
    STA $5104
    LDA $5fc0
    STA mode0Res
    INC mode0Runs
    LDA #$d0
    STA final
    JMP main

doMode2:
    LDA #$02
    STA $5104
    LDA #$00
    STA $5fc0
    JSR delayVisible
    ; 512 read-modify-write increments. In mode 2 a same-dot PPU read wins
    ; and reverts the write, so each collision loses one increment.
    LDY #$02
m2Outer:
    LDX #$00
m2Inner:
    LDA $5fc0
    CLC
    ADC #$01
    STA $5fc0
    DEX
    BNE m2Inner
    DEY
    BNE m2Outer
    LDA $5fc0
    STA mode2Res
    INC mode2Runs
    LDA #$d0
    STA final
    JMP main

; Delay from NMI/vblank start past the 20 vblank scanlines into visible
; scanline 2-3 (~2560 CPU cycles).
delayVisible:
    LDY #$02
dOuter:
    LDX #$00
dInner:
    DEX
    BNE dInner
    DEY
    BNE dOuter
    RTS

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA
    INC frameNo
    LDA frameNo
    AND #$03
    STA state
    LDA #$00
    STA action
    CMP state
    BEQ st0
    LDA state
    CMP #$01
    BEQ st1
    CMP #$02
    BEQ st2
    ; state 3: display mode 2 result
    LDA #$16
    LDX mode2Res
    BEQ stColor
    LDA #$2a
    JMP stColor
st1:
    ; state 1: display mode 0 result
    LDA #$16
    LDX mode0Res
    CPX #$55
    BNE stColor
    LDA #$2a
    JMP stColor
st0:
    LDA #$01
    STA action
    LDA #$0f
    JMP stColor
st2:
    LDA #$02
    STA action
    LDA #$0f
stColor:
    STA colorTmp
    LDA #$3f
    STA $2006
    LDA #$00
    STA $2006
    LDA colorTmp
    STA $2007
    LDA #$00
    STA $2005
    STA $2005
    LDA #$80
    STA $2000
    LDA #$0a
    STA $2001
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

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;
  const prg = makePrgWithCode(32 * 1024, source);
  const chr = new Uint8Array(8 * 1024);
  return makeNes2(prg, chr, 5, 0);
}

/* --- 2. Split-scroll measurement ---------------------------------------- */

export function buildMmc5SplitRom() {
  const exramInit = new Uint8Array(1024);
  for (let index = 0; index < 960; index++) {
    exramInit[index] = ((index >> 5) % 3);
  }
  for (let index = 960; index < 1024; index++) exramInit[index] = 0x55;
  const exramPages = [0, 1, 2, 3].map((page) => formatByteTable(`exramPage${page}`, exramInit.slice(page * 256, page * 256 + 256)));
  const scxTable = ROUND34_SPLIT_CONFIGS.map((config) => config.scx);
  const ctrlTable = ROUND34_SPLIT_CONFIGS.map((config) => 0x80 | (config.right ? 0x40 : 0x00) | (config.threshold & 0x1f));
  const scrollTable = ROUND34_SPLIT_CONFIGS.map((config) => config.scroll);
  const bankTable = ROUND34_SPLIT_CONFIGS.map((config) => config.bank);
  const source = `
.equ magic      $00
.equ pass       $01
.equ shownCfg   $02
.equ final      $0f
.equ cfgIdx     $10
.equ frameNo    $11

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
    STA final
    STA cfgIdx
    STA frameNo
    LDA #$5e
    STA magic
    LDA #$01
    STA pass

    ; Map all nametables to CIRAM and clear nametable 0 + attributes.
    LDA #$00
    STA $5105
    LDA #$20
    STA $2006
    LDA #$00
    STA $2006
    LDY #$04
    LDX #$00
    LDA #$00
clearNt:
    STA $2007
    INX
    BNE clearNt
    DEY
    BNE clearNt

    ; Copy the 1 KiB ExRAM image (tile = row%3, attrs = $55 palette 1).
    LDA #$02
    STA $5104
    LDX #$00
copy0:
    LDA exramPage0,X
    STA $5c00,X
    INX
    BNE copy0
copy1:
    LDA exramPage1,X
    STA $5d00,X
    INX
    BNE copy1
copy2:
    LDA exramPage2,X
    STA $5e00,X
    INX
    BNE copy2
copy3:
    LDA exramPage3,X
    STA $5f00,X
    INX
    BNE copy3
    LDA #$00
    STA $5104
    ; CHR mode 0: $5127 selects the 8 KiB background bank (identity 0).
    STA $5101
    STA $5127

    ; Load the 32-byte palette: palette 0 normal, palette 1 split.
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

    LDA #$80
    STA $2000
    LDA #$0a
    STA $2001
    LDA #$d0
    STA final

main:
    JMP main

nmi:
    PHA
    TXA
    PHA
    TYA
    PHA
    INC frameNo
    LDX cfgIdx
    LDA scxTable,X
    STA $2005
    LDA ctrlTable,X
    STA $5200
    LDA scrollTable,X
    STA $5201
    LDA bankTable,X
    STA $5202
    LDA #$00
    STA $2005
    LDA #$80
    STA $2000
    LDA #$0a
    STA $2001
    STX shownCfg
    LDA frameNo
    AND #$01
    BNE noAdvance
    INX
    CPX #${ROUND34_SPLIT_CONFIGS.length}
    BNE noWrap
    LDX #$00
noWrap:
    STX cfgIdx
noAdvance:
    PLA
    TAY
    PLA
    TAX
    PLA
    RTI

irq:
    RTI

scxTable:
    .byte ${scxTable.map(hexByte).join(', ')}
ctrlTable:
    .byte ${ctrlTable.map(hexByte).join(', ')}
scrollTable:
    .byte ${scrollTable.map(hexByte).join(', ')}
bankTable:
    .byte ${bankTable.map(hexByte).join(', ')}
paletteData:
${formatPalette()}
${exramPages.join('\n')}

.org $FFFA
    .word nmi
    .word reset
    .word irq
`;
  const prg = makePrgWithCode(32 * 1024, source);
  const chr = buildChrSolid(64);
  return makeNes2(prg, chr, 5, 0);
}

export const ROUND34_ROMS = [
  ['polycore-mmc5-exram-arbitration.nes', buildMmc5ArbitrationRom],
  ['polycore-mmc5-split.nes', buildMmc5SplitRom],
];

export const ROUND34_ROM_FILES = Object.freeze(ROUND34_ROMS.map(([name]) => name));
