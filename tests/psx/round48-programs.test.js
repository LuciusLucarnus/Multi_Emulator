import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import { GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';
import {
  ROUND48_TEST_SOURCES,
  ROUND48_OUT_DIR,
  buildRound48TestBinaries,
  round48XaExpectedSums,
  round48CddaExpectedSums,
} from '../../systems/psx/tools/psx-round48-test-bins.js';
import {
  ROUND48_IMAGE_PATH,
  ROUND48_IMAGE_BYTES,
  ROUND48_IMAGE_SECTOR_COUNT,
  ROUND48_IMAGE_TRACKS,
  buildRound48Image,
  round48XaReferenceStream,
  round48CddaReferenceStream,
  ROUND48_XA_STREAMS,
} from '../../systems/psx/tools/psx-r48-cd-images.js';
import { round48CddaReference } from '../../systems/psx/tools/psx-r48-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG = 0x8001f000;

const GOLDEN = {
  'cd-xa.hex': {
    fbHash: '96810777f151c11ff7170ac6ea5176c10a100738a26d13a6ff18469ecc846ac2',
    color: '423121',
    audioHash: '7eb28eada8e08ae330542fadb2e51d9f8e9b19cfa3479035c577714112cf7a65',
    frames: 1106,
  },
  'cd-cdda.hex': {
    fbHash: 'd1d3033330730a629dfba3e3893e7e183a9ee049dab15a7e874df0806ac64b44',
    color: '214231',
    audioHash: 'c542c462fe771336fd34f9a9734d0de51f6614fd134ab7e7866a203d80e1a5a0',
    frames: 1654,
  },
  'dma4.hex': {
    fbHash: '39477be2cc0c29cc366df9ed200d2752bcf0423653c3b0e5fce01450a4720ff4',
    color: '312142',
    audioHash: null,
    frames: 0,
  },
};

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function hexColor(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return ((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]).toString(16).padStart(6, '0');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG + offset) >>> 0;
}

function audioHash(samples, frameCount) {
  const buf = Buffer.alloc(frameCount * 4);
  for (let i = 0; i < frameCount * 2; i++) {
    buf.writeUInt16LE(samples[i] & 0xffff, i * 2);
  }
  return sha256(buf);
}

function runProgram(file, maxSteps = 2500000) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const sys = new PsxSystem({ rewind: false });
  sys.cdrom.loadImage(readFileSync(ROUND48_IMAGE_PATH), {
    tracks: ROUND48_IMAGE_TRACKS,
    region: 'SCEE',
    discType: 'mode2',
  });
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
  assert.equal(framebuffer.length, GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3);
  return { sys, steps, bin, framebuffer };
}

test('Round 48 programs and image: three hex files match the generator; image matches the synthetic build', () => {
  assert.equal(ROUND48_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(ROUND48_TEST_SOURCES).sort();
  assert.deepEqual(expected, ['cd-cdda.hex', 'cd-xa.hex', 'dma4.hex']);
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')).sort();
  for (const name of expected) assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  const built = buildRound48TestBinaries();
  assert.deepEqual(Object.keys(built).sort(), expected);
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-round48-test-bins.js)`,
    );
  }
  const image = readFileSync(ROUND48_IMAGE_PATH);
  assert.equal(image.length, ROUND48_IMAGE_BYTES);
  assert.equal(image.length, ROUND48_IMAGE_SECTOR_COUNT * 2352);
  assert.ok(image.equals(Buffer.from(buildRound48Image())), 'checked-in image equals buildRound48Image()');
});

test('Round 48 hex self-tests: pass words, markers, XA/CDDA sums vs reference, channel switch, Mute/Demute, DMA4 SPU-RAM content', () => {
  const xaSums = round48XaExpectedSums();
  const xa = runProgram('cd-xa.hex');
  assert.equal(log32(xa.sys, 0x00), 1, 'cd-xa pass word');
  assert.equal(log32(xa.sys, 0x04), 0x600d, 'cd-xa marker 600Dh');
  assert.equal(log32(xa.sys, 0x08), xaSums.xa1.l);
  assert.equal(log32(xa.sys, 0x0c), xaSums.xa1.r);
  assert.equal(log32(xa.sys, 0x10), xaSums.xa1.l, 'XA stereo captured sum equals generator reference');
  assert.equal(log32(xa.sys, 0x14), xaSums.xa1.r);
  assert.equal(log32(xa.sys, 0x18), xaSums.xa2.l);
  assert.equal(log32(xa.sys, 0x1c), xaSums.xa2.r);
  assert.equal(log32(xa.sys, 0x20), xaSums.xa2.l, 'XA mono captured sum equals generator reference after channel switch');
  assert.notEqual(xaSums.xa1.l, xaSums.xa2.l, 'channel switch changes the decoded audio stream');
  const xaStereo = round48XaReferenceStream(ROUND48_XA_STREAMS.stereo37800File1Ch1).frames;
  assert.ok(xaStereo.length >= 1024);
  assert.equal(xa.sys.cdrom.counters.xaAdpcmSectors, 6, '4 stereo sectors decoded, then 2 mono sectors');
  assert.equal(xa.sys.cdrom.counters.xaChannelSwitches, 1, 'Setfilter file1/ch2 counts one channel switch');
  assert.equal(xa.sys.cdrom.counters.audioFramesDropped, 0);
  assert.equal(xa.sys.spu.cdAudioFramesMixed > 0, true);
  assert.equal(xa.sys.dma.counters.spuTransfers, 4, 'four timed DMA4 half-window reads in the XA program');
  assert.equal(xa.sys.dma.counters.spuWords, 256);

  const cddaSums = round48CddaExpectedSums();
  const cdda = runProgram('cd-cdda.hex');
  assert.equal(log32(cdda.sys, 0x00), 1, 'cd-cdda pass word');
  assert.equal(log32(cdda.sys, 0x04), 0x600d, 'cd-cdda marker 600Dh');
  assert.equal(log32(cdda.sys, 0x08), cddaSums.cdda1.l);
  assert.equal(log32(cdda.sys, 0x0c), cddaSums.cdda1.r);
  assert.equal(log32(cdda.sys, 0x10), cddaSums.cdda1.l, 'CD-DA captured sum equals generator PCM reference');
  assert.equal(log32(cdda.sys, 0x14), cddaSums.cdda1.r);
  assert.equal(log32(cdda.sys, 0x18), 0, 'Mute: captured left sum is zero');
  assert.equal(log32(cdda.sys, 0x1c), 0, 'Mute: captured right sum is zero');
  assert.equal(log32(cdda.sys, 0x20), cddaSums.cdda2.l, 'Demute: captured left sum matches reference again');
  assert.equal(log32(cdda.sys, 0x24), cddaSums.cdda2.r);
  assert.equal(log32(cdda.sys, 0x28), cddaSums.cdda2.l);
  assert.notEqual(cddaSums.cdda1.l, cddaSums.cdda2.l);
  assert.equal(cdda.sys.cdrom.counters.cddaStarts, 1);
  assert.equal(cdda.sys.cdrom.counters.muteCommands, 1);
  assert.equal(cdda.sys.cdrom.counters.demuteCommands, 1);
  assert.equal(cdda.sys.cdrom.counters.cddaSectorsDecoded, 3);
  assert.equal(cdda.sys.cdrom.audioMuted, false);
  assert.equal(cdda.sys.dma.counters.spuTransfers, 6);
  const cddaRef = round48CddaReference(16);
  assert.equal(cddaRef.length, 588 * 2);
  const cddaFull = round48CddaReferenceStream([16, 17, 18, 19, 20, 21, 22, 23]);
  assert.equal(cddaFull.length, 8 * 588 * 2);

  const dma4 = runProgram('dma4.hex');
  assert.equal(log32(dma4.sys, 0x00), 1, 'dma4 pass word');
  assert.equal(log32(dma4.sys, 0x04), 0x600d, 'dma4 marker 600Dh');
  assert.equal(log32(dma4.sys, 0x08), 0, 'no mismatching words');
  assert.equal(log32(dma4.sys, 0x0c), 0x00021030, 'MADR after block transfer');
  assert.equal(log32(dma4.sys, 0x10), 4, 'BCR after block transfer (BS=4, BA=0)');
  assert.equal(log32(dma4.sys, 0x14), 0x90900000, 'DICR channel-4 flag + master flag');
  assert.equal(log32(dma4.sys, 0x18), 0x00900000, 'DICR flag cleared, mask + master enable remain');
  assert.equal(log32(dma4.sys, 0x1c), 8, 'INTC I_STAT source 3 (DMA)');
  assert.equal(log32(dma4.sys, 0x20), 0x11223344, 'block readback word 0');
  assert.equal(log32(dma4.sys, 0x24), 0x2468ace0, 'block readback word 11');
  assert.equal(log32(dma4.sys, 0x28), 0x01020304, 'burst readback word 0');
  assert.equal(log32(dma4.sys, 0x2c), 0x1d1e1f20, 'burst readback word 7');
  assert.equal(dma4.sys.dma.counters.spuWords, 40);
  assert.equal(dma4.sys.dma.counters.spuBlocks, 6);
  assert.equal(dma4.sys.dma.counters.spuTransfers, 4);
  assert.equal(dma4.sys.spu.readRam16(0x1800), 0x3344, 'DMA4 block data landed at SPU RAM 1800h');
  assert.equal(dma4.sys.spu.readRam16(0x1802), 0x1122);
  assert.equal(dma4.sys.spu.readRam16(0x182c), 0xace0, 'DMA4 block last word at SPU RAM 182Ch');
  assert.equal(dma4.sys.spu.readRam16(0x1900), 0x0304, 'DMA4 burst data landed at SPU RAM 1900h');
  assert.equal(dma4.sys.spu.readRam16(0x1902), 0x0102);
});

test('Round 48 golden hashes: framebuffer SHA-256 for all three programs and 800-frame audio hashes for both audio programs', () => {
  for (const [file, golden] of Object.entries(GOLDEN)) {
    const r = runProgram(file);
    assert.equal(sha256(r.framebuffer), golden.fbHash, `${file} framebuffer golden hash`);
    assert.equal(hexColor(r.framebuffer, 0, 0), golden.color, `${file} fill colour`);
    assert.equal(hexColor(r.framebuffer, 319, 239), golden.color, `${file} fill covers full frame`);
    assert.equal(r.sys.gpu.pending, null, `${file} no incomplete GP0 command`);
    assert.equal(r.sys.gpu.unsupportedCommands.size, 0, `${file} no unsupported GPU command`);
    assert.equal(r.sys.cdrom.irqLine, false, `${file} CD-ROM IRQ line quiet at end`);
    const samples = r.sys.spu.drainSamples();
    const frames = samples.length / 2;
    assert.equal(frames, golden.frames, `${file} rendered stereo frame count`);
    if (golden.audioHash) {
      assert.ok(frames >= 800, `${file} at least 800 stereo frames for the audio golden`);
      assert.equal(audioHash(samples, 800), golden.audioHash, `${file} 800-frame audio golden hash`);
      // Audio is not silent: the mixed CD stream adds non-zero frames after the start-up silence.
      let nonZero = 0;
      for (let i = 0; i < 800 * 2; i++) if (samples[i] !== 0) nonZero++;
      assert.ok(nonZero > 100, `${file} mixed CD audio is audible in the SPU output (${nonZero} non-zero samples)`);
    }
  }
  // Negative: the three programs end with different framebuffer colours and hashes.
  assert.equal(new Set(Object.values(GOLDEN).map((entry) => entry.fbHash)).size, 3);
  assert.equal(new Set(Object.values(GOLDEN).map((entry) => entry.color)).size, 3);
});
