import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import {
  MDEC_STATUS,
  MDEC_OUTPUT_DEPTH,
  MDEC_RESET_STATUS,
  MDEC_STANDARD_SCALE_TABLE,
  decodeMdecStream,
  mdecMacroblockWords,
  mdecRasterWordIndex,
  halfwordsToMdecWords,
  scaleTableToMdecWords,
  bytesToMdecWords,
} from '../../systems/psx/Mdec.js';
import { GPU_FRAMEBUFFER_WIDTH } from '../../systems/psx/Gpu.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND50_TEST_SOURCES,
  ROUND50_OUT_DIR,
  ROUND50_MARKER_VALUE,
  ROUND50_MDEC,
  buildRound50TestBinaries,
} from '../../systems/psx/tools/psx-round50-test-bins.js';
import { PSX_ROUND50_CATALOG } from '../../systems/psx/tools/round50-catalog.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG = 0x8001f000;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG + offset) >>> 0;
}

function runProgram(file, maxSteps = 900000) {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, file), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps++;
  }
  assert.ok(sys.isSelfJump(), `${file} reaches halt loop (steps=${steps})`);
  const exc = sys.cpu.lastException;
  assert.ok(exc === null || exc.code === 0, `${file} no non-interrupt CPU exception`);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  return { sys, steps, framebuffer };
}

test('Round 50 MDEC program files and catalog match the generator', () => {
  assert.equal(ROUND50_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(ROUND50_TEST_SOURCES).sort();
  assert.deepEqual(expected, ['cd-shell-door.hex', 'mdec-decode.hex', 'memcard-roundtrip.hex']);
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex'));
  for (const name of expected) assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  const built = buildRound50TestBinaries();
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-round50-test-bins.js)`,
    );
  }
  assert.equal(PSX_ROUND50_CATALOG.length, 3);
  assert.deepEqual(PSX_ROUND50_CATALOG.map((entry) => entry.path).sort(), [
    'psx/programs/cd-shell-door.hex',
    'psx/programs/mdec-decode.hex',
    'psx/programs/memcard-roundtrip.hex',
  ]);
  const defaultCheck = checkRomCatalog({});
  assert.equal(defaultCheck.ok, true);
  assert.equal(defaultCheck.files.some((file) => /mdec-decode|cd-shell-door|memcard-roundtrip/.test(file)), false, 'default hides Round 50 programs');
  const withRound50 = checkRomCatalog({ includeRound50: true });
  assert.equal(withRound50.ok, true, JSON.stringify({ missing: withRound50.missing, extra: withRound50.extra }));
  assert.deepEqual(withRound50.counts, { nes: 113, gb: 83, sms: 23, psx: 99 });
  assert.equal(withRound50.files.length, 318);
  for (const entry of PSX_ROUND50_CATALOG) assert.ok(withRound50.listed.includes(entry.path));
});

test('Round 50 MDEC decoder: RLE/IDCT/YUV outputs, mono/colour sizes, DMA1 raster reorder and malformed streams never throw', () => {
  assert.equal(MDEC_RESET_STATUS, 0x80040000);
  assert.equal(mdecMacroblockWords(MDEC_OUTPUT_DEPTH.BPP4), 8);
  assert.equal(mdecMacroblockWords(MDEC_OUTPUT_DEPTH.BPP8), 16);
  assert.equal(mdecMacroblockWords(MDEC_OUTPUT_DEPTH.BPP24), 192);
  assert.equal(mdecMacroblockWords(MDEC_OUTPUT_DEPTH.BPP15), 128);
  // DMA1 raster reorder: every source word maps to a unique 24bpp raster slot.
  const slots24 = new Set();
  for (let i = 0; i < 192; i++) slots24.add(mdecRasterWordIndex(i, MDEC_OUTPUT_DEPTH.BPP24));
  assert.equal(slots24.size, 192);
  assert.ok([...slots24].every((slot) => slot >= 0 && slot < 384));
  // Table helpers: 64 signed halfwords -> 32 words, 64 bytes -> 16 words.
  assert.equal(scaleTableToMdecWords(MDEC_STANDARD_SCALE_TABLE).length, 32);
  assert.equal(bytesToMdecWords(new Uint8Array(64)).length, 16);
  assert.equal(halfwordsToMdecWords([0x0001, 0x0002, 0x0003]).length, 2);

  assert.equal(ROUND50_MDEC.stream24Words, 12);
  assert.equal(ROUND50_MDEC.stream8Words, 3);
  assert.equal(ROUND50_MDEC.stream4Words, 2);
  assert.equal(ROUND50_MDEC.output24.length, 192);
  assert.equal(ROUND50_MDEC.output8.length, 16);
  assert.equal(ROUND50_MDEC.output4.length, 8);
  assert.equal(ROUND50_MDEC.sum8, 0xeefb1316);
  assert.equal(ROUND50_MDEC.sum4, 0xbcf02440);

  // Truncated stream: no EOB/padding -> anomaly, empty/partial output, no throw.
  const bad = [0x0c08, 0x0001];
  const badResult = decodeMdecStream(Uint16Array.from(bad), {
    depth: MDEC_OUTPUT_DEPTH.BPP8,
    qtY: new Uint8Array(64).fill(16),
    qtUV: new Uint8Array(64).fill(16),
    scale: Int16Array.from(MDEC_STANDARD_SCALE_TABLE, (v) => (v >= 0x8000 ? v - 0x10000 : v)),
  });
  assert.equal(badResult.anomaly, 'truncated');
  assert.equal(badResult.words.length, 16, 'model emits one mono block even for a truncated stream');
  // A run-length code past coefficient 63 is also caught as an anomaly.
  const past63 = [0x0001, (63 << 10) | 1, 0x0401, 0xfe00];
  const pastResult = decodeMdecStream(Uint16Array.from(past63), { depth: MDEC_OUTPUT_DEPTH.BPP8 });
  assert.ok(pastResult.anomaly === 'runPast63' || pastResult.anomaly === 'truncated');
  assert.doesNotThrow(() => decodeMdecStream(new Uint16Array(0), { depth: MDEC_OUTPUT_DEPTH.BPP24 }));
});

test('Round 50 mdec-decode.hex: DMA0/DMA1 colour block to VRAM, mono 8bpp/4bpp via MDEC0, status bits and error flag', () => {
  const { sys, framebuffer } = runProgram('mdec-decode.hex');
  assert.equal(log32(sys, 0x00), 1, 'mdec-decode pass word');
  assert.equal(log32(sys, 0x04), ROUND50_MARKER_VALUE);
  assert.equal(log32(sys, 0x08), 0x80040000, 'reset status');
  assert.equal(log32(sys, 0x0c), 0x00000201, 'CHCR0 start/trigger while waiting');
  assert.equal(log32(sys, 0x10), 0x0c04ffff, 'status with DREQ1 + depth 24bpp + out empty');
  assert.equal(log32(sys, 0x14), 0x00000200, 'CHCR1 after transfer');
  assert.equal(log32(sys, 0x18), 0x00030300, 'DMA1 MADR advanced by 192 words');
  assert.equal(log32(sys, 0x1c), 0x83830000, 'DICR flags for channel 0 and 1');
  assert.equal(log32(sys, 0x20), 0x8404ffff, 'status after draining output');
  assert.equal(log32(sys, 0x24), 0x0a04ffff, '8bpp status: DREQ1 + depth1, no error');
  assert.equal(log32(sys, 0x28), 0xeefb1316, '8bpp output word sum');
  assert.equal(log32(sys, 0x2c), 0x0804ffff, '4bpp status: DREQ1 + depth0, no error');
  assert.equal(log32(sys, 0x30), 0xbcf02440, '4bpp output word sum');
  assert.equal(log32(sys, 0x34), 0x0a44ffff, 'bad stream status: bit22 error + depth1 + DREQ1');

  assert.equal(sys.mdec.errorFlag, true);
  assert.match(sys.mdec.lastError, /truncated/);
  assert.equal(sys.mdec.counters.decodeErrors, 1);
  assert.equal(sys.mdec.counters.truncatedStreams, 1);
  assert.equal(sys.mdec.counters.decodeCommands, 4);
  assert.equal(sys.mdec.counters.quantCommands, 1);
  assert.equal(sys.mdec.counters.scaleCommands, 1);
  assert.equal(sys.mdec.counters.resets, 1);
  assert.equal(sys.mdec.qtY[0], 16);
  assert.deepEqual(Array.from(sys.mdec.scale), Array.from(MDEC_STANDARD_SCALE_TABLE, (v) => (v >= 0x8000 ? v - 0x10000 : v)));
  assert.equal(sys.dma.counters.mdecInWords, ROUND50_MDEC.stream24Words);
  assert.equal(sys.dma.counters.mdecInBlocks, 1);
  assert.equal(sys.dma.counters.mdecInTransfers, 1);
  assert.equal(sys.dma.counters.mdecOutWords, 192);
  assert.equal(sys.dma.counters.mdecOutBlocks, 1);
  assert.equal(sys.dma.counters.mdecOutTransfers, 1);

  // Golden hash over the 24x16 halfword VRAM excerpt (DMA1 reordered 24bpp block).
  const region = ROUND50_MDEC.vramRegion;
  const bytes = [];
  for (let y = 0; y < region.height; y++) {
    for (let x = 0; x < region.width; x++) {
      const halfword = sys.gpu.readVram(x, y);
      bytes.push(halfword & 0xff, (halfword >>> 8) & 0xff);
    }
  }
  assert.equal(bytes.length, region.halfwords * 2);
  assert.equal(sha256(Buffer.from(bytes)), 'e2da3273db58d049af08f51582359d948979b93f7aa3c60872d0116e84c54fbe');
  // Full framebuffer golden: fill colour 405060 (rendered 6b6b18) outside the MDEC block.
  assert.equal(sha256(framebuffer), 'bc1e41fcf4e39893d166dfc3a4da0be43a86a292dd10cdd769a3fcd227c57725');
  const i = (100 * GPU_FRAMEBUFFER_WIDTH + 100) * 3;
  assert.equal(((framebuffer[i] << 16) | (framebuffer[i + 1] << 8) | framebuffer[i + 2]).toString(16).padStart(6, '0'), '635242');
});

test('Round 50 MDEC save-state: block lives in dma.state.mdec; old states load with defaults', () => {
  const { sys } = runProgram('mdec-decode.hex');
  const saved = sys.saveState();
  assert.equal(saved.version, 5);
  assert.equal(saved.blocks.dma.block, 'dma');
  assert.ok(saved.blocks.dma.state.mdec);
  assert.equal(saved.blocks.dma.state.mdec.state.errorFlag, true);
  assert.equal(saved.blocks.dma.state.mdec.state.counters.decodeErrors, 1);
  assert.equal(saved.blocks.dma.state.mdec.state.qtY[0], 16);

  const restored = new PsxSystem({ rewind: false });
  restored.loadState(saved);
  assert.deepEqual(restored.mdec.saveState(), sys.mdec.saveState());
  assert.equal(restored.gpu.readVram(0, 0), sys.gpu.readVram(0, 0));
  assert.deepEqual(restored.dma.counters, sys.dma.counters);

  // Legacy state without dma.state.mdec and without sio cards -> defaults.
  const legacy = JSON.parse(JSON.stringify(saved));
  delete legacy.blocks.dma.state.mdec;
  delete legacy.blocks.dma.state.mdecResume;
  delete legacy.blocks.sio.state.cards;
  delete legacy.blocks.sio.state.sessionDevice;
  const old = new PsxSystem({ rewind: false });
  old.loadState(legacy);
  assert.equal(old.mdec.errorFlag, false);
  assert.equal(old.mdec.busy, false);
  assert.equal(old.mdec.counters.decodeCommands, 0);
  assert.equal(old.mdec.qtY.every((v) => v === 0), true);
  assert.equal(old.sio.cards[0]?.flag, 0x08);
  assert.equal(old.sio.cards[1], null);
  // A reset command clears the error flag (status bit22) again.
  const mdec = sys.mdec;
  mdec.write32(4, 0x80000000);
  assert.equal(mdec.errorFlag, false);
  assert.equal(mdec.read32(4), MDEC_RESET_STATUS);
  assert.equal((MDEC_STATUS.ERROR & 0x00400000) !== 0, true);
});
