#!/usr/bin/env node
/**
 * Builds PolyCore's Round-48 synthetic PSX CD audio test image:
 * tests/psx/images/polycore-r48-cd.img (raw 2352-byte sectors, 24 sectors).
 *
 * All bytes are generated here. No foreign ROMs, BIOS, game data, audio or
 * licence data are used. Layout:
 * - Track 1 Data (LBA 0..15):
 *   LBA 0..3  XA-ADPCM stereo 37.8 kHz, file 1 channel 1, coding 01h
 *   LBA 4..5  XA-ADPCM mono   37.8 kHz, file 1 channel 2, coding 00h
 *   LBA 6..7  XA-ADPCM stereo 18.9 kHz, file 2 channel 1, coding 05h
 *   LBA 8     XA-ADPCM mono   18.9 kHz, file 2 channel 2, coding 04h
 *   LBA 9     XA-ADPCM stereo 37.8 kHz, file 3 channel 1, coding 41h
 *             (emphasis flag set; detected/counted, filter not applied)
 *   LBA 10..15 Mode 2 Form 1 filler data (host-readable data sectors)
 * - Track 2 Audio (LBA 16..23): 8 raw CD-DA sectors with deterministic
 *   16-bit stereo 44.1 kHz PCM.
 * - Lead-out after LBA 23 (MSF 00:02:48, lead-in 150 frames).
 *
 * Reference audio: decodeXaReferenceStream() below is an independent second
 * implementation of the PSX-SPX XA decoder/resampler (no import from
 * CdAudio.js, same published formula) and round48CddaReference() returns the
 * PCM written into the CD-DA sectors. Tests and hex-program generators use
 * these samples as the reference for "decoded samples are correct".
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PSX_CD_RAW_SECTOR_SIZE,
  PSX_CD_DATA_SIZE,
  PSX_CD_FORM2_PAYLOAD_SIZE,
  PSX_CD_LEAD_IN_FRAMES,
  PSX_CD_SYNC,
  PSX_CD_SUBMODE,
  lbaToMsf,
  binaryToBcd,
} from '../CdImage.js';
import { generateSectorEdcEcc } from '../CdErrorCorrection.js';
import { SPU_GAUSSIAN_TABLE } from '../Spu.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND48_IMAGE_SECTOR_COUNT = 24;
export const ROUND48_TRACK2_START = 16;
export const ROUND48_LEAD_OUT_LBA = ROUND48_IMAGE_SECTOR_COUNT;
export const ROUND48_IMAGE_PATH = join(ROOT, 'tests', 'psx', 'images', 'polycore-r48-cd.img');
export const ROUND48_IMAGE_BYTES = ROUND48_IMAGE_SECTOR_COUNT * PSX_CD_RAW_SECTOR_SIZE;
export const ROUND48_XA_DATA_OFFSET = 24;

export const ROUND48_IMAGE_TRACKS = Object.freeze([
  Object.freeze({ number: 1, type: 'data', startLba: 0 }),
  Object.freeze({ number: 2, type: 'audio', startLba: ROUND48_TRACK2_START }),
]);

export const ROUND48_LBA = Object.freeze({
  XA_STEREO_37800_START: 0,
  XA_MONO_37800_START: 4,
  XA_STEREO_18900_START: 6,
  XA_MONO_18900_START: 8,
  XA_EMPHASIS: 9,
  DATA_START: 10,
  FILLER_START: 11,
  CDDA_START: 16,
  CDDA_END: 23,
});

export const ROUND48_XA_SECTORS = Object.freeze([
  Object.freeze({ lba: 0, file: 1, channel: 1, codingInfo: 0x01, label: 'xa-stereo-37k-f1c1' }),
  Object.freeze({ lba: 1, file: 1, channel: 1, codingInfo: 0x01, label: 'xa-stereo-37k-f1c1' }),
  Object.freeze({ lba: 2, file: 1, channel: 1, codingInfo: 0x01, label: 'xa-stereo-37k-f1c1' }),
  Object.freeze({ lba: 3, file: 1, channel: 1, codingInfo: 0x01, label: 'xa-stereo-37k-f1c1' }),
  Object.freeze({ lba: 4, file: 1, channel: 2, codingInfo: 0x00, label: 'xa-mono-37k-f1c2' }),
  Object.freeze({ lba: 5, file: 1, channel: 2, codingInfo: 0x00, label: 'xa-mono-37k-f1c2' }),
  Object.freeze({ lba: 6, file: 2, channel: 1, codingInfo: 0x05, label: 'xa-stereo-19k-f2c1' }),
  Object.freeze({ lba: 7, file: 2, channel: 1, codingInfo: 0x05, label: 'xa-stereo-19k-f2c1' }),
  Object.freeze({ lba: 8, file: 2, channel: 2, codingInfo: 0x04, label: 'xa-mono-19k-f2c2' }),
  Object.freeze({ lba: 9, file: 3, channel: 1, codingInfo: 0x41, label: 'xa-stereo-37k-emphasis-f3c1' }),
]);

/** XA test streams: consecutive sectors sharing one decoder state. */
export const ROUND48_XA_STREAMS = Object.freeze({
  stereo37800File1Ch1: Object.freeze([0, 1, 2, 3]),
  mono37800File1Ch2: Object.freeze([4, 5]),
  stereo18900File2Ch1: Object.freeze([6, 7]),
  mono18900File2Ch2: Object.freeze([8]),
  emphasisFile3Ch1: Object.freeze([9]),
});

export const ROUND48_XA_FILTER_COEFFICIENTS = Object.freeze([
  Object.freeze([0, 0]),
  Object.freeze([60, 0]),
  Object.freeze([115, -52]),
  Object.freeze([98, -55]),
]);

const SHIFT_CODES = [12, 8, 4, 0, 13, 9, 6, 2];
const XA_SHIFT_HEADER = (code) => code & 0x0f;
const XA_FILTER_HEADER = (filter) => (filter & 0x03) << 4;

function round48SectorBytes(lba) {
  const m = lbaToMsf(lba, PSX_CD_LEAD_IN_FRAMES);
  return [binaryToBcd(m.minute), binaryToBcd(m.second), binaryToBcd(m.frame)];
}

function writeHeader(sector, lba, mode) {
  for (let i = 0; i < PSX_CD_SYNC.length; i++) sector[i] = PSX_CD_SYNC[i];
  const [mm, ss, ff] = round48SectorBytes(lba);
  sector[12] = mm;
  sector[13] = ss;
  sector[14] = ff;
  sector[15] = mode;
}

function xaNibble(lba, group, block, stream, sample) {
  // Deterministic 4-bit signed-ish nibble sequence (0..15), varied per sector.
  return (sample * 3 + block * 5 + stream * 9 + group * 2 + lba * 7) & 0x0f;
}

function xaHeaderByte(lba, group, block, stream, codingInfo) {
  const shiftCode = SHIFT_CODES[(group * 2 + block * 3 + stream + lba) % SHIFT_CODES.length];
  const filter = (group + block + stream + (codingInfo & 0x03)) & 0x03;
  return XA_FILTER_HEADER(filter) | XA_SHIFT_HEADER(shiftCode);
}

/** Build one Mode 2 Form 2 XA-ADPCM sector from the spec. */
export function buildRound48XaSector(spec, lba = spec.lba) {
  const sector = new Uint8Array(PSX_CD_RAW_SECTOR_SIZE);
  writeHeader(sector, lba, 2);
  const submode = PSX_CD_SUBMODE.AUDIO | PSX_CD_SUBMODE.FORM2 | PSX_CD_SUBMODE.REALTIME;
  sector[16] = spec.file & 0xff;
  sector[17] = spec.channel & 0xff;
  sector[18] = submode;
  sector[19] = spec.codingInfo & 0xff;
  sector[20] = spec.file & 0xff;
  sector[21] = spec.channel & 0xff;
  sector[22] = submode;
  sector[23] = spec.codingInfo & 0xff;
  for (let g = 0; g < 18; g++) {
    const base = ROUND48_XA_DATA_OFFSET + g * 128;
    const group = sector.subarray(base, base + 128);
    for (let i = 0; i < 16; i++) group[i] = 0;
    for (let block = 0; block < 4; block++) {
      for (let stream = 0; stream < 2; stream++) {
        group[4 + block * 2 + stream] = xaHeaderByte(lba, g, block, stream, spec.codingInfo);
      }
    }
    for (let i = 0; i < 4; i++) {
      group[i] = group[4 + i];
      group[12 + i] = group[8 + i];
    }
    for (let block = 0; block < 4; block++) {
      for (let sample = 0; sample < 28; sample++) {
        const low = xaNibble(lba, g, block, 0, sample);
        const high = xaNibble(lba, g, block, 1, sample);
        group[16 + sample * 4 + block] = (high << 4) | low;
      }
    }
  }
  // Round 49: real Form2 EDC at 2348..2351 (valid EDC/ECC in data sectors too).
  generateSectorEdcEcc(sector);
  return sector;
}

function fillDataPayload(target, offset, length, tag, lba) {
  for (let i = 0; i < length; i++) {
    target[offset + i] = (((i * 37) ^ (tag * 13) ^ (lba * 7)) + (i >>> 2) + 0x40) & 0xff;
  }
}

function buildDataSector(lba, tag) {
  const sector = new Uint8Array(PSX_CD_RAW_SECTOR_SIZE);
  writeHeader(sector, lba, 2);
  const submode = PSX_CD_SUBMODE.DATA;
  sector[16] = 1;
  sector[17] = 1;
  sector[18] = submode;
  sector[19] = 0;
  sector[20] = 1;
  sector[21] = 1;
  sector[22] = submode;
  sector[23] = 0;
  fillDataPayload(sector, 24, PSX_CD_DATA_SIZE, tag, lba);
  generateSectorEdcEcc(sector);
  return sector;
}

/** Deterministic CD-DA PCM for one audio sector (588 stereo frames). */
export function round48CddaReference(lba) {
  const frames = 588;
  const out = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const left = ((i * 7 + lba * 131) % 20001) - 10000;
    const right = ((i * 11 + lba * 173) % 18001) - 9000;
    out[i * 2] = left;
    out[i * 2 + 1] = right;
  }
  return out;
}

function buildCddaSector(lba) {
  const sector = new Uint8Array(PSX_CD_RAW_SECTOR_SIZE);
  const pcm = round48CddaReference(lba);
  for (let i = 0; i < 588; i++) {
    const left = pcm[i * 2] & 0xffff;
    const right = pcm[i * 2 + 1] & 0xffff;
    sector[i * 4] = left & 0xff;
    sector[i * 4 + 1] = (left >>> 8) & 0xff;
    sector[i * 4 + 2] = right & 0xff;
    sector[i * 4 + 3] = (right >>> 8) & 0xff;
  }
  return sector;
}

function clamp16Reference(value) {
  return value < -32768 ? -32768 : value > 32767 ? 32767 : value;
}

function s16Reference(value) {
  const v = value & 0xffff;
  return v >= 0x8000 ? v - 0x10000 : v;
}

/**
 * Independent reference XA decoder (PSX-SPX formula) for one sector. State
 * {old:[l,r], older:[l,r]} is shared across consecutive sectors of a stream.
 */
export function decodeXaReferenceSector(sector, codingInfo, state = { old: [0, 0], older: [0, 0] }) {
  const bytes = sector instanceof Uint8Array ? sector : Uint8Array.from(sector);
  const ci = codingInfo & 0xff;
  const stereo = (ci & 0x03) === 0x01;
  const rate18900 = (ci & 0x04) !== 0;
  const bitDepth8 = ((ci & 0x30) >> 4) === 1;
  const emphasis = (ci & 0x40) !== 0;
  if (bitDepth8) {
    // Model 8-bit decode (4 streams per group, headers 4..7), same model as
    // CdAudio.js; the test image uses 4-bit only.
    const left = [];
    const right = [];
    for (let g = 0; g < 18; g++) {
      const base = 24 + g * 128;
      for (let stream = 0; stream < (stereo ? 4 : 4); stream++) {
        const header = bytes[base + 4 + stream];
        let shiftCode = header & 0x0f;
        if (shiftCode > 12) shiftCode = 9;
        const filter = (header >> 4) & 0x03;
        const f0 = ROUND48_XA_FILTER_COEFFICIENTS[filter][0];
        const f1 = ROUND48_XA_FILTER_COEFFICIENTS[filter][1];
        const side = stream & 1;
        let old = state.old[side];
        let older = state.older[side];
        for (let j = 0; j < 28; j++) {
          const raw = bytes[base + 16 + j * 4 + stream];
          const signed = raw >= 0x80 ? raw - 0x100 : raw;
          const sample = clamp16Reference(((signed << 8) >> shiftCode) + ((old * f0 + older * f1 + 32) >> 6));
          if (stereo) (side === 0 ? left : right).push(sample);
          else left.push(sample);
          older = old;
          old = sample;
        }
        state.old[side] = old;
        state.older[side] = older;
      }
    }
    const l = Int16Array.from(left);
    const r = stereo ? Int16Array.from(right) : Int16Array.from(left);
    return { left: l, right: r, stereo, sampleRate: rate18900 ? 18900 : 37800, emphasis };
  }
  const left = [];
  const right = [];
  for (let g = 0; g < 18; g++) {
    const base = 24 + g * 128;
    for (let block = 0; block < 4; block++) {
      for (let stream = 0; stream < 2; stream++) {
        const header = bytes[base + 4 + block * 2 + stream];
        let shiftCode = header & 0x0f;
        if (shiftCode > 12) shiftCode = 9;
        const shift = 12 - shiftCode;
        const filter = (header >> 4) & 0x03;
        const f0 = ROUND48_XA_FILTER_COEFFICIENTS[filter][0];
        const f1 = ROUND48_XA_FILTER_COEFFICIENTS[filter][1];
        const side = stereo ? stream : 0;
        let old = state.old[side];
        let older = state.older[side];
        for (let j = 0; j < 28; j++) {
          const byte = bytes[base + 16 + j * 4 + block];
          const nibble = stream === 0 ? (byte & 0x0f) : ((byte >> 4) & 0x0f);
          const signed = nibble >= 8 ? nibble - 16 : nibble;
          const sample = clamp16Reference((signed << shift) + ((old * f0 + older * f1 + 32) >> 6));
          if (stereo) (stream === 0 ? left : right).push(sample);
          else left.push(sample);
          older = old;
          old = sample;
        }
        state.old[side] = old;
        state.older[side] = older;
      }
    }
  }
  const l = Int16Array.from(left);
  const r = stereo ? Int16Array.from(right) : Int16Array.from(left);
  return { left: l, right: r, stereo, sampleRate: rate18900 ? 18900 : 37800, emphasis };
}

/**
 * Round 49 Gaussian resampling reference 37.8/18.9/18.9 kHz -> 44.1 kHz:
 * same 4-tap SPU table/formula as CdAudio.js, implemented independently here.
 */
export function resampleReference(samples, sampleRate) {
  const input = samples instanceof Int16Array ? samples : Int16Array.from(samples);
  const n = input.length;
  const outCount = Math.round((n * 44100) / sampleRate);
  const out = new Int16Array(outCount);
  const g = SPU_GAUSSIAN_TABLE;
  const tap = (index) => input[index < 0 ? 0 : index >= n ? n - 1 : index];
  for (let k = 0; k < outCount; k++) {
    const numerator = k * sampleRate;
    const base = Math.floor(numerator / 44100);
    const frac = numerator - base * 44100;
    const i = Math.min(255, Math.floor((frac * 256) / 44100));
    const sum = tap(base - 1) * g[0xff - i]
      + tap(base) * g[0x1ff - i]
      + tap(base + 1) * g[0x100 + i]
      + tap(base + 2) * g[i];
    out[k] = clamp16Reference(sum >> 15);
  }
  return out;
}

/**
 * Reference output for a list of consecutive XA LBAs: shared decoder state,
 * resampled to 44.1 kHz interleaved stereo frames, per sector and concatenated.
 */
export function round48XaReferenceStream(lbas) {
  const state = { old: [0, 0], older: [0, 0] };
  const sectors = [];
  const all = [];
  for (const lba of lbas) {
    const spec = ROUND48_XA_SECTORS.find((entry) => entry.lba === lba);
    if (!spec) throw new Error(`No Round-48 XA sector at LBA ${lba}`);
    const bytes = buildRound48XaSector(spec, spec.lba);
    const decoded = decodeXaReferenceSector(bytes, spec.codingInfo, state);
    const l = resampleReference(decoded.left, decoded.sampleRate);
    const r = decoded.stereo ? resampleReference(decoded.right, decoded.sampleRate) : l;
    const interleaved = new Int16Array(l.length * 2);
    for (let i = 0; i < l.length; i++) {
      interleaved[i * 2] = l[i];
      interleaved[i * 2 + 1] = r[i];
    }
    sectors.push({ lba, codingInfo: spec.codingInfo, stereo: decoded.stereo, sampleRate: decoded.sampleRate, emphasis: decoded.emphasis, frames: interleaved });
    all.push(...interleaved);
  }
  return { sectors, frames: Int16Array.from(all) };
}

/** Reference CD-DA output for a list of audio LBAs (concatenated interleaved). */
export function round48CddaReferenceStream(lbas) {
  const frames = [];
  for (const lba of lbas) {
    const pcm = round48CddaReference(lba);
    for (let i = 0; i < pcm.length; i++) frames.push(pcm[i]);
  }
  return Int16Array.from(frames);
}

export function buildRound48Image() {
  const image = new Uint8Array(ROUND48_IMAGE_BYTES);
  for (let lba = 0; lba < ROUND48_IMAGE_SECTOR_COUNT; lba++) {
    let sector;
    if (lba >= ROUND48_TRACK2_START) {
      sector = buildCddaSector(lba);
    } else {
      const xa = ROUND48_XA_SECTORS.find((entry) => entry.lba === lba);
      sector = xa ? buildRound48XaSector(xa, lba) : buildDataSector(lba, 0x50 + (lba & 0x0f));
    }
    image.set(sector, lba * PSX_CD_RAW_SECTOR_SIZE);
  }
  return image;
}

export function writeRound48Image(outputPath = ROUND48_IMAGE_PATH) {
  const bytes = buildRound48Image();
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, bytes);
  return {
    path: outputPath,
    sectorCount: ROUND48_IMAGE_SECTOR_COUNT,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const result = writeRound48Image();
  console.log(
    `Wrote ${result.sectorCount} synthetic CD audio/data sectors (${result.bytes} bytes) to ${result.path}`,
  );
  console.log(`SHA-256 ${result.sha256}`);
}
