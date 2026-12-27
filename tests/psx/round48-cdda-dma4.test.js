import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PsxCdrom,
  CDROM_COMMAND,
  CDROM_MODE,
  CDROM_IRQ,
  CDROM_SEEK_DELAY_CYCLES,
} from '../../systems/psx/Cdrom.js';
import { PsxCdImage } from '../../systems/psx/CdImage.js';
import {
  PsxSpu,
  SPU_REGISTER,
  SPU_CNT,
  SPU_SAVE_STATE_VERSION,
} from '../../systems/psx/Spu.js';
import {
  PsxDma,
  DMA_CHANNEL,
  DMA_CHCR,
  DMA_DICR,
  DMA_DPCR_RESET,
} from '../../systems/psx/Dma.js';
import { PSX_DMA_BASE, PSX_DMA_END } from '../../systems/psx/Dma.js';
import { PSX_SPU_BASE, PSX_SPU_END } from '../../systems/psx/Spu.js';
import { PSX_I_STAT } from '../../systems/psx/Interrupt.js';
import { PsxSystem, PSX_SAVE_STATE_VERSION, PSX_SAVE_STATE_BLOCKS } from '../../systems/psx/System.js';
import {
  ROUND48_IMAGE_PATH,
  ROUND48_IMAGE_TRACKS,
  ROUND48_LBA,
  round48CddaReferenceStream,
} from '../../systems/psx/tools/psx-r48-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const imageBytes = readFileSync(ROUND48_IMAGE_PATH);
const IMAGE_OPTIONS = { tracks: ROUND48_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2' };
const S = SPU_REGISTER;

function makeCdrom() {
  return new PsxCdrom({ image: new PsxCdImage(imageBytes, IMAGE_OPTIONS), onIrqLine: () => {} });
}
function setBank(cd, bank) { cd.write8(0, bank); }
function setMask(cd, mask = 0x1f) { setBank(cd, 1); cd.write8(2, mask); }
function ack(cd) { setBank(cd, 1); cd.write8(3, 0x07); }
function writeCommand(cd, cmd, params = []) {
  ack(cd);
  cd.tick(1);
  let guard = 0;
  while (cd.busy && guard++ < 500) { ack(cd); cd.tick(1); }
  ack(cd);
  cd.tick(1);
  setBank(cd, 0);
  for (const param of params) cd.write8(2, param);
  cd.write8(1, cmd);
}
function issue(cd, cmd, params = []) {
  writeCommand(cd, cmd, params);
  cd.tick(120);
}
function command(cd, cmd, params = []) {
  writeCommand(cd, cmd, params);
  cd.tick(120);
  ack(cd);
  return cd.lastEvent;
}

function cddaStream() {
  const lbas = [];
  for (let lba = ROUND48_LBA.CDDA_START; lba <= ROUND48_LBA.CDDA_END; lba++) lbas.push(lba);
  return round48CddaReferenceStream(lbas);
}

function startCdda() {
  const cd = makeCdrom();
  setMask(cd, 0x1f);
  command(cd, CDROM_COMMAND.INIT);
  cd.tick(400);
  ack(cd);
  command(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.CDDA]);
  command(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x16]); // LBA 16 (00:02:16)
  issue(cd, CDROM_COMMAND.READN);
  ack(cd);
  return cd;
}

function makeBlock(header, flags, nibble) {
  const hw = [((header & 0xff) | ((flags & 0xff) << 8)) & 0xffff];
  const byte = ((nibble & 0x0f) << 4) | (nibble & 0x0f);
  for (let i = 0; i < 7; i++) hw.push((byte << 8) | byte);
  return hw;
}
function writeBlock(spu, byteAddress, halfwords) {
  for (let i = 0; i < halfwords.length; i++) spu.writeRam16((byteAddress + i * 2) & 0x7ffff, halfwords[i]);
}
function setupVoice(spu, voice, options = {}) {
  const base = voice * 0x10;
  spu.write16(base + S.VOICE_BASE, options.volL ?? 0x3fff);
  spu.write16(base + 2, options.volR ?? 0x3fff);
  spu.write16(base + 4, options.pitch ?? 0x1000);
  spu.write16(base + 6, options.ssa ?? 0x0400);
  spu.write16(base + 8, options.adsr1 ?? 0x000f);
  spu.write16(base + 10, options.adsr2 ?? 0x1fc0);
}
function sdma4() {
  const sys = new PsxSystem({ rewind: false });
  const spu = sys.spu;
  const dma = sys.dma;
  dma.write32(0x70, 0x076d4321); // DPCR: channel 4 enable + priority 5
  return { sys, spu };
}

test('Round 48 CD-DA playback: raw sectors stream as 588-frame 44.1 kHz stereo, Mute/Demute/ADPCTL rules, end of track', () => {
  const cd = startCdda();
  const ref = cddaStream();
  assert.equal(cd.cddaPlayback, true);
  assert.equal(cd.readingAudio, true);
  assert.equal(cd.counters.cddaStarts, 1);
  assert.equal(cd.counters.audioStubStarts, 1);
  for (let i = 0; i < 700; i++) {
    const frame = cd.nextAudioFrame();
    assert.ok(Array.isArray(frame), `frame ${i}`);
    assert.deepEqual(frame, [ref[i * 2], ref[i * 2 + 1]], `CD-DA frame ${i} equals image PCM`);
  }
  assert.equal(cd.counters.cddaSectorsDecoded, 2, '700 frames cross into sector 2 (LBA17)');
  assert.equal(cd.counters.audioOutputBytes, 700 * 4);
  // Mute zeroes CD-DA frames; Demute restores the reference stream.
  let cursor = 700;
  command(cd, CDROM_COMMAND.MUTE);
  assert.equal(cd.audioMuted, true);
  assert.deepEqual(cd.nextAudioFrame(), [0, 0]);
  assert.deepEqual(cd.nextAudioFrame(), [0, 0]);
  cursor += 2;
  command(cd, CDROM_COMMAND.DEMUTE);
  assert.deepEqual(cd.nextAudioFrame(), [ref[cursor * 2], ref[cursor * 2 + 1]]);
  cursor += 1;
  // ADPCTL bit0 mutes XA only, CD-DA keeps playing.
  setBank(cd, 3);
  cd.write8(3, 0x01);
  assert.equal(cd.xaAdpcmMuted, true);
  assert.deepEqual(cd.nextAudioFrame(), [ref[cursor * 2], ref[cursor * 2 + 1]]);
  cursor += 1;
  cd.write8(3, 0x00);
  // Drain the rest to the end of track: DataEnd event after 8 * 588 frames.
  const totalFrames = 8 * 588;
  for (let i = cursor; i < totalFrames; i++) {
    assert.deepEqual(cd.nextAudioFrame(), [ref[i * 2], ref[i * 2 + 1]], `remaining frame ${i}`);
  }
  assert.equal(cd.nextAudioFrame(), null, 'after the last sector the stream ends');
  assert.equal(cd.counters.audioEndOfDisc, 1);
  assert.equal(cd.counters.endOfDisc, 1);
  assert.equal(cd.irqType, CDROM_IRQ.DATA_END);
  assert.equal(cd.cddaPlayback, false);
  assert.equal(cd.reading, false);
  assert.equal(cd.audioActive, false);
  ack(cd);
});

test('Round 48 CD-DA save-state: mid-sector stream continues identically; old states without audio fields load silent', () => {
  const cd = startCdda();
  const ref = cddaStream();
  for (let i = 0; i < 620; i++) cd.nextAudioFrame();
  const block = cd.saveState();
  assert.equal(block.state.audioActive, true);
  assert.equal(block.state.audioKind, 'cdda');
  assert.equal(block.state.cddaLoadedLba, ROUND48_LBA.CDDA_START + 1, '620 frames crossed into sector LBA17');
  assert.equal(block.state.cddaNextLba, ROUND48_LBA.CDDA_START + 2);
  const restored = makeCdrom();
  assert.equal(restored.loadState(block), true);
  assert.equal(restored.audioActive, true);
  assert.equal(restored.audioKind, 'cdda');
  assert.ok(restored.cddaPcm, 'mid-sector PCM re-decoded from the external image');
  for (let i = 620; i < 1300; i++) {
    const expectedFrame = [ref[i * 2], ref[i * 2 + 1]];
    assert.deepEqual(restored.nextAudioFrame(), expectedFrame, `restored CD-DA frame ${i} equals reference`);
    assert.deepEqual(cd.nextAudioFrame(), expectedFrame, `original CD-DA frame ${i} equals reference`);
  }
  const legacyBlock = { ...block, state: { ...block.state } };
  for (const key of ['audioActive', 'audioKind', 'audioQueue', 'cddaLoadedLba', 'cddaNextLba', 'cddaFramePos', 'xaDecodeState']) {
    delete legacyBlock.state[key];
  }
  const legacy = makeCdrom();
  assert.equal(legacy.loadState(legacyBlock), true);
  assert.equal(legacy.audioActive, false);
  assert.equal(legacy.audioKind, null);
  assert.equal(legacy.nextAudioFrame(), null);
});

test('Round 48 SPU CD mixing: CD input mixed post main volume, AVOL 0x0080 = 100 %, capture gets CD input, clipping with voices', () => {
  const spu = new PsxSpu();
  const frames = [[1000, -2000], [32767, -32768], [5, 6]];
  let index = 0;
  spu.cdAudioSource = () => (index < frames.length ? frames[index++] : null);
  spu.write16(S.MVOLL, 0x3fff);
  spu.write16(S.MVOLR, 0x3fff);
  spu.write16(S.AVOLL, 0x0080);
  spu.write16(S.AVOLR, 0x0080);
  spu.write16(S.SPUCNT, 0xc001); // enable + unmute + CD audio enable
  const out = spu.renderFrames(3);
  assert.deepEqual(Array.from(out), [1000, -2000, 32767, -32768, 5, 6], 'AVOL 0080h = 100 %');
  // Capture buffers hold CD input samples at SPU RAM 000h/400h (before SPU volume).
  assert.equal(spu.readRam16(0x000), 1000 & 0xffff);
  assert.equal(spu.readRam16(0x002), 32767 & 0xffff);
  assert.equal(spu.readRam16(0x400), (-2000) & 0xffff);
  assert.equal(spu.readRam16(0x402), (-32768) & 0xffff);
  // 0x40 = 50 %, 0 = silence, CD_AUDIO_ENABLE off = silence but capture still gets input.
  const half = new PsxSpu();
  half.cdAudioSource = () => [1000, -2000];
  half.write16(S.AVOLL, 0x0040);
  half.write16(S.AVOLR, 0x0040);
  half.write16(S.SPUCNT, 0xc001);
  assert.deepEqual(Array.from(half.renderFrames(1)), [500, -1000]);
  assert.equal(half.readRam16(0), 1000 & 0xffff, 'capture receives CD input before AVOL');
  const off = new PsxSpu();
  off.cdAudioSource = () => [1000, -2000];
  off.write16(S.AVOLL, 0x0080);
  off.write16(S.AVOLR, 0x0080);
  off.write16(S.SPUCNT, 0xc000); // CD audio enable off
  assert.deepEqual(Array.from(off.renderFrames(1)), [0, 0]);
  assert.equal(off.cdAudioFramesSupplied, 1);
  assert.equal(off.cdAudioFramesMixed, 0);
  assert.equal(off.readRam16(0), 1000 & 0xffff);

  // Mix with a real ADPCM voice: output = clamp16(voiceOut + CD input), voiceOut from main volume.
  const makeVoiceSpu = (withCd) => {
    const s = new PsxSpu();
    s.write16(S.MVOLL, 0x3fff);
    s.write16(S.MVOLR, 0x3fff);
    s.write16(S.SPUCNT, 0xc001);
    s.write16(S.AVOLL, 0x0080);
    s.write16(S.AVOLR, 0x0080);
    writeBlock(s, 0x2000, makeBlock(0x00, 0x07, 0x07));
    setupVoice(s, 0, { ssa: 0x0400 });
    // Put the ADPCM block at SSA 0x400 as well (block at 0x2000 is unused by the voice).
    writeBlock(s, 0x0400, makeBlock(0x00, 0x07, 0x07));
    s.write16(S.KON0, 1);
    if (withCd) s.cdAudioSource = () => [32767, -32768];
    return s;
  };
  const voiceOnly = makeVoiceSpu(false);
  const voicePlusCd = makeVoiceSpu(true);
  const voiceOut = voiceOnly.renderFrames(16);
  const mixedOut = voicePlusCd.renderFrames(16);
  const clamp = (v) => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
  let nonZeroVoice = false;
  for (let i = 0; i < 16; i++) {
    if (voiceOut[i * 2] !== 0 || voiceOut[i * 2 + 1] !== 0) nonZeroVoice = true;
    assert.equal(mixedOut[i * 2], clamp(voiceOut[i * 2] + 32767), `mixed L frame ${i}`);
    assert.equal(mixedOut[i * 2 + 1], clamp(voiceOut[i * 2 + 1] - 32768), `mixed R frame ${i}`);
  }
  assert.ok(nonZeroVoice, 'the ADPCM test voice is audible');
  assert.equal(mixedOut[0], 32767, 'positive clipping at +32767');
  assert.equal(mixedOut[1], -32768, 'negative clipping at -32768');
});

test('Round 48 DMA4: burst and block transfers RAM<->SPU-RAM, word/block counters, MADR/BCR, DICR/INTC source 3, waiting for SPUCNT mode', () => {
  const { sys, spu } = sdma4();
  const dma = sys.dma;
  const pattern = [0x11223344, 0x55667788, 0x99aabbcc, 0xddeeff00, 0x0badf00d, 0xcafebabe, 0x0f1e2d3c, 0x4b5a6978];
  for (let i = 0; i < 8; i++) sys.bus.writeRam32(0x2000 + i * 4, pattern[i]);
  dma.write32(0x74, 0x00900000); // master enable + channel 4 mask
  spu.write16(S.TSA, 0x400); // byte address 0x2000
  spu.write16(S.SPUCNT, 0xc021); // DMA write mode (2)
  dma.write32(0x40, 0x2000);
  dma.write32(0x44, 8);
  dma.write32(0x48, 0x01000001); // start, burst, RAM->SPU
  assert.equal(dma.read32(0x48) & DMA_CHCR.START, DMA_CHCR.START, 'timed DMA4 is not finished immediately');
  dma.tick(1000);
  assert.equal(dma.counters.spuWords, 8);
  assert.equal(dma.counters.spuBlocks, 1);
  assert.equal(dma.counters.spuTransfers, 1);
  assert.equal(dma.read32(0x48) & DMA_CHCR.START, 0, 'start clears on completion');
  assert.equal(dma.read32(0x40), 0x2000, 'burst mode keeps MADR start value (model)');
  assert.equal(dma.read32(0x44), 8, 'burst mode keeps BCR start value (model)');
  assert.equal(dma.read32(0x74) >>> 0, 0x90900000, 'DICR channel-4 flag bit28 + master flag bit31');
  assert.equal(dma.irqLine, true);
  sys._syncDmaIrq();
  assert.equal(sys.intc.iStat & 0x08, 0x08, 'DICR master flag drives INTC source 3');
  for (let i = 0; i < 8; i++) {
    const word = spu.readRam16(0x2000 + i * 4) | (spu.readRam16(0x2000 + i * 4 + 2) << 16);
    assert.equal(word >>> 0, pattern[i] >>> 0, `burst SPU RAM word ${i}`);
    assert.equal(spu.readRam16(0x2000 + i * 4), pattern[i] & 0xffff, `first halfword ${i}`);
    assert.equal(spu.readRam16(0x2000 + i * 4 + 2), (pattern[i] >>> 16) & 0xffff, `second halfword ${i}`);
  }
  assert.equal(spu.transferAddress, 0x2020, 'SPU transfer address advances 4 bytes per word');
  dma.write32(0x74, 0x10900000); // clear bit28
  assert.equal(dma.read32(0x74) >>> 0, 0x00900000);
  assert.equal(dma.irqLine, false);

  // Block mode SPU->RAM readback (BS=4 x BA=2).
  spu.write16(S.TSA, 0x400);
  spu.write16(S.SPUCNT, 0xc031); // DMA read mode (3)
  dma.write32(0x40, 0x3000);
  dma.write32(0x44, 0x00020004);
  dma.write32(0x48, 0x01000200); // start, block mode, SPU->RAM
  dma.tick(1000);
  assert.equal(dma.counters.spuWords, 16);
  assert.equal(dma.counters.spuBlocks, 3, 'burst block + 2 request blocks');
  assert.equal(dma.counters.spuTransfers, 2);
  assert.equal(dma.read32(0x40), 0x3020, 'MADR advances 4 bytes per word');
  assert.equal(dma.read32(0x44), 0x00000004, 'BCR BA=0, BS=4 after block mode');
  for (let i = 0; i < 8; i++) {
    assert.equal(sys.bus.readRam32(0x3000 + i * 4) >>> 0, pattern[i] >>> 0, `RAM readback word ${i}`);
  }
  assert.equal(dma.stubTransfers, 0);
  assert.equal(dma.busErrors, 0);

  // Waiting for matching SPUCNT transfer mode: start stays set, SPUCNT write resumes.
  spu.write16(S.SPUCNT, 0xc001); // stop transfer mode
  spu.write16(S.TSA, 0x500); // byte 0x2800
  sys.bus.writeRam32(0x4000, 0xdeadbeef);
  dma.write32(0x40, 0x4000);
  dma.write32(0x44, 1);
  dma.write32(0x48, 0x01000001);
  assert.equal(dma.waitingForSpu, true);
  assert.equal(dma.read32(0x48) & DMA_CHCR.START, 0x01000000, 'CHCR.24 stays set while waiting');
  assert.equal(spu.readRam16(0x2800), 0);
  spu.write16(S.SPUCNT, 0xc021); // DMA write mode resumes the pending channel
  dma.tick(1000);
  assert.equal(dma.waitingForSpu, false);
  assert.equal(dma.read32(0x48) & DMA_CHCR.START, 0);
  assert.equal(spu.readRam16(0x2800), 0xbeef);
  assert.equal(spu.readRam16(0x2802), 0xdead);
});

test('Round 48 DMA4 errors/stubs: bus error, reserved modes, no SPU, step backward and save-state fields', () => {
  const { sys, spu } = sdma4();
  const dma = sys.dma;
  dma.write32(0x74, 0x00900000);
  spu.write16(S.SPUCNT, 0xc021);
  // Bus error when the 24-bit address window is crossed.
  spu.write16(S.TSA, 0x600);
  dma.write32(0x40, 0x7ffffc);
  dma.write32(0x44, 2);
  dma.write32(0x48, 0x01000201);
  dma.tick(1000);
  assert.equal(dma.busErrors, 1);
  assert.equal(dma.dicr & DMA_DICR.BUS_ERROR, DMA_DICR.BUS_ERROR);
  assert.equal(dma.read32(0x48) & DMA_CHCR.START, 0);
  assert.equal(dma.read32(0x40), 0x800000, 'MADR holds the faulting address');
  assert.equal(dma.counters.spuWords, 1);

  // SyncMode 2 / 3 on channel 4 are clear stubs.
  const beforeStubs = dma.stubTransfers;
  dma.write32(0x48, 0x01000401);
  assert.match(dma.lastMessage, /linked list mode/);
  dma.write32(0x48, 0x01000601);
  assert.match(dma.lastMessage, /reserved SyncMode 3/);
  assert.equal(dma.stubTransfers, beforeStubs + 2);
  assert.equal(dma.read32(0x48) & DMA_CHCR.START, 0);

  // No SPU attached: stub message.
  const bare = new PsxDma({ bus: sys.bus });
  bare.write32(0x70, 0x076d4321);
  bare.write32(0x48, 0x01000201);
  assert.match(bare.lastMessage, /no SPU is connected/);
  assert.equal(bare.read32(0x48) & DMA_CHCR.START, 0);

  // Step backward transfers descending SPU RAM addresses.
  spu.write16(S.TSA, 0x700);
  sys.bus.writeRam32(0x5000, 0x01020304);
  sys.bus.writeRam32(0x4ffc, 0x05060708);
  dma.write32(0x40, 0x5000);
  dma.write32(0x44, 0x00020002);
  dma.write32(0x48, 0x01000203); // start, block, step backward, RAM->SPU
  dma.tick(1000);
  assert.equal(spu.readRam16(0x3800), 0x0304);
  assert.equal(spu.readRam16(0x3804), 0x0708);
  assert.equal(dma.read32(0x40), 0x4ff0, 'MADR decrements by 4 per word (BS=2 x BA=2 = 4 words)');

  // Save-state v1 block carries the new DMA4 fields; old states default them.
  dma.waitingForSpu = true;
  const saved = dma.saveState();
  assert.equal(saved.version, 1);
  assert.equal(saved.state.waitingForSpu, true);
  assert.equal(saved.state.counters.spuWords, dma.counters.spuWords);
  assert.equal(saved.state.counters.spuBlocks, dma.counters.spuBlocks);
  assert.equal(saved.state.counters.spuTransfers, dma.counters.spuTransfers);
  const restored = new PsxDma({ bus: sys.bus, spu });
  assert.equal(restored.loadState(saved), true);
  assert.equal(restored.waitingForSpu, true);
  assert.deepEqual(restored.counters, dma.counters);
  const legacy = { ...saved, state: { ...saved.state, counters: { gpuBlocks: 3 } } };
  delete legacy.state.waitingForSpu;
  const oldDma = new PsxDma({ bus: sys.bus, spu });
  assert.equal(oldDma.loadState(legacy), true);
  assert.equal(oldDma.waitingForSpu, false);
  assert.deepEqual(oldDma.counters, { gpuBlocks: 3, spuWords: 0, spuBlocks: 0, spuTransfers: 0, spuBusConflicts: 0, spuCycles: 0, cdromWords: 0, cdromBlocks: 0, cdromTransfers: 0, mdecInWords: 0, mdecInBlocks: 0, mdecInTransfers: 0, mdecOutWords: 0, mdecOutBlocks: 0, mdecOutTransfers: 0 });

  // System save-state stays version 5 with 15 blocks (new fields inside existing blocks).
  assert.equal(PSX_SAVE_STATE_VERSION, 5);
  assert.equal(PSX_SAVE_STATE_BLOCKS.length, 15);
  assert.equal(SPU_SAVE_STATE_VERSION, 1);
  assert.equal(PSX_I_STAT, 0x1f801070);
});
