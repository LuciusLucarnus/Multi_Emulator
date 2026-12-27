#!/usr/bin/env node
/**
 * Builds PolyCore's Round-49 synthetic PSX CD test image:
 * tests/psx/images/polycore-r49-cd.img (raw 2352-byte sectors, 24 sectors).
 *
 * All bytes are generated here. No foreign ROMs, BIOS, game data, audio or
 * licence data are used. Layout:
 * - Track 1 Data (LBA 0..15), Mode 1/Form 1/Form 2 with valid EDC/ECC:
 *   LBA 0..4  Mode 1 valid (LBA 0 is the DMA3 source, 2048 data bytes)
 *   LBA 5     Mode 1 with one flipped payload byte -> EDC and ECC both bad
 *   LBA 6..9  Mode 2 Form 1 valid (file 1, channel 1)
 *   LBA 10..11 Mode 2 Form 2 valid (file 2, channel 1)
 *   LBA 12..15 Mode 1 filler data
 * - Track 2 Audio (LBA 16..23): 8 raw CD-DA sectors with deterministic
 *   16-bit stereo 44.1 kHz PCM (Round 48 formula).
 * - Lead-out after LBA 23 (MSF 00:02:48, lead-in 150 frames).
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

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const ROUND49_IMAGE_SECTOR_COUNT = 24;
export const ROUND49_TRACK2_START = 16;
export const ROUND49_LEAD_OUT_LBA = ROUND49_IMAGE_SECTOR_COUNT;
export const ROUND49_IMAGE_PATH = join(ROOT, 'tests', 'psx', 'images', 'polycore-r49-cd.img');
export const ROUND49_IMAGE_BYTES = ROUND49_IMAGE_SECTOR_COUNT * PSX_CD_RAW_SECTOR_SIZE;

export const ROUND49_IMAGE_TRACKS = Object.freeze([
  Object.freeze({ number: 1, type: 'data', startLba: 0 }),
  Object.freeze({ number: 2, type: 'audio', startLba: ROUND49_TRACK2_START }),
]);

export const ROUND49_LBA = Object.freeze({
  MODE1_START: 0,
  MODE1_VALID_END: 4,
  CORRUPT: 5,
  FORM1_START: 6,
  FORM1_END: 9,
  FORM2_START: 10,
  FORM2_END: 11,
  FILLER_START: 12,
  CDDA_START: 16,
  CDDA_END: 23,
});

function sectorBytes(lba) {
  const m = lbaToMsf(lba, PSX_CD_LEAD_IN_FRAMES);
  return [binaryToBcd(m.minute), binaryToBcd(m.second), binaryToBcd(m.frame)];
}

function writeHeader(sector, lba, mode) {
  for (let i = 0; i < PSX_CD_SYNC.length; i++) sector[i] = PSX_CD_SYNC[i];
  const [mm, ss, ff] = sectorBytes(lba);
  sector[12] = mm;
  sector[13] = ss;
  sector[14] = ff;
  sector[15] = mode;
}

function fillPayload(target, offset, length, tag, lba) {
  for (let i = 0; i < length; i++) {
    target[offset + i] = (((i * 37) ^ (tag * 13) ^ (lba * 7)) + (i >>> 2) + 0x40) & 0xff;
  }
}

function payloadTag(lba) {
  return 0x70 + (lba & 0x0f);
}

/** 2048-byte Mode 1/Form 1 data view of a data LBA (as ReadN mode 0 delivers). */
export function round49View2048(lba) {
  const sector = buildRound49DataSector(lba);
  const offset = sector[15] === 1 ? 16 : 24;
  return Uint8Array.from(sector.subarray(offset, offset + 2048));
}

/** Sum of 512 little-endian words of LBA0's 2048-byte view (DMA3 burst). */
export function round49Lba0WordSum() {
  const view = round49View2048(ROUND49_LBA.MODE1_START);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    const word = (view[i * 4] | (view[i * 4 + 1] << 8) | (view[i * 4 + 2] << 16) | (view[i * 4 + 3] << 24)) >>> 0;
    sum = (sum + word) >>> 0;
  }
  return sum >>> 0;
}

function buildRound49DataSector(lba) {
  const sector = new Uint8Array(PSX_CD_RAW_SECTOR_SIZE);
  if (lba >= ROUND49_LBA.FORM1_START && lba <= ROUND49_LBA.FORM1_END) {
    writeHeader(sector, lba, 2);
    sector[16] = 1;
    sector[17] = 1;
    sector[18] = PSX_CD_SUBMODE.DATA;
    sector[19] = 0;
    sector[20] = 1;
    sector[21] = 1;
    sector[22] = PSX_CD_SUBMODE.DATA;
    sector[23] = 0;
    fillPayload(sector, 24, PSX_CD_DATA_SIZE, payloadTag(lba), lba);
    generateSectorEdcEcc(sector);
    return sector;
  }
  if (lba >= ROUND49_LBA.FORM2_START && lba <= ROUND49_LBA.FORM2_END) {
    writeHeader(sector, lba, 2);
    sector[16] = 2;
    sector[17] = 1;
    sector[18] = PSX_CD_SUBMODE.DATA | PSX_CD_SUBMODE.FORM2;
    sector[19] = 0;
    sector[20] = 2;
    sector[21] = 1;
    sector[22] = PSX_CD_SUBMODE.DATA | PSX_CD_SUBMODE.FORM2;
    sector[23] = 0;
    fillPayload(sector, 24, PSX_CD_FORM2_PAYLOAD_SIZE, payloadTag(lba), lba);
    generateSectorEdcEcc(sector);
    return sector;
  }
  writeHeader(sector, lba, 1);
  fillPayload(sector, 16, PSX_CD_DATA_SIZE, payloadTag(lba), lba);
  generateSectorEdcEcc(sector);
  if (lba === ROUND49_LBA.CORRUPT) {
    // Invalid EDC and ECC by flipping one payload byte after generation.
    sector[16 + 100] ^= 0xff;
  }
  return sector;
}

/** Deterministic CD-DA PCM for one audio sector (588 stereo frames). */
export function round49CddaReference(lba) {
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
  const pcm = round49CddaReference(lba);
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

export function buildRound49Image() {
  const image = new Uint8Array(ROUND49_IMAGE_BYTES);
  for (let lba = 0; lba < ROUND49_IMAGE_SECTOR_COUNT; lba++) {
    const sector = lba >= ROUND49_TRACK2_START ? buildCddaSector(lba) : buildRound49DataSector(lba);
    image.set(sector, lba * PSX_CD_RAW_SECTOR_SIZE);
  }
  return image;
}

export function writeRound49Image(outputPath = ROUND49_IMAGE_PATH) {
  const bytes = buildRound49Image();
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, bytes);
  return {
    path: outputPath,
    sectorCount: ROUND49_IMAGE_SECTOR_COUNT,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const result = writeRound49Image();
  console.log(
    `Wrote ${result.sectorCount} synthetic Round-49 CD sectors (${result.bytes} bytes) to ${result.path}`,
  );
  console.log(`SHA-256 ${result.sha256}`);
}
