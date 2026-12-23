/**
 * Round 28 test ROM builders for the multicart mapper group
 * (240, 241, 243, 244, 247, 248, 252, 253 and 255).
 *
 * Every ROM is original homebrew generated with the local 6502 assembler.
 * All ROMs use the common marker layout: $00 = $5E magic, one $01 pass byte
 * per check, and a final $D0 marker in the next zero-page byte.
 */
import { assemble6502 } from './asm6502.js';

function buildInesRom(prg, chr, mapper, mirroringVertical = true) {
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

function fillBanks(length, unitSize, baseByte) {
  if (length % unitSize !== 0) throw new Error('length must be a multiple of the unit size');
  const bytes = new Uint8Array(length);
  const banks = length / unitSize;
  for (let bank = 0; bank < banks; bank++) {
    bytes.fill((baseByte + bank) & 0xff, bank * unitSize, (bank + 1) * unitSize);
  }
  return bytes;
}

function assembleAt(source, origin) {
  const { image } = assemble6502(source, { origin, fill: 0xff });
  return image;
}

function prologue() {
  return `reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$40
    STA $4017
    LDA #$00
    STA $4016
    LDA #$5e
    STA $00
`;
}

function ending(finalMarker) {
  return `done:
    LDA #$d0
    STA $${finalMarker.toString(16).padStart(2, '0')}
loop:
    JMP loop

.org $FFFA
    .word reset, reset, reset
`;
}

const PPU_READ_CHR0 = `    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
`;

const PPU_WRITE_WINDOW = (high, low) => `    LDA #$${high.toString(16).padStart(2, '0')}
    STA $2006
    LDA #$${low.toString(16).padStart(2, '0')}
    STA $2006
    LDA #$5a
    STA $2007
    LDA #$${high.toString(16).padStart(2, '0')}
    STA $2006
    LDA #$${low.toString(16).padStart(2, '0')}
    STA $2006
    LDA $2007
    LDA $2007
`;

function source240() {
  return `
${prologue()}
    ; mask A ($4800): value $10 -> PRG bank 1, CHR bank 0
    LDA #$10
    STA $4800
    LDA $8100
    CMP #$41
    BNE done
    LDA #$01
    STA $01
    ; mask B ($4100): value $20 -> PRG bank 2
    LDA #$20
    STA $4100
    LDA $8100
    CMP #$42
    BNE done
    LDA #$01
    STA $02
    ; PRG RAM at $6000-$7FFF
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE done
    LDA #$01
    STA $03
${ending(4)}`;
}

function source241() {
  return `
${prologue()}
    LDA #$01
    STA $8000
    LDA $8100
    CMP #$41
    BNE done
    LDA #$01
    STA $01
    LDA #$02
    STA $8000
    LDA $8100
    CMP #$42
    BNE done
    LDA #$01
    STA $02
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE done
    LDA #$01
    STA $03
${ending(4)}`;
}

function source243() {
  return `
${prologue()}
    ; register 0 is plain storage and readable through the data port
    LDA #$00
    STA $4100
    LDA #$05
    STA $4101
    LDA #$00
    STA $4100
    LDA $4101
    CMP #$05
    BNE done
    LDA #$01
    STA $01
    ; R5 = 1 -> PRG 32 KiB bank 1
    LDA #$05
    STA $4100
    LDA #$01
    STA $4101
    LDA $8100
    CMP #$41
    BNE done
    LDA #$01
    STA $02
${ending(3)}`;
}

function source244() {
  return `
${prologue()}
    ; value $01: PRG LUT [0][1] -> 32 KiB bank 1
    LDA #$01
    STA $8000
    LDA $8100
    CMP #$41
    BNE done
    LDA #$01
    STA $01
    ; value $09: bit 3 set -> CHR LUT [0][1] -> CHR bank 1
    LDA #$09
    STA $8000
${PPU_READ_CHR0}    CMP #$81
    BNE done
    LDA #$01
    STA $02
${ending(3)}`;
}

function sourceMulticartSimple() {
  return `
${prologue()}
    ; low nibble 1 = PRG bank 1, high nibble 1 = CHR bank 1
    LDA #$11
    STA $8000
    LDA $8100
    CMP #$41
    BNE done
    LDA #$01
    STA $01
${PPU_READ_CHR0}    CMP #$81
    BNE done
    LDA #$01
    STA $02
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE done
    LDA #$01
    STA $03
${ending(4)}`;
}

function sourceWaixingVrc4(windowHigh) {
  return `
${prologue()}
    ; VRC4e: $8000 writes PRG register 0; select 8 KiB bank 3
    LDA #$03
    STA $8000
    LDA $8100
    CMP #$43
    BNE done
    LDA #$01
    STA $01
    ; enable PRG RAM via canonical $9002 = $9008 (bit 0)
    LDA #$01
    STA $9008
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE done
    LDA #$01
    STA $02
    ; internal 1 KiB CHR RAM window at $${windowHigh.toString(16)}10
${PPU_WRITE_WINDOW(windowHigh, 0x10)}    CMP #$5a
    BNE done
    LDA #$01
    STA $03
    ; CHR ROM bank 1: $B000 low nibble 1, $B004 high nibble 0
    LDA #$01
    STA $B000
    LDA #$00
    STA $B004
${PPU_READ_CHR0}    CMP #$81
    BNE done
    LDA #$01
    STA $04
${ending(5)}`;
}

function source255() {
  return `
${prologue()}
    ; address latch $8081: B=0, M=0, Z=0, P=1 (32 KiB bank 1), CHR bank 1
    LDA #$00
    STA $8081
    LDA $8100
    CMP #$42
    BNE done
    LDA #$01
    STA $01
${PPU_READ_CHR0}    CMP #$81
    BNE done
    LDA #$01
    STA $02
${ending(3)}`;
}

function bankedCodePrg({ banks32k, source }) {
  const prg = fillBanks(banks32k * 32768, 32768, 0x40);
  const image = assembleAt(source, 0xc000);
  for (let bank = 0; bank < banks32k; bank++) {
    prg.set(image, bank * 32768 + 0x4000);
  }
  return prg;
}

function bankedChrPrg({ banks8k, source, codeBank = banks8k - 1 }) {
  const prg = fillBanks(banks8k * 8192, 8192, 0x40);
  const image = assembleAt(source, 0xe000);
  prg.set(image, codeBank * 8192);
  return prg;
}

export function buildMapper240Rom() {
  const prg = bankedCodePrg({ banks32k: 4, source: source240() });
  return buildInesRom(prg, new Uint8Array(0), 240, true);
}

export function buildMapper241Rom() {
  const prg = bankedCodePrg({ banks32k: 4, source: source241() });
  return buildInesRom(prg, new Uint8Array(0), 241, true);
}

export function buildMapper243Rom() {
  const prg = bankedCodePrg({ banks32k: 4, source: source243() });
  const chr = fillBanks(16 * 8192, 8192, 0x80);
  return buildInesRom(prg, chr, 243, true);
}

export function buildMapper244Rom() {
  const prg = bankedCodePrg({ banks32k: 4, source: source244() });
  const chr = fillBanks(8 * 8192, 8192, 0x80);
  return buildInesRom(prg, chr, 244, true);
}

export function buildMapper247Rom() {
  const prg = bankedCodePrg({ banks32k: 4, source: sourceMulticartSimple() });
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  return buildInesRom(prg, chr, 247, true);
}

export function buildMapper248Rom() {
  const prg = bankedCodePrg({ banks32k: 4, source: sourceMulticartSimple() });
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  return buildInesRom(prg, chr, 248, true);
}

export function buildMapper252Rom() {
  const prg = bankedChrPrg({ banks8k: 16, source: sourceWaixingVrc4(0x1c) });
  const chr = fillBanks(64 * 1024, 1024, 0x80);
  return buildInesRom(prg, chr, 252, true);
}

export function buildMapper253Rom() {
  const prg = bankedChrPrg({ banks8k: 16, source: sourceWaixingVrc4(0x14) });
  const chr = fillBanks(64 * 1024, 1024, 0x80);
  return buildInesRom(prg, chr, 253, true);
}

export function buildMapper255Rom() {
  const prg = fillBanks(8 * 16384, 16384, 0x40);
  const image = assembleAt(source255(), 0xc000);
  for (const bank of [1, 3, 5, 7]) prg.set(image, bank * 16384);
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  return buildInesRom(prg, chr, 255, true);
}

export const ROUND28_MULTICART_ROMS = [
  ['polycore-mapper240.nes', buildMapper240Rom],
  ['polycore-mapper241.nes', buildMapper241Rom],
  ['polycore-mapper243.nes', buildMapper243Rom],
  ['polycore-mapper244.nes', buildMapper244Rom],
  ['polycore-mapper247.nes', buildMapper247Rom],
  ['polycore-mapper248.nes', buildMapper248Rom],
  ['polycore-mapper252.nes', buildMapper252Rom],
  ['polycore-mapper253.nes', buildMapper253Rom],
  ['polycore-mapper255.nes', buildMapper255Rom],
];
