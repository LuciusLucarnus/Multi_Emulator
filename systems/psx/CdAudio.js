/**
 * PolyCore – PlayStation 1 CD audio decoding (Round 48): XA-ADPCM and CD-DA.
 *
 * Sources:
 * - PSX-SPX "CDROM Format" / "CDROM XA Audio ADPCM Compression"
 *   (https://psx-spx.consoledev.net/cdromformat/):
 *   - A Mode2 Form2 XA-ADPCM sector carries 18 sound groups of 128 bytes
 *     (900h bytes). Each group has 16 header bytes and 28 data words
 *     (4 bytes each). Header byte bits 0-3 = shift (0..12, 13..15 act as 9),
 *     bits 4-5 = filter (0..3), bits 6-7 unused. The copy headers at 00h..03h
 *     and 0Ch..0Fh allow error repair.
 *   - 4-bit data words hold one nibble per block: stereo alternates left
 *     (low nibble) and right (high nibble) for 4 blocks; mono uses low and
 *     high nibbles as consecutive samples for 4 blocks.
 *   - Decoder: signed4 << (12 - shift) + ((old * f0 + older * f1 + 32) >> 6),
 *     clamped to signed 16-bit. XA uses the first four SPU filter coefficient
 *     pairs only: pos (0, +60, +115, +98), neg (0, 0, -52, -55).
 *   - Coding info (subheader byte 3): bits 0-1 mono/stereo (0=mono, 1=stereo),
 *     bit 2 sample rate (0=37800 Hz, 1=18900 Hz), bits 4-5 bits/sample
 *     (0=4 bit, 1=8 bit), bit 6 emphasis.
 * - psx.wiki "XA Audio" (sound group / header / data word layout, bit layout).
 * - PSX-SPX "CDROM Disk Format": CD-DA audio sectors are 2352 raw bytes =
 *   588 stereo 16-bit little-endian samples at 44100 Hz (75 sectors/s).
 * - PSX-SPX "SPU" / psx.wiki "CD-ROM Registers": CD-ROM ATV0..3 volume matrix
 *   80h = 0 dB / 100 %, 40h = -6 dB; 00h cuts the path.
 *
 * Model values (not silicon-exact, also listed in README):
 * - Round 49: resampling 37800/18900 Hz -> 44100 Hz uses the same 4-tap
 *   Gaussian interpolation and 512-entry table as SPU voices (SPU_GAUSSIAN_TABLE
 *   from Spu.js): taps at floor-1..floor+2, phase i = floor(frac*256), sum >> 15.
 *   The sample phase is exact integer arithmetic per sector; the table is the
 *   documented SPU reference table, not a silicon measurement of XA.
 * - XA emphasis is detected and counted but not filtered: PSX-SPX notes that
 *   the exact XA emphasis formula is unknown and unused by known games.
 * - 8-bit XA-ADPCM is decoded as a model (4 streams per group using headers
 *   4..7); 4-bit is the format required and tested by Round 48.
 * - The audio queue holds at most CD_AUDIO_QUEUE_MAX_FRAMES frames; overflow
 *   drops the oldest frames and counts them (model back-pressure).
 * - The XA decoder state (old/older) resets on a file/channel/format switch
 *   and when playback starts (PSX-SPX says hardware keeps "garbage" or the
 *   previous values depending on seek/errors; reset is a deterministic model).
 */

import { SPU_GAUSSIAN_TABLE } from './Spu.js';

export const XA_SOUND_GROUPS_PER_SECTOR = 18;
export const XA_SOUND_GROUP_BYTES = 128;
export const XA_SECTOR_DATA_OFFSET = 24; // sync(12)+header(4)+subheader(4)+copy(4)
export const XA_SECTOR_DATA_BYTES = 0x900;
export const XA_BLOCKS_PER_GROUP = 4;
export const XA_SAMPLES_PER_BLOCK = 28;
export const XA_CHANNEL_COUNT = 8; // 8 interleaved channels in the subheader (0..7 model range; CN is 5 bits)

export const XA_SAMPLE_RATE_37800 = 37800;
export const XA_SAMPLE_RATE_18900 = 18900;
export const CD_AUDIO_SAMPLE_RATE = 44100;
export const CDDA_SECTOR_FRAMES = 588; // 2352 bytes / 4 (stereo 16-bit)
export const CD_AUDIO_QUEUE_MAX_FRAMES = 4 * 2352;

/**
 * XA-ADPCM filter coefficient table (PSX-SPX "Pos/neg Tables"). XA supports
 * only filter indices 0..3 (unlike SPU-ADPCM with 5 filters).
 */
export const XA_ADPCM_FILTER_COEFFICIENTS = Object.freeze([
  Object.freeze({ filter: 0, pos: 0, neg: 0 }),
  Object.freeze({ filter: 1, pos: 60, neg: 0 }),
  Object.freeze({ filter: 2, pos: 115, neg: -52 }),
  Object.freeze({ filter: 3, pos: 98, neg: -55 }),
]);

export const XA_ADPCM_FILTER_POS = Object.freeze(XA_ADPCM_FILTER_COEFFICIENTS.map((entry) => entry.pos));
export const XA_ADPCM_FILTER_NEG = Object.freeze(XA_ADPCM_FILTER_COEFFICIENTS.map((entry) => entry.neg));

export const XA_CODING = Object.freeze({
  MODE_MASK: 0x03,
  MONO: 0x00,
  STEREO: 0x01,
  SAMPLE_RATE: 0x04,
  RATE_MASK: 0x04,
  BIT_DEPTH_MASK: 0x30,
  BIT_DEPTH_4: 0x00,
  BIT_DEPTH_8: 0x10,
  EMPHASIS: 0x40,
  RESERVED: 0x80,
});

export const XA_MODEL_VALUES = Object.freeze({
  soundGroupsPerSector: XA_SOUND_GROUPS_PER_SECTOR,
  soundGroupBytes: XA_SOUND_GROUP_BYTES,
  sectorDataBytes: XA_SECTOR_DATA_BYTES,
  blocksPerGroup: XA_BLOCKS_PER_GROUP,
  samplesPerBlock: XA_SAMPLES_PER_BLOCK,
  filterCoefficients: 'PSX-SPX pos (0,60,115,98) / neg (0,0,-52,-55), filter 0..3',
  predictFormula: '(old*f0 + older*f1 + 32) >> 6 (arithmetic shift)',
  sampleRates: [XA_SAMPLE_RATE_37800, XA_SAMPLE_RATE_18900],
  outputSampleRate: CD_AUDIO_SAMPLE_RATE,
  resampler: 'Round 49: SPU 4-tap Gaussian interpolation with the 512-entry SPU_GAUSSIAN_TABLE, phase floor(frac*256), sum >> 15; exact integer ratio 7/6 (37800 Hz) and 7/3 (18900 Hz) per sector',
  emphasis: 'bit detected and counted; filter not applied (formula unknown in PSX-SPX)',
  eightBit: 'model decode (4 streams per group, headers 4..7); 4-bit is the tested format',
  queueMaxFrames: CD_AUDIO_QUEUE_MAX_FRAMES,
});

function s16(value) {
  return (value << 16) >> 16;
}

function clamp16(value) {
  return value < -0x8000 ? -0x8000 : value > 0x7fff ? 0x7fff : value;
}

/** Coding info decode (subheader byte 3). */
export function decodeXaCodingInfo(codingInfo) {
  const ci = Number(codingInfo) & 0xff;
  const mode = ci & XA_CODING.MODE_MASK;
  const depthCode = (ci & XA_CODING.BIT_DEPTH_MASK) >> 4;
  return {
    codingInfo: ci,
    stereo: mode === XA_CODING.STEREO,
    mono: mode === XA_CODING.MONO,
    reservedMode: mode >= 2,
    sampleRate: (ci & XA_CODING.SAMPLE_RATE) !== 0 ? XA_SAMPLE_RATE_18900 : XA_SAMPLE_RATE_37800,
    bitDepth: depthCode === 1 ? 8 : 4,
    reservedBitDepth: depthCode >= 2,
    emphasis: (ci & XA_CODING.EMPHASIS) !== 0,
    reservedBit7: (ci & XA_CODING.RESERVED) !== 0,
  };
}

export function createXaDecodeState() {
  return { old: [0, 0], older: [0, 0] };
}

export function resetXaDecodeState(state) {
  if (!state) return createXaDecodeState();
  state.old = [0, 0];
  state.older = [0, 0];
  return state;
}

function normalizeXaState(state) {
  if (!state || typeof state !== 'object') return createXaDecodeState();
  if (!Array.isArray(state.old)) state.old = [0, 0];
  if (!Array.isArray(state.older)) state.older = [0, 0];
  state.old[0] = s16(Number(state.old[0]) || 0);
  state.old[1] = s16(Number(state.old[1]) || 0);
  state.older[0] = s16(Number(state.older[0]) || 0);
  state.older[1] = s16(Number(state.older[1]) || 0);
  return state;
}

function decodeXaNibbleStream(group, blk, nibble, samples, side, state) {
  const header = group[4 + blk * 2 + nibble];
  let shiftValue = header & 0x0f;
  if (shiftValue > 12) shiftValue = 9; // PSX-SPX: reserved 13..15 act as shift 9
  const shift = 12 - shiftValue;
  const filter = (header >> 4) & 0x03;
  const f0 = XA_ADPCM_FILTER_POS[filter];
  const f1 = XA_ADPCM_FILTER_NEG[filter];
  let old = state.old[side];
  let older = state.older[side];
  for (let j = 0; j < XA_SAMPLES_PER_BLOCK; j++) {
    const byte = group[16 + blk + j * 4];
    const rawNibble = nibble === 0 ? (byte & 0x0f) : ((byte >> 4) & 0x0f);
    const signedNibble = rawNibble >= 8 ? rawNibble - 16 : rawNibble;
    let sample = (signedNibble << shift) + ((old * f0 + older * f1 + 32) >> 6);
    sample = clamp16(sample);
    samples.push(sample);
    older = old;
    old = sample;
  }
  state.old[side] = old;
  state.older[side] = older;
}

function decodeXaEightBitStream(group, stream, samples, side, state) {
  const header = group[4 + stream];
  let shiftValue = header & 0x0f;
  if (shiftValue > 12) shiftValue = 9;
  const shift = shiftValue;
  const filter = (header >> 4) & 0x03;
  const f0 = XA_ADPCM_FILTER_POS[filter];
  const f1 = XA_ADPCM_FILTER_NEG[filter];
  let old = state.old[side];
  let older = state.older[side];
  for (let j = 0; j < XA_SAMPLES_PER_BLOCK; j++) {
    const raw = group[16 + j * 4 + stream];
    const signedByte = raw >= 0x80 ? raw - 0x100 : raw;
    let sample = ((signedByte << 8) >> shift) + ((old * f0 + older * f1 + 32) >> 6);
    sample = clamp16(sample);
    samples.push(sample);
    older = old;
    old = sample;
  }
  state.old[side] = old;
  state.older[side] = older;
}

/**
 * Decode one XA-ADPCM sector (raw 2352-byte sector or the 2324-byte Form2
 * payload) into 44100 Hz-ready source channels at the sector's native rate.
 * Returns {left, right, stereo, sampleRate, bitDepth, emphasis, frames,
 * samplesPerChannel, state, coding}.
 */
export function decodeXaAdpcmSector(sector, codingInfo, state = createXaDecodeState()) {
  const bytes = sector instanceof Uint8Array ? sector : Uint8Array.from(sector ?? []);
  const offset = bytes.length === XA_SECTOR_DATA_BYTES ? 0 : XA_SECTOR_DATA_OFFSET;
  if (bytes.length < offset + XA_SECTOR_DATA_BYTES) {
    throw new RangeError(`XA-ADPCM sector too short (${bytes.length} bytes)`);
  }
  const decodeState = normalizeXaState(state);
  const coding = decodeXaCodingInfo(codingInfo);
  const leftSamples = [];
  const rightSamples = [];

  for (let g = 0; g < XA_SOUND_GROUPS_PER_SECTOR; g++) {
    const base = offset + g * XA_SOUND_GROUP_BYTES;
    const group = bytes.subarray(base, base + XA_SOUND_GROUP_BYTES);
    if (coding.bitDepth === 8) {
      if (coding.stereo) {
        const l1 = [];
        const r1 = [];
        const l2 = [];
        const r2 = [];
        // streams 0..3: block1 L/R, block2 L/R (headers 4..7)
        decodeXaEightBitStream(group, 0, l1, 0, decodeState);
        decodeXaEightBitStream(group, 1, r1, 1, decodeState);
        decodeXaEightBitStream(group, 2, l2, 0, decodeState);
        decodeXaEightBitStream(group, 3, r2, 1, decodeState);
        for (let i = 0; i < XA_SAMPLES_PER_BLOCK; i++) {
          leftSamples.push(l1[i]);
          rightSamples.push(r1[i]);
        }
        for (let i = 0; i < XA_SAMPLES_PER_BLOCK; i++) {
          leftSamples.push(l2[i]);
          rightSamples.push(r2[i]);
        }
      } else {
        const mono = [];
        for (let stream = 0; stream < 4; stream++) decodeXaEightBitStream(group, stream, mono, 0, decodeState);
        for (let i = 0; i < mono.length; i++) {
          leftSamples.push(mono[i]);
          rightSamples.push(mono[i]);
        }
      }
      continue;
    }
    if (coding.stereo) {
      for (let blk = 0; blk < XA_BLOCKS_PER_GROUP; blk++) {
        decodeXaNibbleStream(group, blk, 0, leftSamples, 0, decodeState);
        decodeXaNibbleStream(group, blk, 1, rightSamples, 1, decodeState);
      }
    } else {
      for (let blk = 0; blk < XA_BLOCKS_PER_GROUP; blk++) {
        decodeXaNibbleStream(group, blk, 0, leftSamples, 0, decodeState);
        decodeXaNibbleStream(group, blk, 1, leftSamples, 0, decodeState);
      }
      for (let i = 0; i < leftSamples.length; i++) rightSamples.push(leftSamples[i]);
    }
  }

  return {
    left: Int16Array.from(leftSamples),
    right: Int16Array.from(rightSamples),
    stereo: coding.stereo,
    bitDepth: coding.bitDepth,
    sampleRate: coding.sampleRate,
    emphasis: coding.emphasis,
    reservedMode: coding.reservedMode,
    reservedBitDepth: coding.reservedBitDepth,
    reservedBit7: coding.reservedBit7,
    coding,
    frames: leftSamples.length,
    samplesPerChannel: leftSamples.length,
    state: decodeState,
  };
}

/**
 * Resample one native-rate XA channel to 44.1 kHz with the SPU's 4-tap
 * Gaussian interpolation (exact same table and formula as SPU voices:
 * SPU_GAUSSIAN_TABLE, sum >> 15). The ratios 44100/37800 = 7/6 and
 * 44100/18900 = 7/3 are exact, so a sector always yields an integer number of
 * output frames and no phase state carries across sector boundaries. Out-of-
 * range taps at the sector edges clamp to the nearest input sample (model value).
 */
export function resampleXaTo44100(samples, sampleRate = XA_SAMPLE_RATE_37800) {
  const input = samples instanceof Int16Array ? samples : Int16Array.from(samples ?? []);
  const n = input.length;
  if (n === 0) return new Int16Array(0);
  if (sampleRate !== XA_SAMPLE_RATE_37800 && sampleRate !== XA_SAMPLE_RATE_18900) {
    return Int16Array.from(input);
  }
  const outCount = Math.round((n * CD_AUDIO_SAMPLE_RATE) / sampleRate);
  const out = new Int16Array(outCount);
  const g = SPU_GAUSSIAN_TABLE;
  const tap = (index) => input[index < 0 ? 0 : index >= n ? n - 1 : index];
  for (let k = 0; k < outCount; k++) {
    const numerator = k * sampleRate;
    const base = Math.floor(numerator / CD_AUDIO_SAMPLE_RATE);
    const frac = numerator - base * CD_AUDIO_SAMPLE_RATE;
    const i = Math.min(255, Math.floor((frac * 256) / CD_AUDIO_SAMPLE_RATE));
    const oldest = tap(base - 1);
    const older = tap(base);
    const old = tap(base + 1);
    const newest = tap(base + 2);
    const sum = oldest * g[0xff - i]
      + older * g[0x1ff - i]
      + old * g[0x100 + i]
      + newest * g[i];
    out[k] = clamp16(sum >> 15);
  }
  return out;
}

/** Decode a whole XA sector to interleaved 44.1 kHz stereo frames (L,R,...). */
export function decodeXaSectorTo44100(sector, codingInfo, state = createXaDecodeState()) {
  const decoded = decodeXaAdpcmSector(sector, codingInfo, state);
  const left = resampleXaTo44100(decoded.left, decoded.sampleRate);
  const right = decoded.stereo ? resampleXaTo44100(decoded.right, decoded.sampleRate) : left;
  const frames = left.length;
  const interleaved = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    interleaved[i * 2] = left[i];
    interleaved[i * 2 + 1] = right[i];
  }
  return { ...decoded, left, right, frames, interleaved };
}

/** Decode one CD-DA raw 2352-byte audio sector to 588 stereo frames. */
export function decodeCddaSector(rawSector) {
  const bytes = rawSector instanceof Uint8Array ? rawSector : Uint8Array.from(rawSector ?? []);
  if (bytes.length < CDDA_SECTOR_FRAMES * 4) {
    throw new RangeError(`CD-DA sector too short (${bytes.length} bytes)`);
  }
  const left = new Int16Array(CDDA_SECTOR_FRAMES);
  const right = new Int16Array(CDDA_SECTOR_FRAMES);
  const interleaved = new Int16Array(CDDA_SECTOR_FRAMES * 2);
  for (let i = 0; i < CDDA_SECTOR_FRAMES; i++) {
    const o = i * 4;
    const l = s16(bytes[o] | (bytes[o + 1] << 8));
    const r = s16(bytes[o + 2] | (bytes[o + 3] << 8));
    left[i] = l;
    right[i] = r;
    interleaved[i * 2] = l;
    interleaved[i * 2 + 1] = r;
  }
  return { left, right, frames: CDDA_SECTOR_FRAMES, interleaved };
}

/**
 * CD-ROM ATV volume matrix (ATV0..3, each 0..FFh, 80h = 100 %).
 * ATV0: L->L, ATV1: L->R, ATV2: R->R, ATV3: R->L.
 */
export function mixCdAudioAtv(left, right, atv = [0x80, 0x00, 0x80, 0x00]) {
  const l = s16(Number(left) || 0);
  const r = s16(Number(right) || 0);
  const a = Array.isArray(atv) && atv.length >= 4 ? atv : [0x80, 0x00, 0x80, 0x00];
  const outL = clamp16((l * (Number(a[0]) & 0xff) + r * (Number(a[3]) & 0xff)) >> 7);
  const outR = clamp16((l * (Number(a[1]) & 0xff) + r * (Number(a[2]) & 0xff)) >> 7);
  return [outL, outR];
}

/**
 * SPU CD/external input volume (model value requested by Round 48):
 * 16-bit signed register with 0x0080 = 100 %; value/128 gain. PSX-SPX lists
 * these registers as signed 16-bit (-8000h..+7FFFh); the 0x80 = 100 % scale
 * is the documented Round-48 model value.
 */
export function applyCdAudioVolume(sample, volume) {
  const s = s16(Number(sample) || 0);
  const v = s16(Number(volume) || 0);
  return clamp16((s * v) >> 7);
}

export { s16, clamp16 };
