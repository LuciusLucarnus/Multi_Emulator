#!/usr/bin/env node
/**
 * Builds PolyCore's Round-46 PSX debug-counter test programs into
 * tests/psx/programs/dbg-*.hex.
 *
 * The programs are small reference scenes with known pixel counts so the
 * Round-46 frame counters and frame hash can be checked exactly:
 * - dbg-pixels.hex: flat triangle (55 px), flat quad (16 px), line (20 px)
 *   and variable rectangle (15 px) -> 2 polygons, 3 triangles, 106 pixels.
 * - dbg-clip.hex: NCLIP backface (negative MAC0), inside triangle (55 px),
 *   offscreen triangle, degenerate triangle and clipped rectangle (100 px)
 *   -> 1 polygon, 1 triangle, 1 rejected backface, 2 clipped primitives,
 *   155 pixels.
 * - dbg-ot.hex: OTC/DMA6 16-slot OT at 80014000h with rectangles in slots
 *   11 (400 px) and 7 (100 px, overlapping), sent by DMA2 linked list ->
 *   500 written pixels, 400 non-background pixels, 2 DMA blocks, used slots
 *   [7, 11].
 *
 * All programs use only the normal CPU/GPU/DMA/GTE paths (no shortcuts) and
 * finish with marker 600Dh at 8001F004h and pass word 1 at 8001F000h.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND46_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND46_ORIGIN = 0x80000000;
export const ROUND46_LOG_BASE = 0x8001f000;
export const ROUND46_MARKER_VALUE = 0x600d;
export const ROUND46_ORDER_OT_ADDR = 0x80014000;
export const ROUND46_PACKET_A_ADDR = 0x80014100;
export const ROUND46_PACKET_B_ADDR = 0x80014120;

const GPU_INIT_LINES = `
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
  li $t0, 0x02101010
  sw $t0, 0($s5)
  sw $zero, 0($s5)
  li $t0, 0x00f00140
  sw $t0, 0($s5)
`;

const FINISH_LINES = `
  li $t0, 1
  sw $t0, 0($s7)
  li $t0, 0x600d
  sw $t0, 4($s7)
_halt:
  j _halt
  nop
`;

const DBG_PIXELS_SOURCE = `; PolyCore Round 46 debug counter reference: dbg-pixels
; 55 (triangle) + 16 (quad) + 20 (line) + 15 (rect) = 106 pixels
_start:
  li $s7, 0x8001f000
${GPU_INIT_LINES}
  ; flat triangle (0,0)-(10,0)-(0,10), red: 55 pixels
  li $t0, 0x200000ff
  sw $t0, 0($s5)
  sw $zero, 0($s5)
  li $t0, 0x0000000a
  sw $t0, 0($s5)
  li $t0, 0x000a0000
  sw $t0, 0($s5)
  ; flat quad Z-order [v0,v1,v2,v3] (20,20),(24,20),(20,24),(24,24), green:
  ; covers the 4x4 square (20..23,20..23) = 16 pixels (2 triangles)
  li $t0, 0x2800ff00
  sw $t0, 0($s5)
  li $t0, 0x00140014
  sw $t0, 0($s5)
  li $t0, 0x00140018
  sw $t0, 0($s5)
  li $t0, 0x00180014
  sw $t0, 0($s5)
  li $t0, 0x00180018
  sw $t0, 0($s5)
  ; flat line (40,40)-(59,40), red: 20 pixels inclusive
  li $t0, 0x400000ff
  sw $t0, 0($s5)
  li $t0, 0x00280028
  sw $t0, 0($s5)
  li $t0, 0x0028003b
  sw $t0, 0($s5)
  ; variable rectangle 5x3 at (70,30), red: 15 pixels
  li $t0, 0x600000ff
  sw $t0, 0($s5)
  li $t0, 0x001e0046
  sw $t0, 0($s5)
  li $t0, 0x00030005
  sw $t0, 0($s5)
${FINISH_LINES}
`;

const DBG_CLIP_SOURCE = `; PolyCore Round 46 debug counter reference: dbg-clip
; NCLIP backface, inside triangle 55 px, offscreen triangle, degenerate
; triangle, clipped rectangle 10x10 visible = 100 px -> 155 pixels
_start:
  li $s7, 0x8001f000
${GPU_INIT_LINES}
  ; NCLIP backface: SXY0=(100,80), SXY1=(160,180), SXY2=(220,80) -> MAC0=-12000
  li $t0, 0x00500064
  mtc2 $t0, $12
  li $t0, 0x00b400a0
  mtc2 $t0, $13
  li $t0, 0x005000dc
  mtc2 $t0, $14
  cop2 0x00000006
  ; inside flat triangle (100,100)-(110,100)-(100,110), green: 55 pixels
  li $t0, 0x2000ff00
  sw $t0, 0($s5)
  li $t0, 0x00640064
  sw $t0, 0($s5)
  li $t0, 0x0064006e
  sw $t0, 0($s5)
  li $t0, 0x006e0064
  sw $t0, 0($s5)
  ; offscreen flat triangle (340,400)-(400,400)-(370,430), blue: clipped all
  li $t0, 0x200000ff
  sw $t0, 0($s5)
  li $t0, 0x01900154
  sw $t0, 0($s5)
  li $t0, 0x01900190
  sw $t0, 0($s5)
  li $t0, 0x01ae0172
  sw $t0, 0($s5)
  ; degenerate collinear triangle (150,150)-(160,160)-(170,170), white: 0 px
  li $t0, 0x20ffffff
  sw $t0, 0($s5)
  li $t0, 0x00960096
  sw $t0, 0($s5)
  li $t0, 0x00a000a0
  sw $t0, 0($s5)
  li $t0, 0x00aa00aa
  sw $t0, 0($s5)
  ; variable rectangle 20x20 at (310,230), red: clipped to 10x10 = 100 px
  li $t0, 0x600000ff
  sw $t0, 0($s5)
  li $t0, 0x00e60136
  sw $t0, 0($s5)
  li $t0, 0x00140014
  sw $t0, 0($s5)
${FINISH_LINES}
`;

const DBG_OT_SOURCE = `; PolyCore Round 46 debug counter reference: dbg-ot
; OTC/DMA6 builds a 16-slot OT at 80014000h; packets in slots 11 (red 20x20 =
; 400 px) and 7 (green 10x10 = 100 px inside the red rect) are sent by DMA2.
; Written pixels = 500, final non-background pixels = 400, DMA blocks = 2.
_start:
  li $s7, 0x8001f000
${GPU_INIT_LINES}
  li $s3, 0xbf801080
  li $t0, 0x04000002
  sw $t0, 4($s5)
  li $t0, 0x0f654b21
  sw $t0, 0x70($s3)
  li $t0, 0x00c40000
  sw $t0, 0x74($s3)
  li $t0, 0x8001403c
  sw $t0, 0x60($s3)
  li $t0, 16
  sw $t0, 0x64($s3)
  li $t0, 0x11000002
  sw $t0, 0x68($s3)
  ; packet A -> OT slot 11 (8001402ch), DC=3
  li $t0, 0x8001402c
  lw $t1, 0($t0)
  nop
  li $t2, 0x03000000
  or $t2, $t2, $t1
  li $t3, 0x80014100
  sw $t2, 0($t3)
  li $t2, 0x600000ff
  sw $t2, 4($t3)
  li $t2, 0x00320032
  sw $t2, 8($t3)
  li $t2, 0x00140014
  sw $t2, 12($t3)
  li $t2, 0x00014100
  sw $t2, 0($t0)
  ; packet B -> OT slot 7 (8001401ch), DC=3
  li $t0, 0x8001401c
  lw $t1, 0($t0)
  nop
  li $t2, 0x03000000
  or $t2, $t2, $t1
  li $t3, 0x80014120
  sw $t2, 0($t3)
  li $t2, 0x6000ff00
  sw $t2, 4($t3)
  li $t2, 0x003c003c
  sw $t2, 8($t3)
  li $t2, 0x000a000a
  sw $t2, 12($t3)
  li $t2, 0x00014120
  sw $t2, 0($t0)
  ; DMA2 linked list starting at slot 15
  li $t0, 0x8001403c
  sw $t0, 0x20($s3)
  sw $zero, 0x24($s3)
  li $t0, 0x01000401
  sw $t0, 0x28($s3)
${FINISH_LINES}
`;

export const ROUND46_TEST_SOURCES = Object.freeze({
  'dbg-pixels.hex': { origin: ROUND46_ORIGIN, source: DBG_PIXELS_SOURCE },
  'dbg-clip.hex': { origin: ROUND46_ORIGIN, source: DBG_CLIP_SOURCE },
  'dbg-ot.hex': { origin: ROUND46_ORIGIN, source: DBG_OT_SOURCE },
});

export function buildRound46TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND46_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R46 debug counter test: ${filename}`,
    });
  }
  return built;
}

export function writeRound46TestBinaries(outputDir = ROUND46_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound46TestBinaries();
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
  const result = writeRound46TestBinaries();
  for (const item of result.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${result.written.length} Round-46 PSX debug programs to ${result.outputDir}`);
}
