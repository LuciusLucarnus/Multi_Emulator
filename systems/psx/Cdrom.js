/**
 * PolyCore – PlayStation 1 CD-ROM controller (host interface + command model).
 *
 * Register map (PSX-SPX "CDROM Drive", psx.wiki "CD-ROM Registers"):
 * - 1F801800h R: HSTS {bit0-1 index/bank, bit2 ADPBUSY, bit3 PRMEMPT,
 *   bit4 PRMWRDY, bit5 RSLRRDY, bit6 DRQSTS, bit7 BUSYSTS}.
 * - 1F801800h W: ADDRESS, only bits 0-1 select bank 0..3. Bits 2-7 are
 *   read-only status bits in hardware; a written bit 7 does NOT lock anything
 *   (PSX-SPX "Index/Status Register (Bit0-1 R/W) (Bit2-7 Read Only)").
 *   Model: upper bits are ignored and counted (`ignoredIndexBits`). While
 *   BUSYSTS (HSTS bit 7) is set, command/parameter/request writes are ignored
 *   and counted (`ignoredBusyWrites`) as a clean write-lock model; real
 *   hardware corrupts/hangs instead (documented in README).
 * - 1F801801h R all banks: RESULT FIFO (16 bytes, padded with 00h/overread per
 *   PSX-SPX); W bank 0: COMMAND; W bank 1: WRDATA (sound map, ignored); W
 *   bank 2: CI; W bank 3: ATV2.
 * - 1F801802h R all banks: RDDATA (8/16-bit; 32-bit split into 4 bytes);
 *   W bank 0: PARAMETER FIFO (16 bytes); W bank 1: HINTMSK; W bank 2: ATV0;
 *   W bank 3: ATV3.
 * - 1F801803h R bank 0/2: HINTMSK (bits 0-4, bits 5-7 read 1); R bank 1/3:
 *   HINTSTS (bits 0-2 interrupt type 0..5, bits 3-4 BFEMPT/BFWRDY, bits 5-7
 *   read 1); W bank 0: HCHPCTL (bit7 BFRD, bit5 SMEN, bit6 BFWR); W bank 1:
 *   HCLRCTL (bits 0-2 CLRINT 1=clear, bit6 CLRPRM, bit7 CHPRST); W bank 2:
 *   ATV1; W bank 3: ADPCTL.
 *
 * Interrupts / I_STAT.2:
 * - HINTSTS bits 0-2 hold one interrupt type: 0 None, 1 DataReady (INT1),
 *   2 Complete (INT2), 3 Acknowledge (INT3), 4 DataEnd (INT4), 5 Error (INT5).
 *   HINTMSK & HINTSTS != 0 drives the CD-ROM IRQ line (INTC source 2).
 *   HCLRCTL CLRINT is write-1-to-clear per bit (`type &= ~value`); writing 07h
 *   clears the whole type and drains the result FIFO. Response events are
 *   queued and only posted when HINTSTS is 0, matching the HC05 mainloop.
 *
 * Command responses (PSX-SPX "CDROM Drive" command reference):
 * - First response is INT3(stat/bytes) or INT5(status|01h, error code);
 *   error codes: 10h invalid parameter/subfunction, 20h wrong parameter count,
 *   40h invalid command, 80h cannot respond yet/no disc.
 * - Commands with a second response: Stop/Pause/Init/SeekL/SeekP -> INT2
 *   Complete(status), or INT5 Error(status bits, error code) where second
 *   errors use bit2 SeekError or bit3 IdError (not bit0): SeekL/Read on audio
 *   without CDDA -> INT5(06h,04h); seek beyond disc -> INT5(06h,10h); GetID
 *   no disc -> INT5(08h,40h,00h...); GetID audio -> INT5(0Ah,90h,...).
 * - GetID on a synthetic data image -> INT3(stat) then INT2
 *   (02h,00h,type,00h,"SCEx"), type 20h for Mode2, 00h for Mode1.
 * - ReadN/ReadS -> INT3(stat), then one INT1(stat) per delivered sector
 *   (stat=22h; bit3 IdError for the documented Form2-size fallback), then
 *   INT4(stat) at end of disc. Data is read from RDDATA after BFRD=1; BFRD=1
 *   again after the last byte restarts the same sector; BFRD=0 clears DRQSTS.
 * - Parameter FIFO / result FIFO / data FIFO details above. Status bits:
 *   01h Error, 02h Motor, 04h SeekError, 08h IdError, 10h ShellOpen,
 *   20h Read, 40h Seek, 80h Play.
 *
 * Sector pipeline:
 * - Reads raw 2352-byte sectors from a caller-supplied PsxCdImage. Mode 1 and
 *   Mode 2 Form 1/Form 2 are parsed; header/subheader come from the image.
 * - Setmode selects the delivered view. Init sets mode=20h (bit5=1), so the
 *   reset/Init default is 924h (2340) whole sector except 12 sync bytes
 *   (header/subheader included). Setmode bit5=0 gives 800h (2048) data bytes
 *   (Mode1 offset 16, Mode2 offset 24); bit4=1 gives 918h (2328) Form2 data
 *   after the subheader (only Mode2 Form2; other sectors fall back to the
 *   bit5/2048 view with stat bit3 IdError as documented model).
 * - Setmode bit3 XA filter / Setfilter file+channel and bit6 XA-ADPCM follow
 *   PSX-SPX: only audio+realtime ADPCM sectors are filtered; non-realtime
 *   data sectors are always delivered to the host even when file/channel do
 *   not match. Realtime ADPCM sectors are never delivered as data while
 *   bit3 or bit6 is set; matching+bit6 sectors are decoded by CdAudio.js
 *   and queued for the SPU CD input (Round 48), mismatches are rejected.
 *   With both bits clear they are delivered as ordinary data.
 * - Round 48 CD audio:
 *   - CDDA bit0: ReadN/ReadS on an audio track with bit0=1 starts real
 *     CD-DA playback: raw 2352-byte sectors are decoded as 588 stereo 16-bit
 *     44.1 kHz frames and streamed sector by sector from the image into the
 *     SPU CD input (nextAudioFrame()). With bit0=0 the second response is
 *     INT5(06h,04h) as before.
 *   - XA-ADPCM: realtime audio sectors routed by the Setmode filter
 *     (bit3 XA filter + Setfilter file/channel; bit6 XA-ADPCM) are decoded
 *     with CdAudio.js (18 sound groups x 128 bytes, 4 filter sets, mono/
 *     stereo, 37.8/18.9 kHz, 4-bit; 8-bit as model), resampled to 44.1 kHz
 *     and queued for the SPU CD input. A file/channel or format switch resets
 *     the decoder state and clears the old queue (model).
 *   - Mute/Demute control audioMuted (CD-DA and XA); ADPCTL bit0
 *     (xaAdpcmMuted) mutes XA only. The CD-ROM ATV0..3 matrix (default
 *     80h/00h/80h/00h, 80h = 100 %) is applied to every emitted audio frame.
 *   - Audio timing: data/command timings below are unchanged model values
 *     (sector period 600 cycles); audio playback itself advances through the
 *     SPU's 44.1 kHz sample clock via nextAudioFrame() (one stereo frame per
 *     768 CPU cycles in System.step), not by the fast data sector period.
 * - Timings are MODEL VALUES, not hardware accuracy (PSX-SPX measured values
 *   are much larger): COMMAND_DELAY=120 CPU cycles from COMMAND write to
 *   BUSYSTS clear + first response; SECOND_RESPONSE_DELAY=240 cycles after
 *   command execution; SEEK_DELAY=300; SECTOR_PERIOD=600 cycles at 1x (300 at
 *   2x). Next sector waits for the data-ready acknowledge and is then spaced
 *   by one model sector period (no 8-sector ring/buffer overrun model).
 * - Not modelled: EDC/ECC checking, copy protection/SCEx/licence checks, raw
 *   subchannel Q, multi-session, door/open/timerous spin-up, 8-sector buffer
 *   ring, DMA channel 3 (stays a DMA stub), exact partial-word MMIO behavior,
 *   HC05 firmware quirks, XA emphasis filter (bit detected, formula unknown),
 *   hardware 25-point XA zigzag resampler (linear model instead).
 */
import { PsxCdImage, isPackedBcd, bcdToBinary, binaryToBcd, bcdMsfToLba, PSX_CD_SUBMODE } from './CdImage.js';
import { bytesToBase64, base64ToBytes, normalizeBase64 } from './Base64.js';
import {
  CD_AUDIO_QUEUE_MAX_FRAMES,
  CDDA_SECTOR_FRAMES,
  createXaDecodeState,
  resetXaDecodeState,
  decodeXaCodingInfo,
  decodeXaSectorTo44100,
  decodeCddaSector,
  mixCdAudioAtv,
} from './CdAudio.js';

/** Versioned CD-ROM save-state block (Round 47, save-state v5). */
export const CDROM_SAVE_STATE_SYSTEM = 'PSX';
export const CDROM_SAVE_STATE_BLOCK = 'cdrom';
export const CDROM_SAVE_STATE_VERSION = 1;

export const PSX_CDROM_BASE = 0x1f801800;
export const PSX_CDROM_END = 0x1f801803;

export const CDROM_COMMAND = Object.freeze({
  NOP: 0x01,
  GETSTAT: 0x01,
  SETLOC: 0x02,
  STANDBY: 0x07,
  READN: 0x06,
  STOP: 0x08,
  PAUSE: 0x09,
  INIT: 0x0a,
  MUTE: 0x0b,
  DEMUTE: 0x0c,
  SETFILTER: 0x0d,
  SETMODE: 0x0e,
  GETPARAM: 0x0f,
  GETLOCL: 0x10,
  GETLOCP: 0x11,
  GETTN: 0x13,
  GETTD: 0x14,
  SEEKL: 0x15,
  SEEKP: 0x16,
  TEST: 0x19,
  GETID: 0x1a,
  READS: 0x1b,
});

export const CDROM_COMMAND_NAMES = Object.freeze({
  0x01: 'Getstat/Nop',
  0x02: 'Setloc',
  0x07: 'MotorOn/Standby',
  0x06: 'ReadN',
  0x08: 'Stop',
  0x09: 'Pause',
  0x0a: 'Init',
  0x0b: 'Mute',
  0x0c: 'Demute',
  0x0d: 'Setfilter',
  0x0e: 'Setmode',
  0x0f: 'Getparam',
  0x10: 'GetlocL',
  0x11: 'GetlocP',
  0x13: 'GetTN',
  0x14: 'GetTD',
  0x15: 'SeekL',
  0x16: 'SeekP',
  0x19: 'Test',
  0x1a: 'GetID',
  0x1b: 'ReadS',
});

export const CDROM_IRQ = Object.freeze({
  NONE: 0,
  DATA_READY: 1,
  COMPLETE: 2,
  ACKNOWLEDGE: 3,
  DATA_END: 4,
  ERROR: 5,
});

export const CDROM_IRQ_NAMES = Object.freeze([
  'None', 'DataReady', 'Complete', 'Acknowledge', 'DataEnd', 'Error',
]);

export function cdromIrqName(type) {
  return CDROM_IRQ_NAMES[Number(type) & 0x07] ?? `Unknown(${Number(type)})`;
}

export const CDROM_STATUS = Object.freeze({
  ERROR: 0x01,
  MOTOR_ON: 0x02,
  SEEK_ERROR: 0x04,
  ID_ERROR: 0x08,
  SHELL_OPEN: 0x10,
  READING: 0x20,
  SEEKING: 0x40,
  PLAYING: 0x80,
});

export const CDROM_MODE = Object.freeze({
  CDDA: 0x01,
  AUTOPAUSE: 0x02,
  REPORT: 0x04,
  XA_FILTER: 0x08,
  FORM2_SIZE: 0x10,
  SECTOR_SIZE: 0x20,
  XA_ADPCM: 0x40,
  DOUBLE_SPEED: 0x80,
});

export const CDROM_DEFAULT_MODE = 0x20; // Init sets mode=20h (PSX-SPX Init)
export const CDROM_RESET_STATUS = 0x18; // PRMEMPT + PRMWRDY, index 0, not busy
export const CDROM_FIFO_SIZE = 16;
export const CDROM_RX_FIFO_SIZE = 16;
/** Round 49: hardware-style sector read buffer (8 sectors) with read-ahead. */
export const CDROM_RING_SECTORS = 8;

/** Model timing values (CPU cycles at 33.8688 MHz); not cycle-accurate. */
export const CDROM_COMMAND_DELAY_CYCLES = 120;
export const CDROM_SECOND_RESPONSE_DELAY_CYCLES = 240;
export const CDROM_SEEK_DELAY_CYCLES = 300;
export const CDROM_SECTOR_PERIOD_CYCLES = 600;
/** Round 50 model values: distance-dependent explicit seek, shell/door and spin-up. */
export const CDROM_SEEK_DISTANCE_CYCLES = 32;
export const CDROM_SEEK_MAX_DISTANCE_CYCLES = 4800;
export const CDROM_SPINUP_CYCLES = 1200;
export const CDROM_SHELL_CLOSE_CYCLES = CDROM_SPINUP_CYCLES;

/** Fixed Test(19h),20h response: PSone/late vC3 (99h,02h,01h,C3h). Model value. */
export const CDROM_TEST20_RESPONSE = Object.freeze([0x99, 0x02, 0x01, 0xc3]);

export const CDROM_NOT_MODELLED = Object.freeze([
  'timings are model values: command delay 120, second response 240, seek base 300 plus 32 cycles per sector distance (max 4800 extra), sector period 600 (2x: 300) when Mode bit7 is set, shell close and MotorOn spin-up 1200 CPU cycles; PSX-SPX measured values are much larger (a 1x sector is 1/75 s = 451584 CPU cycles, pause ~5 sectors, stop ~0xD38ACA cycles). Shell open/close are host operations via the model hook register 1F801060h (write 1 = open, 2 = close); there is no tray motor/door sensor timing beyond the model spin-up and latch bits',
  'CD-ROM IRQ timing and BUSYSTS clearing are simplified; the HC05 mainloop, firmware revisions and unstable IRQ flag reads are not modelled',
  'Round 49 data path: EDC/ECC; EDC (poly 0xD8018001) and ECC P/Q (GF 0x11D) are computed and verified for Mode 1 and Mode 2 Form 1; a mismatch sets DataReady status bit0 (CDROM_STATUS.ERROR) and counters instead of crashing. Form 2 data checks only the 4-byte EDC at 2348h (no ECC), matching the PSX-SPX layout',
  'Round 48/49 audio model: XA-ADPCM (4-bit, 4 PSX-SPX filter sets, 18 sound groups) and CD-DA (raw 16-bit stereo 44.1 kHz) are decoded and mixed into the SPU; XA/CD-DA resampling uses the SPU 4-tap Gaussian table (phase floor(frac*256), sum >> 15); XA emphasis bit is detected but not filtered (formula unknown), 8-bit XA is an own model value, and the audio queue drops the oldest frames above 4*2352 frames',
  'no copy protection, SCEx/licence checks or region lock; GetID returns a synthetic completion response for the supplied image metadata',
  'Round 49 read buffer: an 8-sector read-ahead ring prefetches data sectors in the background; an overrun drops the oldest unread sector (ringOverruns/ringSectorsSkipped), BFRD reload/mid-sector double-read is counted and mode/filter switches flush the ring. Subchannel Q is synthesised from track/LBA (control/ADR, track, index, relative+absolute MSF, CRC-16) and exposed via subchannelQ() and GetlocP; no raw P-W subchannel data, multi-session, focus/detect delays beyond the model spin-up are modelled',
  'Round 49 DMA channel 3 (CD-ROM -> RAM) is implemented in burst/block mode and waits for the CD FIFO (BFRD/DRQSTS); DMA channel 4 is cycle-timed (4 cycles/word, 16-cycle block overhead, 2-cycle CPU bus-conflict penalty, request/block mode per-slice DICR flags), other DMA timing/priority arbitration/chopping is not modelled',
  'Test 19h,20h returns fixed model bytes 99h,02h,01h,C3h; other Test subfunctions are unsupported errors',
  'partial 16/32-bit MMIO accesses are modelled as little-endian byte splits; 32-bit reads of 1F801800h repeat HSTS four times and reads of RDDATA consume bytes',
  'CLRINT clears type bits per PSX-SPX write-1-to-clear example; double CLRCTL write loss and CHPRST HC05 reboot/delay are not modelled',
  'the “bit 7 write protect” of 1F801800h does not exist on PSX hardware: bit7 is read-only BUSYSTS; this model ignores written upper bits and additionally ignores command/parameter/request writes while BUSYSTS is set',
]);

const CDROM_FILTER_KINDS = ['readError', 'seekResult'];

function toUint(value) {
  return Number(value) >>> 0;
}

function bytesToArray(bytes) {
  return Array.from(bytes, (byte) => Number(byte) & 0xff);
}

/** Encode plain CD state recursively: Uint8Array -> {$u8: base64}, non-finite numbers -> {$num}. */
function encodeCdValue(value) {
  if (value instanceof Uint8Array) return { $u8: bytesToBase64(value) };
  if (Array.isArray(value)) return value.map((item) => encodeCdValue(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'function' || item === undefined) continue;
      out[key] = encodeCdValue(item);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return { $num: String(value) };
  return value;
}

function decodeCdValue(value) {
  if (Array.isArray(value)) return value.map((item) => decodeCdValue(item));
  if (value && typeof value === 'object') {
    if (typeof value.$u8 === 'string') {
      const text = normalizeBase64(value.$u8);
      const byteLength = Math.floor((text.replace(/=+$/, '').length * 3) / 4);
      const bytes = new Uint8Array(byteLength);
      base64ToBytes(text, bytes);
      return bytes;
    }
    if (typeof value.$num === 'string') {
      if (value.$num === 'Infinity') return Infinity;
      if (value.$num === '-Infinity') return -Infinity;
      return NaN;
    }
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = decodeCdValue(item);
    return out;
  }
  return value;
}

function encodeCdNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : { $num: String(number) };
}

/** Encode the remaining interleaved Int16 audio queue as base64 (little-endian). */
function encodeAudioQueue(queue, head) {
  const start = Math.max(0, Number(head) | 0);
  const count = Math.max(0, queue.length - start);
  const bytes = new Uint8Array(count * 2);
  for (let i = 0; i < count; i++) {
    const value = Number(queue[start + i]) & 0xffff;
    bytes[i * 2] = value & 0xff;
    bytes[i * 2 + 1] = (value >>> 8) & 0xff;
  }
  return bytesToBase64(bytes);
}

function decodeAudioQueue(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const clean = normalizeBase64(text);
  const byteLength = Math.floor((clean.replace(/=+$/, '').length * 3) / 4);
  const raw = new Uint8Array(byteLength);
  base64ToBytes(clean, raw);
  const count = Math.floor(raw.length / 2);
  const queue = new Array(count);
  for (let i = 0; i < count; i++) {
    const value = raw[i * 2] | (raw[i * 2 + 1] << 8);
    queue[i] = (value << 16) >> 16;
  }
  return queue;
}

function decodeCdNumber(value) {
  if (value && typeof value === 'object' && typeof value.$num === 'string') {
    if (value.$num === 'Infinity') return Infinity;
    if (value.$num === '-Infinity') return -Infinity;
    return NaN;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export class PsxCdrom {
  /**
   * @param {{image?: PsxCdImage|Uint8Array|ArrayBuffer|ArrayBufferView,
   *          data?: PsxCdImage|Uint8Array|ArrayBuffer|ArrayBufferView,
   *          tracks?: Array<object>, region?: string, discType?: string,
   *          leadInFrames?: number, test20Response?: number[],
   *          onIrqLine?: (active:boolean)=>void}} [options]
   */
  constructor(options = {}) {
    this.onIrqLine = typeof options.onIrqLine === 'function' ? options.onIrqLine : () => {};
    this.onDataRequest = typeof options.onDataRequest === 'function' ? options.onDataRequest : null;
    this.test20Response = Uint8Array.from(options.test20Response ?? CDROM_TEST20_RESPONSE);
    if (this.test20Response.length !== 4) {
      throw new RangeError('CD-ROM Test 20h response must contain four bytes');
    }
    this.imageOptions = {
      tracks: options.tracks,
      region: options.region,
      discType: options.discType,
      leadInFrames: options.leadInFrames,
    };
    this.image = null;
    this.reset();
    const initial = options.image ?? options.data ?? null;
    if (initial) this.loadImage(initial, options);
  }

  // ---- lifecycle -----------------------------------------------------------

  reset() {
    this.index = 0;
    this.paramFifo = [];
    this.resultFifo = [];
    this.resultReadPos = 0;
    this.irqMask = 0;
    this.irqType = 0;
    this.irqLine = false;
    this.requestRegister = 0;
    this.dataActive = null;
    this.pendingDataSector = null;
    this.currentDataSector = null;
    this.lastSectorData = null;
    this.atv = [0x80, 0x00, 0x80, 0x00];
    this.adpctl = 0;
    this.ci = 0;

    this.busy = false;
    this.commandSlot = null;
    this.commandExecAt = 0;
    this.delayedResponses = [];
    this.cycles = 0;

    this.motorOn = false;
    this.shellOpen = false;
    this.shellLatch = false;
    this.spinUpPending = false;
    this.spinUpAt = Number.POSITIVE_INFINITY;
    this.lastSeekDistance = 0;
    this.mode = 0;
    this.audioMuted = false;
    this.xaAdpcmMuted = false;
    this.audioVolumeApplied = false;
    this.filterFile = 0;
    this.filterChannel = 0;

    this.setlocLba = 0;
    this.setlocPending = false;
    this.positionLba = 0;
    this.lastSectorInfo = null;
    this.lastSectorLba = null;
    this.lastDeliveredLba = null;
    this.seeking = null;
    this.reading = false;
    this.readingAudio = false;
    this.cddaPlayback = false;
    this.readCommand = null;
    this.readSectorLba = 0;
    this.nextSectorAt = 0;
    this.paused = false;
    // Round 49: 8-sector read-ahead ring and presentation pacing.
    this.sectorRing = [];
    this.ringReadLba = 0;
    this.ringFetchAt = Number.POSITIVE_INFINITY;
    this.nextPresentAt = Number.POSITIVE_INFINITY;
    this.ringExhausted = false;

    this.lastCommand = null;
    this.lastEvent = null;
    this.lastResponse = null;
    this.responseHistory = [];
    this.lastMessage = '';

    // Round 48: CD audio stream state (CD-DA and XA-ADPCM -> SPU input).
    this.audioActive = false;
    this.audioKind = null; // null | 'cdda' | 'xa'
    this.audioQueue = []; // interleaved Int16 values in 44.1 kHz frames
    this.audioQueueHead = 0;
    this.audioFramesProduced = 0;
    this.audioFramesConsumed = 0;
    this.audioFramesDropped = 0;
    this.cddaLoadedLba = null;
    this.cddaNextLba = null;
    this.cddaFramePos = 0;
    this.cddaPcm = null;
    this.xaFile = null;
    this.xaChannel = null;
    this.xaCodingInfo = null;
    this.xaDecodeState = createXaDecodeState();

    this.counters = {
      commands: 0,
      commandWrites: 0,
      responses: 0,
      sectorsDelivered: 0,
      sectorsFiltered: 0,
      xaAdpcmStubSectors: 0,
      audioStubStarts: 0,
      endOfDisc: 0,
      ignoredIndexBits: 0,
      ignoredBusyWrites: 0,
      paramOverflowWrites: 0,
      unknownCommands: 0,
      soundMapWrites: 0,
      dataBytesRead: 0,
      overreadDataReads: 0,
      muteCommands: 0,
      demuteCommands: 0,
      resultOverreadReads: 0,
      audioOutputBytes: 0,
      // Round 48 audio counters
      cddaStarts: 0,
      cddaSectorsDecoded: 0,
      xaAdpcmSectors: 0,
      xaChannelSwitches: 0,
      xaFormatSwitches: 0,
      xaEmphasisSectors: 0,
      xaReservedCodingSectors: 0,
      subheaderCopyMismatches: 0,
      audioFramesProduced: 0,
      audioFramesConsumed: 0,
      audioFramesDropped: 0,
      audioEndOfDisc: 0,
      // Round 49: EDC/ECC, subchannel Q, ring buffer, BFRD reload
      edcErrors: 0,
      eccErrors: 0,
      sectorDataErrors: 0,
      subchannelQCrcErrors: 0,
      ringOverruns: 0,
      ringSectorsSkipped: 0,
      ringFlushes: 0,
      ringSectorsBuffered: 0,
      bfrdReloads: 0,
      bfrdMidSectorWrites: 0,
      // Round 50: shell/door, seek distance, pause/standby, speed switches
      shellOpens: 0,
      shellCloses: 0,
      seekCommands: 0,
      seekDistanceTotal: 0,
      pauseCommands: 0,
      standbyCommands: 0,
      doubleSpeedSwitches: 0,
    };
    this._updateIrqLine();
    return this;
  }

  loadImage(input, options = {}) {
    this.image = input instanceof PsxCdImage
      ? input
      : new PsxCdImage(input, { ...this.imageOptions, ...options });
    this.imageOptions = {
      tracks: options.tracks ?? this.imageOptions.tracks,
      region: options.region ?? this.imageOptions.region,
      discType: options.discType ?? this.imageOptions.discType,
      leadInFrames: options.leadInFrames ?? this.imageOptions.leadInFrames,
    };
    this.reset();
    return this.image;
  }

  ejectImage() {
    this.image = null;
    this.reset();
    return this;
  }

  _note(message) {
    this.lastMessage = message;
  }

  // ---- status / interrupt line --------------------------------------------

  _status() {
    let status = 0;
    if (this.motorOn) status |= CDROM_STATUS.MOTOR_ON;
    if (this.shellOpen || this.shellLatch) status |= CDROM_STATUS.SHELL_OPEN;
    if (this.reading) status |= CDROM_STATUS.READING;
    if (this.seeking) status |= CDROM_STATUS.SEEKING;
    // CDDA playback is exposed through counters/cddaPlayback, not as a
    // separate Play bit: PSX-SPX says ReadN/ReadS on audio keeps stat bit5.
    return status & 0xff;
  }

  _updateIrqLine() {
    const active = ((this.irqMask & this.irqType & 0x1f) !== 0);
    if (active === this.irqLine) return active;
    this.irqLine = active;
    this.onIrqLine(active);
    return active;
  }

  _hsts() {
    let value = this.index & 0x03;
    if (this.dataActive && this.dataActive.pos < this.dataActive.bytes.length) value |= 0x40; // DRQSTS
    if (this._resultReady()) value |= 0x20; // RSLRRDY
    if (this.paramFifo.length === 0) value |= 0x08; // PRMEMPT
    if (this.paramFifo.length < CDROM_FIFO_SIZE) value |= 0x10; // PRMWRDY
    if (this.busy) value |= 0x80; // BUSYSTS
    return value & 0xff;
  }

  _resultReady() {
    const length = this.resultFifo.length;
    if (length === 0) return false;
    const pos = this.resultReadPos;
    if (pos < length) return true;
    return pos > length && pos <= length + 32; // one overread sets RSLRRDY per PSX-SPX
  }

  _readResultByte() {
    const length = this.resultFifo.length;
    if (length === 0) return 0;
    const pos = this.resultReadPos++;
    if (pos < length) return this.resultFifo[pos];
    this.counters.resultOverreadReads++;
    const padIndex = pos - length;
    const padLength = Math.max(0, CDROM_FIFO_SIZE - length);
    if (padIndex < padLength) return 0x00;
    return this.resultFifo[(padIndex - padLength) % length];
  }

  // ---- responses / scheduling ---------------------------------------------

  _recordEvent(type, bytes, meta = {}) {
    const cleanType = Number(type) & 0x07;
    const event = {
      type: cleanType,
      name: cdromIrqName(cleanType),
      bytes: bytesToArray(bytes),
      stage: meta.stage ?? null,
      command: meta.command ?? this.lastCommand?.name ?? null,
      kind: meta.kind ?? null,
      sectorLba: meta.sectorLba ?? null,
      sector: meta.sector ?? null,
      at: this.cycles,
    };
    this.lastEvent = event;
    this.lastResponse = event;
    this.responseHistory.push(event);
    if (this.responseHistory.length > 64) this.responseHistory.shift();
    return event;
  }

  _postResponse(type, bytes, meta = {}) {
    const cleanType = Number(type) & 0x07;
    const copy = bytesToArray(bytes).slice(0, CDROM_FIFO_SIZE);
    this.resultFifo = copy;
    this.resultReadPos = 0;
    this.irqType = cleanType;
    this.counters.responses++;
    const event = this._recordEvent(cleanType, copy, meta);
    this._updateIrqLine();
    return event;
  }

  _queueSecond(type, bytes, meta = {}, at = null, onPost = null) {
    const event = {
      at: at ?? (this.cycles + CDROM_SECOND_RESPONSE_DELAY_CYCLES),
      type: Number(type) & 0x07,
      bytes,
      meta: { stage: 'second', ...meta },
      onPost,
    };
    this.delayedResponses.push(event);
    this.delayedResponses.sort((a, b) => a.at - b.at);
    return event;
  }

  _cancelDelayedKinds(kinds) {
    if (!Array.isArray(kinds) || kinds.length === 0) return;
    this.delayedResponses = this.delayedResponses.filter((event) => !kinds.includes(event.meta?.kind));
  }

  _firstError(code, meta = {}) {
    return this._postResponse(
      CDROM_IRQ.ERROR,
      [this._status() | CDROM_STATUS.ERROR, code & 0xff],
      { stage: 'first', ...meta },
    );
  }

    /** Host door helpers (model hook 1F801F00h and direct API). */
  openShell() {
    if (this.shellOpen) return false;
    this.shellOpen = true;
    this.shellLatch = true;
    this.motorOn = false;
    this.spinUpPending = false;
    this.spinUpAt = Number.POSITIVE_INFINITY;
    this._stopAudioStream();
    this.reading = false;
    this.readingAudio = false;
    this.cddaPlayback = false;
    this.readCommand = null;
    this.paused = false;
    this.seeking = null;
    this.pendingDataSector = null;
    this.dataActive = null;
    this._cancelDelayedKinds([
      ...CDROM_FILTER_KINDS, 'pauseComplete', 'stopComplete', 'initComplete', 'standbyComplete',
      'audioEnd', 'dataEnd', 'sector',
    ]);
    this.counters.shellOpens++;
    if (this.irqType === 0) {
      this._postResponse(CDROM_IRQ.ERROR, [this._status() | CDROM_STATUS.ERROR, 0x80], {
        stage: 'door', command: 'ShellOpen', kind: 'shellOpen',
      });
    }
    return true;
  }

  closeShell() {
    if (!this.shellOpen) return false;
    this.shellOpen = false;
    this.shellLatch = true;
    this.motorOn = false;
    this.counters.shellCloses++;
    if (this.image) {
      this.spinUpPending = true;
      this.spinUpAt = this.cycles + CDROM_SHELL_CLOSE_CYCLES;
    }
    return true;
  }

  /** Current model door/motor hook bits: bit0 shell open, bit1 latch, bit2 motor on. */
  shellStatus() {
    return (this.shellOpen ? 1 : 0) | (this.shellLatch ? 2 : 0) | (this.motorOn ? 4 : 0);
  }

  _pump() {
    for (let guard = 0; guard < 16; guard++) {
      let progressed = false;
      if (this.spinUpPending && this.cycles >= this.spinUpAt) {
        this.spinUpPending = false;
        this.spinUpAt = Number.POSITIVE_INFINITY;
        if (this.image) this.motorOn = true;
        progressed = true;
      }

      if (this.busy && this.cycles >= this.commandExecAt && this.irqType === 0) {
        const slot = this.commandSlot;
        this.busy = false;
        this.commandSlot = null;
        progressed = true;
        this._executeCommand(slot.command, slot.params);
        if (this.irqType !== 0) return;
      }
      if (this.irqType === 0 && this.delayedResponses.length > 0) {
        const next = this.delayedResponses[0];
        if (next.at <= this.cycles) {
          this.delayedResponses.shift();
          if (typeof next.onPost === 'function') next.onPost(next);
          const bytes = typeof next.bytes === 'function' ? next.bytes(next) : next.bytes;
          this._postResponse(next.type, bytes, next.meta);
          return;
        }
      }
      if (this.reading && !this.readingAudio && this.image) {
        if (this._pumpSectorRing()) {
          progressed = true;
          if (this.irqType !== 0) return;
        }
      }
      if (!progressed) break;
    }
  }

  /** Advance CD-ROM command/response/sector timers by elapsed CPU cycles. */
  tick(cpuCycles = 1) {
    const cycles = Math.max(0, Number(cpuCycles) || 0);
    if (cycles === 0) return;
    this.cycles += cycles;
    this._pump();
  }

  _sectorPeriod() {
    const base = CDROM_SECTOR_PERIOD_CYCLES;
    return (this.mode & CDROM_MODE.DOUBLE_SPEED) !== 0 ? Math.max(1, Math.floor(base / 2)) : base;
  }

  // ---- Round 48 CD audio: CD-DA and XA-ADPCM -> SPU input ------------------

  _clearSectorRing() {
    this.sectorRing = [];
    this.ringReadLba = 0;
    this.ringFetchAt = Number.POSITIVE_INFINITY;
    this.nextPresentAt = Number.POSITIVE_INFINITY;
    this.ringExhausted = false;
    this.nextSectorAt = Number.POSITIVE_INFINITY;
  }

  _stopAudioStream() {
    this._clearSectorRing();
    this.audioActive = false;
    this.audioKind = null;
    this.audioQueue = [];
    this.audioQueueHead = 0;
    this.cddaLoadedLba = null;
    this.cddaNextLba = null;
    this.cddaFramePos = 0;
    this.cddaPcm = null;
    this.xaDecodeState = resetXaDecodeState(this.xaDecodeState ?? createXaDecodeState());
  }

  _startCddaPlayback(lba) {
    this._stopAudioStream();
    this.audioActive = true;
    this.audioKind = 'cdda';
    this.cddaPlayback = true;
    this.readingAudio = true;
    this.cddaLoadedLba = null;
    this.cddaNextLba = lba;
    this.cddaFramePos = 0;
    this.cddaPcm = null;
    this.readSectorLba = lba + 1;
    this.nextSectorAt = Number.POSITIVE_INFINITY;
    this.lastSectorLba = lba;
    this.positionLba = lba;
    this.counters.cddaStarts++;
    this.counters.audioStubStarts++;
  }

  _decodeXaSector(info) {
    const ci = info.codingInfo & 0xff;
    const file = info.file & 0xff;
    const channel = info.channel & 0xff;
    const isXaStream = this.audioActive && this.audioKind === 'xa';
    const hasPrevious = this.xaFile !== null && this.xaChannel !== null;
    const channelChanged = hasPrevious && (this.xaFile !== file || this.xaChannel !== channel);
    const formatChanged = hasPrevious && this.xaCodingInfo !== null && this.xaCodingInfo !== ci;
    if (channelChanged) this.counters.xaChannelSwitches++;
    else if (formatChanged) this.counters.xaFormatSwitches++;
    if (!isXaStream || channelChanged || formatChanged) {
      // Stream start, file/channel change or coding-format change: drop the
      // old queue and restart the ADPCM predictor (model value, see header).
      this.audioQueue = [];
      this.audioQueueHead = 0;
      this.xaDecodeState = resetXaDecodeState(this.xaDecodeState);
    }
    this.audioActive = true;
    this.audioKind = 'xa';
    this.xaFile = file;
    this.xaChannel = channel;
    this.xaCodingInfo = ci;

    const coding = decodeXaCodingInfo(ci);
    if (info.subheaderCopyMatches === false) this.counters.subheaderCopyMismatches++;
    if (coding.emphasis) this.counters.xaEmphasisSectors++;
    if (coding.reservedMode || coding.reservedBitDepth || coding.reservedBit7) {
      this.counters.xaReservedCodingSectors++;
    }
    const decoded = decodeXaSectorTo44100(info.raw, ci, this.xaDecodeState);
    this.xaDecodeState = decoded.state;
    this.counters.xaAdpcmSectors++;
    this._enqueueAudioFrames(decoded.interleaved);
  }

  _enqueueAudioFrames(interleaved) {
    const frames = Math.floor(interleaved.length / 2);
    for (let i = 0; i < frames; i++) {
      this.audioQueue.push(interleaved[i * 2], interleaved[i * 2 + 1]);
    }
    this.audioFramesProduced += frames;
    this.counters.audioFramesProduced += frames;
    const maxValues = CD_AUDIO_QUEUE_MAX_FRAMES * 2;
    const length = this.audioQueue.length - this.audioQueueHead;
    if (length > maxValues) {
      const dropValues = length - maxValues;
      const dropFrames = Math.ceil(dropValues / 2);
      this.audioQueueHead += dropFrames * 2;
      this.audioFramesDropped += dropFrames;
      this.counters.audioFramesDropped += dropFrames;
    }
    if (this.audioQueueHead > 8192) {
      this.audioQueue = this.audioQueue.slice(this.audioQueueHead);
      this.audioQueueHead = 0;
    }
  }

  _audioFrameAvailable() {
    return this.audioQueue.length - this.audioQueueHead >= 2;
  }

  /**
   * Pull one 44.1 kHz stereo frame for the SPU CD input (called once per
   * generated SPU sample). Returns [left, right] or null for silence.
   */
  nextAudioFrame() {
    if (!this.audioActive) return null;
    let frame;
    if (this.audioKind === 'cdda') frame = this._nextCddaFrame();
    else if (this.audioKind === 'xa') frame = this._nextXaFrame();
    else return null;
    if (!frame) return null;
    this.audioFramesConsumed++;
    this.counters.audioFramesConsumed++;
    this.counters.audioOutputBytes += 4;
    return frame;
  }

  _nextCddaFrame() {
    if (!this.image) return null;
    if (this.cddaLoadedLba === null || this.cddaFramePos >= CDDA_SECTOR_FRAMES) {
      const lba = this.cddaNextLba;
      if (lba === null || lba < 0 || lba >= this.image.sectorCount) {
        this._finishAudioStream();
        return null;
      }
      const track = this.image.trackForLba(lba);
      if (!track || track.type !== 'audio') {
        this._finishAudioStream();
        return null;
      }
      const raw = this.image.rawSector(lba);
      this.cddaPcm = decodeCddaSector(raw);
      this.cddaLoadedLba = lba;
      this.cddaNextLba = lba + 1;
      this.cddaFramePos = 0;
      this.lastSectorLba = lba;
      this.positionLba = lba;
      this.readSectorLba = lba + 1;
      this.counters.cddaSectorsDecoded++;
    }
    const pos = this.cddaFramePos++;
    let left = this.cddaPcm.left[pos];
    let right = this.cddaPcm.right[pos];
    if (this.audioMuted) {
      left = 0;
      right = 0;
    }
    const mixed = mixCdAudioAtv(left, right, this.atv);
    return mixed;
  }

  _nextXaFrame() {
    if (!this._audioFrameAvailable()) return null;
    const head = this.audioQueueHead;
    this.audioQueueHead = head + 2;
    let left = this.audioQueue[head];
    let right = this.audioQueue[head + 1];
    if (this.audioMuted || this.xaAdpcmMuted) {
      left = 0;
      right = 0;
    }
    const mixed = mixCdAudioAtv(left, right, this.atv);
    if (this.audioQueueHead >= this.audioQueue.length) {
      this.audioQueue = [];
      this.audioQueueHead = 0;
    } else if (this.audioQueueHead > 8192) {
      this.audioQueue = this.audioQueue.slice(this.audioQueueHead);
      this.audioQueueHead = 0;
    }
    return mixed;
  }

  _finishAudioStream() {
    this.audioActive = false;
    this.audioKind = null;
    this.cddaPlayback = false;
    this.readingAudio = false;
    this.reading = false;
    this.cddaLoadedLba = null;
    this.cddaNextLba = null;
    this.cddaPcm = null;
    this.counters.audioEndOfDisc++;
    this.counters.endOfDisc++;
    if (this.irqType === 0) {
      this._postResponse(CDROM_IRQ.DATA_END, [this._status()], {
        stage: 'end',
        kind: 'audioEnd',
        command: this.readCommand,
        sectorLba: this.readSectorLba,
      });
    }
  }

  // ---- sector data / views ------------------------------------------------

  _filterAction(info) {
    const realtimeAdpcm = info.mode === 2
      && (info.submode & PSX_CD_SUBMODE.AUDIO) !== 0
      && (info.submode & PSX_CD_SUBMODE.REALTIME) !== 0;
    if (!realtimeAdpcm) return 'host'; // filter never removes ordinary data sectors
    const filterOn = (this.mode & CDROM_MODE.XA_FILTER) !== 0;
    const xaOn = (this.mode & CDROM_MODE.XA_ADPCM) !== 0;
    const matches = info.file === this.filterFile && info.channel === this.filterChannel;
    if (filterOn) {
      if (!matches) return 'reject';
      return xaOn ? 'xaAdpcm' : 'reject';
    }
    if (xaOn) return 'xaAdpcm';
    return 'host';
  }

  _buildDataView(info) {
    const raw = info.raw;
    let offset;
    let length;
    let viewName;
    let idError = false;
    if ((this.mode & CDROM_MODE.FORM2_SIZE) !== 0) {
      if (info.mode === 2 && info.form === 2) {
        offset = 24;
        length = 2328; // 918h Form2 data after subheader incl. EDC
        viewName = 'form2-2328';
      } else {
        // PSX-SPX: bit4 is only valid for Form2; hardware reuses the last
        // buffer. Model picks the bit5/2048 view deterministically and sets
        // IdError in the data-ready status, documented as a model choice.
        idError = true;
        if ((this.mode & CDROM_MODE.SECTOR_SIZE) !== 0) {
          offset = 12;
          length = 2340;
          viewName = 'whole-2340';
        } else {
          offset = info.mode === 1 ? 16 : 24;
          length = 2048;
          viewName = 'data-2048';
        }
      }
    } else if ((this.mode & CDROM_MODE.SECTOR_SIZE) !== 0) {
      offset = 12;
      length = 2340; // 924h whole sector except sync; header/subheader passed through
      viewName = 'whole-2340';
    } else {
      offset = info.mode === 1 ? 16 : 24;
      length = 2048;
      viewName = 'data-2048';
    }
    const slice = raw.subarray(offset, offset + length);
    return {
      bytes: Uint8Array.from(slice),
      offset,
      length,
      viewName,
      idError,
    };
  }

  // ---- Round 49: 8-sector read-ahead ring --------------------------------

  _finishDataRead(kind = 'dataEnd') {
    if (!this.reading && !this.readingAudio) return;
    this.reading = false;
    this.readingAudio = false;
    this.cddaPlayback = false;
    this.readCommand = null;
    this.paused = false;
    this.ringFetchAt = Number.POSITIVE_INFINITY;
    this.nextPresentAt = Number.POSITIVE_INFINITY;
    this.nextSectorAt = Number.POSITIVE_INFINITY;
    this.counters.endOfDisc++;
    if (this.irqType === 0) {
      this._postResponse(CDROM_IRQ.DATA_END, [this._status()], {
        stage: 'end',
        kind,
        command: this.lastCommand?.name ?? null,
        sectorLba: this.ringReadLba,
      });
    }
  }

  _flushRingForModeSwitch() {
    if (this.reading && !this.readingAudio && this.sectorRing.length > 0) {
      // Keep the earliest buffered LBA so no sector is lost; dropped entries
      // are re-read with the new view on the next fetch ticks (model).
      this.ringReadLba = this.sectorRing[0].lba;
      this.sectorRing = [];
      this.counters.ringFlushes++;
      this.ringExhausted = false;
      this.ringFetchAt = this.cycles + this._sectorPeriod();
    }
    if (this.audioActive && this.audioKind === 'cdda' && (this.mode & CDROM_MODE.CDDA) === 0) {
      this._stopAudioStream();
      this.reading = false;
      this.readingAudio = false;
      this.cddaPlayback = false;
      this.readCommand = null;
    }
  }

  _presentRingSector() {
    const entry = this.sectorRing.shift();
    if (!entry) return false;
    const delivered = entry.delivered;
    const meta = delivered.meta;
    this.pendingDataSector = delivered;
    this.lastSectorData = delivered;
    this.lastSectorInfo = this.image && this.image.sectorInfo ? this.image.sectorInfo(meta.lba) : null;
    this.lastSectorLba = meta.lba;
    this.lastDeliveredLba = meta.lba;
    this.positionLba = meta.lba;
    this.readSectorLba = meta.lba + 1;
    this.nextPresentAt = this.cycles + this._sectorPeriod();
    this.nextSectorAt = this.nextPresentAt;
    this.counters.sectorsDelivered++;
    let status = this._status() | CDROM_STATUS.READING;
    if (meta.idError) status |= CDROM_STATUS.ID_ERROR;
    if (meta.dataError) status |= CDROM_STATUS.ERROR;
    this._postResponse(CDROM_IRQ.DATA_READY, [status & 0xff], {
      stage: 'data',
      kind: 'sector',
      command: this.lastCommand?.name ?? null,
      sectorLba: meta.lba,
      sector: meta,
    });
    return true;
  }

  _pumpSectorRing() {
    let progressed = false;
    while (this.reading && !this.readingAudio && this.image && this.cycles >= this.ringFetchAt) {
      const lba = this.ringReadLba;
      if (lba >= this.image.sectorCount) {
        this.ringExhausted = true;
        this.ringFetchAt = Number.POSITIVE_INFINITY;
        break;
      }
      let info;
      try {
        info = this.image.sectorInfo(lba);
      } catch (error) {
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this._note(String(error.message ?? error));
        this._postResponse(CDROM_IRQ.ERROR, [this._status() | CDROM_STATUS.ERROR, 0x40], {
          stage: 'data',
          kind: 'imageError',
          sectorLba: lba,
        });
        return true;
      }
      if (!info) {
        this.ringExhausted = true;
        this.ringFetchAt = Number.POSITIVE_INFINITY;
        break;
      }
      if (info.kind === 'audio') {
        if ((this.mode & CDROM_MODE.CDDA) !== 0) {
          this.reading = true;
          this.readingAudio = true;
          this._startCddaPlayback(lba);
          return true;
        }
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this.ringFetchAt = Number.POSITIVE_INFINITY;
        this._queueSecond(
          CDROM_IRQ.ERROR,
          [0x06, 0x04],
          { command: this.lastCommand?.name ?? null, kind: 'readError' },
          this.cycles + CDROM_SEEK_DELAY_CYCLES,
        );
        return true;
      }
      const action = this._filterAction(info);
      if (action === 'xaAdpcm') {
        this.counters.xaAdpcmStubSectors++;
        this._decodeXaSector(info);
        this.lastSectorInfo = info;
        this.lastSectorLba = lba;
        this.positionLba = lba;
        this.readSectorLba = lba + 1;
        this.ringReadLba = lba + 1;
        this.ringFetchAt = this.cycles + this._sectorPeriod();
        this.nextSectorAt = this.ringFetchAt;
        progressed = true;
        continue;
      }
      if (action === 'reject') {
        this.counters.sectorsFiltered++;
        this.ringReadLba = lba + 1;
        this.ringFetchAt = this.cycles + this._sectorPeriod();
        progressed = true;
        continue;
      }
      const view = this._buildDataView(info);
      if (info.edcOk === false) this.counters.edcErrors++;
      if (info.eccOk === false) this.counters.eccErrors++;
      const dataError = info.edcOk === false || info.eccOk === false;
      if (dataError) this.counters.sectorDataErrors++;
      const q = this.image.subchannelQ(lba);
      if (q && !q.crcOk) this.counters.subchannelQCrcErrors++;
      const meta = {
        lba,
        kind: 'data',
        mode: info.mode,
        form: info.form,
        file: info.file,
        channel: info.channel,
        submode: info.submode,
        codingInfo: info.codingInfo,
        header: Uint8Array.from(info.header),
        subheader: Uint8Array.from(info.subheader),
        headerBcd: { ...info.headerBcd },
        viewName: view.viewName,
        offset: view.offset,
        size: view.length,
        idError: view.idError,
        edcOk: info.edcOk !== false,
        eccOk: info.eccOk !== false,
        dataError,
        subchannelCrcOk: q ? q.crcOk : true,
      };
      const delivered = { bytes: view.bytes, meta };
      if (this.sectorRing.length >= CDROM_RING_SECTORS) {
        // Buffer overrun: drop the oldest unread sector and count the skip.
        this.sectorRing.shift();
        this.counters.ringOverruns++;
        this.counters.ringSectorsSkipped++;
      }
      this.sectorRing.push({ lba, delivered });
      this.counters.ringSectorsBuffered++;
      this.ringReadLba = lba + 1;
      this.ringFetchAt = this.cycles + this._sectorPeriod();
      this.nextSectorAt = this.ringFetchAt;
      progressed = true;
    }
    if (this.irqType === 0 && this.sectorRing.length > 0
      && this.cycles >= this.nextPresentAt) {
      // Acknowledging DataReady without reading replaces the unread pending
      // sector with the next buffered one (model: host-side skip, not overrun).
      this._presentRingSector();
      progressed = true;
    }
    if (this.reading && !this.readingAudio && this.ringExhausted
      && this.sectorRing.length === 0 && this.irqType === 0) {
      this._finishDataRead('dataEnd');
      progressed = true;
    }
    return progressed;
  }

  _pumpReadSector() {
    if (!this.image) {
      this.reading = false;
      return;
    }
    const lba = this.readSectorLba;
    if (lba >= this.image.sectorCount) {
      this.reading = false;
      this.readingAudio = false;
      this.cddaPlayback = false;
      this.readCommand = null;
      this.paused = false;
      this.counters.endOfDisc++;
      this._postResponse(CDROM_IRQ.DATA_END, [this._status()], {
        stage: 'end',
        kind: 'dataEnd',
        command: this.lastCommand?.name ?? null,
        sectorLba: lba,
      });
      return;
    }
    let info;
    try {
      info = this.image.sectorInfo(lba);
    } catch (error) {
      this.reading = false;
      this.readingAudio = false;
      this.cddaPlayback = false;
      this.readCommand = null;
      this._note(String(error.message ?? error));
      this._postResponse(CDROM_IRQ.ERROR, [this._status() | CDROM_STATUS.ERROR, 0x40], {
        stage: 'data',
        kind: 'imageError',
        sectorLba: lba,
      });
      return;
    }
    if (!info) {
      this.reading = false;
      return;
    }
    this.lastSectorInfo = info;
    this.lastSectorLba = lba;
    this.positionLba = lba;

    if (info.kind === 'audio') {
      if ((this.mode & CDROM_MODE.CDDA) !== 0) {
        // Round 48: real CD-DA playback: raw sectors stream into the SPU CD
        // input at 44.1 kHz via nextAudioFrame(); no data-ready interrupts.
        this.reading = true;
        this.readingAudio = true;
        this._startCddaPlayback(lba);
        this.counters.audioOutputBytes += 0;
        return;
      }
      this.reading = false;
      this.readingAudio = false;
      this.cddaPlayback = false;
      this.readCommand = null;
      this._queueSecond(
        CDROM_IRQ.ERROR,
        [0x06, 0x04],
        { command: this.lastCommand?.name ?? null, kind: 'readError' },
        this.cycles + CDROM_SEEK_DELAY_CYCLES,
      );
      return;
    }

    const action = this._filterAction(info);
    if (action === 'xaAdpcm') {
      this.counters.xaAdpcmStubSectors++;
      this._decodeXaSector(info);
      this.lastSectorInfo = info;
      this.lastSectorLba = lba;
      this.positionLba = lba;
      this.readSectorLba = lba + 1;
      this.nextSectorAt = this.cycles + this._sectorPeriod();
      return;
    }
    if (action === 'reject') {
      this.counters.sectorsFiltered++;
      this.readSectorLba = lba + 1;
      this.nextSectorAt = this.cycles + this._sectorPeriod();
      return;
    }

    const view = this._buildDataView(info);
    const meta = {
      lba,
      kind: 'data',
      mode: info.mode,
      form: info.form,
      file: info.file,
      channel: info.channel,
      submode: info.submode,
      codingInfo: info.codingInfo,
      header: Uint8Array.from(info.header),
      subheader: Uint8Array.from(info.subheader),
      headerBcd: { ...info.headerBcd },
      viewName: view.viewName,
      offset: view.offset,
      size: view.length,
      idError: view.idError,
    };
    const delivered = { bytes: view.bytes, meta };
    this.pendingDataSector = delivered;
    this.lastSectorData = delivered;
    this.lastDeliveredLba = lba;
    this.readSectorLba = lba + 1;
    this.nextSectorAt = this.cycles + this._sectorPeriod();
    this.counters.sectorsDelivered++;
    const status = (this._status() | CDROM_STATUS.READING
      | (view.idError ? CDROM_STATUS.ID_ERROR : 0)) & 0xff;
    this._postResponse(CDROM_IRQ.DATA_READY, [status], {
      stage: 'data',
      kind: 'sector',
      command: this.lastCommand?.name ?? null,
      sectorLba: lba,
      sector: meta,
    });
  }

  // ---- data FIFO -----------------------------------------------------------

  _wantData() {
    if (this.dataActive && this.dataActive.pos < this.dataActive.bytes.length) {
      // Setting BFRD again in the middle of a sector has no effect (PSX-SPX);
      // double-read only works after the last byte (reload same sector).
      this.counters.bfrdMidSectorWrites++;
      return;
    }
    const source = this.pendingDataSector ?? this.currentDataSector;
    if (!source) {
      this.dataActive = null;
      return;
    }
    this.currentDataSector = source;
    this.dataActive = { bytes: source.bytes, pos: 0, meta: source.meta };
    this.counters.bfrdReloads++;
    if (this.pendingDataSector === source) this.pendingDataSector = null;
    if (typeof this.onDataRequest === 'function') this.onDataRequest();
  }

  _resetDataFifo() {
    this.dataActive = null;
  }

  _readDataByte() {
    if (!this.dataActive) return 0x00;
    const { bytes, pos } = this.dataActive;
    if (pos < bytes.length) {
      const value = bytes[pos] & 0xff;
      this.dataActive.pos = pos + 1;
      this.counters.dataBytesRead++;
      return value;
    }
    // Overread padding (PSX-SPX: repeat byte [800h-8] or [924h-4]; 918h model
    // uses size-4). DRQSTS is already cleared when the last byte was read.
    this.counters.overreadDataReads++;
    let padIndex;
    if (bytes.length === 2048) padIndex = 2040;
    else if (bytes.length === 2340) padIndex = 2336;
    else padIndex = Math.max(0, bytes.length - 4);
    return bytes[padIndex] ?? 0x00;
  }

  // ---- parameter / command / interrupt registers --------------------------

  _writeCommand(value) {
    const command = value & 0xff;
    const params = this.paramFifo.slice();
    this.paramFifo.length = 0;
    this.commandSlot = { command, params };
    this.commandExecAt = this.cycles + CDROM_COMMAND_DELAY_CYCLES;
    this.busy = true;
    this.counters.commandWrites++;
    this.lastCommand = {
      command,
      name: CDROM_COMMAND_NAMES[command] ?? 'Unknown',
      params,
    };
  }

  _writeHclrctl(value) {
    if ((value & 0x80) !== 0) {
      // CHPRST: decoder reset; keep the loaded image (no HC05 reboot/delay).
      this.reset();
      return;
    }
    const oldType = this.irqType;
    const clearMask = value & 0x07;
    if (clearMask !== 0) {
      this.irqType = (this.irqType & ~clearMask) & 0x07;
      // After acknowledge the result FIFO is drained (PSX-SPX HCLRCTL).
      this.resultFifo = [];
      this.resultReadPos = 0;
      if (oldType === CDROM_IRQ.DATA_READY && (clearMask & 0x01) !== 0
        && this.reading && !this.readingAudio) {
        // Host ack paces presentation of the next buffered sector by one
        // sector period; the 8-sector ring keeps prefetching in the background.
        this.nextPresentAt = this.cycles + this._sectorPeriod();
        this.nextSectorAt = this.nextPresentAt;
      }
    }
    if ((value & 0x40) !== 0) this.paramFifo.length = 0; // CLRPRM
    if ((value & 0x20) !== 0) this.audioVolumeApplied = true; // SMADPCLR (sound map not modelled)
    this._updateIrqLine();
  }

  _writeRegisterByte(off, value) {
    const byte = value & 0xff;
    if (off === 0) {
      if ((byte & 0xfc) !== 0) this.counters.ignoredIndexBits++;
      this.index = byte & 0x03;
      return;
    }
    const bank = this.index & 0x03;
    if (off === 1) {
      if (bank === 0) {
        if (this.busy) {
          this.counters.ignoredBusyWrites++;
          this._note('CD-ROM COMMAND write ignored while BUSYSTS (HSTS bit7) is set (model write lock)');
          return;
        }
        this._writeCommand(byte);
      } else if (bank === 1) {
        this.counters.soundMapWrites++;
        this._note('CD-ROM WRDATA (sound map upload) is not modelled: data ignored');
      } else if (bank === 2) {
        this.ci = byte;
      } else {
        this.atv[2] = byte;
      }
      return;
    }
    if (off === 2) {
      if (bank === 0) {
        if (this.busy) {
          this.counters.ignoredBusyWrites++;
          this._note('CD-ROM PARAMETER write ignored while BUSYSTS (HSTS bit7) is set (model write lock)');
          return;
        }
        if (this.paramFifo.length >= CDROM_FIFO_SIZE) {
          this.counters.paramOverflowWrites++;
          this._note('CD-ROM PARAMETER FIFO overflow (16 bytes); extra byte ignored (model)');
          return;
        }
        this.paramFifo.push(byte);
      } else if (bank === 1) {
        this.irqMask = byte & 0x1f;
        this._updateIrqLine();
      } else if (bank === 2) {
        this.atv[0] = byte;
      } else {
        this.atv[3] = byte;
      }
      return;
    }
    // off === 3
    if (bank === 0) {
      if (this.busy) {
        this.counters.ignoredBusyWrites++;
        this._note('CD-ROM HCHPCTL write ignored while BUSYSTS (HSTS bit7) is set (model write lock)');
        return;
      }
      this.requestRegister = byte;
      if ((byte & 0x80) !== 0) this._wantData();
      else this._resetDataFifo();
      return;
    }
    if (bank === 1) {
      this._writeHclrctl(byte);
      return;
    }
    if (bank === 2) {
      this.atv[1] = byte;
      return;
    }
    this.adpctl = byte;
    this.xaAdpcmMuted = (byte & 0x01) !== 0;
  }

  // ---- command execution ---------------------------------------------------

  _executeCommand(command, params) {
    const name = CDROM_COMMAND_NAMES[command] ?? 'Unknown';
    this.counters.commands++;
    this.lastCommand = { command, name, params };
    // Round 50: while the shell is open only Getstat/Nop responds; all other
    // commands return INT5(status|01h,80h) (PSX-SPX "door open").
    if (this.shellOpen && command !== CDROM_COMMAND.GETSTAT) {
      return this._firstError(0x80, { command: name, kind: 'shellOpen' });
    }
    switch (command) {
      case CDROM_COMMAND.GETSTAT: {
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        const status = this._status();
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [status], {
          stage: 'ack', command: name, kind: 'status',
        });
        // Nop/Getstat returns the closed-door latch once after closing; while
        // the shell is still open the bit stays set (Round 50 door model).
        if (!this.shellOpen) this.shellLatch = false;
        return event;
      }
      case CDROM_COMMAND.STANDBY: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        if (this.motorOn || this.spinUpPending) return this._firstError(0x20, { command: name });
        this._cancelDelayedKinds([
          ...CDROM_FILTER_KINDS, 'pauseComplete', 'stopComplete', 'initComplete',
          'audioEnd', 'dataEnd',
        ]);
        this._stopAudioStream();
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this.paused = false;
        this.seeking = null;
        this.positionLba = 0;
        this.setlocLba = 0;
        this.setlocPending = false;
        this.lastSectorInfo = null;
        this.lastSectorLba = null;
        this.pendingDataSector = null;
        this.dataActive = null;
        this.counters.standbyCommands++;
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
          stage: 'ack', command: name, kind: 'status',
        });
        this.motorOn = false;
        this.spinUpPending = true;
        this.spinUpAt = this.cycles + CDROM_SPINUP_CYCLES;
        this._queueSecond(
          CDROM_IRQ.COMPLETE,
          () => [this._status()],
          { command: name, kind: 'standbyComplete' },
          this.spinUpAt,
        );
        return event;
      }
      case CDROM_COMMAND.SETLOC: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 3) return this._firstError(0x20, { command: name });
        if (!isPackedBcd(params[0]) || !isPackedBcd(params[1]) || !isPackedBcd(params[2])) {
          return this._firstError(0x10, { command: name });
        }
        const lba = bcdMsfToLba(params[0], params[1], params[2], this.image.leadInFrames);
        if (lba < 0) return this._firstError(0x10, { command: name });
        this.setlocLba = lba;
        this.setlocPending = true;
        return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
          stage: 'ack', command: name, kind: 'status',
        });
      }
      case CDROM_COMMAND.SEEKP:
      case CDROM_COMMAND.SEEKL: {
        const logical = command === CDROM_COMMAND.SEEKL;
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        this._cancelDelayedKinds(CDROM_FILTER_KINDS);
        this._stopAudioStream();
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this.paused = false;
        this.lastSectorInfo = null;
        this.lastSectorLba = null;
        const target = this.setlocLba;
        const distance = Math.abs(target - this.positionLba);
        const seekDelay = CDROM_SEEK_DELAY_CYCLES
          + Math.min(CDROM_SEEK_MAX_DISTANCE_CYCLES, distance * CDROM_SEEK_DISTANCE_CYCLES);
        this.lastSeekDistance = distance;
        this.counters.seekCommands++;
        this.counters.seekDistanceTotal += distance;
        const track = target >= 0 && target < this.image.sectorCount
          ? this.image.trackForLba(target)
          : null;
        let errorCode = null;
        if (!track) errorCode = 0x10;
        else if (logical && track.type === 'audio' && (this.mode & CDROM_MODE.CDDA) === 0) errorCode = 0x04;
        const firstStatus = this._status();
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [firstStatus], {
          stage: 'ack', command: name, kind: 'status',
        });
        const seekMeta = {
          command: name, kind: 'seekResult', targetLba: target, errorCode,
          distance, delayCycles: seekDelay,
        };
        this.seeking = { logical, targetLba: target, errorCode };
        this._queueSecond(
          errorCode === null ? CDROM_IRQ.COMPLETE : CDROM_IRQ.ERROR,
          () => (errorCode === null ? [this._status()] : [0x06, errorCode]),
          seekMeta,
          this.cycles + seekDelay,
          () => this._seekOnPost(seekMeta),
        );
        return event;
      }
      case CDROM_COMMAND.READN:
      case CDROM_COMMAND.READS: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        if (this.reading && !this.setlocPending && !this.paused) {
          // Read issued while already reading without a new Setloc continues.
          return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
            stage: 'ack', command: name, kind: 'status',
          });
        }
        let startLba;
        if (this.setlocPending) {
          startLba = this.setlocLba;
          this.setlocPending = false;
        } else if (this.paused && this.lastDeliveredLba !== null) {
          // PSX-SPX: after Pause, Read resumes one sector before the last one.
          startLba = Math.max(0, this.lastDeliveredLba - 1);
        } else {
          startLba = this.setlocLba;
        }
        this._cancelDelayedKinds(CDROM_FILTER_KINDS);
        this.seeking = null;
        const firstStatus = this._status();
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [firstStatus], {
          stage: 'ack', command: name, kind: 'status',
        });
        this._stopAudioStream();
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = name;
        this.paused = false;
        this.lastSectorInfo = null;
        this.lastSectorLba = null;
        if (startLba < 0 || startLba >= this.image.sectorCount) {
          this._queueSecond(
            CDROM_IRQ.ERROR,
            [0x06, 0x10],
            { command: name, kind: 'readError' },
            this.cycles + CDROM_SEEK_DELAY_CYCLES,
          );
          return event;
        }
        const track = this.image.trackForLba(startLba);
        if (track && track.type === 'audio') {
          if ((this.mode & CDROM_MODE.CDDA) !== 0) {
            this.reading = true;
            this.readingAudio = true;
            this._startCddaPlayback(startLba);
            return event;
          }
          this._queueSecond(
            CDROM_IRQ.ERROR,
            [0x06, 0x04],
            { command: name, kind: 'readError' },
            this.cycles + CDROM_SEEK_DELAY_CYCLES,
          );
          return event;
        }
        this.reading = true;
        this.readSectorLba = startLba;
        this.ringReadLba = startLba;
        this.ringExhausted = false;
        this.ringFetchAt = this.cycles + CDROM_SEEK_DELAY_CYCLES;
        this.nextPresentAt = this.ringFetchAt;
        this.nextSectorAt = this.ringFetchAt;
        return event;
      }
      case CDROM_COMMAND.PAUSE: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        if (this.seeking) return this._firstError(0x80, { command: name });
        this.counters.pauseCommands++;
        const oldStatus = this._status();
        this._stopAudioStream();
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this.paused = true;
        this._cancelDelayedKinds(CDROM_FILTER_KINDS);
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [oldStatus], {
          stage: 'ack', command: name, kind: 'status',
        });
        this._queueSecond(
          CDROM_IRQ.COMPLETE,
          () => [this._status()],
          { command: name, kind: 'pauseComplete' },
        );
        return event;
      }
      case CDROM_COMMAND.STOP: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        const firstStatus = this._status() & ~(CDROM_STATUS.READING | CDROM_STATUS.PLAYING) & 0xff;
        this._stopAudioStream();
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this.paused = false;
        this.seeking = null;
        this.motorOn = false;
        this.spinUpPending = false;
        this.spinUpAt = Number.POSITIVE_INFINITY;
        this.positionLba = 0;
        this.setlocLba = 0;
        this.setlocPending = false;
        this.lastSectorInfo = null;
        this.lastSectorLba = null;
        this.pendingDataSector = null;
        this.dataActive = null;
        this._cancelDelayedKinds(CDROM_FILTER_KINDS);
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [firstStatus], {
          stage: 'ack', command: name, kind: 'status',
        });
        this._queueSecond(
          CDROM_IRQ.COMPLETE,
          () => [this._status()],
          { command: name, kind: 'stopComplete' },
        );
        return event;
      }
      case CDROM_COMMAND.INIT: {
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        this._cancelDelayedKinds(CDROM_FILTER_KINDS);
        this.motorOn = true;
        this.spinUpPending = false;
        this.spinUpAt = Number.POSITIVE_INFINITY;
        this.mode = CDROM_DEFAULT_MODE;
        this.shellOpen = false;
        this._stopAudioStream();
        this.reading = false;
        this.readingAudio = false;
        this.cddaPlayback = false;
        this.readCommand = null;
        this.paused = false;
        this.seeking = null;
        this.positionLba = 0;
        this.setlocLba = 0;
        this.setlocPending = false;
        this.lastSectorInfo = null;
        this.lastSectorLba = null;
        this.pendingDataSector = null;
        this.dataActive = null;
        // Init does not demute (PSX-SPX measured).
        const status = this._status();
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [status], {
          stage: 'ack', command: name, kind: 'status',
        });
        this._queueSecond(
          CDROM_IRQ.COMPLETE,
          () => [this._status()],
          { command: name, kind: 'initComplete' },
        );
        return event;
      }
      case CDROM_COMMAND.MUTE:
      case CDROM_COMMAND.DEMUTE: {
        const mute = command === CDROM_COMMAND.MUTE;
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        this.audioMuted = mute;
        if (mute) this.counters.muteCommands++;
        else this.counters.demuteCommands++;
        return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
          stage: 'ack', command: name, kind: 'status',
        });
      }
      case CDROM_COMMAND.SETFILTER: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 2) return this._firstError(0x20, { command: name });
        this.filterFile = params[0];
        this.filterChannel = params[1];
        if (this.reading && !this.readingAudio && this.sectorRing.length > 0) this._flushRingForModeSwitch();
        return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
          stage: 'ack', command: name, kind: 'status',
        });
      }
      case CDROM_COMMAND.SETMODE: {
        if (params.length !== 1) return this._firstError(0x20, { command: name });
        const oldDouble = (this.mode & CDROM_MODE.DOUBLE_SPEED) !== 0;
        const newDouble = (params[0] & CDROM_MODE.DOUBLE_SPEED) !== 0;
        if (oldDouble !== newDouble) this.counters.doubleSpeedSwitches++;
        this.mode = params[0] & 0xff;
        this._flushRingForModeSwitch();
        return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
          stage: 'ack', command: name, kind: 'status',
        });
      }
      case CDROM_COMMAND.GETPARAM: {
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        return this._postResponse(
          CDROM_IRQ.ACKNOWLEDGE,
          [this._status(), this.mode, 0x00, this.filterFile, this.filterChannel],
          { stage: 'ack', command: name, kind: 'getparam' },
        );
      }
      case CDROM_COMMAND.GETLOCL: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        if (this.seeking || !this.lastSectorInfo || this.lastSectorInfo.kind !== 'data') {
          return this._firstError(0x80, { command: name });
        }
        const bytes = this.image.getlocLBytes(this.lastSectorInfo.lba);
        if (!bytes) return this._firstError(0x80, { command: name });
        return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, bytes, {
          stage: 'ack', command: name, kind: 'getlocl', sectorLba: this.lastSectorInfo.lba,
        });
      }
      case CDROM_COMMAND.GETLOCP: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        const lba = this.seeking ? this.seeking.targetLba : this.positionLba;
        const loc = this.image.locPBytes(lba);
        if (!loc) return this._firstError(0x80, { command: name });
        if (loc.subchannelCrcOk === false) this.counters.subchannelQCrcErrors++;
        return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, loc.bytes, {
          stage: 'ack', command: name, kind: 'getlocp', sectorLba: lba,
        });
      }
      case CDROM_COMMAND.GETTN: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        return this._postResponse(
          CDROM_IRQ.ACKNOWLEDGE,
          [this._status(), binaryToBcd(this.image.firstTrackNumber), binaryToBcd(this.image.lastTrackNumber)],
          { stage: 'ack', command: name, kind: 'gettoc' },
        );
      }
      case CDROM_COMMAND.GETTD: {
        if (!this.image) return this._firstError(0x80, { command: name });
        if (params.length !== 1) return this._firstError(0x20, { command: name });
        const rawTrack = params[0];
        if (!isPackedBcd(rawTrack)) return this._firstError(0x10, { command: name });
        const track = bcdToBinary(rawTrack);
        if (track < 0 || track > this.image.lastTrackNumber) {
          return this._firstError(0x10, { command: name });
        }
        const position = this.image.getTdPosition(track);
        if (!position) return this._firstError(0x10, { command: name });
        return this._postResponse(
          CDROM_IRQ.ACKNOWLEDGE,
          [this._status(), position[0], position[1]],
          { stage: 'ack', command: name, kind: 'gettoc' },
        );
      }
      case CDROM_COMMAND.TEST: {
        if (params.length === 0) return this._firstError(0x20, { command: name });
        const sub = params[0];
        if (sub === 0x20) {
          if (params.length !== 1) return this._firstError(0x20, { command: name });
          return this._postResponse(CDROM_IRQ.ACKNOWLEDGE, Array.from(this.test20Response), {
            stage: 'ack', command: name, kind: 'test20',
          });
        }
        return this._firstError(0x10, { command: name });
      }
      case CDROM_COMMAND.GETID: {
        if (params.length !== 0) return this._firstError(0x20, { command: name });
        const event = this._postResponse(CDROM_IRQ.ACKNOWLEDGE, [this._status()], {
          stage: 'ack', command: name, kind: 'status',
        });
        if (!this.image) {
          this._queueSecond(
            CDROM_IRQ.ERROR,
            [0x08, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
            { command: name, kind: 'idResult' },
          );
          return event;
        }
        if (this.image.discType === 'audio' || !this.image.hasDataTrack) {
          this._queueSecond(
            CDROM_IRQ.ERROR,
            [0x0a, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
            { command: name, kind: 'idResult' },
          );
          return event;
        }
        const typeByte = this.image.discType === 'mode2' ? 0x20 : 0x00;
        const region = [0, 1, 2, 3].map((i) => this.image.region.charCodeAt(i) & 0xff);
        this._queueSecond(
          CDROM_IRQ.COMPLETE,
          [0x02, 0x00, typeByte, 0x00, ...region],
          { command: name, kind: 'idResult' },
        );
        return event;
      }
      default:
        this.counters.unknownCommands++;
        return this._firstError(0x40, { command: name });
    }
  }

  /** Apply the seek-completion side effects (also reconstructed after loadState). */
  _seekOnPost(meta = {}) {
    const errorCode = meta.errorCode === undefined ? null : meta.errorCode;
    const target = Number(meta.targetLba) || 0;
    this.seeking = null;
    if (errorCode === null) {
      this.positionLba = target;
      this.setlocPending = false;
      const targetTrack = this.image?.trackForLba(target);
      if (targetTrack && targetTrack.type === 'data') {
        try {
          this.lastSectorInfo = this.image.sectorInfo(target);
          this.lastSectorLba = target;
        } catch (error) {
          this.lastSectorInfo = null;
          this._note(String(error.message ?? error));
        }
      } else {
        this.lastSectorInfo = null;
        this.lastSectorLba = null;
      }
    }
  }

  // ---- save state (Round 47, block v1) ------------------------------------

  _saveEvent(event) {
    if (!event || typeof event !== 'object') return null;
    return encodeCdValue(event);
  }

  /** Versioned CD-ROM block: controller, FIFOs, pending events, sector pipeline, counters. */
  saveState() {
    const delayedResponses = this.delayedResponses.map((event) => ({
      at: encodeCdNumber(event.at),
      type: Number(event.type) & 0x07,
      bytes: typeof event.bytes === 'function' ? null : bytesToArray(event.bytes ?? []),
      dynamicBytes: typeof event.bytes === 'function'
        ? (event.meta?.kind === 'seekResult' ? 'seekResult' : 'status')
        : null,
      meta: encodeCdValue(event.meta && typeof event.meta === 'object' ? event.meta : {}),
      hasOnPost: typeof event.onPost === 'function',
    }));
    return {
      system: CDROM_SAVE_STATE_SYSTEM,
      block: CDROM_SAVE_STATE_BLOCK,
      version: CDROM_SAVE_STATE_VERSION,
      state: {
        index: this.index & 3,
        paramFifo: this.paramFifo.map((byte) => byte & 0xff),
        resultFifo: this.resultFifo.map((byte) => byte & 0xff),
        resultReadPos: Math.max(0, Math.trunc(this.resultReadPos) || 0),
        irqMask: this.irqMask & 0x1f,
        irqType: this.irqType & 0x07,
        irqLine: !!this.irqLine,
        requestRegister: this.requestRegister & 0xff,
        dataActive: encodeCdValue(this.dataActive),
        pendingDataSector: encodeCdValue(this.pendingDataSector),
        currentDataSector: encodeCdValue(this.currentDataSector),
        lastSectorData: encodeCdValue(this.lastSectorData),
        atv: this.atv.map((byte) => byte & 0xff),
        adpctl: this.adpctl & 0xff,
        ci: this.ci & 0xff,
        busy: !!this.busy,
        commandSlot: encodeCdValue(this.commandSlot),
        commandExecAt: encodeCdNumber(this.commandExecAt),
        delayedResponses,
        cycles: Number(this.cycles) || 0,
        motorOn: !!this.motorOn,
        shellOpen: !!this.shellOpen,
        shellLatch: !!this.shellLatch,
        spinUpPending: !!this.spinUpPending,
        spinUpAt: encodeCdNumber(this.spinUpAt),
        lastSeekDistance: this.lastSeekDistance,
        mode: this.mode & 0xff,
        audioMuted: !!this.audioMuted,
        xaAdpcmMuted: !!this.xaAdpcmMuted,
        audioVolumeApplied: !!this.audioVolumeApplied,
        filterFile: this.filterFile & 0xff,
        filterChannel: this.filterChannel & 0xff,
        setlocLba: this.setlocLba,
        setlocPending: !!this.setlocPending,
        positionLba: this.positionLba,
        lastSectorInfo: encodeCdValue(this.lastSectorInfo),
        lastSectorLba: this.lastSectorLba,
        lastDeliveredLba: this.lastDeliveredLba,
        seeking: encodeCdValue(this.seeking),
        reading: !!this.reading,
        readingAudio: !!this.readingAudio,
        cddaPlayback: !!this.cddaPlayback,
        readCommand: typeof this.readCommand === 'string' ? this.readCommand : null,
        readSectorLba: this.readSectorLba,
        nextSectorAt: encodeCdNumber(this.nextSectorAt),
        paused: !!this.paused,
        // Round 49: 8-sector ring, presentation timer, error flags per entry.
        sectorRing: this.sectorRing.map((entry) => ({ lba: entry.lba, delivered: encodeCdValue(entry.delivered) })),
        ringReadLba: this.ringReadLba,
        ringFetchAt: encodeCdNumber(this.ringFetchAt),
        nextPresentAt: encodeCdNumber(this.nextPresentAt),
        ringExhausted: !!this.ringExhausted,
        // Round 48: CD audio state (CD-DA/XA stream, queue, XA decoder state).
        audioActive: !!this.audioActive,
        audioKind: typeof this.audioKind === 'string' ? this.audioKind : null,
        audioQueue: encodeAudioQueue(this.audioQueue, this.audioQueueHead),
        audioFramesProduced: this.audioFramesProduced,
        audioFramesConsumed: this.audioFramesConsumed,
        audioFramesDropped: this.audioFramesDropped,
        cddaLoadedLba: this.cddaLoadedLba,
        cddaNextLba: this.cddaNextLba,
        cddaFramePos: this.cddaFramePos,
        xaFile: this.xaFile,
        xaChannel: this.xaChannel,
        xaCodingInfo: this.xaCodingInfo,
        xaDecodeState: encodeCdValue(this.xaDecodeState),
        lastCommand: encodeCdValue(this.lastCommand),
        lastEvent: this._saveEvent(this.lastEvent),
        lastResponse: this._saveEvent(this.lastResponse),
        responseHistory: this.responseHistory.map((event) => this._saveEvent(event)),
        lastMessage: this.lastMessage,
        counters: { ...this.counters },
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== CDROM_SAVE_STATE_BLOCK && blockName !== 'psx_cdrom' && blockName !== 'cd') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for CD-ROM`);
    }
    const version = Number(block.version ?? 0);
    if (version > CDROM_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported CD-ROM save-state version ${version} (max ${CDROM_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const num = (value, fallback = 0) => {
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    };
    const count = (value) => Math.max(0, Math.trunc(num(value)));
    // reset() keeps the externally supplied image (CD image is not serialized).
    this.reset();
    this.index = num(state.index) & 3;
    this.paramFifo = Array.isArray(state.paramFifo)
      ? state.paramFifo.slice(0, CDROM_FIFO_SIZE).map((byte) => num(byte) & 0xff)
      : [];
    this.resultFifo = Array.isArray(state.resultFifo)
      ? state.resultFifo.slice(0, CDROM_FIFO_SIZE).map((byte) => num(byte) & 0xff)
      : [];
    this.resultReadPos = Math.max(0, Math.trunc(num(state.resultReadPos)));
    this.irqMask = num(state.irqMask) & 0x1f;
    this.irqType = num(state.irqType) & 0x07;
    this.requestRegister = num(state.requestRegister) & 0xff;
    this.dataActive = decodeCdValue(state.dataActive);
    this.pendingDataSector = decodeCdValue(state.pendingDataSector);
    this.currentDataSector = decodeCdValue(state.currentDataSector);
    this.lastSectorData = decodeCdValue(state.lastSectorData);
    this.atv = Array.isArray(state.atv) && state.atv.length >= 4
      ? state.atv.slice(0, 4).map((byte) => num(byte) & 0xff)
      : [0x80, 0x00, 0x80, 0x00];
    this.adpctl = num(state.adpctl) & 0xff;
    this.ci = num(state.ci) & 0xff;
    this.busy = !!state.busy;
    this.commandSlot = decodeCdValue(state.commandSlot);
    this.commandExecAt = decodeCdNumber(state.commandExecAt);
    const rawDelayed = Array.isArray(state.delayedResponses) ? state.delayedResponses : [];
    this.delayedResponses = rawDelayed.map((raw) => {
      const meta = decodeCdValue(raw.meta && typeof raw.meta === 'object' ? raw.meta : {});
      let bytes;
      let onPost = null;
      if (raw.dynamicBytes === 'seekResult') {
        bytes = () => (meta.errorCode === null || meta.errorCode === undefined
          ? [this._status()]
          : [0x06, Number(meta.errorCode) & 0xff]);
        onPost = () => this._seekOnPost(meta);
      } else if (raw.dynamicBytes === 'status') {
        bytes = () => [this._status()];
      } else {
        bytes = Array.isArray(raw.bytes) ? raw.bytes.map((byte) => num(byte) & 0xff) : [];
      }
      return {
        at: decodeCdNumber(raw.at),
        type: num(raw.type) & 0x07,
        bytes,
        meta: { stage: 'second', ...meta },
        onPost,
      };
    }).sort((a, b) => a.at - b.at);
    this.cycles = num(state.cycles);
    this.motorOn = !!state.motorOn;
    this.shellOpen = !!state.shellOpen;
    this.shellLatch = !!state.shellLatch;
    this.spinUpPending = !!state.spinUpPending;
    this.spinUpAt = state.spinUpAt === undefined ? Number.POSITIVE_INFINITY : decodeCdNumber(state.spinUpAt);
    this.lastSeekDistance = count(state.lastSeekDistance);
    this.mode = num(state.mode) & 0xff;
    this.audioMuted = !!state.audioMuted;
    this.xaAdpcmMuted = !!state.xaAdpcmMuted;
    this.audioVolumeApplied = !!state.audioVolumeApplied;
    this.filterFile = num(state.filterFile) & 0xff;
    this.filterChannel = num(state.filterChannel) & 0xff;
    this.setlocLba = num(state.setlocLba);
    this.setlocPending = !!state.setlocPending;
    this.positionLba = num(state.positionLba);
    this.lastSectorInfo = decodeCdValue(state.lastSectorInfo);
    this.lastSectorLba = state.lastSectorLba === null || state.lastSectorLba === undefined ? null : num(state.lastSectorLba);
    this.lastDeliveredLba = state.lastDeliveredLba === null || state.lastDeliveredLba === undefined ? null : num(state.lastDeliveredLba);
    this.seeking = decodeCdValue(state.seeking);
    this.reading = !!state.reading;
    this.readingAudio = !!state.readingAudio;
    this.cddaPlayback = !!state.cddaPlayback;
    this.readCommand = typeof state.readCommand === 'string' ? state.readCommand : null;
    this.readSectorLba = num(state.readSectorLba);
    this.nextSectorAt = decodeCdNumber(state.nextSectorAt);
    this.paused = !!state.paused;
    this.sectorRing = Array.isArray(state.sectorRing)
      ? state.sectorRing.map((entry) => ({
        lba: num(entry?.lba),
        delivered: decodeCdValue(entry?.delivered),
      })).filter((entry) => entry.delivered && entry.delivered.bytes)
      : [];
    this.ringReadLba = 'ringReadLba' in state ? num(state.ringReadLba) : num(state.readSectorLba);
    this.ringFetchAt = 'ringFetchAt' in state ? decodeCdNumber(state.ringFetchAt) : decodeCdNumber(state.nextSectorAt);
    this.nextPresentAt = 'nextPresentAt' in state ? decodeCdNumber(state.nextPresentAt) : decodeCdNumber(state.nextSectorAt);
    this.ringExhausted = !!state.ringExhausted;
    // Round 48 audio fields; old v4/v5 states without them default to silence.
    this.audioActive = !!state.audioActive;
    this.audioKind = state.audioKind === 'cdda' || state.audioKind === 'xa' ? state.audioKind : null;
    this.audioQueue = decodeAudioQueue(state.audioQueue);
    this.audioQueueHead = 0;
    this.audioFramesProduced = count(state.audioFramesProduced);
    this.audioFramesConsumed = count(state.audioFramesConsumed);
    this.audioFramesDropped = count(state.audioFramesDropped);
    this.cddaLoadedLba = state.cddaLoadedLba === null || state.cddaLoadedLba === undefined ? null : num(state.cddaLoadedLba);
    this.cddaNextLba = state.cddaNextLba === null || state.cddaNextLba === undefined ? null : num(state.cddaNextLba);
    this.cddaFramePos = Math.max(0, Math.trunc(num(state.cddaFramePos)));
    this.cddaPcm = null;
    this.xaFile = state.xaFile === null || state.xaFile === undefined ? null : num(state.xaFile) & 0xff;
    this.xaChannel = state.xaChannel === null || state.xaChannel === undefined ? null : num(state.xaChannel) & 0xff;
    this.xaCodingInfo = state.xaCodingInfo === null || state.xaCodingInfo === undefined ? null : num(state.xaCodingInfo) & 0xff;
    const decodedXaState = decodeCdValue(state.xaDecodeState);
    this.xaDecodeState = createXaDecodeState();
    if (decodedXaState && typeof decodedXaState === 'object') {
      if (Array.isArray(decodedXaState.old)) {
        this.xaDecodeState.old[0] = num(decodedXaState.old[0]) << 16 >> 16;
        this.xaDecodeState.old[1] = num(decodedXaState.old[1]) << 16 >> 16;
      }
      if (Array.isArray(decodedXaState.older)) {
        this.xaDecodeState.older[0] = num(decodedXaState.older[0]) << 16 >> 16;
        this.xaDecodeState.older[1] = num(decodedXaState.older[1]) << 16 >> 16;
      }
    }
    // If CD-DA was mid-sector, re-decode that sector from the external image
    // on the next pull (raw audio sectors are not duplicated in the state).
    if (this.audioActive && this.audioKind === 'cdda' && this.cddaLoadedLba !== null && this.image) {
      const raw = this.image.rawSector(this.cddaLoadedLba);
      if (raw) this.cddaPcm = decodeCddaSector(raw);
    }
    this.lastCommand = decodeCdValue(state.lastCommand);
    this.lastEvent = decodeCdValue(state.lastEvent);
    this.lastResponse = decodeCdValue(state.lastResponse);
    this.responseHistory = Array.isArray(state.responseHistory)
      ? state.responseHistory.slice(-64).map((event) => decodeCdValue(event))
      : [];
    this.lastMessage = typeof state.lastMessage === 'string' ? state.lastMessage : '';
    const savedCounters = state.counters && typeof state.counters === 'object' ? state.counters : {};
    const counters = {};
    for (const key of Object.keys(this.counters)) counters[key] = count(savedCounters[key]);
    this.counters = counters;
    // Recompute the saved IRQ line through the existing edge logic (report
    // the inactive line first, then the restored active line to the caller).
    this.onIrqLine(false);
    this.irqLine = false;
    this._updateIrqLine();
    return true;
  }

  // ---- bus access ----------------------------------------------------------

  read8(offset) {
    const off = (Number(offset) >>> 0) & 0x03;
    if (off === 0) return this._hsts();
    if (off === 1) return this._readResultByte();
    if (off === 2) return this._readDataByte();
    const bank = this.index & 0x03;
    if ((bank & 1) === 0) return ((this.irqMask & 0x1f) | 0xe0) & 0xff;
    return ((this.irqType & 0x07) | 0xe0) & 0xff;
  }

  read16(offset) {
    const off = (Number(offset) >>> 0) & 0x03;
    if (off === 0) {
      const hsts = this._hsts();
      return (hsts | (hsts << 8)) & 0xffff;
    }
    if (off === 2) {
      const lo = this._readDataByte();
      const hi = this._readDataByte();
      return (lo | (hi << 8)) & 0xffff;
    }
    const lo = this.read8(off);
    const hi = this.read8((off + 1) & 0x03);
    return (lo | (hi << 8)) & 0xffff;
  }

  read32(offset) {
    const off = (Number(offset) >>> 0) & 0x03;
    if (off === 0) {
      const hsts = this._hsts();
      return ((hsts << 24) | (hsts << 16) | (hsts << 8) | hsts) >>> 0;
    }
    if (off === 2) {
      const b0 = this._readDataByte();
      const b1 = this._readDataByte();
      const b2 = this._readDataByte();
      const b3 = this._readDataByte();
      return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
    }
    let value = 0;
    for (let i = 0; i < 4; i++) value |= this.read8((off + i) & 0x03) << (i * 8);
    return value >>> 0;
  }

  write8(offset, physicalOrValue, maybeValue) {
    const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) & 0xff;
    const off = (Number(offset) >>> 0) & 0x03;
    this._writeRegisterByte(off, value);
  }

  write16(offset, physicalOrValue, maybeValue) {
    const value = (Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0) & 0xffff;
    const off = (Number(offset) >>> 0) & 0x03;
    // Partial-word MMIO model: split into sequential byte writes (little-endian).
    this._writeRegisterByte(off, value & 0xff);
    this._writeRegisterByte((off + 1) & 0x03, (value >>> 8) & 0xff);
  }

  write32(offset, physicalOrValue, maybeValue) {
    const value = toUint(maybeValue === undefined ? physicalOrValue : maybeValue);
    const off = (Number(offset) >>> 0) & 0x03;
    for (let i = 0; i < 4; i++) {
      this._writeRegisterByte((off + i) & 0x03, (value >>> (i * 8)) & 0xff);
    }
  }
}

export { PsxCdrom as Cdrom };
