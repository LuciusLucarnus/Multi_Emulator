/**
 * PolyCore – PlayStation 1 raw CD-ROM image reader (2352-byte sectors).
 *
 * Sources for sector formats and MSF/BCD addressing:
 * - PSX-SPX "CDROM Disk Format" (cdromformat):
 *   - Mode 1: sync(12), header(4: min,sec,frame BCD, mode=01h), data(2048),
 *     EDC/ECC/zeros(288).
 *   - Mode 2 Form 1: sync(12), header(4, mode=02h), subheader+copy(8),
 *     data(2048), EDC/ECC(280).
 *   - Mode 2 Form 2: sync(12), header(4, mode=02h), subheader+copy(8),
 *     data(2324), EDC(4).
 *   - CD-DA audio sectors are 2352 raw bytes without sync/header/subheader.
 *   Subheader bytes: file, channel, submode, codinginfo; submode bit 5 = Form2,
 *   bit 6 = RealTime, bit 2 = Audio, bit 3 = Data.
 * - PSX-SPX "CDROM Drive" GetTD/GetlocP: absolute MSF begins at 00:02:00
 *   (150 lead-in frames); all on-disc positions are packed BCD.
 *
 * Round 49 adds EDC/ECC checks (CdErrorCorrection.js) to sectorInfo() and
 * synthesised subchannel Q (12 bytes incl. CRC-16) for every sector position;
 * GetlocP returns Q bytes 1..8 (TNO, index, relative/absolute MSF) and
 * subchannelQ(lba) exposes the full Q with CRC.
 *
 * This reader handles only raw sector images supplied by the caller/tests.
 * It does not parse ISO9660 filesystems, does not enforce licensing/region
 * checks and holds no BIOS or foreign data. The synthetic test images are
 * built by tools/psx-cd-images.js / psx-r48-cd-images.js /
 * psx-r49-cd-images.js from own data.
 */
import {
  verifySectorEdcEcc,
  buildSubchannelQ,
  verifySubchannelQ,
  subchannelLocPBytes,
} from './CdErrorCorrection.js';

export const PSX_CD_RAW_SECTOR_SIZE = 2352;
export const PSX_CD_DATA_SIZE = 2048;
export const PSX_CD_FORM2_DATA_SIZE = 2328; // 918h: Form2 data after subheader incl. EDC
export const PSX_CD_WHOLE_SECTOR_SIZE = 2340; // 924h: whole sector except 12 sync bytes
export const PSX_CD_FORM2_PAYLOAD_SIZE = 2324;
export const PSX_CD_LEAD_IN_FRAMES = 150;
export const PSX_CD_FRAMES_PER_SECOND = 75;
export const PSX_CD_FRAMES_PER_MINUTE = 75 * 60;
export const PSX_CD_SYNC = Object.freeze([
  0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00,
]);

export const PSX_CD_SUBMODE = Object.freeze({
  EOR: 0x01,
  VIDEO: 0x02,
  AUDIO: 0x04,
  DATA: 0x08,
  TRIGGER: 0x10,
  FORM2: 0x20,
  REALTIME: 0x40,
  EOF: 0x80,
});

export function isPackedBcd(value) {
  const byte = Number(value) & 0xff;
  return ((byte & 0x0f) <= 9) && (((byte >>> 4) & 0x0f) <= 9);
}

export function bcdToBinary(value) {
  const byte = Number(value) & 0xff;
  if (!isPackedBcd(byte)) return -1;
  return ((byte >>> 4) * 10) + (byte & 0x0f);
}

export function binaryToBcd(value) {
  const n = Number(value) | 0;
  if (n < 0) return 0xff;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  if (tens > 9) return 0xff;
  return ((tens << 4) | ones) & 0xff;
}

/** Convert a logical LBA (0 = 00:02:00) into binary MSF frames. */
export function lbaToMsf(lba, leadIn = PSX_CD_LEAD_IN_FRAMES) {
  const total = Math.max(0, Math.floor(Number(lba) || 0) + leadIn);
  return {
    minute: Math.floor(total / PSX_CD_FRAMES_PER_MINUTE),
    second: Math.floor((total / PSX_CD_FRAMES_PER_SECOND) % 60),
    frame: total % PSX_CD_FRAMES_PER_SECOND,
    totalFrames: total,
  };
}

/** Convert binary MSF (relative or absolute depending on leadIn) to LBA. */
export function msfToLba(minute, second, frame, leadIn = PSX_CD_LEAD_IN_FRAMES) {
  const m = Number(minute) | 0;
  const s = Number(second) | 0;
  const f = Number(frame) | 0;
  if (m < 0 || s < 0 || s >= 60 || f < 0 || f >= PSX_CD_FRAMES_PER_SECOND) return -1;
  const lba = (m * PSX_CD_FRAMES_PER_MINUTE) + (s * PSX_CD_FRAMES_PER_SECOND) + f - leadIn;
  return lba < 0 ? -1 : lba;
}

/** Packed-BCD MSF parameters (Setloc/GetlocP) -> LBA; -1 on invalid values. */
export function bcdMsfToLba(minuteBcd, secondBcd, frameBcd, leadIn = PSX_CD_LEAD_IN_FRAMES) {
  const m = bcdToBinary(minuteBcd);
  const s = bcdToBinary(secondBcd);
  const f = bcdToBinary(frameBcd);
  if (m < 0 || s < 0 || f < 0 || s >= 60 || f >= PSX_CD_FRAMES_PER_SECOND) return -1;
  return msfToLba(m, s, f, leadIn);
}

/** Binary MSF -> [minuteBcd, secondBcd, frameBcd]. */
export function msfToBcd(minute, second, frame) {
  return [binaryToBcd(minute), binaryToBcd(second), binaryToBcd(frame)];
}

/** Position where a track's start is reported by GetTD (frames truncated). */
export function msfSecondsBcd(lba, leadIn = PSX_CD_LEAD_IN_FRAMES) {
  const msf = lbaToMsf(lba, leadIn);
  return [binaryToBcd(msf.minute), binaryToBcd(msf.second)];
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('CD image must be a Uint8Array, Buffer, DataView or ArrayBuffer');
}

/**
 * Raw CD image with optional track layout metadata. The image stays owned by
 * the caller (no writes are made); sectors are returned as copies for the
 * controller's data buffer.
 */
export class PsxCdImage {
  /**
   * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input
   * @param {{tracks?: Array<{number?:number,type?:string,startLba:number}>,
   *          firstTrack?: number, region?: string, discType?: string,
   *          leadInFrames?: number}} [options]
   */
  constructor(input, options = {}) {
    const bytes = toUint8Array(input);
    if (bytes.length === 0 || bytes.length % PSX_CD_RAW_SECTOR_SIZE !== 0) {
      throw new RangeError(
        `CD image size ${bytes.length} is not a positive multiple of ${PSX_CD_RAW_SECTOR_SIZE} bytes (raw 2352-byte sectors)`,
      );
    }
    this.bytes = new Uint8Array(bytes); // private copy: deterministic, caller cannot mutate mid-test
    this.sectorCount = Math.floor(this.bytes.length / PSX_CD_RAW_SECTOR_SIZE);
    this.leadInFrames = options.leadInFrames ?? PSX_CD_LEAD_IN_FRAMES;
    this.region = String(options.region ?? 'SCEE').slice(0, 4).padEnd(4, ' ');
    this.explicitDiscType = options.discType ?? null;

    const supplied = Array.isArray(options.tracks) && options.tracks.length > 0
      ? options.tracks
      : [{ number: options.firstTrack ?? 1, type: 'data', startLba: 0 }];
    const sorted = supplied.map((track, index) => ({
      number: Number(track.number ?? (index + 1)) | 0,
      type: track.type === 'audio' ? 'audio' : 'data',
      startLba: Number(track.startLba ?? 0) | 0,
    })).sort((a, b) => a.startLba - b.startLba || a.number - b.number);
    for (let i = 0; i < sorted.length; i++) {
      const track = sorted[i];
      if (track.startLba < 0 || track.startLba >= this.sectorCount) {
        throw new RangeError(`CD track ${track.number} start LBA ${track.startLba} is outside the image`);
      }
      if (i > 0 && track.startLba <= sorted[i - 1].startLba) {
        throw new RangeError('CD tracks must have strictly increasing start LBAs');
      }
    }
    this.tracks = sorted.map((track, index) => ({
      ...track,
      endLba: (index + 1 < sorted.length ? sorted[index + 1].startLba : this.sectorCount) - 1,
    }));
    this.firstTrackNumber = this.tracks[0].number;
    this.lastTrackNumber = this.tracks[this.tracks.length - 1].number;
  }

  get trackCount() {
    return this.tracks.length;
  }

  /** Raw 2352-byte sector as a copy; null outside the image. */
  rawSector(lba) {
    const index = Number(lba) | 0;
    if (index < 0 || index >= this.sectorCount) return null;
    const start = index * PSX_CD_RAW_SECTOR_SIZE;
    return this.bytes.slice(start, start + PSX_CD_RAW_SECTOR_SIZE);
  }

  trackForLba(lba) {
    const index = Number(lba) | 0;
    for (const track of this.tracks) {
      if (index >= track.startLba && index <= track.endLba) return track;
    }
    return null;
  }

  getTrackByNumber(number) {
    const n = Number(number) | 0;
    return this.tracks.find((track) => track.number === n) ?? null;
  }

  get discType() {
    if (this.explicitDiscType) return this.explicitDiscType;
    for (const track of this.tracks) {
      if (track.type !== 'data') continue;
      const raw = this.rawSector(track.startLba);
      if (!raw) continue;
      if (raw[15] === 1) return 'mode1';
      if (raw[15] === 2) return 'mode2';
    }
    return 'audio';
  }

  get hasDataTrack() {
    return this.tracks.some((track) => track.type === 'data');
  }

  get hasAudioTrack() {
    return this.tracks.some((track) => track.type === 'audio');
  }

  /**
   * Parse one sector (header/subheader for data, raw bytes for audio).
   * Returns null outside the image. Throws on malformed data sectors so bad
   * user images fail clearly instead of silently producing garbage.
   */
  sectorInfo(lba) {
    const index = Number(lba) | 0;
    if (index < 0 || index >= this.sectorCount) return null;
    const track = this.trackForLba(index);
    const raw = this.rawSector(index);
    if (track && track.type === 'audio') {
      return {
        lba: index,
        kind: 'audio',
        trackNumber: track.number,
        raw,
        size: PSX_CD_RAW_SECTOR_SIZE,
      };
    }
    for (let i = 0; i < PSX_CD_SYNC.length; i++) {
      if (raw[i] !== PSX_CD_SYNC[i]) {
        throw new Error(`Invalid CD sector sync at LBA ${index} (byte ${i}=0x${raw[i].toString(16)})`);
      }
    }
    const header = raw.subarray(12, 16);
    const mode = header[3];
    if (mode !== 1 && mode !== 2) {
      throw new Error(`Unsupported CD sector mode ${mode} at LBA ${index} (expected 1 or 2)`);
    }
    const base = {
      lba: index,
      kind: 'data',
      trackNumber: track ? track.number : this.firstTrackNumber,
      raw,
      header: Uint8Array.from(header),
      headerBcd: { minute: header[0], second: header[1], frame: header[2] },
      headerMsf: {
        minute: bcdToBinary(header[0]),
        second: bcdToBinary(header[1]),
        frame: bcdToBinary(header[2]),
      },
      mode,
    };
    const check = verifySectorEdcEcc(raw);
    if (mode === 1) {
      return {
        ...base,
        form: 1,
        file: 0,
        channel: 0,
        submode: 0,
        codingInfo: 0,
        subheader: new Uint8Array(4),
        dataOffset: 16,
        dataLength: PSX_CD_DATA_SIZE,
        edcOk: check.edcOk,
        eccOk: check.eccOk,
        edc: check,
      };
    }
    const subheader = raw.subarray(16, 20);
    const copy = raw.subarray(20, 24);
    const submode = subheader[2];
    const form2 = (submode & PSX_CD_SUBMODE.FORM2) !== 0;
    return {
      ...base,
      form: form2 ? 2 : 1,
      file: subheader[0],
      channel: subheader[1],
      submode,
      codingInfo: subheader[3],
      subheader: Uint8Array.from(subheader),
      subheaderCopy: Uint8Array.from(copy),
      subheaderCopyMatches: copy[0] === subheader[0] && copy[1] === subheader[1]
        && copy[2] === subheader[2] && copy[3] === subheader[3],
      dataOffset: 24,
      dataLength: form2 ? PSX_CD_FORM2_PAYLOAD_SIZE : PSX_CD_DATA_SIZE,
      edcOk: check.edcOk,
      eccOk: check.eccOk,
      edc: check,
    };
  }

  /** Verify EDC/ECC of a data sector (null outside image or audio). */
  verifySector(lba) {
    const index = Number(lba) | 0;
    if (index < 0 || index >= this.sectorCount) return null;
    const track = this.trackForLba(index);
    if (track && track.type === 'audio') return null;
    return verifySectorEdcEcc(this.rawSector(index));
  }

  /** Synthesised 12-byte subchannel Q (control/ADR, TNO, index, rel/abs MSF, CRC). */
  subchannelQ(lba) {
    const index = Number(lba) | 0;
    if (index < 0 || index >= this.sectorCount) return null;
    const track = this.trackForLba(index);
    if (!track) return null;
    const abs = this.lbaMsf(index);
    const relativeFrames = index - track.startLba;
    const rel = lbaToMsf(relativeFrames, 0);
    const relBcd = msfToBcd(rel.minute, rel.second, rel.frame);
    const q = buildSubchannelQ({
      controlAdr: track.type === 'audio' ? 0x01 : 0x41,
      trackNumberBcd: binaryToBcd(track.number),
      indexBcd: 0x01,
      relativeBcd: relBcd,
      absoluteBcd: abs.bcd,
    });
    return { bytes: q, crcOk: verifySubchannelQ(q), track: track.number, index: 1 };
  }

  /** Absolute MSF (binary and BCD) for an LBA; null outside the image. */
  lbaMsf(lba) {
    const index = Number(lba) | 0;
    if (index < 0 || index >= this.sectorCount) return null;
    const msf = lbaToMsf(index, this.leadInFrames);
    return { ...msf, bcd: msfToBcd(msf.minute, msf.second, msf.frame) };
  }

  /**
   * Track-relative MSF bytes for GetlocP plus absolute bytes. Derived from
   * the synthesised subchannel Q (Q bytes 1..8); the CRC in Q bytes 9..10
   * is verified and reported as subchannelCrcOk.
   */
  locPBytes(lba) {
    const index = Number(lba) | 0;
    if (index < 0 || index >= this.sectorCount) return null;
    const q = this.subchannelQ(index);
    if (!q) return null;
    const track = this.trackForLba(index);
    const abs = this.lbaMsf(index);
    const rel = lbaToMsf(index - track.startLba, 0);
    const payload = subchannelLocPBytes(q.bytes);
    return {
      track: payload[0],
      index: payload[1],
      relativeBcd: [payload[2], payload[3], payload[4]],
      absoluteBcd: [payload[5], payload[6], payload[7]],
      bytes: Array.from(payload),
      qBytes: Array.from(q.bytes),
      subchannelCrcOk: q.crcOk,
    };
  }

  /** Bytes returned by GetlocL for a decoded data sector. */
  getlocLBytes(lba) {
    const info = this.sectorInfo(lba);
    if (!info || info.kind !== 'data') return null;
    if (info.mode === 1) {
      return Uint8Array.from([...info.header, 0x00, 0x00, 0x00, 0x00]);
    }
    return Uint8Array.from([...info.header, ...info.subheader]);
  }

  /** GetTD response payload [stat, mmBcd, ssBcd] position bytes. */
  getTdPosition(trackNumber) {
    const n = Number(trackNumber) | 0;
    if (n === 0) {
      // End of last track / lead-out: LBA count in absolute MSF, seconds truncated.
      return msfSecondsBcd(this.sectorCount, this.leadInFrames);
    }
    const track = this.getTrackByNumber(n);
    if (!track) return null;
    return msfSecondsBcd(track.startLba, this.leadInFrames);
  }
}

export { PsxCdImage as CdImage };
