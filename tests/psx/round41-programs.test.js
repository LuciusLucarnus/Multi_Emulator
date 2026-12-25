import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';
import { CDROM_IRQ_NAMES } from '../../systems/psx/Cdrom.js';
import { PsxCdImage } from '../../systems/psx/CdImage.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND41_TEST_SOURCES,
  ROUND41_OUT_DIR,
  buildRound41TestBinaries,
} from '../../systems/psx/tools/psx-test-bins.js';
import {
  buildRound41Image,
  ROUND41_IMAGE_PATH,
  ROUND41_IMAGE_TRACKS,
} from '../../systems/psx/tools/psx-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = 0x8001f000;
const LOG_START = 0x8001f040;

// SHA-256 over the 320x240 RGB888 framebuffer produced by each hex program.
const GOLDEN_HASHES = {
  'cdrom-commands.hex': '737799a98c853ecb30d3c006c99a61f27e320ddf4264eb3a6f753e53f087159a',
  'cdrom-read-mode1.hex': '1b81416b803310f75db557bd9999a7a0421d75ab997d8690cfbd4a512113db7b',
  'cdrom-read-form2-whole.hex': '85c6f9e0518a8a8f30064aec9403770ecf60bf0c151bdb1ee9bedbe1fd105f96',
  'cdrom-error-paths.hex': 'e9f60ffd764f3eb80589b569471a927bb4480076c12d48078703dcc4ebde73f8',
};

const GOLDEN_COLORS = {
  'cdrom-commands.hex': '94005a',
  'cdrom-read-mode1.hex': '940010',
  'cdrom-read-form2-whole.hex': '840031',
  'cdrom-error-paths.hex': '730039',
};

// SHA-256 over sector data copied to RAM by the read programs (see CdImage tests).
const DATA_HASHES = {
  mode1Data2048Lba0: '5f46085c110c39d1812c86f74cf77c15c131ac5e0afade5d9fbe74b0764e7dad',
  whole2340Lba2: '3493de6e38b090ece27c4feced56ef4cd1cee3ab21ab1837fb9ea44bde171f29',
  form2Data2328Lba4: 'cf332008039eb4dc83f51e3c610b4f4142376d19b7e2fa26a3bdf7ec202260cc',
  mode2Form1Data2048Lba7: '28db4f55d5e3ffc06f7858f40796e14b336eb0ec035b93cb6f64d69bb53bf1d6',
};

function parseHistoryText(text) {
  return text.trim().split(/\s+/).map((token) => {
    const colon = token.indexOf(':');
    const type = Number(token.slice(0, colon));
    const hex = token.slice(colon + 1);
    const bytes = [];
    for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    return [type, bytes];
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function rgb(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function hexColor(fb, x, y) {
  return rgb(fb, x, y).toString(16).padStart(6, '0');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset);
}

function readRamBuffer(sys, address, length) {
  const buffer = Buffer.alloc(length);
  for (let i = 0; i < length; i++) buffer[i] = sys.bus.read8(address + i);
  return buffer;
}

function flattenHistory(history) {
  const out = [];
  for (const event of history) out.push(event.type, ...event.bytes);
  return out;
}

function expectHistory(sys, expectedText) {
  const expected = parseHistoryText(expectedText);
  const history = sys.cdrom.responseHistory;
  assert.equal(history.length, expected.length, `response count (${expected.length})`);
  for (let i = 0; i < expected.length; i++) {
    const [type, bytes] = expected[i];
    const event = history[i];
    assert.equal(event.type, type, `response ${i} type`);
    assert.equal(event.name, CDROM_IRQ_NAMES[type], `response ${i} name`);
    assert.equal(bytesToHex(event.bytes), bytesToHex(bytes), `response ${i} bytes`);
  }
  const flat = flattenHistory(history);
  const logged = flat.map((_, index) => sys.bus.read8(LOG_START + index));
  assert.deepEqual(logged, flat, 'log at 8001F040h equals HINTSTS type + RESULT bytes of every response');
  assert.equal(sys.bus.read8(LOG_START + flat.length), 0, 'no unexpected extra log bytes');
  return history;
}

function runProgram(file, options = {}) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const sys = new PsxSystem();
  if (!options.noImage) {
    sys.cdrom.loadImage(options.imageBytes ?? readFileSync(ROUND41_IMAGE_PATH), {
      tracks: ROUND41_IMAGE_TRACKS,
      region: 'SCEE',
      discType: options.discType ?? 'mode2',
    });
  }
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  const maxSteps = options.maxSteps ?? 800000;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps++;
  }
  if (options.expectHalt !== false) assert.ok(sys.isSelfJump(), `${file} must reach its halt loop (steps=${steps})`);
  const exc = sys.cpu.lastException;
  assert.ok(exc === null || exc.code === 0, `${file} must not raise a non-interrupt CPU exception: ${JSON.stringify(exc)}`);
  if (exc) assert.equal(exc.vector, 0x80000080);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  assert.equal(framebuffer.length, GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3);
  return { sys, steps, bin, framebuffer, exc };
}

const EXPECTED = {
  commands: `
    3:02 2:02 3:02 3:990201c3 3:0220000000 3:02 3:02 3:0200000302
    3:020102 3:020002 3:020003 3:020003 5:0310 3:02 3:02 3:02 3:02 2:02
    3:0002020201010800 3:0101000002000202 3:02 2:0200200053434545
    3:02 2:00 3:00
  `,
  mode1: `
    3:02 2:02 3:02 3:02 3:02 1:22 1:22 3:22 2:02
  `,
  form2Whole: `
    3:02 2:02
    3:02 3:02 3:02 1:22 1:22 3:22 2:02
    3:02 3:02 3:02 1:22 1:22 3:22 2:02
    3:02 3:02 3:02 3:02 1:22 1:22 3:22 2:02
  `,
  errors: `
    3:02 2:02 5:0340 5:0320 5:0310 5:0310 5:0310 5:0310 3:02 3:02
    5:0610 3:02 3:02 5:0604 3:02 3:02 5:0604 5:0380 5:0310 5:0320
    3:02 2:00 3:00
  `,
};

test('Round 41 PSX CD-ROM programs: four checked-in hex files match the generator; image and older programs stay', () => {
  assert.equal(ROUND41_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(ROUND41_TEST_SOURCES).sort();
  assert.deepEqual(expected, Object.keys(GOLDEN_HASHES).sort());
  assert.deepEqual(expected, [
    'cdrom-commands.hex', 'cdrom-error-paths.hex', 'cdrom-read-form2-whole.hex', 'cdrom-read-mode1.hex',
  ]);
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')).sort();
  for (const name of expected) assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  for (const old of [
    'gpu-fill.hex', 'gpu-line.hex', 'gpu-rect.hex', 'gpu-tri-flat.hex', 'gpu-tri-gouraud.hex',
    'gpu-sprite-textured.hex', 'gpu-mask.hex', 'dma-block.hex', 'dma-linked-list.hex',
    'timer-compare-irq.hex', 'timer-repeat-off.hex', 'intc-ack.hex', 'pad-query.hex',
  ]) {
    assert.ok(present.includes(old), `${old} from earlier rounds remains`);
  }
  const built = buildRound41TestBinaries();
  assert.deepEqual(Object.keys(built).sort(), expected);
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-test-bins.js)`,
    );
  }
  assert.ok(readFileSync(ROUND41_IMAGE_PATH).length === 90 * 2352, 'synthetic CD image exists');
  assert.equal(readdirSync(join(HERE, 'bins')).filter((name) => name.endsWith('.hex')).length, 5);
});

test('Round 41 PSX CD-ROM golden hashes: four programs match framebuffer SHA-256 and color fill', () => {
  for (const [file, expected] of Object.entries(GOLDEN_HASHES)) {
    const r = runProgram(file);
    assert.equal(log32(r.sys, 0x04), 0x600d, `${file} marker 600Dh at log+4`);
    assert.equal(r.sys.gpu.pending, null, `${file} no incomplete GP0 command`);
    assert.equal(r.sys.gpu.unsupportedCommands.size, 0, `${file} no unsupported GPU command`);
    assert.equal(r.sys.gpu.noOpCommands, 0, `${file} no stray no-op GP0 words`);
    assert.equal(r.sys.gpu.cpuWrite, null, `${file} upload finished`);
    assert.equal(r.sys.gpu.vramRead, null, `${file} no active readback`);
    assert.equal(r.sys.dma.stubTransfers, 0, `${file} no DMA stub hit`);
    assert.equal(r.sys.dma.busErrors, 0, `${file} no DMA bus error`);
    assert.ok(r.exc && r.exc.code === 0, `${file} CD-ROM IRQ2 reached the CPU handler`);
    assert.equal(r.sys.cpu.cop0[12], 0x0401, `${file} RFE restored Status.IEc/IM2`);
    const hash = sha256(r.framebuffer);
    assert.equal(hash, expected, `${file} framebuffer golden hash`);
    assert.equal(hexColor(r.framebuffer, 0, 0), GOLDEN_COLORS[file], `${file} fill colour`);
    assert.equal(hexColor(r.framebuffer, 319, 239), GOLDEN_COLORS[file], `${file} fill covers full frame`);
    assert.equal(r.sys.cdrom.irqLine, false, `${file} IRQ line acknowledged at end`);
    assert.equal(r.sys.intc.iStat & 0x04, 0, `${file} I_STAT.2 cleared by handler`);
    assert.equal(r.sys.cpu.cop0[14] >= 0x80000080 && r.sys.cpu.cop0[14] < 0x8001f000, true, `${file} EPC inside handler/helpers/main`);
  }
});

test('Round 41 PSX program cdrom-commands: exact response bytes/types for Init/Getstat/Test/Getparam/TOC/Seek/ID/Stop', () => {
  const r = runProgram('cdrom-commands.hex');
  const { sys, framebuffer } = r;
  const history = expectHistory(sys, EXPECTED.commands);
  assert.equal(log32(sys, 0x00), 25, 'IRQ2 handler ran once per response (25)');
  assert.equal(history.length, 25);
  assert.equal(history[0].command, 'Init');
  assert.equal(history[0].stage, 'ack');
  assert.equal(history[0].name, 'Acknowledge');
  assert.equal(history[1].stage, 'second');
  assert.equal(history[1].name, 'Complete');
  assert.equal(history[2].bytes[0], 0x02, 'Getstat after Init: Motor on');
  assert.equal(history[3].bytes[0], 0x99, 'Test 20h fixed model bytes 99 02 01 C3');
  assert.equal(history[7].bytes.join(','), '2,0,0,3,2', 'Getparam after Setmode 00h + Setfilter 3,2');
  assert.equal(history[12].bytes.join(','), '3,16', 'GetTD(3) error 11h,10h');
  assert.equal(history[18].bytes.join(','), '0,2,2,2,1,1,8,0', 'GetlocL LBA2 header/subheader');
  assert.equal(history[19].bytes.join(','), '1,1,0,0,2,0,2,2', 'GetlocP LBA2 rel/abs');
  assert.equal(history[21].bytes.join(','), '2,0,32,0,83,67,69,69', 'GetID Mode2 SCEE');
  assert.equal(history[22].bytes.join(','), '2', 'Stop ACK stat 02h');
  assert.equal(history[23].bytes.join(','), '0', 'Stop Complete clears Motor');
  assert.equal(history[24].bytes.join(','), '0', 'Getstat after Stop: 00h');
  assert.equal(sys.cdrom.motorOn, false);
  assert.equal(sys.cdrom.mode, 0x00, 'Setmode 00h persisted');
  assert.equal(sys.cdrom.audioMuted, false, 'Demute cleared Mute flag');
  assert.equal(sys.cdrom.filterFile, 0x03);
  assert.equal(sys.cdrom.filterChannel, 0x02);
  assert.equal(sys.cdrom.reading, false);
  assert.equal(sys.cdrom.counters.commands, 21);
  assert.equal(sys.cdrom.counters.muteCommands, 1);
  assert.equal(sys.cdrom.counters.demuteCommands, 1);
  assert.equal(sys.cdrom.counters.unknownCommands, 0);
  assert.equal(sys.cdrom.counters.sectorsDelivered, 0);
  assert.equal(sys.cdrom.counters.ignoredBusyWrites, 0);
  assert.equal(hexColor(framebuffer, 0, 0), '94005a');
  assert.equal(sys.cpu.lastException.code, 0);
  assert.ok(sys.cpu.lastException.epc >= 0x80000080 && sys.cpu.lastException.epc < 0x8001f000);
  // Negative: the second response is not OR-ed with the first; it is posted after the ack.
  assert.notEqual(history[0].bytes.join(','), '2,2');
  assert.equal(history[0].type, 3);
  assert.equal(history[1].type, 2);
});

test('Round 41 PSX program cdrom-commands negative: Mode1 metadata returns GetID type 00h and a different image/log', () => {
  const r = runProgram('cdrom-commands.hex', { discType: 'mode1' });
  const { sys, framebuffer } = r;
  const flat = flattenHistory(sys.cdrom.responseHistory);
  const logged = flat.map((_, index) => sys.bus.read8(LOG_START + index));
  assert.deepEqual(logged, flat);
  assert.equal(log32(sys, 0x04), 0x600d);
  const idSecond = sys.cdrom.responseHistory[21];
  assert.equal(idSecond.type, 2);
  assert.equal(bytesToHex(idSecond.bytes), '0200000053434545', 'Mode1 GetID type byte is 00h');
  const mode2Flat = flattenHistory(parseHistoryText(EXPECTED.commands).map(([type, bytes]) => ({ type, bytes })));
  assert.notDeepEqual(flat, mode2Flat, 'log differs from the Mode2 run at the GetID type byte');
  // Framebuffer colour depends on IRQ count/log length/first byte only; both runs have the same shape.
  assert.equal(sha256(framebuffer), GOLDEN_HASHES['cdrom-commands.hex']);
  assert.equal(sys.cdrom.responseHistory.length, 25);
  assert.equal(sys.cdrom.responseHistory.filter((event) => event.type === 5).length, 1, 'only GetTD(3) error');
});

test('Round 41 PSX program cdrom-read-mode1: 2048 bytes from LBA0, sector golden hash, 2 DataReady IRQs, Pause', () => {
  const r = runProgram('cdrom-read-mode1.hex');
  const { sys, framebuffer } = r;
  const history = expectHistory(sys, EXPECTED.mode1);
  assert.equal(log32(sys, 0x00), 9, '9 response IRQ edges');
  const data = readRamBuffer(sys, 0x80030000, 2048);
  assert.equal(sha256(data), DATA_HASHES.mode1Data2048Lba0, '2048-byte sector data golden hash at 80030000h');
  const raw = new PsxCdImage(readFileSync(ROUND41_IMAGE_PATH), {
    tracks: ROUND41_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2',
  }).rawSector(0);
  assert.ok(data.equals(Buffer.from(raw.subarray(16, 16 + 2048))), 'copied bytes equal raw Mode1 data offset 16');
  assert.equal(data[0], 0x5d);
  assert.equal(data[2040], raw[16 + 2040]);
  const dataEvents = history.filter((event) => event.type === 1);
  assert.deepEqual(dataEvents.map((event) => event.sectorLba), [0, 1], 'one DataReady per delivered sector');
  assert.deepEqual(dataEvents.map((event) => bytesToHex(event.bytes)), ['22', '22']);
  assert.equal(dataEvents[0].sector.viewName, 'data-2048');
  assert.equal(dataEvents[0].sector.size, 2048);
  assert.equal(history[7].bytes[0], 0x22, 'Pause ACK still reports Read bit');
  assert.equal(sys.cdrom.counters.sectorsDelivered, 2, 'both LBA0 and LBA1 delivered; only LBA0 copied');
  assert.equal(sys.cdrom.counters.sectorsFiltered, 0);
  assert.equal(sys.cdrom.reading, false);
  assert.equal(sys.cdrom.paused, true);
  assert.equal(sys.cdrom.mode, 0x00);
  assert.equal(hexColor(framebuffer, 0, 0), '940010');
  // Negative: altered image data byte changes the copied data/hash, not the framebuffer/log.
  const altered = Buffer.from(buildRound41Image());
  altered[16] ^= 0xff; // first Mode1 payload byte at LBA0 offset 16
  const alt = runProgram('cdrom-read-mode1.hex', { imageBytes: altered });
  const altData = readRamBuffer(alt.sys, 0x80030000, 2048);
  assert.equal(altData[0], 0xa2, 'flipped image byte reaches RAM');
  assert.equal(sha256(altData), 'b791f3eff7d4ec562480c1e3eee6c9a3298f17432939a581ac8903c06663c537');
  assert.notEqual(sha256(altData), DATA_HASHES.mode1Data2048Lba0);
  assert.equal(sha256(alt.framebuffer), GOLDEN_HASHES['cdrom-read-mode1.hex'], 'framebuffer depends only on log/IRQ shape');
  assert.equal(alt.sys.cdrom.counters.sectorsDelivered, 2);
});

test('Round 41 PSX program cdrom-read-form2-whole: 2328 Form2, 2340 whole + header/subheader, XA filter, 3 sector hashes', () => {
  const r = runProgram('cdrom-read-form2-whole.hex');
  const { sys, framebuffer } = r;
  const history = expectHistory(sys, EXPECTED.form2Whole);
  assert.equal(log32(sys, 0x00), 24, '24 response IRQ edges');
  const image = new PsxCdImage(readFileSync(ROUND41_IMAGE_PATH), {
    tracks: ROUND41_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2',
  });
  const form2 = readRamBuffer(sys, 0x80030000, 2328);
  const whole = readRamBuffer(sys, 0x80031000, 2340);
  const lba7 = readRamBuffer(sys, 0x80032000, 2048);
  assert.equal(sha256(form2), DATA_HASHES.form2Data2328Lba4, 'Form2 2328-byte sector golden hash');
  assert.equal(sha256(whole), DATA_HASHES.whole2340Lba2, 'whole 2340-byte sector golden hash');
  assert.equal(sha256(lba7), DATA_HASHES.mode2Form1Data2048Lba7, 'LBA7 2048-byte sector golden hash');
  assert.ok(form2.equals(Buffer.from(image.rawSector(4).subarray(24, 24 + 2328))));
  assert.ok(whole.equals(Buffer.from(image.rawSector(2).subarray(12, 12 + 2340))));
  assert.ok(lba7.equals(Buffer.from(image.rawSector(7).subarray(24, 24 + 2048))));
  assert.equal(whole.subarray(0, 8).toString('hex'), '0002020201010800', 'header+subheader passed through at start');
  assert.equal(log32(sys, 0x20), 0x02020200, 'logged header word [00 02 02 02] as little-endian');
  assert.equal(log32(sys, 0x24), 0x00080101, 'logged subheader word [01 01 08 00]');
  const dataEvents = history.filter((event) => event.type === 1);
  assert.deepEqual(dataEvents.map((event) => event.sectorLba), [4, 5, 2, 3, 7, 8],
    'LBA6 realtime XA filtered; LBA7 non-realtime delivered; one DataReady per delivered sector');
  assert.equal(dataEvents[0].sector.viewName, 'form2-2328');
  assert.equal(dataEvents[0].sector.size, 2328);
  assert.equal(dataEvents[0].sector.idError, false);
  assert.equal(dataEvents[1].sector.viewName, 'form2-2328');
  assert.equal(dataEvents[2].sector.viewName, 'whole-2340');
  assert.equal(dataEvents[2].sector.size, 2340);
  assert.equal(dataEvents[2].sector.mode, 2);
  assert.equal(dataEvents[2].sector.form, 1);
  assert.equal(dataEvents[4].sector.viewName, 'data-2048');
  assert.equal(dataEvents[4].sector.file, 3);
  assert.equal(dataEvents[4].sector.channel, 1);
  assert.equal(sys.cdrom.counters.sectorsDelivered, 6);
  assert.equal(sys.cdrom.counters.sectorsFiltered, 1, 'XA realtime LBA6 rejected by filter mismatch');
  assert.equal(sys.cdrom.counters.xaAdpcmStubSectors, 0);
  assert.equal(sys.cdrom.filterFile, 0x03);
  assert.equal(sys.cdrom.filterChannel, 0x02);
  assert.equal(sys.cdrom.mode, 0x08, 'last Setmode was 08h (XA filter)');
  assert.equal(sys.cdrom.reading, false);
  assert.equal(sys.cdrom.paused, true);
  assert.equal(hexColor(framebuffer, 0, 0), '840031');
});

test('Round 41 PSX program cdrom-error-paths: exact INT5 error responses and second-error bytes', () => {
  const r = runProgram('cdrom-error-paths.hex');
  const { sys, framebuffer } = r;
  const history = expectHistory(sys, EXPECTED.errors);
  assert.equal(log32(sys, 0x00), 23, '23 response IRQ edges');
  assert.equal(history[2].bytes.join(','), '3,64', 'unknown command 11h,40h');
  assert.equal(history[2].command, 'Unknown');
  assert.equal(history[3].bytes.join(','), '3,32', 'Test wrong parameter count 11h,20h');
  assert.equal(history[4].bytes.join(','), '3,16', 'unsupported Test subfunction 11h,10h');
  assert.equal(history[10].bytes.join(','), '6,16', 'SeekL beyond end second error 06h,10h');
  assert.equal(history[13].bytes.join(','), '6,4', 'SeekL audio without CDDA second error 06h,04h');
  assert.equal(history[16].bytes.join(','), '6,4', 'ReadN audio without CDDA second error 06h,04h');
  assert.equal(history[17].bytes.join(','), '3,128', 'GetlocL without data sector 11h,80h');
  assert.equal(history[18].bytes.join(','), '3,16', 'GetTD invalid track 11h,10h');
  assert.equal(history[19].bytes.join(','), '3,32', 'GetTN wrong parameter count 11h,20h');
  assert.equal(history[20].bytes.join(','), '2', 'Stop ACK 02h');
  assert.equal(history[21].bytes.join(','), '0', 'Stop Complete 00h');
  assert.equal(history[22].bytes.join(','), '0', 'Getstat after Stop 00h');
  assert.equal(sys.cdrom.counters.unknownCommands, 1);
  assert.equal(sys.cdrom.motorOn, false);
  assert.equal(sys.cdrom.mode, 0x20);
  assert.equal(sys.cdrom.seeking, null);
  assert.equal(sys.cdrom.reading, false);
  assert.equal(sys.cdrom.image.sectorCount, 90, 'disc stays loaded after errors');
  assert.equal(hexColor(framebuffer, 0, 0), '730039');
  // Negative: a second error response has its own status byte (06h), not the first error bit 01h.
  assert.notEqual(history[10].bytes[0], 0x03);
  assert.equal(history[10].type, 5);
  assert.equal(history[10].stage, 'second');
});
