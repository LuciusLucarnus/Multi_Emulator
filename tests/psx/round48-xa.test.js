import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  XA_SOUND_GROUPS_PER_SECTOR,
  XA_SOUND_GROUP_BYTES,
  XA_SECTOR_DATA_BYTES,
  XA_BLOCKS_PER_GROUP,
  XA_SAMPLES_PER_BLOCK,
  XA_CHANNEL_COUNT,
  XA_SAMPLE_RATE_37800,
  XA_SAMPLE_RATE_18900,
  CD_AUDIO_SAMPLE_RATE,
  CDDA_SECTOR_FRAMES,
  CD_AUDIO_QUEUE_MAX_FRAMES,
  XA_ADPCM_FILTER_COEFFICIENTS,
  XA_ADPCM_FILTER_POS,
  XA_ADPCM_FILTER_NEG,
  XA_CODING,
  XA_MODEL_VALUES,
  decodeXaCodingInfo,
  createXaDecodeState,
  decodeXaAdpcmSector,
  resampleXaTo44100,
  decodeXaSectorTo44100,
  decodeCddaSector,
  mixCdAudioAtv,
  applyCdAudioVolume,
} from '../../systems/psx/CdAudio.js';
import { PsxCdrom, CDROM_COMMAND, CDROM_MODE, CDROM_SEEK_DELAY_CYCLES, CDROM_SECTOR_PERIOD_CYCLES } from '../../systems/psx/Cdrom.js';
import { PsxCdImage } from '../../systems/psx/CdImage.js';
import {
  buildRound48Image,
  ROUND48_IMAGE_PATH,
  ROUND48_IMAGE_TRACKS,
  ROUND48_XA_SECTORS,
  ROUND48_XA_STREAMS,
  ROUND48_LBA,
  round48XaReferenceStream,
  decodeXaReferenceSector,
  buildRound48XaSector,
} from '../../systems/psx/tools/psx-r48-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const imageBytes = readFileSync(ROUND48_IMAGE_PATH);
const IMAGE_OPTIONS = { tracks: ROUND48_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2' };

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

test('Round 48 XA-ADPCM constants/model values: 18x128 sound groups, PSX-SPX filter table, coding info', () => {
  assert.equal(XA_SOUND_GROUPS_PER_SECTOR, 18);
  assert.equal(XA_SOUND_GROUP_BYTES, 128);
  assert.equal(XA_SECTOR_DATA_BYTES, 0x900);
  assert.equal(XA_BLOCKS_PER_GROUP, 4);
  assert.equal(XA_SAMPLES_PER_BLOCK, 28);
  assert.equal(XA_CHANNEL_COUNT, 8);
  assert.equal(XA_SAMPLE_RATE_37800, 37800);
  assert.equal(XA_SAMPLE_RATE_18900, 18900);
  assert.equal(CD_AUDIO_SAMPLE_RATE, 44100);
  assert.equal(CDDA_SECTOR_FRAMES, 588);
  assert.equal(CD_AUDIO_QUEUE_MAX_FRAMES, 4 * 2352);
  assert.deepEqual(XA_ADPCM_FILTER_COEFFICIENTS.map((entry) => [entry.filter, entry.pos, entry.neg]), [
    [0, 0, 0], [1, 60, 0], [2, 115, -52], [3, 98, -55],
  ]);
  assert.deepEqual([...XA_ADPCM_FILTER_POS], [0, 60, 115, 98]);
  assert.deepEqual([...XA_ADPCM_FILTER_NEG], [0, 0, -52, -55]);
  assert.equal(XA_CODING.STEREO, 0x01);
  assert.equal(XA_CODING.EMPHASIS, 0x40);
  assert.equal(XA_MODEL_VALUES.soundGroupsPerSector, 18);
  assert.match(XA_MODEL_VALUES.resampler, /Gaussian interpolation/);
  assert.match(XA_MODEL_VALUES.emphasis, /not applied/);

  assert.deepEqual(decodeXaCodingInfo(0x01), {
    codingInfo: 1, stereo: true, mono: false, reservedMode: false,
    sampleRate: 37800, bitDepth: 4, reservedBitDepth: false, emphasis: false, reservedBit7: false,
  });
  const mono19 = decodeXaCodingInfo(0x04);
  assert.equal(mono19.stereo, false);
  assert.equal(mono19.mono, true);
  assert.equal(mono19.sampleRate, 18900);
  const emph = decodeXaCodingInfo(0x41);
  assert.equal(emph.stereo, true);
  assert.equal(emph.emphasis, true);
  assert.equal(decodeXaCodingInfo(0x11).bitDepth, 8, 'bits 4-5 = 1 selects 8-bit model');
});

test('Round 48 XA-ADPCM decoder matches the independent generator reference for every stream (stereo/mono, 37.8/18.9 kHz, emphasis)', () => {
  const image = buildRound48Image();
  for (const [name, lbas] of Object.entries(ROUND48_XA_STREAMS)) {
    const reference = round48XaReferenceStream(lbas);
    let state = createXaDecodeState();
    let offset = 0;
    for (let index = 0; index < lbas.length; index++) {
      const lba = lbas[index];
      const spec = ROUND48_XA_SECTORS.find((entry) => entry.lba === lba);
      const sector = image.subarray(lba * 2352, (lba + 1) * 2352);
      const decoded = decodeXaSectorTo44100(sector, spec.codingInfo, state);
      state = decoded.state;
      const ref = reference.sectors[index];
      assert.equal(decoded.frames, ref.frames.length / 2, `${name} LBA ${lba} frame count`);
      assert.equal(decoded.stereo, ref.stereo, `${name} LBA ${lba} stereo flag`);
      assert.equal(decoded.sampleRate, ref.sampleRate, `${name} LBA ${lba} sample rate`);
      assert.equal(decoded.emphasis, ref.stereo === decoded.stereo && (spec.codingInfo & 0x40) !== 0);
      assert.deepEqual(Array.from(decoded.interleaved), Array.from(ref.frames), `${name} LBA ${lba} samples equal reference`);
      for (let i = 0; i < ref.frames.length; i++) {
        assert.equal(decoded.interleaved[i], reference.frames[offset + i], `${name} stream sample ${offset + i}`);
      }
      offset += ref.frames.length;
      if (!decoded.stereo) {
        assert.deepEqual(Array.from(decoded.right), Array.from(decoded.left), 'mono duplicates L into R');
      }
    }
    assert.equal(offset, reference.frames.length);
  }
  // Explicit expected frame counts are model values: stereo 2016 native -> 2352/4704; mono 4032 -> 4704/9408.
  const stereo37 = round48XaReferenceStream(ROUND48_XA_STREAMS.stereo37800File1Ch1);
  assert.deepEqual(stereo37.sectors.map((sector) => sector.frames.length / 2), [2352, 2352, 2352, 2352]);
  assert.deepEqual(round48XaReferenceStream(ROUND48_XA_STREAMS.mono37800File1Ch2).sectors.map((s) => s.frames.length / 2), [4704, 4704]);
  assert.deepEqual(round48XaReferenceStream(ROUND48_XA_STREAMS.stereo18900File2Ch1).sectors.map((s) => s.frames.length / 2), [4704, 4704]);
  assert.deepEqual(round48XaReferenceStream(ROUND48_XA_STREAMS.mono18900File2Ch2).sectors.map((s) => s.frames.length / 2), [9408]);
  assert.equal(stereo37.sectors[0].sampleRate, 37800);
  assert.equal(round48XaReferenceStream(ROUND48_XA_STREAMS.stereo18900File2Ch1).sectors[0].sampleRate, 18900);
  assert.equal(round48XaReferenceStream(ROUND48_XA_STREAMS.emphasisFile3Ch1).sectors[0].emphasis, true);
});

test('Round 48 XA-ADPCM decoder formula: shift clamp 13..15 -> 9, filter history and signed 4-bit nibbles', () => {
  // Hand-built one-sector decoder check for the first sample of group 0.
  const sector = new Uint8Array(2352);
  const base = 24;
  // All headers: shift code 12 (shift 0), filter 0; first data byte low nibble = 7.
  for (let g = 0; g < 18; g++) {
    for (let block = 0; block < 4; block++) {
      sector[base + g * 128 + 4 + block * 2] = 0x0c;
      sector[base + g * 128 + 4 + block * 2 + 1] = 0x0c;
    }
  }
  sector[base + 16] = 0x07; // block 0, sample 0: low nibble (left) = 7, high nibble (right) = 0
  const decoded = decodeXaAdpcmSector(sector, 0x01, createXaDecodeState());
  assert.equal(decoded.left[0], 7);
  assert.equal(decoded.right[0], 0);
  assert.equal(decoded.left[1], 0);
  // Shift code 13 behaves like 9 (shift = 3): nibble 7 -> 7 << 3 = 56.
  sector[base + 4] = 0x0d;
  const shifted = decodeXaAdpcmSector(sector, 0x01, createXaDecodeState());
  assert.equal(shifted.left[0], 56);
  // Quantizer clamp: nibble 7 at shift 0 with reference formula is unchanged; resampling keeps endpoints.
  const resampled = resampleXaTo44100(Int16Array.from([0, 100, -100]), XA_SAMPLE_RATE_37800);
  assert.equal(resampled.length, Math.round(3 * 44100 / 37800));
  // Round 49: 4-tap Gaussian interpolation with edges clamped (no linear endpoints).
  assert.equal(typeof resampled[0], 'number');
  assert.notEqual(resampled[0], 0, 'Gaussian kernel uses the previous clamped tap, so endpoint is not exact');
  // The decoder state carries old/older and can be reset.
  const state = createXaDecodeState();
  decodeXaAdpcmSector(buildRound48XaSector(ROUND48_XA_SECTORS[0]), 0x01, state);
  assert.notDeepEqual(state, createXaDecodeState());
  const fresh = decodeXaReferenceSector(buildRound48XaSector(ROUND48_XA_SECTORS[0]), 0x01);
  assert.equal(fresh.left.length, 2016);
  assert.equal(fresh.right.length, 2016);
});

test('Round 48 XA queue -> SPU input: Setfilter/ReadN decodes sectors, reorders file/channel switches and honours Mute/ADPCTL/ATV', () => {
  const cd = makeCdrom();
  setMask(cd, 0x1f);
  command(cd, CDROM_COMMAND.INIT);
  cd.tick(400);
  ack(cd);
  command(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.XA_FILTER | CDROM_MODE.XA_ADPCM]);
  command(cd, CDROM_COMMAND.SETFILTER, [1, 1]);
  command(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x00]);
  issue(cd, CDROM_COMMAND.READN);
  ack(cd);
  cd.tick(CDROM_SEEK_DELAY_CYCLES);
  for (let i = 0; i < 10; i++) cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  // LBA0..3 decoded, LBA4..9 rejected by filter, LBA10+ delivered as data (acknowledged here).
  assert.equal(cd.counters.xaAdpcmSectors, 4);
  assert.equal(cd.counters.sectorsFiltered, 6);
  assert.equal(cd.counters.xaChannelSwitches, 0);
  assert.equal(cd.counters.xaEmphasisSectors, 0);
  assert.equal(cd.audioActive, true);
  assert.equal(cd.audioKind, 'xa');
  const expected = round48XaReferenceStream(ROUND48_XA_STREAMS.stereo37800File1Ch1).frames;
  for (let i = 0; i < 64; i++) {
    const frame = cd.nextAudioFrame();
    assert.deepEqual(frame, [expected[i * 2], expected[i * 2 + 1]], `SPU pull ${i} matches reference`);
  }
  // Mute zeros frames without stopping consumption.
  command(cd, CDROM_COMMAND.MUTE);
  const before = cd.counters.audioFramesConsumed;
  assert.deepEqual(cd.nextAudioFrame(), [0, 0]);
  assert.equal(cd.counters.audioFramesConsumed, before + 1);
  command(cd, CDROM_COMMAND.DEMUTE);
  const resumed = cd.nextAudioFrame();
  assert.deepEqual(resumed, [expected[65 * 2], expected[65 * 2 + 1]]);
  // ADPCTL bit0 mutes XA only; the frame is consumed but silent.
  setBank(cd, 3);
  cd.write8(3, 0x01);
  assert.equal(cd.xaAdpcmMuted, true);
  assert.deepEqual(cd.nextAudioFrame(), [0, 0]);
  assert.deepEqual(cd.nextAudioFrame(), [0, 0]);
  cd.write8(3, 0x00);
  assert.equal(cd.xaAdpcmMuted, false);
  // ATV matrix: L->R at 0x80, L->L at 0x40 (-6 dB model), R path cut.
  cd.atv = [0x40, 0x80, 0x00, 0x00];
  const rawL = expected[68 * 2];
  const rawR = expected[68 * 2 + 1];
  const mixed = cd.nextAudioFrame();
  assert.deepEqual(mixed, [mixCdAudioAtv(rawL, rawR, cd.atv)[0], mixCdAudioAtv(rawL, rawR, cd.atv)[1]]);
  assert.equal(mixed[0], (rawL * 0x40) >> 7, 'ATV0 40h = L scaled by 0.5');
  assert.equal(mixed[1], (rawL * 0x80) >> 7, 'ATV1 80h = L routed to R at 100 %');
  // Second stream: Setfilter file1/ch2 and restart at LBA4 -> channel switch counter.
  cd.atv = [0x80, 0x00, 0x80, 0x00];
  command(cd, CDROM_COMMAND.SETFILTER, [1, 2]);
  command(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x04]);
  issue(cd, CDROM_COMMAND.READN);
  ack(cd);
  cd.tick(CDROM_SEEK_DELAY_CYCLES);
  for (let i = 0; i < 4; i++) cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  assert.equal(cd.counters.xaChannelSwitches, 1);
  assert.equal(cd.counters.xaAdpcmSectors, 6);
  assert.equal(cd.audioKind, 'xa');
  const monoExpected = round48XaReferenceStream(ROUND48_XA_STREAMS.mono37800File1Ch2).frames;
  assert.deepEqual(cd.nextAudioFrame(), [monoExpected[0], monoExpected[1]]);
  assert.deepEqual(cd.nextAudioFrame(), [monoExpected[2], monoExpected[3]]);
});

test('Round 48 XA emphasis flag is detected/counted but not filtered; reserved coding info is counted', () => {
  const cd = makeCdrom();
  setMask(cd, 0x1f);
  command(cd, CDROM_COMMAND.INIT);
  cd.tick(400);
  ack(cd);
  command(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.XA_FILTER | CDROM_MODE.XA_ADPCM]);
  command(cd, CDROM_COMMAND.SETFILTER, [3, 1]);
  command(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x09]); // LBA9 emphasis sector
  issue(cd, CDROM_COMMAND.READN);
  ack(cd);
  cd.tick(CDROM_SEEK_DELAY_CYCLES);
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  assert.equal(cd.counters.xaAdpcmSectors, 1);
  assert.equal(cd.counters.xaEmphasisSectors, 1);
  assert.equal(cd.counters.xaReservedCodingSectors, 0);
  const expected = round48XaReferenceStream(ROUND48_XA_STREAMS.emphasisFile3Ch1).frames;
  assert.deepEqual(cd.nextAudioFrame(), [expected[0], expected[1]]);
  // Reserved coding info (bit7 + mode 2) is counted and still decoded as model.
  const reservedSpec = { lba: 0, file: 4, channel: 1, codingInfo: 0x82 };
  const reservedSector = buildRound48XaSector(reservedSpec, 0);
  const decoded = decodeXaSectorTo44100(reservedSector, reservedSpec.codingInfo, createXaDecodeState());
  assert.equal(decoded.reservedMode, true);
  assert.equal(decoded.reservedBit7, true);
  assert.equal(decoded.frames, 4704, 'reserved mode 2 is decoded with the mono model path');
  // Through Cdrom: reserved coding info and a subheader copy mismatch are counted.
  const before = cd.counters.xaAdpcmSectors;
  cd._decodeXaSector({
    raw: reservedSector,
    codingInfo: reservedSpec.codingInfo,
    file: 4,
    channel: 1,
    subheaderCopyMatches: false,
  });
  assert.equal(cd.counters.xaAdpcmSectors, before + 1);
  assert.equal(cd.counters.xaReservedCodingSectors, 1, 'reserved coding info sector is counted');
  assert.equal(cd.counters.subheaderCopyMismatches, 1, 'subheader copy mismatch is counted');
});

test('Round 48 XA save-state: queue and decoder state round-trip, old states without audio fields load silent', () => {
  const cd = makeCdrom();
  setMask(cd, 0x1f);
  command(cd, CDROM_COMMAND.INIT);
  cd.tick(400);
  ack(cd);
  command(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.XA_FILTER | CDROM_MODE.XA_ADPCM]);
  command(cd, CDROM_COMMAND.SETFILTER, [1, 1]);
  command(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x00]);
  issue(cd, CDROM_COMMAND.READN);
  ack(cd);
  cd.tick(CDROM_SEEK_DELAY_CYCLES);
  for (let i = 0; i < 5; i++) cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  for (let i = 0; i < 100; i++) cd.nextAudioFrame();
  const block = cd.saveState();
  assert.equal(block.version, 1);
  assert.equal(typeof block.state.audioQueue, 'string');
  assert.equal(block.state.audioActive, true);
  assert.equal(block.state.audioKind, 'xa');
  assert.equal(block.state.xaFile, 1);
  assert.equal(block.state.xaChannel, 1);
  assert.equal(block.state.xaCodingInfo, 0x01);
  const restored = makeCdrom();
  assert.equal(restored.loadState(block), true);
  assert.equal(restored.audioActive, true);
  assert.equal(restored.audioKind, 'xa');
  assert.deepEqual(restored.xaDecodeState, cd.xaDecodeState);
  for (let i = 0; i < 40; i++) {
    assert.deepEqual(restored.nextAudioFrame(), cd.nextAudioFrame(), `restored frame ${i}`);
  }
  // Save-state v1 block without Round-48 audio fields (old v4/v5 state) loads as silence.
  const legacyBlock = { ...block, state: { ...block.state } };
  delete legacyBlock.state.audioActive;
  delete legacyBlock.state.audioKind;
  delete legacyBlock.state.audioQueue;
  delete legacyBlock.state.xaDecodeState;
  delete legacyBlock.state.xaFile;
  delete legacyBlock.state.xaChannel;
  delete legacyBlock.state.xaCodingInfo;
  delete legacyBlock.state.cddaLoadedLba;
  delete legacyBlock.state.cddaNextLba;
  const legacy = makeCdrom();
  assert.equal(legacy.loadState(legacyBlock), true);
  assert.equal(legacy.audioActive, false);
  assert.equal(legacy.audioKind, null);
  assert.deepEqual(legacy.audioQueue, []);
  assert.deepEqual(legacy.xaDecodeState, createXaDecodeState());
  assert.equal(legacy.nextAudioFrame(), null);
});

test('Round 48 CD-DA sector decode: raw 2352 bytes -> 588 stereo LE frames; AVOL 0x80 = 100 %, clipping', async () => {
  const { round48CddaReference } = await import('../../systems/psx/tools/psx-r48-cd-images.js');
  const image = buildRound48Image();
  const lba = ROUND48_LBA.CDDA_START;
  const raw = image.subarray(lba * 2352, (lba + 1) * 2352);
  const decoded = decodeCddaSector(raw);
  const reference = round48CddaReference(lba);
  assert.equal(decoded.frames, 588);
  assert.equal(decoded.interleaved.length, 1176);
  for (let i = 0; i < reference.length; i++) {
    assert.equal(decoded.interleaved[i], reference[i], `CD-DA sample ${i}`);
  }
  assert.equal(applyCdAudioVolume(1000, 0x0080), 1000, '0x0080 = 100 %');
  assert.equal(applyCdAudioVolume(1000, 0x0040), 500, '0x0040 = 50 %');
  assert.equal(applyCdAudioVolume(1000, 0x0000), 0);
  assert.equal(applyCdAudioVolume(-1000, 0x0040), -500);
  assert.equal(applyCdAudioVolume(0x7fff, 0x0100), 0x7fff, '2x gain clips at +32767');
  assert.equal(applyCdAudioVolume(-0x8000, 0x0100), -0x8000, '2x gain clips at -32768');
  assert.deepEqual(mixCdAudioAtv(100, -200, [0x80, 0, 0x80, 0]), [100, -200]);
  assert.deepEqual(mixCdAudioAtv(100, -200, [0x40, 0x80, 0x00, 0x00]), [50, 100]);
});
