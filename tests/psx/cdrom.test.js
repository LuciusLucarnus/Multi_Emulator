import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PsxCdrom,
  Cdrom,
  PSX_CDROM_BASE,
  PSX_CDROM_END,
  CDROM_COMMAND,
  CDROM_IRQ,
  CDROM_IRQ_NAMES,
  cdromIrqName,
  CDROM_STATUS,
  CDROM_MODE,
  CDROM_DEFAULT_MODE,
  CDROM_FIFO_SIZE,
  CDROM_COMMAND_DELAY_CYCLES,
  CDROM_SECOND_RESPONSE_DELAY_CYCLES,
  CDROM_SEEK_DELAY_CYCLES,
  CDROM_SECTOR_PERIOD_CYCLES,
  CDROM_TEST20_RESPONSE,
  CDROM_NOT_MODELLED,
} from '../../systems/psx/Cdrom.js';
import {
  PsxCdImage,
  CdImage,
  PSX_CD_RAW_SECTOR_SIZE,
  PSX_CD_LEAD_IN_FRAMES,
  PSX_CD_SYNC,
  bcdToBinary,
  binaryToBcd,
  lbaToMsf,
  msfToLba,
  bcdMsfToLba,
} from '../../systems/psx/CdImage.js';
import {
  buildRound41Image,
  round41ImageManifest,
  ROUND41_IMAGE_PATH,
  ROUND41_IMAGE_SECTOR_COUNT,
  ROUND41_IMAGE_TRACKS,
  ROUND41_LBA,
} from '../../systems/psx/tools/psx-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const IMAGE_PATH = join(HERE, 'images', 'polycore-r41-cd.img');
const IMAGE_SHA256 = '7aad4bd0e0e7e09370ec4dbca7586110f625e3389114010e77f8270bca53ac9a';
const IMAGE_OPTIONS = {
  tracks: ROUND41_IMAGE_TRACKS,
  region: 'SCEE',
  discType: 'mode2',
};
const DATA_HASHES = {
  mode1Data2048Lba0: '5f46085c110c39d1812c86f74cf77c15c131ac5e0afade5d9fbe74b0764e7dad',
  whole2340Lba2: 'd2044c556991cf2f693946aa5279bb0b6c6e0ae0d441c6fef5d3bd03dd7188c3',
  form2Data2328Lba4: '14a095307f0392d1e41d636fc95ebdef5089cd36a9822619b4a10d8ecd2c5a03',
  mode2Form1Data2048Lba7: '28db4f55d5e3ffc06f7858f40796e14b336eb0ec035b93cb6f64d69bb53bf1d6',
};

function round41Image() {
  return new PsxCdImage(readFileSync(IMAGE_PATH), IMAGE_OPTIONS);
}

function makeCdrom({ image = round41Image(), mask = 0x1f, ...options } = {}) {
  const lines = [];
  const cd = new PsxCdrom({
    ...options,
    image: image ?? undefined,
    onIrqLine: (active) => lines.push(active),
  });
  if (mask !== null) setMask(cd, mask);
  return { cd, lines };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function setBank(cd, bank) {
  cd.write8(0, bank);
}

function setMask(cd, mask = 0x1f) {
  setBank(cd, 1);
  cd.write8(2, mask);
}

function issue(cd, cmd, params = [], ticks = CDROM_COMMAND_DELAY_CYCLES) {
  setBank(cd, 0);
  for (const param of params) cd.write8(2, param);
  cd.write8(1, cmd);
  if (ticks > 0) cd.tick(ticks);
}

function ack(cd) {
  setBank(cd, 1);
  cd.write8(3, 0x07);
}

function readResult(cd, count) {
  const bytes = [];
  for (let i = 0; i < count; i++) bytes.push(cd.read8(1));
  return bytes;
}

function waitEvent(cd, { type, stage, kind, maxTicks = 10000 } = {}) {
  for (let ticks = 0; ticks <= maxTicks; ticks++) {
    if (cd.irqType !== 0
      && (type === undefined || cd.irqType === type)
      && (stage === undefined || cd.lastEvent?.stage === stage)
      && (kind === undefined || cd.lastEvent?.kind === kind)) {
      return cd.lastEvent;
    }
    cd.tick(1);
  }
  throw new Error(`CD-ROM event not seen (irqType=${cd.irqType}, last=${JSON.stringify(cd.lastEvent)})`);
}

function expectAck(cd, type, bytes, extra = {}) {
  assert.equal(cd.irqType, type, `expected IRQ type ${type}, got ${cd.irqType}`);
  const event = cd.lastEvent;
  assert.equal(event.type, type);
  assert.equal(event.name, CDROM_IRQ_NAMES[type]);
  assert.deepEqual(event.bytes, bytes);
  for (const key of ['stage', 'kind', 'command']) {
    if (extra[key] !== undefined) assert.equal(event[key], extra[key], `${key} mismatch`);
  }
  return event;
}

function initDrive(cd) {
  issue(cd, CDROM_COMMAND.INIT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Init' });
  ack(cd);
  const second = waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(second.bytes, [0x02]);
  assert.equal(second.name, 'Complete');
  ack(cd);
  return second;
}

function setMode(cd, mode) {
  issue(cd, CDROM_COMMAND.SETMODE, [mode]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Setmode' });
  ack(cd);
}

function setLoc(cd, mm, ss, ff) {
  issue(cd, CDROM_COMMAND.SETLOC, [mm, ss, ff]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Setloc' });
  ack(cd);
}

function readSectorReady(cd, expectedType = CDROM_IRQ.DATA_READY, expectedBytes = [0x22]) {
  ack(cd);
  const event = waitEvent(cd, { type: expectedType });
  assert.deepEqual(event.bytes, expectedBytes);
  return event;
}

function loadAndRead(cd, count) {
  setBank(cd, 0);
  cd.write8(3, 0x80); // BFRD
  const bytes = Buffer.alloc(count);
  for (let i = 0; i < count; i++) bytes[i] = cd.read8(2);
  return bytes;
}

// ---------------------------------------------------------------------------

test('Round 41 CD image generator: checked-in synthetic image matches generator and manifest; MSF/track helpers', () => {
  assert.equal(ROUND41_IMAGE_PATH, IMAGE_PATH);
  assert.equal(existsSync(IMAGE_PATH), true);
  const file = readFileSync(IMAGE_PATH);
  const built = buildRound41Image();
  assert.equal(file.length, ROUND41_IMAGE_SECTOR_COUNT * PSX_CD_RAW_SECTOR_SIZE);
  assert.equal(file.length, 211680);
  assert.equal(file.length, built.length);
  assert.ok(file.equals(Buffer.from(built)), 'checked-in image equals deterministic generator output');
  assert.equal(sha256(file), IMAGE_SHA256);
  assert.equal(CDROM_STATUS.ERROR, 0x01);
  assert.equal(PSX_CD_LEAD_IN_FRAMES, 150);
  assert.equal(bcdToBinary(0x00), 0);
  assert.equal(bcdToBinary(0x02), 2);
  assert.equal(bcdToBinary(0x1a), -1, 'non-BCD nibble A is invalid');
  assert.equal(binaryToBcd(75), 0x75);
  assert.equal(binaryToBcd(100), 0xff, 'values above 99 do not pack into one BCD byte');
  assert.deepEqual(lbaToMsf(0), { minute: 0, second: 2, frame: 0, totalFrames: 150 });
  assert.deepEqual(lbaToMsf(75), { minute: 0, second: 3, frame: 0, totalFrames: 225 });
  assert.equal(msfToLba(0, 2, 0), 0);
  assert.equal(msfToLba(0, 2, 75), -1, 'frame 75 is invalid');
  assert.equal(bcdMsfToLba(0x00, 0x02, 0x00), 0);
  assert.equal(bcdMsfToLba(0x00, 0x60, 0x00), -1);
  const manifest = round41ImageManifest();
  assert.equal(manifest.length, 90);
  assert.deepEqual(manifest[ROUND41_LBA.XA_REALTIME_FILE3_CH1], {
    lba: 6, track: 1, kind: 'data', mode: 2, form: 2, file: 3, channel: 1, submode: 0x64, codingInfo: 1,
    label: 'mode2-form2-xa-rt-f3c1',
  });
  assert.equal(manifest[75].kind, 'audio');
  assert.equal(manifest[89].kind, 'audio');
});

test('Round 41 CD image reader: Mode 1, Mode 2 Form 1/2 and audio metadata; invalid images fail clearly', () => {
  const image = round41Image();
  assert.ok(image instanceof CdImage);
  assert.equal(image.sectorCount, 90);
  assert.equal(image.discType, 'mode2');
  assert.equal(image.firstTrackNumber, 1);
  assert.equal(image.lastTrackNumber, 2);
  assert.equal(image.hasDataTrack, true);
  assert.equal(image.hasAudioTrack, true);
  assert.deepEqual(image.getTdPosition(1), [0x00, 0x02]);
  assert.deepEqual(image.getTdPosition(2), [0x00, 0x03]);
  assert.deepEqual(image.getTdPosition(0), [0x00, 0x03], 'lead-out after 90 sectors = 00:03:15, seconds truncated');
  assert.equal(image.getTdPosition(3), null);
  assert.equal(image.trackForLba(74).type, 'data');
  assert.equal(image.trackForLba(75).type, 'audio');

  const s0 = image.sectorInfo(0);
  assert.equal(s0.kind, 'data');
  assert.equal(s0.mode, 1);
  assert.equal(s0.form, 1);
  assert.deepEqual(Array.from(s0.header), [0x00, 0x02, 0x00, 0x01]);
  assert.deepEqual(s0.headerMsf, { minute: 0, second: 2, frame: 0 });
  assert.equal(s0.dataOffset, 16);
  assert.equal(s0.dataLength, 2048);
  assert.deepEqual(Array.from(image.getlocLBytes(0)), [0x00, 0x02, 0x00, 0x01, 0, 0, 0, 0]);

  const s2 = image.sectorInfo(2);
  assert.equal(s2.mode, 2);
  assert.equal(s2.form, 1);
  assert.equal(s2.file, 1);
  assert.equal(s2.channel, 1);
  assert.equal(s2.submode, 0x08);
  assert.equal(s2.codingInfo, 0);
  assert.equal(s2.subheaderCopyMatches, true);
  assert.deepEqual(Array.from(s2.header), [0x00, 0x02, 0x02, 0x02]);
  assert.deepEqual(Array.from(s2.subheader), [1, 1, 8, 0]);
  assert.deepEqual(Array.from(image.getlocLBytes(2)), [0x00, 0x02, 0x02, 0x02, 1, 1, 8, 0]);

  const s4 = image.sectorInfo(4);
  assert.equal(s4.mode, 2);
  assert.equal(s4.form, 2);
  assert.equal(s4.file, 2);
  assert.equal(s4.channel, 1);
  assert.equal(s4.submode, 0x28);
  assert.equal(s4.dataLength, 2324);

  const s6 = image.sectorInfo(6);
  assert.equal(s6.form, 2);
  assert.equal(s6.file, 3);
  assert.equal(s6.channel, 1);
  assert.equal(s6.submode, 0x64);
  assert.equal(s6.codingInfo, 0x01);

  const s75 = image.sectorInfo(75);
  assert.equal(s75.kind, 'audio');
  assert.equal(s75.size, 2352);
  assert.equal(image.sectorInfo(90), null);

  // Negative: wrong image size, bad sync and unsupported mode are rejected.
  assert.throws(() => new PsxCdImage(new Uint8Array(0)), RangeError);
  assert.throws(() => new PsxCdImage(new Uint8Array(2351)), RangeError);
  const corruptSync = Buffer.from(buildRound41Image());
  corruptSync[0] = 0x55;
  assert.throws(() => new PsxCdImage(corruptSync, IMAGE_OPTIONS).sectorInfo(0), /Invalid CD sector sync/);
  const badMode = Buffer.from(buildRound41Image());
  badMode[15] = 3;
  assert.throws(() => new PsxCdImage(badMode, IMAGE_OPTIONS).sectorInfo(0), /Unsupported CD sector mode/);
  assert.deepEqual(Array.from(PSX_CD_SYNC), [0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0]);
});

test('Round 41 CD-ROM registers: bank index low 2 bits, HSTS reset 18h, HINTMSK/HINTSTS E0h bits, no bit-7 write lock', () => {
  const { cd, lines } = makeCdrom({ mask: null });
  assert.equal(PSX_CDROM_BASE, 0x1f801800);
  assert.equal(PSX_CDROM_END, 0x1f801803);
  assert.equal(CDROM_FIFO_SIZE, 16);
  assert.equal(cd.read8(0), 0x18, 'reset HSTS: index 0, PRMEMPT, PRMWRDY, not busy/DRQ/RSLRDY');
  assert.equal(cd.read8(3), 0xe0, 'bank 0 HINTMSK read: bits 5-7 read 1');
  setBank(cd, 1);
  assert.equal(cd.read8(3), 0xe0, 'bank 1 HINTSTS read: type 0, bits 5-7 read 1');
  setBank(cd, 2);
  assert.equal(cd.read8(3), 0xe0, 'bank 2 HINTMSK read');
  setBank(cd, 3);
  assert.equal(cd.read8(3), 0xe0, 'bank 3 HINTSTS read');
  // Writing bits 2-7 to ADDRESS is ignored (read-only HSTS bits in hardware).
  cd.write8(0, 0xff);
  assert.equal(cd.index, 3, 'only index bits 0-1 are stored');
  assert.equal(cd.counters.ignoredIndexBits, 1);
  assert.equal(cd.read8(0) & 0x03, 3);
  // Writing bit 7 does not lock the index and is not a write protect.
  cd.write8(0, 0x80);
  assert.equal(cd.index, 0, 'bit 7 of the index write does not select a bank or lock anything');
  assert.equal(cd.counters.ignoredIndexBits, 2);
  // HINTMSK stores bits 0-4 and reads back with E0h in both readable banks.
  setMask(cd, 0xff);
  assert.equal(cd.irqMask, 0x1f);
  setBank(cd, 0);
  assert.equal(cd.read8(3), 0xff);
  setBank(cd, 2);
  assert.equal(cd.read8(3), 0xff);
  // Result and data reads before any response return 0; no IRQ events yet.
  assert.equal(cd.read8(1), 0);
  assert.equal(cd.read8(2), 0);
  assert.deepEqual(lines, []);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.irqLine, false);
  setBank(cd, 0);
  assert.equal(cd.read32(0), 0x18181818, '32-bit HSTS read repeats HSTS four times (model)');
});

test('Round 41 CD-ROM parameter FIFO, command delay and BUSYSTS model write lock', () => {
  const { cd } = makeCdrom({ mask: null });
  setBank(cd, 0);
  for (let i = 0; i < 16; i++) cd.write8(2, i === 0 ? 0x20 : 0x00);
  assert.equal(cd.paramFifo.length, 16);
  assert.equal(cd.read8(0) & 0x18, 0x00, '16-byte FIFO: PRMEMPT=0, PRMWRDY=0');
  cd.write8(2, 0x55);
  assert.equal(cd.paramFifo.length, 16, '17th parameter byte is ignored in this model');
  assert.equal(cd.counters.paramOverflowWrites, 1);
  assert.match(cd.lastMessage, /PARAMETER FIFO overflow/);
  cd.write8(1, CDROM_COMMAND.TEST);
  assert.equal(cd.busy, true);
  assert.equal(cd.read8(0) & 0x80, 0x80, 'BUSYSTS is HSTS bit7 while a command waits');
  assert.equal(cd.read8(0) & 0x18, 0x18, 'command write cleared parameter FIFO -> PRMEMPT/PRMWRDY');
  // While BUSYSTS=1, command/parameter/request writes are ignored and counted.
  setBank(cd, 0);
  cd.write8(1, 0xff);
  cd.write8(2, 0x55);
  cd.write8(3, 0x80);
  assert.equal(cd.counters.ignoredBusyWrites, 3);
  assert.match(cd.lastMessage, /HCHPCTL write ignored while BUSYSTS/);
  assert.equal(cd.counters.commandWrites, 1);
  // Command does not execute before 120 CPU cycles; ticks below that keep BUSYSTS.
  cd.tick(CDROM_COMMAND_DELAY_CYCLES - 1);
  assert.equal(cd.busy, true);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.read8(0) & 0x80, 0x80);
  cd.tick(1);
  assert.equal(cd.busy, false);
  assert.equal(cd.counters.commands, 1);
  // 16 parameters reach Test 19h -> wrong parameter count error 11h,20h.
  assert.equal(cd.irqType, CDROM_IRQ.ERROR);
  assert.deepEqual(cd.lastEvent.bytes, [0x01, 0x20], 'motor off status 00h | Error 01h, wrong param count 20h');
  assert.equal(cd.lastEvent.command, 'Test');
  assert.equal(cd.read8(0) & 0x80, 0, 'BUSYSTS cleared after execution');
  assert.equal(cd.read8(0) & 0x20, 0x20, 'RSLRRDY set by result');
  const hsts = cd.read8(0);
  assert.equal(hsts & 0x03, 0);
  ack(cd);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.read8(0) & 0x20, 0, 'ack drains result and clears RSLRRDY');
});

test('Round 41 CD-ROM IRQ mask/ack, HINTSTS type, result FIFO padding and overread', () => {
  const { cd, lines } = makeCdrom({ mask: null });
  // Mask bit2 only: Acknowledge type 3 (bits 0+1) does not match -> no line.
  setMask(cd, 0x04);
  issue(cd, CDROM_COMMAND.TEST, [0x20]);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.equal(cd.irqLine, false, 'HINTMSK=04h does not enable INT3');
  setBank(cd, 1);
  assert.equal(cd.read8(3), 0xe3, 'HINTSTS = type3 | E0h');
  assert.equal(cd.read8(0) & 0x20, 0x20, 'RSLRRDY set');
  setMask(cd, 0x01);
  assert.equal(cd.irqLine, true, 'masking bit0 now enables type3 and raises the line');
  assert.equal(lines.at(-1), true);
  // Read the four result bytes, then padding zeros up to the 16-byte slot, then repeat.
  assert.deepEqual(readResult(cd, 4), [0x99, 0x02, 0x01, 0xc3]);
  assert.equal(cd.read8(0) & 0x20, 0, 'RSLRRDY falls after the last real byte');
  assert.equal(cd.read8(1), 0x00, 'first overread byte is padding 00h');
  assert.equal(cd.read8(0) & 0x20, 0x20, 'one overread sets RSLRRDY again');
  const padding = readResult(cd, 11); // positions 6..16: 11 more zero pad bytes -> 12 total
  assert.ok(padding.every((b) => b === 0));
  assert.equal(cd.read8(1), 0x99, 'after the 16-byte slot the result repeats from byte 0');
  assert.ok(cd.counters.resultOverreadReads >= 13);
  // Full ack clears type, line and result FIFO; reads then return 0.
  ack(cd);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.irqLine, false);
  assert.equal(lines.at(-1), false);
  assert.equal(cd.read8(0) & 0x20, 0);
  assert.equal(cd.read8(1), 0);
  // Partial CLRINT model: writing 01h clears type bit0 only (3 -> 2) and drains result.
  setMask(cd, 0x1f);
  issue(cd, CDROM_COMMAND.GETSTAT);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  setBank(cd, 1);
  cd.write8(3, 0x01);
  assert.equal(cd.irqType, CDROM_IRQ.COMPLETE, 'type bits are cleared write-1-to-clear (3 & ~1 = 2)');
  assert.equal(cd.irqLine, true, 'type2 still matches mask 1Fh');
  assert.equal(cd.read8(0) & 0x20, 0, 'ack drains result FIFO even on partial clear');
  cd.write8(3, 0x02);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.irqLine, false);
  assert.equal(cd.irqLine, false);
  assert.ok(lines.some((value) => value === false));
});

test('Round 41 CD-ROM Init, Getstat, Test 20h, Getparam, Setmode/Setfilter, Mute/Demute', () => {
  const { cd } = makeCdrom();
  // Getstat before Init: motor off.
  issue(cd, CDROM_COMMAND.GETSTAT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x00], { stage: 'ack', command: 'Getstat/Nop' });
  assert.deepEqual(readResult(cd, 1), [0x00]);
  ack(cd);
  // Init: ACK stat(02h), then Complete stat(02h) only after the second response delay.
  issue(cd, CDROM_COMMAND.INIT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Init' });
  assert.equal(cd.irqLine, true);
  assert.deepEqual(readResult(cd, 1), [0x02]);
  ack(cd);
  cd.tick(CDROM_SECOND_RESPONSE_DELAY_CYCLES - 1);
  assert.equal(cd.irqType, 0, 'second Init response waits for its delay');
  cd.tick(1);
  expectAck(cd, CDROM_IRQ.COMPLETE, [0x02], { stage: 'second', command: 'Init' });
  assert.equal(cd.lastEvent.name, 'Complete');
  assert.equal(cd.motorOn, true);
  assert.equal(cd.mode, CDROM_DEFAULT_MODE);
  assert.equal(cd.mode, 0x20, 'Init sets mode=20h');
  assert.deepEqual(readResult(cd, 1), [0x02]);
  ack(cd);
  // Getstat now reports Motor (02h).
  issue(cd, CDROM_COMMAND.GETSTAT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  // Test 19h,20h exact fixed model response bytes.
  issue(cd, CDROM_COMMAND.TEST, [0x20]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x99, 0x02, 0x01, 0xc3], { stage: 'ack', command: 'Test' });
  assert.deepEqual(Array.from(CDROM_TEST20_RESPONSE), [0x99, 0x02, 0x01, 0xc3]);
  assert.deepEqual(readResult(cd, 4), [0x99, 0x02, 0x01, 0xc3]);
  ack(cd);
  // Getparam: stat, mode, 00h, file, channel.
  issue(cd, CDROM_COMMAND.GETPARAM);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02, 0x20, 0x00, 0x00, 0x00], { stage: 'ack', command: 'Getparam' });
  ack(cd);
  issue(cd, CDROM_COMMAND.SETMODE, [0x2f]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Setmode' });
  ack(cd);
  issue(cd, CDROM_COMMAND.SETFILTER, [0x03, 0x02]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Setfilter' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETPARAM);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02, 0x2f, 0x00, 0x03, 0x02], { stage: 'ack' });
  ack(cd);
  // Mute/Demute are flags; Init does not demute.
  issue(cd, CDROM_COMMAND.MUTE);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Mute' });
  ack(cd);
  assert.equal(cd.audioMuted, true);
  assert.equal(cd.counters.muteCommands, 1);
  initDrive(cd);
  assert.equal(cd.mode, 0x20, 'Init resets mode to 20h');
  assert.equal(cd.audioMuted, true, 'Init does not demute (PSX-SPX measured)');
  issue(cd, CDROM_COMMAND.DEMUTE);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Demute' });
  ack(cd);
  assert.equal(cd.audioMuted, false);
  assert.equal(cd.counters.demuteCommands, 1);
});

test('Round 41 CD-ROM command errors: unknown 40h, wrong count 20h, invalid Test subfunction 10h', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  issue(cd, 0xff);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x40], { stage: 'first', command: 'Unknown' });
  assert.equal(cd.lastEvent.name, 'Error');
  assert.equal(cd.counters.unknownCommands, 1);
  ack(cd);
  issue(cd, CDROM_COMMAND.TEST);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.TEST, [0x20, 0x00]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.TEST, [0x21]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x10], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETPARAM, [0x00]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.SETMODE, []);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.SETMODE, [0x00, 0x00]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETID, [0x00]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
});

test('Round 41 CD-ROM Stop: first ACK clears Read bit, second Complete clears Motor, no disc errors', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  setMode(cd, 0x00);
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'ReadN' });
  readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x22]);
  ack(cd); // consume the pending DataReady so the next command is not kept busy
  // Stop while reading: first response already has bit5 cleared, still motor on.
  issue(cd, CDROM_COMMAND.STOP);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'Stop' });
  assert.equal(cd.motorOn, false, 'Stop clears motor internally');
  ack(cd);
  const second = waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(second.bytes, [0x00], 'Complete stat with Motor bit cleared');
  assert.equal(second.name, 'Complete');
  assert.equal(cd.reading, false);
  assert.equal(cd.positionLba, 0);
  ack(cd);
  issue(cd, CDROM_COMMAND.GETSTAT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x00], { stage: 'ack' });
  ack(cd);
  // Negative: Pause and Stop without a disc return first error 11h,80h.
  const empty = makeCdrom({ image: null, mask: 0x1f }).cd;
  issue(empty, CDROM_COMMAND.STOP);
  expectAck(empty, CDROM_IRQ.ERROR, [0x01, 0x80], { stage: 'first' });
  ack(empty);
  issue(empty, CDROM_COMMAND.PAUSE);
  expectAck(empty, CDROM_IRQ.ERROR, [0x01, 0x80], { stage: 'first' });
  ack(empty);
});

test('Round 41 CD-ROM Pause and resume: second response Complete, next Read resumes one sector before last', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  setMode(cd, 0x00);
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  const first = waitEvent(cd, { type: CDROM_IRQ.DATA_READY });
  assert.equal(first.sectorLba, 0);
  assert.deepEqual(first.bytes, [0x22]);
  ack(cd);
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  const second = waitEvent(cd, { type: CDROM_IRQ.DATA_READY });
  assert.equal(second.sectorLba, 1, 'next sector one period after the previous delivery');
  assert.equal(second.sector.mode, 1);
  ack(cd);
  // Pause before the next sector is due: first response carries old stat 22h.
  issue(cd, CDROM_COMMAND.PAUSE);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x22], { stage: 'ack', command: 'Pause' });
  ack(cd);
  cd.tick(CDROM_SECOND_RESPONSE_DELAY_CYCLES - 1);
  assert.equal(cd.irqType, 0);
  cd.tick(1);
  const pauseDone = waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(pauseDone.bytes, [0x02], 'Pause keeps Motor, clears Read');
  assert.equal(pauseDone.name, 'Complete');
  assert.equal(cd.paused, true);
  assert.equal(cd.reading, false);
  ack(cd);
  // Read without Setloc after Pause resumes at lastDeliveredLba - 1 = 0.
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES * 2);
  assert.equal(cd.irqType, 0, 'paused drive emits no sector interrupts');
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x22]);
  assert.equal(cd.lastEvent.sectorLba, 0, 'Read after Pause resumes one sector before the last delivered (LBA 1 -> 0)');
  ack(cd);
});

test('Round 41 CD-ROM Setloc validation and GetlocP before movement', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  issue(cd, CDROM_COMMAND.GETLOCP);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00], { stage: 'ack' });
  ack(cd);
  setLoc(cd, 0x00, 0x02, 0x02);
  assert.equal(cd.setlocPending, true);
  assert.equal(cd.setlocLba, 2);
  // Invalid BCD, seconds >= 60 and frames >= 75 are rejected as 11h,10h.
  for (const params of [[0x1a, 0x00, 0x00], [0x00, 0x60, 0x00], [0x00, 0x00, 0x75], [0x00, 0x00, 0x60]]) {
    issue(cd, CDROM_COMMAND.SETLOC, params);
    expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x10], { stage: 'first' });
    ack(cd);
  }
  issue(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.SETLOC);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  // Negative: no image -> cannot respond error 11h,80h.
  const empty = makeCdrom({ image: null }).cd;
  issue(empty, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x00]);
  expectAck(empty, CDROM_IRQ.ERROR, [0x01, 0x80], { stage: 'first' });
  ack(empty);
});

test('Round 41 CD-ROM SeekL/SeekP: seek status, second INT2, GetlocL/P; audio/beyond/seek errors', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  setLoc(cd, 0x00, 0x02, 0x02); // LBA 2: Mode2 Form1 file1/ch1
  issue(cd, CDROM_COMMAND.SEEKL);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'SeekL' });
  ack(cd);
  // Seeks report status while running: Getstat executes before the 300-cycle seek completes.
  issue(cd, CDROM_COMMAND.GETSTAT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x42], { stage: 'ack', command: 'Getstat/Nop' });
  assert.ok(cd.lastEvent.bytes[0] & CDROM_STATUS.SEEKING);
  ack(cd);
  const seekDone = waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(seekDone.bytes, [0x02]);
  assert.equal(seekDone.name, 'Complete');
  ack(cd);
  assert.equal(cd.seeking, null);
  assert.equal(cd.lastSectorInfo.lba, 2);
  issue(cd, CDROM_COMMAND.GETLOCL);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x00, 0x02, 0x02, 0x02, 0x01, 0x01, 0x08, 0x00], { stage: 'ack' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETLOCP);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x01, 0x01, 0x00, 0x00, 0x02, 0x00, 0x02, 0x02], { stage: 'ack' });
  ack(cd);
  // SeekL on audio track without CDDA -> second error 06h,04h.
  setLoc(cd, 0x00, 0x03, 0x00);
  issue(cd, CDROM_COMMAND.SEEKL);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  const audioErr = waitEvent(cd, { type: CDROM_IRQ.ERROR, stage: 'second' });
  assert.deepEqual(audioErr.bytes, [0x06, 0x04]);
  assert.equal(audioErr.name, 'Error');
  ack(cd);
  // Seek beyond the image -> second error 06h,10h.
  setLoc(cd, 0x00, 0x04, 0x00); // LBA 150 > 89
  issue(cd, CDROM_COMMAND.SEEKL);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  const beyondErr = waitEvent(cd, { type: CDROM_IRQ.ERROR, stage: 'second' });
  assert.deepEqual(beyondErr.bytes, [0x06, 0x10]);
  ack(cd);
  // CDDA=1 allows SeekL to the audio track; GetlocL still fails (no data sector).
  setMode(cd, CDROM_MODE.CDDA | CDROM_MODE.SECTOR_SIZE);
  setLoc(cd, 0x00, 0x03, 0x00);
  issue(cd, CDROM_COMMAND.SEEKL);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  const audioSeekDone = waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(audioSeekDone.bytes, [0x02]);
  ack(cd);
  issue(cd, CDROM_COMMAND.GETLOCL);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x80], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETLOCP);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02, 0x01, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00], { stage: 'ack' });
  ack(cd);
  // SeekP succeeds on audio even without CDDA (different error rules).
  setMode(cd, 0x20);
  setLoc(cd, 0x00, 0x03, 0x00);
  issue(cd, CDROM_COMMAND.SEEKP);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  assert.deepEqual(waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' }).bytes, [0x02]);
  ack(cd);
  // Negative: GetlocL before any seek/read and Pause during seek (11h,80h).
  const fresh = makeCdrom().cd;
  initDrive(fresh);
  issue(fresh, CDROM_COMMAND.GETLOCL);
  expectAck(fresh, CDROM_IRQ.ERROR, [0x03, 0x80], { stage: 'first' });
  ack(fresh);
  setLoc(fresh, 0x00, 0x02, 0x02);
  issue(fresh, CDROM_COMMAND.SEEKL);
  expectAck(fresh, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(fresh);
  issue(fresh, CDROM_COMMAND.PAUSE);
  expectAck(fresh, CDROM_IRQ.ERROR, [0x43, 0x80], { stage: 'first' });
});

test('Round 41 CD-ROM GetID: data Mode2/Mode1, audio disc and no disc; second response after ack', () => {
  const data = makeCdrom();
  initDrive(data.cd);
  issue(data.cd, CDROM_COMMAND.GETID);
  expectAck(data.cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'GetID' });
  assert.deepEqual(readResult(data.cd, 1), [0x02]);
  ack(data.cd);
  const id = waitEvent(data.cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(id.bytes, [0x02, 0x00, 0x20, 0x00, 0x53, 0x43, 0x45, 0x45]);
  assert.equal(id.name, 'Complete');
  assert.deepEqual(readResult(data.cd, 8), [0x02, 0x00, 0x20, 0x00, 0x53, 0x43, 0x45, 0x45]);
  ack(data.cd);
  // Mode1 image (inferred from first sector) -> ID type byte 00h.
  const mode1Image = new PsxCdImage(buildRound41Image().slice(0, PSX_CD_RAW_SECTOR_SIZE));
  assert.equal(mode1Image.discType, 'mode1');
  const mode1 = makeCdrom({ image: mode1Image });
  initDrive(mode1.cd);
  issue(mode1.cd, CDROM_COMMAND.GETID);
  expectAck(mode1.cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(mode1.cd);
  assert.deepEqual(waitEvent(mode1.cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' }).bytes,
    [0x02, 0x00, 0x00, 0x00, 0x53, 0x43, 0x45, 0x45]);
  ack(mode1.cd);
  // Audio-only disc -> first ACK then second error 0Ah,90h,... (IdError | Motor).
  const full = buildRound41Image();
  const audioSlice = full.slice(75 * PSX_CD_RAW_SECTOR_SIZE, 90 * PSX_CD_RAW_SECTOR_SIZE);
  const audioImage = new PsxCdImage(audioSlice, { tracks: [{ number: 1, type: 'audio', startLba: 0 }] });
  assert.equal(audioImage.discType, 'audio');
  const audio = makeCdrom({ image: audioImage });
  initDrive(audio.cd);
  issue(audio.cd, CDROM_COMMAND.GETID);
  expectAck(audio.cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(audio.cd);
  const audioId = waitEvent(audio.cd, { type: CDROM_IRQ.ERROR, stage: 'second' });
  assert.deepEqual(audioId.bytes, [0x0a, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  ack(audio.cd);
  // No disc -> ACK stat 00h (motor off) then second error 08h,40h,...
  const empty = makeCdrom({ image: null });
  issue(empty.cd, CDROM_COMMAND.GETID);
  expectAck(empty.cd, CDROM_IRQ.ACKNOWLEDGE, [0x00], { stage: 'ack' });
  ack(empty.cd);
  const noDisc = waitEvent(empty.cd, { type: CDROM_IRQ.ERROR, stage: 'second' });
  assert.deepEqual(noDisc.bytes, [0x08, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  ack(empty.cd);
});

test('Round 41 CD-ROM GetTN/GetTD: track range and BCD positions, lead-out track 0, invalid cases', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  issue(cd, CDROM_COMMAND.GETTN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02, 0x01, 0x02], { stage: 'ack', command: 'GetTN' });
  assert.deepEqual(readResult(cd, 3), [0x02, 0x01, 0x02]);
  ack(cd);
  const expected = [[0x01, [0x02, 0x00, 0x02]], [0x02, [0x02, 0x00, 0x03]], [0x00, [0x02, 0x00, 0x03]]];
  for (const [track, bytes] of expected) {
    issue(cd, CDROM_COMMAND.GETTD, [track]);
    expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, bytes, { stage: 'ack', command: 'GetTD' });
    ack(cd);
  }
  for (const params of [[0x03], [0x1a]]) {
    issue(cd, CDROM_COMMAND.GETTD, params);
    expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x10], { stage: 'first' });
    ack(cd);
  }
  issue(cd, CDROM_COMMAND.GETTD);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETTN, [0x01]);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x20], { stage: 'first' });
  ack(cd);
  const empty = makeCdrom({ image: null }).cd;
  issue(empty, CDROM_COMMAND.GETTN);
  expectAck(empty, CDROM_IRQ.ERROR, [0x01, 0x80], { stage: 'first' });
  ack(empty);
  issue(empty, CDROM_COMMAND.GETTD, [0x01]);
  expectAck(empty, CDROM_IRQ.ERROR, [0x01, 0x80], { stage: 'first' });
  ack(empty);
});

test('Round 41 CD-ROM ReadN Mode 1 DataOnly 800h: 2048 bytes, sector hash, BFRD/overread, per-sector INT1', () => {
  const { cd } = makeCdrom();
  const image = round41Image();
  initDrive(cd);
  setMode(cd, 0x00);
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'ReadN' });
  ack(cd);
  cd.tick(CDROM_SEEK_DELAY_CYCLES - 1);
  assert.equal(cd.irqType, 0, 'first sector waits for the implicit seek delay');
  cd.tick(1);
  const ready = expectAck(cd, CDROM_IRQ.DATA_READY, [0x22], {
    stage: 'data', kind: 'sector', command: 'ReadN',
  });
  assert.equal(ready.name, 'DataReady');
  assert.equal(ready.sectorLba, 0);
  assert.equal(ready.sector.mode, 1);
  assert.equal(ready.sector.form, 1);
  assert.equal(ready.sector.viewName, 'data-2048');
  assert.equal(ready.sector.size, 2048);
  assert.equal(ready.sector.idError, false);
  assert.deepEqual(Array.from(ready.sector.header), [0x00, 0x02, 0x00, 0x01]);
  assert.deepEqual(readResult(cd, 1), [0x22]);
  ack(cd);
  setBank(cd, 0);
  cd.write8(3, 0x80); // BFRD
  assert.ok(cd.read8(0) & 0x40, 'DRQSTS set after BFRD with a pending sector');
  const got = Buffer.alloc(2048);
  for (let i = 0; i < 2048; i++) got[i] = cd.read8(2);
  const expected = image.rawSector(0).subarray(16, 16 + 2048);
  assert.ok(got.equals(Buffer.from(expected)), 'Mode1 data bytes at offset 16 match raw image');
  assert.equal(sha256(got), DATA_HASHES.mode1Data2048Lba0);
  assert.equal(cd.read8(0) & 0x40, 0, 'DRQSTS falls after the last byte');
  assert.equal(cd.read8(2), expected[2040], 'overread repeats byte [800h-8] before padding');
  // BFRD again after the last byte restarts the same sector from byte 0.
  setBank(cd, 0);
  cd.write8(3, 0x80);
  assert.equal(cd.read8(0) & 0x40, 0x40);
  assert.equal(cd.read8(2), expected[0]);
  // Next sector: one model period after delivery, a new DataReady INT1.
  ack(cd);
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  const next = waitEvent(cd, { type: CDROM_IRQ.DATA_READY });
  assert.deepEqual(next.bytes, [0x22]);
  assert.equal(next.sectorLba, 1, 'one INT1 per delivered sector');
  ack(cd);
});

test('Round 41 CD-ROM Setmode 20h default gives 924h (2340) whole sector with header/subheader', () => {
  const { cd } = makeCdrom();
  const image = round41Image();
  initDrive(cd);
  assert.equal(cd.mode, 0x20);
  setLoc(cd, 0x00, 0x02, 0x02); // LBA 2 Mode2 Form1
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x22]);
  const event = cd.lastEvent;
  assert.equal(event.sector.viewName, 'whole-2340');
  assert.equal(event.sector.size, 2340);
  assert.equal(event.sector.mode, 2);
  assert.equal(event.sector.form, 1);
  assert.equal(event.sector.file, 1);
  assert.equal(event.sector.channel, 1);
  assert.deepEqual(Array.from(event.sector.header), [0x00, 0x02, 0x02, 0x02]);
  assert.deepEqual(Array.from(event.sector.subheader), [0x01, 0x01, 0x08, 0x00]);
  const got = loadAndRead(cd, 2340);
  const expected = image.rawSector(2).subarray(12, 12 + 2340);
  assert.ok(got.equals(Buffer.from(expected)), 'whole sector starts at raw offset 12, passes header/subheader through');
  assert.equal(sha256(got), DATA_HASHES.whole2340Lba2);
  assert.equal(got.subarray(0, 8).toString('hex'), '0002020201010800', 'header (4) + subheader (4)');
  assert.equal(got[12], expected[12], 'payload follows the 8-byte header+subheader');
  assert.equal(cd.read8(2), expected[2336], '2340-overread repeats byte [924h-4]');
  ack(cd);
});

test('Round 41 CD-ROM Setmode 10h Form2 918h/2328 bytes, hash, header/subheader and IdError fallback', () => {
  const { cd } = makeCdrom();
  const image = round41Image();
  initDrive(cd);
  setMode(cd, CDROM_MODE.FORM2_SIZE); // 10h: Form2 size only (bit5=0)
  setLoc(cd, 0x00, 0x02, 0x04); // LBA 4 Mode2 Form2 file2/ch1
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  const ready = readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x22]);
  assert.equal(ready.sector.viewName, 'form2-2328');
  assert.equal(ready.sector.size, 2328);
  assert.equal(ready.sector.mode, 2);
  assert.equal(ready.sector.form, 2);
  assert.equal(ready.sector.file, 2);
  assert.equal(ready.sector.channel, 1);
  assert.equal(ready.sector.submode, 0x28);
  assert.equal(ready.sector.idError, false);
  assert.deepEqual(Array.from(ready.sector.header), [0x00, 0x02, 0x04, 0x02]);
  assert.deepEqual(Array.from(ready.sector.subheader), [0x02, 0x01, 0x28, 0x00]);
  const got = loadAndRead(cd, 2328);
  const expected = image.rawSector(4).subarray(24, 24 + 2328);
  assert.ok(got.equals(Buffer.from(expected)), 'Form2 data after subheader, includes 4-byte EDC at end');
  assert.equal(sha256(got), DATA_HASHES.form2Data2328Lba4);
  ack(cd);

  // Fallback on Mode1 sector: bit4 only valid for Form2; model uses 2048 view + IdError 08h.
  const fallback = makeCdrom().cd;
  initDrive(fallback);
  setMode(fallback, CDROM_MODE.FORM2_SIZE);
  setLoc(fallback, 0x00, 0x02, 0x00); // LBA 0 Mode1
  issue(fallback, CDROM_COMMAND.READN);
  expectAck(fallback, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  const fb = readSectorReady(fallback, CDROM_IRQ.DATA_READY, [0x2a]);
  assert.equal(fb.sector.viewName, 'data-2048');
  assert.equal(fb.sector.size, 2048);
  assert.equal(fb.sector.idError, true, 'IdError bit3 in DataReady status for Form2-size fallback (model)');
  ack(fallback);

  // Fallback with bit4+bit5 on Mode2 Form1: whole 2340 view + IdError.
  const both = makeCdrom().cd;
  initDrive(both);
  setMode(both, CDROM_MODE.FORM2_SIZE | CDROM_MODE.SECTOR_SIZE);
  setLoc(both, 0x00, 0x02, 0x02); // LBA 2 Mode2 Form1
  issue(both, CDROM_COMMAND.READN);
  expectAck(both, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  const fb2 = readSectorReady(both, CDROM_IRQ.DATA_READY, [0x2a]);
  assert.equal(fb2.sector.viewName, 'whole-2340');
  assert.equal(fb2.sector.size, 2340);
  assert.equal(fb2.sector.idError, true);
  ack(both);
});

test('Round 41 CD-ROM Read with Setmode 10h on non-Form2 sectors must not silently give 2328', () => {
  const { cd } = makeCdrom();
  initDrive(cd);
  setMode(cd, 0x10);
  // Form2 size is only valid for Form2; LBA 7 is Mode2 Form1 -> fallback with IdError.
  setLoc(cd, 0x00, 0x02, 0x07);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  const ready = readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x2a]);
  assert.equal(ready.sector.viewName, 'data-2048');
  assert.notEqual(ready.sector.size, 2328);
  assert.equal(ready.sector.size, 2048);
  assert.match(CDROM_NOT_MODELLED.join(' '), /8-sector buffer ring|EDC\/ECC/);
  ack(cd);
});

test('Round 41 CD-ROM XA filter rules: realtime ADPCM suppressed by filter mismatch/match+bit3, non-realtime always delivered', () => {
  // A: filter on (08h), Setfilter(3,2) mismatches XA LBA6 (file3/ch1) -> rejected; LBA7 delivered despite mismatch.
  const a = makeCdrom().cd;
  initDrive(a);
  setMode(a, CDROM_MODE.XA_FILTER);
  issue(a, CDROM_COMMAND.SETFILTER, [0x03, 0x02]);
  expectAck(a, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(a);
  setLoc(a, 0x00, 0x02, 0x06); // LBA 6 XA realtime
  issue(a, CDROM_COMMAND.READS);
  expectAck(a, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack', command: 'ReadS' });
  ack(a);
  a.tick(CDROM_SEEK_DELAY_CYCLES - 1);
  assert.equal(a.irqType, 0);
  a.tick(1);
  assert.equal(a.irqType, 0, 'LBA6 realtime XA does not produce a host DataReady');
  assert.equal(a.counters.sectorsFiltered, 1);
  assert.equal(a.counters.xaAdpcmStubSectors, 0);
  assert.equal(a.counters.sectorsDelivered, 0);
  a.tick(CDROM_SECTOR_PERIOD_CYCLES);
  const delivered7 = waitEvent(a, { type: CDROM_IRQ.DATA_READY });
  assert.deepEqual(delivered7.bytes, [0x22]);
  assert.equal(delivered7.sectorLba, 7, 'non-realtime LBA7 is delivered even though filter file/channel mismatch');
  assert.equal(delivered7.sector.file, 3);
  assert.equal(delivered7.sector.channel, 1);
  assert.equal(delivered7.sector.mode, 2);
  assert.equal(delivered7.sector.form, 1);
  assert.equal(delivered7.sector.viewName, 'data-2048');
  ack(a);
  const got7 = loadAndRead(a, 2048);
  assert.equal(sha256(got7), DATA_HASHES.mode2Form1Data2048Lba7);
  ack(a);

  // B: filter matches (3,1) but bit6 XA-ADPCM is off -> realtime still rejected, LBA7 delivered.
  const b = makeCdrom().cd;
  initDrive(b);
  setMode(b, CDROM_MODE.XA_FILTER);
  issue(b, CDROM_COMMAND.SETFILTER, [0x03, 0x01]);
  expectAck(b, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(b);
  setLoc(b, 0x00, 0x02, 0x06);
  issue(b, CDROM_COMMAND.READN);
  expectAck(b, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(b);
  b.tick(CDROM_SEEK_DELAY_CYCLES);
  assert.equal(b.irqType, 0);
  assert.equal(b.counters.sectorsFiltered, 1);
  b.tick(CDROM_SECTOR_PERIOD_CYCLES);
  assert.equal(waitEvent(b, { type: CDROM_IRQ.DATA_READY }).sectorLba, 7);
});

test('Round 41 CD-ROM XA-ADPCM bit6: matching realtime goes to silent stub, both bits off delivers XA as data', () => {
  // C: bit6 XA-ADPCM only (40h), no filter: LBA6 goes to stub (no host IRQ), LBA7 delivered.
  const c = makeCdrom().cd;
  initDrive(c);
  setMode(c, CDROM_MODE.XA_ADPCM);
  setLoc(c, 0x00, 0x02, 0x06);
  issue(c, CDROM_COMMAND.READN);
  expectAck(c, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(c);
  c.tick(CDROM_SEEK_DELAY_CYCLES);
  assert.equal(c.irqType, 0, 'XA-ADPCM realtime sector is not delivered as host data when bit6 is set');
  assert.equal(c.counters.xaAdpcmStubSectors, 1);
  assert.equal(c.counters.sectorsFiltered, 0);
  c.tick(CDROM_SECTOR_PERIOD_CYCLES);
  assert.equal(waitEvent(c, { type: CDROM_IRQ.DATA_READY }).sectorLba, 7);
  ack(c);

  // D: bit3+bit6 with matching filter -> XA stub, no host delivery, next LBA7 delivered.
  const d = makeCdrom().cd;
  initDrive(d);
  setMode(d, CDROM_MODE.XA_FILTER | CDROM_MODE.XA_ADPCM);
  issue(d, CDROM_COMMAND.SETFILTER, [0x03, 0x01]);
  expectAck(d, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(d);
  setLoc(d, 0x00, 0x02, 0x06);
  issue(d, CDROM_COMMAND.READS);
  expectAck(d, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(d);
  d.tick(CDROM_SEEK_DELAY_CYCLES);
  assert.equal(d.irqType, 0);
  assert.equal(d.counters.xaAdpcmStubSectors, 1);
  d.tick(CDROM_SECTOR_PERIOD_CYCLES);
  assert.equal(waitEvent(d, { type: CDROM_IRQ.DATA_READY }).sectorLba, 7);
  ack(d);

  // E: both bits off (Setmode 00h): realtime XA sector is delivered to the host as data.
  const e = makeCdrom().cd;
  initDrive(e);
  setMode(e, 0x00);
  issue(e, CDROM_COMMAND.SETFILTER, [0x03, 0x02]);
  expectAck(e, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(e);
  setLoc(e, 0x00, 0x02, 0x06);
  issue(e, CDROM_COMMAND.READN);
  expectAck(e, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(e);
  e.tick(CDROM_SEEK_DELAY_CYCLES);
  const xa = waitEvent(e, { type: CDROM_IRQ.DATA_READY });
  assert.deepEqual(xa.bytes, [0x22], 'filter bits clear: realtime XA delivered as ordinary data');
  assert.equal(xa.sectorLba, 6);
  assert.equal(xa.sector.mode, 2);
  assert.equal(xa.sector.form, 2);
  assert.equal(xa.sector.file, 3);
  assert.equal(xa.sector.channel, 1);
  assert.equal(xa.sector.submode, 0x64);
  assert.equal(xa.sector.codingInfo, 0x01);
  assert.equal(xa.sector.viewName, 'data-2048');
  assert.equal(e.counters.xaAdpcmStubSectors, 0);
  assert.equal(e.counters.sectorsFiltered, 0);
  ack(e);
});

test('Round 41 CD-ROM audio track/CDDA stub: no CDDA error 06h,04h; CDDA silent playback, Mute/Demute only flags', () => {
  const noCdda = makeCdrom().cd;
  initDrive(noCdda);
  setMode(noCdda, 0x00);
  setLoc(noCdda, 0x00, 0x03, 0x00); // track 2 audio start LBA75
  issue(noCdda, CDROM_COMMAND.READN);
  expectAck(noCdda, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(noCdda);
  noCdda.tick(CDROM_SEEK_DELAY_CYCLES - 1);
  assert.equal(noCdda.irqType, 0);
  noCdda.tick(1);
  const err = waitEvent(noCdda, { type: CDROM_IRQ.ERROR, stage: 'second' });
  assert.deepEqual(err.bytes, [0x06, 0x04]);
  assert.equal(noCdda.reading, false);
  assert.equal(noCdda.readingAudio, false);
  ack(noCdda);

  const cdda = makeCdrom().cd;
  initDrive(cdda);
  setMode(cdda, CDROM_MODE.CDDA | CDROM_MODE.SECTOR_SIZE);
  setLoc(cdda, 0x00, 0x03, 0x00);
  issue(cdda, CDROM_COMMAND.READN);
  expectAck(cdda, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cdda);
  // CDDA ReadN starts a silent playback stub immediately after the ACK.
  for (let i = 0; i < 4; i++) {
    cdda.tick(CDROM_SECTOR_PERIOD_CYCLES);
    assert.equal(cdda.irqType, 0, 'CDDA stub produces no data-ready interrupts');
  }
  assert.equal(cdda.reading, true);
  assert.equal(cdda.readingAudio, true);
  assert.equal(cdda.cddaPlayback, true);
  assert.equal(cdda.counters.audioStubStarts, 1);
  assert.equal(cdda.counters.sectorsDelivered, 0);
  assert.equal(cdda.counters.audioOutputBytes, 0);
  assert.equal(cdda.dataActive, null);
  setBank(cdda, 0);
  cdda.write8(3, 0x80); // BFRD on audio stub: no data FIFO
  assert.equal(cdda.read8(0) & 0x40, 0);
  assert.equal(cdda.read8(2), 0);
  // Mute/Demute only toggle flags; status still has Read bit (22h).
  issue(cdda, CDROM_COMMAND.MUTE);
  expectAck(cdda, CDROM_IRQ.ACKNOWLEDGE, [0x22], { stage: 'ack', command: 'Mute' });
  ack(cdda);
  assert.equal(cdda.audioMuted, true);
  assert.equal(cdda.counters.muteCommands, 1);
  issue(cdda, CDROM_COMMAND.DEMUTE);
  expectAck(cdda, CDROM_IRQ.ACKNOWLEDGE, [0x22], { stage: 'ack', command: 'Demute' });
  ack(cdda);
  assert.equal(cdda.audioMuted, false);
  assert.equal(cdda.counters.demuteCommands, 1);
  // Pause stops the stub; second response has Read cleared, Motor stays.
  issue(cdda, CDROM_COMMAND.PAUSE);
  expectAck(cdda, CDROM_IRQ.ACKNOWLEDGE, [0x22], { stage: 'ack' });
  ack(cdda);
  const paused = waitEvent(cdda, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  assert.deepEqual(paused.bytes, [0x02]);
  assert.equal(cdda.readingAudio, false);
  assert.equal(cdda.cddaPlayback, false);
  ack(cdda);
  assert.ok(CDROM_NOT_MODELLED.some((text) => /Round 48\/49 audio model.*XA-ADPCM.*mixed into the SPU/i.test(text)));
});

test('Round 41 CD-ROM end of disc: INT4 DataEnd after the last data sector; stops read; no extra sectors', () => {
  const twoSectorImage = new PsxCdImage(buildRound41Image().slice(0, 2 * PSX_CD_RAW_SECTOR_SIZE));
  assert.equal(twoSectorImage.sectorCount, 2);
  assert.equal(twoSectorImage.discType, 'mode1');
  const { cd } = makeCdrom({ image: twoSectorImage });
  initDrive(cd);
  setMode(cd, 0x00);
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  cd.tick(CDROM_SEEK_DELAY_CYCLES);
  assert.equal(waitEvent(cd, { type: CDROM_IRQ.DATA_READY }).sectorLba, 0);
  ack(cd);
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  assert.equal(waitEvent(cd, { type: CDROM_IRQ.DATA_READY }).sectorLba, 1);
  ack(cd);
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES);
  const end = waitEvent(cd, { type: CDROM_IRQ.DATA_END });
  assert.equal(end.type, CDROM_IRQ.DATA_END);
  assert.equal(end.type, 4);
  assert.equal(end.name, 'DataEnd');
  assert.equal(end.stage, 'end');
  assert.equal(end.kind, 'dataEnd');
  assert.equal(end.sectorLba, 2);
  assert.deepEqual(end.bytes, [0x02], 'Read cleared, Motor still on');
  assert.equal(cd.reading, false);
  assert.equal(cd.counters.endOfDisc, 1);
  assert.equal(cd.counters.sectorsDelivered, 2);
  ack(cd);
  cd.tick(CDROM_SECTOR_PERIOD_CYCLES * 3);
  assert.equal(cd.irqType, 0, 'no more sector interrupts after DataEnd');
  issue(cd, CDROM_COMMAND.GETSTAT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  ack(cd);
  // Negative: DataEnd occurs only after all sectors, not after the first sector.
  assert.notEqual(cd.counters.sectorsDelivered, 1);
});

test('Round 41 CD-ROM data FIFO edges: BFRD mid-sector ignored, BFRD=0 clears DRQSTS, BFRD=1 before data is empty', () => {
  const empty = makeCdrom().cd;
  setBank(empty, 0);
  empty.write8(3, 0x80);
  assert.equal(empty.read8(0) & 0x40, 0, 'BFRD with no sector keeps DRQSTS clear');
  assert.equal(empty.read8(2), 0);

  const { cd } = makeCdrom();
  const image = round41Image();
  initDrive(cd);
  setMode(cd, 0x00);
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x22]);
  const expected = image.rawSector(0).subarray(16, 16 + 2048);
  setBank(cd, 0);
  cd.write8(3, 0x80);
  const first10 = Array.from({ length: 10 }, () => cd.read8(2));
  assert.deepEqual(first10, Array.from(expected.subarray(0, 10)));
  // Setting BFRD again mid-sector has no effect (does not rewind or reload).
  setBank(cd, 0);
  cd.write8(3, 0x80);
  assert.equal(cd.read8(2), expected[10], 'mid-sector BFRD ignored: next byte is byte 10');
  // BFRD=0 resets the data FIFO/DRQSTS; next read is 0.
  setBank(cd, 0);
  cd.write8(3, 0x00);
  assert.equal(cd.read8(0) & 0x40, 0);
  assert.equal(cd.read8(2), 0);
  // BFRD=1 after reset reloads the current sector from byte 0; after the last byte overread pad applies.
  cd.write8(3, 0x80);
  assert.equal(cd.read8(2), expected[0]);
  const rest = Buffer.alloc(2047);
  for (let i = 0; i < 2047; i++) rest[i] = cd.read8(2);
  assert.ok(rest.equals(Buffer.from(expected.subarray(1))));
  assert.equal(cd.read8(0) & 0x40, 0);
  assert.equal(cd.read8(2), expected[2040]);
  assert.ok(cd.counters.overreadDataReads >= 1);
  ack(cd);
});

test('Round 41 CD-ROM 16/32-bit MMIO model: HSTS repeats, RDDATA halfword/word consumes bytes little-endian', () => {
  const { cd } = makeCdrom();
  const image = round41Image();
  initDrive(cd);
  setMode(cd, 0x00);
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x02], { stage: 'ack' });
  readSectorReady(cd, CDROM_IRQ.DATA_READY, [0x22]);
  setBank(cd, 0);
  cd.write8(3, 0x80);
  const hsts = cd.read8(0);
  assert.equal(hsts & 0x40, 0x40);
  assert.equal(cd.read32(0), ((hsts * 0x01010101) >>> 0), '32-bit HSTS read repeats HSTS in all four bytes');
  const expected = image.rawSector(0).subarray(16, 16 + 2048);
  const word16 = cd.read16(2);
  assert.equal(word16, expected[0] | (expected[1] << 8), '16-bit RDDATA read consumes two bytes');
  const word32 = cd.read32(2);
  assert.equal(word32 >>> 0, ((expected[2] | (expected[3] << 8) | (expected[4] << 16) | (expected[5] << 24)) >>> 0));
  assert.equal(cd.read8(2), expected[6], 'stream continues at byte 6 after 16+32-bit reads');
  ack(cd);
});

test('Round 41 CD-ROM no-disc behavior and audio-register/sound-map stubs', () => {
  const { cd } = makeCdrom({ image: null, mask: 0x1f });
  issue(cd, CDROM_COMMAND.GETSTAT);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x00], { stage: 'ack' });
  ack(cd);
  issue(cd, CDROM_COMMAND.SETMODE, [0x20]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x00], { stage: 'ack' });
  ack(cd);
  issue(cd, CDROM_COMMAND.GETPARAM);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x00, 0x20, 0x00, 0x00, 0x00], { stage: 'ack' });
  ack(cd);
  issue(cd, CDROM_COMMAND.TEST, [0x20]);
  expectAck(cd, CDROM_IRQ.ACKNOWLEDGE, [0x99, 0x02, 0x01, 0xc3], { stage: 'ack' });
  ack(cd);
  for (const [command, params] of [
    [CDROM_COMMAND.MUTE, []], [CDROM_COMMAND.DEMUTE, []], [CDROM_COMMAND.SETFILTER, [0x01, 0x01]],
    [CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x00]], [CDROM_COMMAND.SEEKL, []], [CDROM_COMMAND.READN, []],
    [CDROM_COMMAND.READS, []], [CDROM_COMMAND.PAUSE, []], [CDROM_COMMAND.STOP, []],
    [CDROM_COMMAND.GETTN, []], [CDROM_COMMAND.GETTD, [0x01]], [CDROM_COMMAND.GETLOCL, []],
    [CDROM_COMMAND.GETLOCP, []],
  ]) {
    issue(cd, command, params);
    expectAck(cd, CDROM_IRQ.ERROR, [0x01, 0x80], { stage: 'first' });
    ack(cd);
  }
  // Init works without a disc and turns the motor on; errors then carry status 03h.
  initDrive(cd);
  issue(cd, CDROM_COMMAND.MUTE);
  expectAck(cd, CDROM_IRQ.ERROR, [0x03, 0x80], { stage: 'first' });
  ack(cd);
  // Sound-map WRDATA and audio registers are stored/ignored with clear messages.
  setBank(cd, 1);
  cd.write8(1, 0x55); // WRDATA bank1
  assert.equal(cd.counters.soundMapWrites, 1);
  assert.match(cd.lastMessage, /WRDATA.*sound map.*not modelled/i);
  setBank(cd, 2);
  cd.write8(1, 0x12); // CI
  cd.write8(2, 0x34); // ATV0
  cd.write8(3, 0x56); // ATV3
  setBank(cd, 3);
  cd.write8(1, 0x78); // ATV2
  cd.write8(2, 0x9a); // ATV1
  cd.write8(3, 0x01); // ADPCTL mute bit
  assert.equal(cd.ci, 0x12);
  assert.deepEqual(cd.atv, [0x34, 0x56, 0x78, 0x9a]);
  assert.equal(cd.adpctl, 0x01);
  assert.equal(cd.xaAdpcmMuted, true);
  // CHPRST resets controller state but keeps the attached image.
  const withImage = makeCdrom();
  initDrive(withImage.cd);
  setMode(withImage.cd, 0x00);
  setBank(withImage.cd, 1);
  withImage.cd.write8(3, 0x87); // CLRINT + CHPRST
  assert.equal(withImage.cd.motorOn, false);
  assert.equal(withImage.cd.mode, 0);
  assert.equal(withImage.cd.image.sectorCount, 90);
});

test('Round 41 CD-ROM named interrupt types and honest model boundaries are exported', () => {
  assert.deepEqual([...CDROM_IRQ_NAMES], ['None', 'DataReady', 'Complete', 'Acknowledge', 'DataEnd', 'Error']);
  for (let type = 0; type <= 5; type++) assert.equal(cdromIrqName(type), CDROM_IRQ_NAMES[type]);
  assert.equal(cdromIrqName(7), 'Unknown(7)');
  assert.equal(CDROM_IRQ.NONE, 0);
  assert.equal(CDROM_IRQ.DATA_READY, 1);
  assert.equal(CDROM_IRQ.COMPLETE, 2);
  assert.equal(CDROM_IRQ.ACKNOWLEDGE, 3);
  assert.equal(CDROM_IRQ.DATA_END, 4);
  assert.equal(CDROM_IRQ.ERROR, 5);
  assert.equal(CDROM_COMMAND_DELAY_CYCLES, 120);
  assert.equal(CDROM_SECOND_RESPONSE_DELAY_CYCLES, 240);
  assert.equal(CDROM_SEEK_DELAY_CYCLES, 300);
  assert.equal(CDROM_SECTOR_PERIOD_CYCLES, 600);
  assert.equal(CDROM_COMMAND.GETSTAT, 0x01);
  assert.equal(CDROM_COMMAND.READS, 0x1b);
  const limits = CDROM_NOT_MODELLED.join('\n');
  assert.match(limits, /timings are model values/);
  assert.match(limits, /EDC \(poly 0xD8018001\) and ECC P\/Q.*computed and verified/);
  assert.match(limits, /Round 48\/49 audio model.*XA-ADPCM.*mixed into the SPU/);
  assert.match(limits, /no copy protection, SCEx\/licence checks/);
  assert.match(limits, /Test 19h,20h returns fixed model bytes/);
  assert.match(limits, /DMA channel 3 \(CD-ROM -> RAM\) is implemented/);
  assert.match(limits, /“bit 7 write protect” of 1F801800h does not exist/);
  // Negative: birth of a claimed bit-7 lock is not in the model or sources.
  assert.ok(!limits.includes('write lock via bit7'));
});
