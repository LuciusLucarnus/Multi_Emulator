#!/usr/bin/env node
/**
 * Builds PolyCore's own synthetic PSX CD-ROM test image:
 * tests/psx/images/polycore-r41-cd.img (raw 2352-byte sectors).
 *
 * All bytes are generated here. There are no foreign ROMs, BIOS files, game
 * data, audio or licence data; EDC/ECC bytes are dummy zeros because this
 * model does not verify them. The image exercises:
 * - Track 1 Data (LBA 0..74): Mode 1 sectors (LBA 0-1), Mode 2 Form 1 with
 *   file/channel metadata (LBA 2-3, LBA 7), Mode 2 Form 2 (LBA 4-5), one
 *   Mode 2 Form 2 XA-ADPCM realtime sector (LBA 6, file 3 channel 1, submode
 *   64h = Audio+Form2+RealTime, coding 01h), rest filler Mode 2 Form 1.
 * - Track 2 Audio (LBA 75..89): raw 2352-byte silent-data stub sectors (no
 *   real audio; only the track type/flag matters).
 * - Lead-out after LBA 89 (MSF 00:03:15); Track 1 starts at 00:02:00, Track 2
 *   at 00:03:00 (LBA 0 = absolute MSF 00:02:00 = 150 lead-in frames).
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

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND41_IMAGE_SECTOR_COUNT = 90;
export const ROUND41_IMAGE_TRACK1_END = 74;
export const ROUND41_IMAGE_TRACK2_START = 75;
export const ROUND41_IMAGE_LEAD_OUT_LBA = 90;
export const ROUND41_IMAGE_PATH = join(ROOT, 'tests', 'psx', 'images', 'polycore-r41-cd.img');
export const ROUND41_IMAGE_BYTES = ROUND41_IMAGE_SECTOR_COUNT * PSX_CD_RAW_SECTOR_SIZE;

export const ROUND41_IMAGE_TRACKS = Object.freeze([
  Object.freeze({ number: 1, type: 'data', startLba: 0 }),
  Object.freeze({ number: 2, type: 'audio', startLba: ROUND41_IMAGE_TRACK2_START }),
]);

export const ROUND41_LBA = Object.freeze({
  MODE1_A: 0,
  MODE1_B: 1,
  FORM1_FILE1_CH1: 2,
  FORM1_FILE1_CH2: 3,
  FORM2_FILE2_CH1: 4,
  FORM2_FILE2_CH2: 5,
  XA_REALTIME_FILE3_CH1: 6,
  FORM1_FILE3_CH1: 7,
  FILLER_START: 8,
  TRACK2_AUDIO_START: ROUND41_IMAGE_TRACK2_START,
});

export const ROUND41_DATA_SECTORS = Object.freeze([
  Object.freeze({ lba: 0, mode: 1, form: 1, file: 0, channel: 0, submode: 0x00, codingInfo: 0x00, payloadTag: 0x51, label: 'mode1-a' }),
  Object.freeze({ lba: 1, mode: 1, form: 1, file: 0, channel: 0, submode: 0x00, codingInfo: 0x00, payloadTag: 0x52, label: 'mode1-b' }),
  Object.freeze({ lba: 2, mode: 2, form: 1, file: 1, channel: 1, submode: PSX_CD_SUBMODE.DATA, codingInfo: 0x00, payloadTag: 0x11, label: 'mode2-form1-f1c1' }),
  Object.freeze({ lba: 3, mode: 2, form: 1, file: 1, channel: 2, submode: PSX_CD_SUBMODE.DATA, codingInfo: 0x00, payloadTag: 0x12, label: 'mode2-form1-f1c2' }),
  Object.freeze({ lba: 4, mode: 2, form: 2, file: 2, channel: 1, submode: PSX_CD_SUBMODE.DATA | PSX_CD_SUBMODE.FORM2, codingInfo: 0x00, payloadTag: 0x21, label: 'mode2-form2-f2c1' }),
  Object.freeze({ lba: 5, mode: 2, form: 2, file: 2, channel: 2, submode: PSX_CD_SUBMODE.DATA | PSX_CD_SUBMODE.FORM2, codingInfo: 0x00, payloadTag: 0x22, label: 'mode2-form2-f2c2' }),
  Object.freeze({
    lba: 6,
    mode: 2,
    form: 2,
    file: 3,
    channel: 1,
    submode: PSX_CD_SUBMODE.AUDIO | PSX_CD_SUBMODE.FORM2 | PSX_CD_SUBMODE.REALTIME,
    codingInfo: 0x01,
    payloadTag: 0x31,
    label: 'mode2-form2-xa-rt-f3c1',
  }),
  Object.freeze({ lba: 7, mode: 2, form: 1, file: 3, channel: 1, submode: PSX_CD_SUBMODE.DATA, codingInfo: 0x00, payloadTag: 0x32, label: 'mode2-form1-f3c1' }),
]);

export function round41SectorBytes(lba) {
  const m = lbaToMsf(lba, PSX_CD_LEAD_IN_FRAMES);
  return [binaryToBcd(m.minute), binaryToBcd(m.second), binaryToBcd(m.frame)];
}

function fillPayload(target, offset, length, tag, lba) {
  for (let i = 0; i < length; i++) {
    // Deterministic synthetic data (also recognisable at start/end in logs).
    target[offset + i] = (((i * 37) ^ (tag * 13) ^ (lba * 7)) + (i >>> 2) + 0x40) & 0xff;
  }
}

function writeHeader(sector, lba, mode) {
  for (let i = 0; i < PSX_CD_SYNC.length; i++) sector[i] = PSX_CD_SYNC[i];
  const [mm, ss, ff] = round41SectorBytes(lba);
  sector[12] = mm;
  sector[13] = ss;
  sector[14] = ff;
  sector[15] = mode;
}

function buildDataSector(spec, lba) {
  const sector = new Uint8Array(PSX_CD_RAW_SECTOR_SIZE);
  if (spec.mode === 1) {
    writeHeader(sector, lba, 1);
    fillPayload(sector, 16, PSX_CD_DATA_SIZE, spec.payloadTag, lba);
    // 16+2048 .. 2351: dummy EDC/ECC/zeros (not verified by model).
    return sector;
  }
  writeHeader(sector, lba, 2);
  sector[16] = spec.file;
  sector[17] = spec.channel;
  sector[18] = spec.submode;
  sector[19] = spec.codingInfo;
  sector[20] = spec.file;
  sector[21] = spec.channel;
  sector[22] = spec.submode;
  sector[23] = spec.codingInfo;
  if (spec.form === 2) {
    fillPayload(sector, 24, PSX_CD_FORM2_PAYLOAD_SIZE, spec.payloadTag, lba);
    // Last 4 bytes at 2348..2351: dummy EDC bytes.
  } else {
    fillPayload(sector, 24, PSX_CD_DATA_SIZE, spec.payloadTag, lba);
    // 2072..2351: dummy EDC/ECC bytes.
  }
  return sector;
}

function buildFillerDataSector(lba, payloadTag) {
  return buildDataSector({
    mode: 2,
    form: 1,
    file: 0,
    channel: 0,
    submode: PSX_CD_SUBMODE.DATA,
    codingInfo: 0x00,
    payloadTag,
  }, lba);
}

function buildAudioSector(lba) {
  const sector = new Uint8Array(PSX_CD_RAW_SECTOR_SIZE);
  // Raw audio bytes, no sync/header: deterministic ramp-like stub pattern.
  for (let i = 0; i < sector.length; i++) {
    sector[i] = (((i * 3) + (lba * 11) + 0x60) & 0x7f) + 0x40;
  }
  return sector;
}

/** Manifest of every sector in the synthetic image (metadata, not payload). */
export function round41ImageManifest() {
  const sectors = [];
  for (let lba = 0; lba < ROUND41_IMAGE_SECTOR_COUNT; lba++) {
    const audio = lba >= ROUND41_IMAGE_TRACK2_START;
    if (audio) {
      sectors.push({
        lba,
        track: 2,
        kind: 'audio',
        mode: null,
        form: null,
        file: null,
        channel: null,
        submode: null,
        codingInfo: null,
        label: 'audio-track2',
      });
      continue;
    }
    const spec = ROUND41_DATA_SECTORS.find((entry) => entry.lba === lba) ?? {
      mode: 2,
      form: 1,
      file: 0,
      channel: 0,
      submode: PSX_CD_SUBMODE.DATA,
      codingInfo: 0x00,
      payloadTag: 0x40 + (lba & 0x0f),
      label: 'filler-mode2-form1',
    };
    sectors.push({
      lba,
      track: 1,
      kind: 'data',
      mode: spec.mode,
      form: spec.form,
      file: spec.file,
      channel: spec.channel,
      submode: spec.submode,
      codingInfo: spec.codingInfo,
      label: spec.label,
    });
  }
  return sectors;
}

/** Build the deterministic 90-sector raw image. */
export function buildRound41Image() {
  const image = new Uint8Array(ROUND41_IMAGE_BYTES);
  for (let lba = 0; lba < ROUND41_IMAGE_SECTOR_COUNT; lba++) {
    let sector;
    if (lba >= ROUND41_IMAGE_TRACK2_START) {
      sector = buildAudioSector(lba);
    } else {
      const spec = ROUND41_DATA_SECTORS.find((entry) => entry.lba === lba);
      sector = spec
        ? buildDataSector(spec, lba)
        : buildFillerDataSector(lba, 0x40 + (lba & 0x0f));
    }
    image.set(sector, lba * PSX_CD_RAW_SECTOR_SIZE);
  }
  return image;
}

/** Write the image and return checksum/metadata. */
export function writeRound41Image(outputPath = ROUND41_IMAGE_PATH) {
  const bytes = buildRound41Image();
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, bytes);
  return {
    path: outputPath,
    sectorCount: ROUND41_IMAGE_SECTOR_COUNT,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    manifest: round41ImageManifest(),
  };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const result = writeRound41Image();
  console.log(
    `Wrote ${result.sectorCount} synthetic CD sectors (${result.bytes} bytes) to ${result.path}`,
  );
  console.log(`SHA-256 ${result.sha256}`);
}
