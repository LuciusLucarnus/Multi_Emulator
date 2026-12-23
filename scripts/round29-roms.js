/**
 * PolyCore Round 29 test ROM builders.
 *
 * - polycore-mapper115.nes: Kasheng SFC (mapper 115) MMC3/NROM modes, PRG
 *   A18, CHR A18, solder-pad read and PRG RAM. The same image is used for
 *   mapper 248, which is the documented bad duplicate of mapper 115.
 * - polycore-mapper90b.nes: J.Y. Company ASIC $D003 outer PRG/CHR bits,
 *   256/512 KiB outer CHR modes, MMC4-like CHR latches, PRG mode 3 bank
 *   reversal and the down-counting IRQ prescaler with pending retention.
 * - polycore-mapper255-ram.nes: 74'670 4x4-bit RAM on mapper 255.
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
  return source.replace(/^(\s*)(BNE|BEQ) done$/gm, (_, indent, op) => {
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
    STA magic
${clears}
    LDA #$5e
    STA magic
`;
}

function ending(finalMarker) {
  return `done:
    LDA #$d0
    STA $${finalMarker.toString(16).padStart(2, '0')}
loop:
    JMP loop
irq:
    RTI

.org $FFFA
    .word reset, reset, irq
`;
}

/** Source for the Kasheng SFC (mapper 115 / 248) self-test. */
function source115() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ pass4  $04
.equ pass5  $05
.equ final  $06
.equ tmp    $10

.org $E000
${prologue(5)}
    ; --- pass1: MMC3 mode, PRG A18 via $6000 bit 5 ---
    LDA #$00
    STA $6000
    STA $8000        ; R0
    LDA #$01
    STA $8001        ; R6 (selected via bank select 6 below)
    LDA #$06
    STA $8000
    LDA #$01
    STA $8001        ; R6 = 1
    LDA #$07
    STA $8000
    LDA #$02
    STA $8001        ; R7 = 2
    LDA $8500
    CMP #$01
    BNE done
    LDA $A500
    CMP #$02
    BNE done
    LDA $C500        ; fixed second-to-last bank of half 0 = bank 30
    CMP #$1e
    BNE done
    LDA $E500        ; fixed last bank of half 0 = bank 31
    CMP #$1f
    BNE done
    LDA #$20         ; PRG A18 = 1
    STA $6000
    LDA $8500
    CMP #$21         ; bank 33
    BNE done
    LDA $C500        ; fixed bank 62
    CMP #$3e
    BNE done
    LDA $E500        ; fixed bank 63
    CMP #$3f
    BNE done
    LDA #$00
    STA $6000
    LDA $8500
    CMP #$01
    BNE done
    LDA #$01
    STA pass1

    ; --- pass2: NROM-128 bank selection (M=1, N=0, PPP=1, p=0) ---
    LDA #$82         ; 16 KiB bank 2 -> 8 KiB banks 4/5 mirrored
    STA $6000
    LDA $8500
    CMP #$04
    BNE done
    LDA $C500
    CMP #$04
    BNE done
    LDA #$01
    STA pass2

    ; --- pass3: NROM-256 with CPU A14 and PRG A18 ---
    LDA #$90         ; M=1, N=1, PPP=0, p=0, A18=0
    STA $6000
    LDA $8500
    CMP #$00
    BNE done
    LDA $C500
    CMP #$02
    BNE done
    LDA #$B0         ; M=1, N=1, A18=1
    STA $6000
    LDA $8500
    CMP #$20         ; bank 32
    BNE done
    LDA $C500
    CMP #$22         ; bank 34
    BNE done
    LDA #$00
    STA $6000
    LDA #$01
    STA pass3

    ; --- pass4: CHR A18 via $6001 (1 KiB MMC3 CHR mode) ---
    LDA #$82         ; bank select: invert + register 2
    STA $8000
    LDA #$05
    STA $8001        ; R2 = 1 KiB bank 5
    LDA #$00
    STA $6001
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$05
    BNE done
    LDA $2007
    CMP #$00
    BNE done
    LDA #$01
    STA $6001
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$05
    BNE done
    LDA $2007
    CMP #$01
    BNE done
    LDA #$00
    STA $6001
    LDA #$01
    STA pass4

    ; --- pass5: $6000-$7FFF is entirely register mirrors (mask $E003) ---
    LDA #$20         ; mirrored $6000 (A1-A0 = 0): PRG A18 = 1
    STA $6ab8
    LDA $8500
    CMP #$21
    BNE done
    LDA #$00
    STA $6000
    LDA $8500
    CMP #$01
    BNE done
    LDA $6ffe         ; mirrored $6002: solder pads = 0
    CMP #$00
    BNE done
    LDA #$01
    STA pass5
${ending(6)}`;
}

/** Build the Kasheng SFC test ROM for mapper 115 or its alias 248. */
export function buildKashengRom(mapperId = 115) {
  const image = assembleAt(source115(), 0xe000);
  const prg = new Uint8Array(0x80000); // 64 x 8 KiB banks
  prg.fill(0xff);
  for (let bank = 0; bank < 64; bank++) {
    prg.set(image, bank * 0x2000);
    prg[bank * 0x2000 + 0x500] = bank;
  }
  const chr = new Uint8Array(0x80000); // 512 x 1 KiB banks
  for (let bank = 0; bank < 512; bank++) {
    chr.fill(0xff, bank * 0x400, (bank + 1) * 0x400);
    chr[bank * 0x400] = bank & 0xff;
    chr[bank * 0x400 + 1] = (bank >> 8) & 0x01;
  }
  return makeInes(prg, chr, mapperId, { mirroringVertical: true });
}

export function buildMapper115Rom() {
  return buildKashengRom(115);
}

export function buildMapper248Rom() {
  return buildKashengRom(248);
}

/** Source for the Round 29 J.Y. Company ASIC (mapper 90) self-test. */
function source90b() {
  return `
.equ magic    $00
.equ pass1    $01
.equ pass2    $02
.equ pass3    $03
.equ pass4    $04
.equ pass5    $05
.equ final    $06
.equ tmp      $10
.equ irqCount $11

.org $E000
${prologue(5)}
    ; --- pass1: $D003 PP bits (PRG A19-A20) ---
    LDA #$06         ; PRG mode 2 (8 KiB), switchable last
    STA $D000
    LDA #$00
    STA $8000
    STA $8001
    STA $8002
    STA $8003
    LDA $8400
    CMP #$00
    BNE done
    LDA #$02         ; PP=1 -> outer 512 KiB block 1 -> bank 64
    STA $D003
    LDA $8400
    CMP #$40
    BNE done
    LDA #$00
    STA $D003
    LDA $8400
    CMP #$00
    BNE done
    LDA #$01
    STA pass1

    ; --- pass2: 256 KiB outer CHR mode (D003 L=0, C=1), $A000 ignored ---
    LDA #$02         ; PRG 8K fixed last, CHR 8K
    STA $D000
    LDA #$01         ; C=1 -> outer CHR block 1
    STA $D003
    LDA #$03
    STA $9000        ; 8 KiB bank 3
    LDA #$01
    STA $A000        ; ignored in 256 KiB mode
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007        ; dummy
    LDA $2007        ; low byte: (3 & 0x1f) << 3 = 24
    CMP #$18
    BNE done
    LDA $2007        ; high bit from C = 1
    CMP #$01
    BNE done
    LDA #$01
    STA pass2

    ; --- pass3: 512 KiB outer CHR mode (L=1): chrLow | chrHigh << 8 ---
    LDA #$20         ; L=1, C ignored
    STA $D003
    LDA #$03
    STA $9000
    LDA #$01
    STA $A000
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$03
    BNE done
    LDA $2007
    CMP #$01
    BNE done
    LDA #$01
    STA pass3

    ; --- pass4: MMC4-like CHR latches in 4 KiB mode ---
    LDA #$80         ; M=1, L=0, outer CHR block 0
    STA $D003
    LDA #$0A         ; PRG 8K fixed last, CHR mode 1 (4 KiB)
    STA $D000
    LDA #$00
    STA $A000
    STA $A001
    STA $A002
    STA $A004
    STA $A006
    LDA #$00
    STA $9000        ; pair 0 -> 4 KiB bank 0 (1 KiB bank 0)
    LDA #$02
    STA $9002        ; pair 2 -> 1 KiB bank 8
    LDA #$04
    STA $9004        ; pair 4 -> 1 KiB bank 16
    LDA #$06
    STA $9006        ; pair 6 -> 1 KiB bank 24
    ; lower half initially pair 0 -> marker low byte 0
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$00
    BNE done
    ; upper half starts with latch 1 (pair 6) -> marker low byte 24
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$18
    BNE done
    ; trigger lower latch to 1 with a read at $0FE8
    LDA #$0F
    STA $2006
    LDA #$E8
    STA $2006
    LDA $2007
    ; trigger upper latch to 0 with a read at $1FD8
    LDA #$1F
    STA $2006
    LDA #$D8
    STA $2006
    LDA $2007
    ; lower half now pair 2 -> marker low byte 8
    LDA #$00
    STA $2006
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$08
    BNE done
    ; upper half now pair 4 -> marker low byte 16
    LDA #$10
    STA $2006
    LDA #$00
    STA $2006
    LDA $2007
    LDA $2007
    CMP #$10
    BNE done
    LDA #$01
    STA pass4

    ; --- pass5: down-counting prescaler and pending retention on $C003 ---
    LDA #$00
    STA irqCount
    STA $C002        ; disable + reset
    STA $C006        ; XOR = 0
    LDA #$02
    STA $C004        ; prescaler = 2
    LDA #$01
    STA $C005        ; counter = 1
    LDA #$84         ; DD=2 (down), mask 7, source 0 (CPU M2)
    STA $C001
    LDA #$01
    STA $C003        ; enable
    CLI
    LDX #$20
wait1:
    NOP
    DEX
    BNE wait1
    SEI
    LDA irqCount
    BEQ done
    ; Second run: let IRQ become pending while masked, rewrite $C003=1
    ; (must not clear pending), then unmask and expect a second IRQ.
    LDA #$02
    STA $C004
    LDA #$01
    STA $C005
    LDA #$84
    STA $C001
    LDA #$01
    STA $C003
    LDX #$20
wait2:
    NOP
    DEX
    BNE wait2
    LDA #$01
    STA $C003        ; re-enable must keep the pending IRQ
    CLI
    LDX #$20
wait3:
    NOP
    DEX
    BNE wait3
    SEI
    LDA irqCount
    CMP #$02
    BNE done
    LDA #$01
    STA pass5
${ending(6).replace('irq:\n    RTI', 'irq:\n    PHA\n    INC $11\n    LDA #$00\n    STA $C002\n    PLA\n    RTI')}`;
}

/** Build the Round 29 mapper 90 test ROM. */
export function buildMapper90bRom() {
  const image = assembleAt(source90b(), 0xe000);
  const prg = new Uint8Array(0x100000); // 128 x 8 KiB banks (1 MiB)
  prg.fill(0xff);
  for (let bank = 0; bank < 128; bank++) {
    prg.set(image, bank * 0x2000);
    prg[bank * 0x2000 + 0x400] = bank;
  }
  const chr = new Uint8Array(0x80000); // 512 x 1 KiB banks (512 KiB)
  for (let bank = 0; bank < 512; bank++) {
    chr.fill(0xff, bank * 0x400, (bank + 1) * 0x400);
    chr[bank * 0x400] = bank & 0xff;
    chr[bank * 0x400 + 1] = (bank >> 8) & 0x01;
  }
  return makeInes(prg, chr, 90, { mirroringVertical: true });
}

/** Source for the mapper 255 74'670 RAM self-test. */
function source255Ram() {
  return `
.equ magic  $00
.equ pass1  $01
.equ pass2  $02
.equ pass3  $03
.equ final  $04

.org $C000
${prologue(3)}
    ; --- pass1: four 4-bit registers at $5800-$5803, masked nibble ---
    LDA #$1a
    STA $5800
    LDA $5800
    AND #$0f
    CMP #$0a
    BNE done
    LDA #$ff
    STA $5803
    LDA $5803
    AND #$0f
    CMP #$0f
    BNE done
    LDA $5802
    AND #$0f
    BNE done
    LDA #$01
    STA pass1

    ; --- pass2: mirrors at $5804-$5FFF select the same four nibbles ---
    LDA #$05
    STA $5805
    LDA $5801
    AND #$0f
    CMP #$05
    BNE done
    LDA #$07
    STA $5ff7        ; $5FF7 & 3 = 3 -> register 3
    LDA $5803
    AND #$0f
    CMP #$07
    BNE done
    LDA $5800
    AND #$0f
    CMP #$0a
    BNE done
    LDA #$01
    STA pass2

    ; --- pass3: banking latch still works ($8081 -> 32 KiB bank 1) ---
    LDA #$00
    STA $8081
    LDA $8100
    CMP #$42
    BNE done
    LDA #$01
    STA pass3
${ending(4)}`;
}

/** Build the Round 29 mapper 255 74'670 RAM test ROM. */
export function buildMapper255RamRom() {
  const image = assembleAt(source255Ram(), 0xc000);
  const prg = fillBanks(4 * 16384, 16384, 0x40);
  for (const bank of [1, 3]) prg.set(image, bank * 16384);
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  return makeInes(prg, chr, 255, { mirroringVertical: true });
}

export const ROUND29_ROMS = [
  ['polycore-mapper115.nes', buildMapper115Rom],
  ['polycore-mapper90b.nes', buildMapper90bRom],
  ['polycore-mapper255-ram.nes', buildMapper255RamRom],
];
