import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { PsxCdImage, PSX_CD_RAW_SECTOR_SIZE } from '../../systems/psx/CdImage.js';
import {
  verifySectorEdcEcc,
  generateSectorEdcEcc,
  verifySubchannelQ,
  subchannelQCrc,
  buildSubchannelQ,
  subchannelLocPBytes,
} from '../../systems/psx/CdErrorCorrection.js';
import { CDROM_NOT_MODELLED, CDROM_RING_SECTORS } from '../../systems/psx/Cdrom.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import { GPU_FRAMEBUFFER_WIDTH } from '../../systems/psx/Gpu.js';
import {
  ROUND49_TEST_SOURCES,
  ROUND49_OUT_DIR,
  buildRound49TestBinaries,
} from '../../systems/psx/tools/psx-round49-test-bins.js';
import {
  ROUND49_IMAGE_PATH,
  ROUND49_IMAGE_BYTES,
  ROUND49_IMAGE_SECTOR_COUNT,
  ROUND49_IMAGE_TRACKS,
  ROUND49_LBA,
  buildRound49Image,
  round49Lba0WordSum,
} from '../../systems/psx/tools/psx-r49-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG = 0x8001f000;
const imageBytes = readFileSync(ROUND49_IMAGE_PATH);
const IMAGE_OPTIONS = { tracks: ROUND49_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2' };

const GOLDEN = {
  'edcecc-error.hex': {
    fbHash: '88e695d32a3092d31fdf998b1e360069484b8ba2a69cf0775b7f215b0f0dc9d9',
    color: '524231',
  },
  'subchannel-q.hex': {
    fbHash: 'c4e54ccfc092fb00bc898829a3428476bd64f4beebb9c7f071b79785a0d08072',
    color: '635242',
  },
  'ring-overflow.hex': {
    fbHash: 'ee3857d61ad7db88aa7480a0551662c9fb75783ba529fb8a9be66b9f7d83ffe9',
    color: '736352',
  },
  'dma3.hex': {
    fbHash: 'f5e36c7a2c40fe803e2e55355f4fb345d305c8a73a61b81e92192f56c64b44e5',
    color: '847363',
  },
  'dma4-timing.hex': {
    fbHash: '58bd9ed3bca6daaf011837a6695fd2858cf24677381bafbd7478c38f012856f2',
    color: '948473',
  },
};

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function hexColor(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return ((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]).toString(16).padStart(6, '0');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG + offset) >>> 0;
}

function runProgram(file, maxSteps = 500000) {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, file), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
  sys.cdrom.loadImage(readFileSync(ROUND49_IMAGE_PATH), IMAGE_OPTIONS);
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps++;
  }
  assert.ok(sys.isSelfJump(), `${file} reaches halt loop (steps=${steps})`);
  const exc = sys.cpu.lastException;
  assert.ok(exc === null || exc.code === 0, `${file} no non-interrupt CPU exception`);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  return { sys, steps, framebuffer };
}

test('Round 49 programs and image: five hex files match the generator; image matches the synthetic build', () => {
  assert.equal(ROUND49_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(ROUND49_TEST_SOURCES).sort();
  assert.deepEqual(expected, ['dma3.hex', 'dma4-timing.hex', 'edcecc-error.hex', 'ring-overflow.hex', 'subchannel-q.hex']);
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')).sort();
  for (const name of expected) assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  const built = buildRound49TestBinaries();
  assert.deepEqual(Object.keys(built).sort(), expected);
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-round49-test-bins.js)`,
    );
  }
  assert.equal(imageBytes.length, ROUND49_IMAGE_BYTES);
  assert.equal(imageBytes.length, ROUND49_IMAGE_SECTOR_COUNT * PSX_CD_RAW_SECTOR_SIZE);
  assert.ok(imageBytes.equals(Buffer.from(buildRound49Image())), 'checked-in image equals buildRound49Image()');
});

test('Round 49 EDC/ECC: valid Mode 1/Form 1/Form 2 sectors pass; one flipped payload byte fails EDC and ECC; error flag only on that sector', () => {
  const image = new PsxCdImage(imageBytes, IMAGE_OPTIONS);
  for (const lba of [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
    const info = image.sectorInfo(lba);
    assert.equal(info.edcOk, true, `LBA${lba} EDC valid`);
    assert.equal(info.eccOk, true, `LBA${lba} ECC valid`);
  }
  const broken = image.sectorInfo(ROUND49_LBA.CORRUPT);
  assert.equal(broken.edcOk, false, 'flipped payload invalidates EDC');
  assert.equal(broken.eccOk, false, 'flipped payload invalidates ECC P/Q');
  assert.equal(image.verifySector(ROUND49_LBA.CORRUPT).edcOk, false);
  assert.equal(image.verifySector(0).edcOk, true);
  assert.equal(image.verifySector(ROUND49_LBA.CDDA_START), null, 'audio sectors have no EDC/ECC');

  // Generator roundtrip: Mode 1 and Form 1 sectors generated here verify clean.
  const sector = Uint8Array.from(image.rawSector(0));
  generateSectorEdcEcc(sector);
  const clean = verifySectorEdcEcc(sector);
  assert.equal(clean.edcOk, true);
  assert.equal(clean.eccOk, true);
  assert.equal(clean.dataError, false);
  sector[16 + 10] ^= 0x01;
  const bad = verifySectorEdcEcc(sector);
  assert.equal(bad.edcOk, false);
  assert.equal(bad.eccOk, false);

  const r = runProgram('edcecc-error.hex');
  assert.equal(log32(r.sys, 0x00), 1, 'edcecc-error pass word');
  assert.equal(log32(r.sys, 0x04), 0x600d, 'marker 600Dh');
  assert.equal(log32(r.sys, 0x08), 1, 'DataReady IRQ type');
  assert.equal(log32(r.sys, 0x0c), 0x22, 'valid LBA0 DataReady status: reading+motor, no error bit');
  assert.equal(log32(r.sys, 0x10), 0x01000200, 'GetlocL LBA0 header [00 02 00 01]');
  assert.equal(log32(r.sys, 0x14), 0, 'GetlocL LBA0 subheader zeros (Mode 1)');
  assert.equal(log32(r.sys, 0x1c), 1, 'second DataReady IRQ type');
  assert.equal(log32(r.sys, 0x20), 0x23, 'corrupt LBA5 DataReady status: ERROR bit0 set');
  assert.equal(log32(r.sys, 0x24), 0x01050200, 'GetlocL LBA5 header [00 02 05 01]');
  assert.equal(log32(r.sys, 0x28), 0, 'GetlocL LBA5 subheader zeros');
  assert.equal(r.sys.cdrom.counters.edcErrors, 1);
  assert.equal(r.sys.cdrom.counters.eccErrors, 1);
  assert.equal(r.sys.cdrom.counters.sectorDataErrors, 1);
  assert.equal(r.sys.cdrom.counters.sectorsDelivered, 2);
  assert.equal(hexColor(r.framebuffer, 0, 0), '524231');
  assert.equal(sha256(r.framebuffer), GOLDEN['edcecc-error.hex'].fbHash);
  assert.equal(r.sys.gpu.pending, null);
  assert.equal(r.sys.gpu.unsupportedCommands.size, 0);
});

test('Round 49 subchannel Q: 12-byte Q with control/ADR, track, index, relative+absolute MSF and CRC-16; GetlocP returns Q bytes 1..8', () => {
  const image = new PsxCdImage(imageBytes, IMAGE_OPTIONS);
  const q0 = image.subchannelQ(0);
  assert.equal(q0.bytes.length, 12);
  assert.equal(q0.bytes[0], 0x41, 'data track control/ADR 41h');
  assert.equal(q0.bytes[1], 0x01, 'track 1 BCD');
  assert.equal(q0.bytes[2], 0x01, 'index 1 BCD');
  assert.deepEqual(Array.from(q0.bytes.subarray(3, 6)), [0x00, 0x00, 0x00], 'relative 00:00:00');
  assert.deepEqual(Array.from(q0.bytes.subarray(6, 9)), [0x00, 0x02, 0x00], 'absolute 00:02:00');
  assert.equal(q0.bytes[11], 0, 'last Q byte zero');
  assert.equal(q0.crcOk, true);
  assert.equal(verifySubchannelQ(q0.bytes), true);
  assert.equal(subchannelQCrc(q0.bytes) >>> 0, ((q0.bytes[9] << 8) | q0.bytes[10]) >>> 0, 'CRC big-endian in bytes 9/10');

  const q6 = image.subchannelQ(6);
  assert.equal(q6.crcOk, true);
  const locP6 = image.locPBytes(6);
  assert.deepEqual(locP6.bytes, [1, 1, 0, 0, 6, 0, 2, 6], 'GetlocP: track1/index1/rel 00:00:06/abs 00:02:06');
  assert.deepEqual(Array.from(locP6.bytes), Array.from(subchannelLocPBytes(q6.bytes)), 'GetlocP is Q bytes 1..8');
  assert.equal(locP6.subchannelCrcOk, true);

  const audioQ = image.subchannelQ(ROUND49_LBA.CDDA_START);
  assert.equal(audioQ.bytes[0], 0x01, 'audio track control/ADR 01h');
  assert.equal(audioQ.bytes[1], 0x02, 'track 2 BCD');
  assert.equal(audioQ.crcOk, true);
  assert.deepEqual(Array.from(audioQ.bytes.subarray(6, 9)), [0x00, 0x02, 0x16], 'absolute LBA16 BCD 00:02:16');

  // Corrupt Q payload -> CRC-16 mismatch.
  const corrupted = Uint8Array.from(q6.bytes);
  corrupted[4] ^= 0x01;
  assert.equal(verifySubchannelQ(corrupted), false, 'flipped Q byte fails CRC');
  const rebuilt = buildSubchannelQ({
    controlAdr: 0x41, trackNumberBcd: 0x01, indexBcd: 0x01,
    relativeBcd: [0, 0, 6], absoluteBcd: [0, 2, 6],
  });
  assert.deepEqual(Array.from(rebuilt), Array.from(q6.bytes));

  const r = runProgram('subchannel-q.hex');
  assert.equal(log32(r.sys, 0x00), 1, 'subchannel-q pass word');
  assert.equal(log32(r.sys, 0x04), 0x600d, 'marker 600Dh');
  assert.equal(log32(r.sys, 0x08), 1, 'DataReady IRQ type');
  assert.equal(log32(r.sys, 0x10), 0x00000101, 'GetlocP bytes [01 01 00 00]');
  assert.equal(log32(r.sys, 0x14), 0x06020006, 'GetlocP bytes [06 00 02 06]');
  assert.equal(log32(r.sys, 0x18), 0x02060200, 'GetlocL header [00 02 06 02]');
  assert.equal(log32(r.sys, 0x1c), 0x00080101, 'GetlocL subheader [01 01 08 00]');
  assert.equal(r.sys.cdrom.counters.subchannelQCrcErrors, 0);
  assert.equal(hexColor(r.framebuffer, 0, 0), '635242');
  assert.equal(sha256(r.framebuffer), GOLDEN['subchannel-q.hex'].fbHash);
});

test('Round 49 8-sector read-ahead ring: overrun drops oldest unread sector, buffer/overrun counters, BFRD reload/mid-sector and mode-switch flush', () => {
  assert.equal(CDROM_RING_SECTORS, 8);
  const r = runProgram('ring-overflow.hex');
  assert.equal(log32(r.sys, 0x00), 1, 'ring-overflow pass word');
  assert.equal(log32(r.sys, 0x04), 0x600d, 'marker 600Dh');
  assert.equal(log32(r.sys, 0x0c), 0x22, 'first DataReady status LBA0');
  assert.equal(log32(r.sys, 0x10), 1, 'pending DataReady type before overrun ack');
  assert.equal(log32(r.sys, 0x14), 1, 'overrun ring presents DataReady');
  assert.equal(log32(r.sys, 0x18), 0x22, 'overrun DataReady status');
  assert.equal(log32(r.sys, 0x20), 0x02070200, 'GetlocL after overrun: LBA7 header [00 02 07 02], LBA1 skipped');
  assert.equal(log32(r.sys, 0x24), 0x00080101, 'GetlocL subheader [01 01 08 00]');
  assert.ok(r.sys.cdrom.counters.ringOverruns >= 1, 'ring overrun counted');
  assert.ok(r.sys.cdrom.counters.ringSectorsSkipped >= 1, 'skipped sectors counted');
  assert.ok(r.sys.cdrom.counters.ringSectorsBuffered >= 10, 'read-ahead buffered more than the ring size');
  assert.equal(r.sys.cdrom.counters.sectorsDelivered, 3, 'LBA0, pending LBA1, then post-overrun LBA7');
  assert.equal(hexColor(r.framebuffer, 0, 0), '736352');
  assert.equal(sha256(r.framebuffer), GOLDEN['ring-overflow.hex'].fbHash);

  // BFRD double-read: second BFRD mid-sector is ignored (counted), after the last byte it reloads the same sector.
  const sys = new PsxSystem({ rewind: false });
  sys.cdrom.loadImage(readFileSync(ROUND49_IMAGE_PATH), IMAGE_OPTIONS);
  const cd = sys.cdrom;
  const clearIrq = () => { cd.write8(0, 1); cd.write8(3, 7); cd.write8(0, 0); };
  const send = (cmd, params = []) => {
    cd.write8(0, 0);
    for (const p of params) cd.write8(2, p);
    cd.write8(0, 0);
    cd.write8(1, cmd);
  };
  const simple = (cmd, params = []) => { send(cmd, params); cd.tick(130); clearIrq(); };
  simple(0x0a); // Init ACK
  cd.tick(300); clearIrq(); // Init Complete
  simple(0x0e, [0]); // Setmode 0 (2048-byte view)
  simple(0x02, [0, 2, 0]); // Setloc LBA0 ACK
  cd.tick(300); clearIrq(); // Setloc Complete
  send(0x06); // ReadN
  cd.tick(130); clearIrq(); // ReadN ACK
  cd.tick(400);
  assert.equal(cd.irqType, 1, 'DataReady before BFRD');
  cd.write8(0, 0); cd.write8(3, 0x80); // BFRD=1
  assert.equal(cd.counters.bfrdReloads, 1);
  assert.equal(cd.dataActive.meta.lba, 0);
  cd.write8(0, 0); cd.write8(3, 0x80); // mid-sector BFRD ignored
  assert.equal(cd.counters.bfrdMidSectorWrites, 1);
  assert.equal(cd.counters.bfrdReloads, 1);
  for (let i = 0; i < 2048; i++) cd.read8(2);
  cd.write8(0, 0); cd.write8(3, 0x80); // BFRD after last byte reloads same sector
  assert.equal(cd.counters.bfrdReloads, 2);
  assert.equal(cd.dataActive.pos, 0);
  assert.equal(cd.dataActive.meta.lba, 0);

  // Mode switch flushes the prefetched ring but re-reads the earliest buffered LBA.
  cd.tick(600); clearIrq(); // let the ring prefetch the next sector
  assert.ok(cd.sectorRing.length > 0, 'ring has buffered sectors before mode switch');
  const beforeFlush = cd.counters.ringFlushes;
  send(0x0e, [0x10]);
  cd.tick(130); clearIrq(); cd.tick(130);
  assert.equal(cd.counters.ringFlushes, beforeFlush + 1, 'Setmode flush counted');
  assert.match(CDROM_NOT_MODELLED.join(' '), /8-sector read-ahead ring/);
});

test('Round 49 DMA3: CD FIFO -> RAM block transfer, wait for BFRD/DRQSTS, MADR/BCR/DICR and copied payload checksum', () => {
  const r = runProgram('dma3.hex');
  assert.equal(log32(r.sys, 0x00), 1, 'dma3 pass word');
  assert.equal(log32(r.sys, 0x04), 0x600d, 'marker 600Dh');
  assert.equal(log32(r.sys, 0x10), 0x01000200, 'CHCR3 before BFRD: START still set while FIFO is empty');
  assert.equal(log32(r.sys, 0x14), 0x00000200, 'CHCR3 after BFRD: START cleared');
  assert.equal(log32(r.sys, 0x18), 0x00030800, 'MADR3 advanced by 512 words');
  assert.equal(log32(r.sys, 0x1c), 0x00000100, 'BCR3 after 2 blocks: BS=256, BA=0');
  assert.equal(log32(r.sys, 0x20), 0x88880000, 'DICR channel-3 flag + master flag');
  assert.equal(log32(r.sys, 0x24), round49Lba0WordSum(), 'captured 512-word checksum');
  assert.equal(log32(r.sys, 0x28), round49Lba0WordSum(), 'expected generator checksum');
  assert.equal(r.sys.dma.counters.cdromWords, 512);
  assert.equal(r.sys.dma.counters.cdromBlocks, 2);
  assert.equal(r.sys.dma.counters.cdromTransfers, 1);
  assert.equal(r.sys.dma.waitingForCdrom, false);
  const view = new PsxCdImage(imageBytes, IMAGE_OPTIONS).rawSector(0).subarray(16, 16 + 2048);
  for (const i of [0, 1, 127, 128, 255, 256, 511]) {
    assert.equal(
      r.sys.bus.readRam32(0x30000 + i * 4) >>> 0,
      (view[i * 4] | (view[i * 4 + 1] << 8) | (view[i * 4 + 2] << 16) | (view[i * 4 + 3] << 24)) >>> 0,
      `RAM word ${i} matches LBA0 view`,
    );
  }
  assert.equal(hexColor(r.framebuffer, 0, 0), '847363');
  assert.equal(sha256(r.framebuffer), GOLDEN['dma3.hex'].fbHash);
});

test('Round 49 DMA4 timing: not immediate, block overhead/word cycles, CPU bus conflict, request mode and readback', () => {
  const r = runProgram('dma4-timing.hex');
  assert.equal(log32(r.sys, 0x00), 1, 'dma4-timing pass word');
  assert.equal(log32(r.sys, 0x04), 0x600d, 'marker 600Dh');
  assert.equal(log32(r.sys, 0x08), 0x01000201, 'CHCR4 immediately after start still has START set');
  assert.equal(log32(r.sys, 0x0c), 0x11223344, 'CPU RAM read during DMA4 returns source word');
  assert.equal(log32(r.sys, 0x10), 0x00000201, 'CHCR4 after completion: START cleared');
  assert.equal(log32(r.sys, 0x14), 0x00021020, 'MADR4 advanced by 8 words');
  assert.equal(log32(r.sys, 0x18), 4, 'BCR4 after 2 blocks: BS=4, BA=0');
  assert.equal(log32(r.sys, 0x1c), 0, 'no mismatch on DMA4 burst readback');
  const dma = r.sys.dma;
  assert.equal(dma.counters.spuTransfers, 2, 'one block write + one burst readback');
  assert.equal(dma.counters.spuWords, 16);
  assert.equal(dma.counters.spuBlocks, 3, '2 write blocks + 1 burst block');
  assert.equal(dma.counters.spuCycles, 102, '16 + 8*4 write cycles + 16 + 8*4 read cycles + 3 conflicts*2? total 102');
  assert.ok(dma.counters.spuBusConflicts >= 1, 'CPU RAM accesses during the transfer extend DMA4 and increment conflicts');
  assert.equal(dma.read32(0x48) & 0x01000000, 0, 'DMA4 idle after readback');
  assert.equal(hexColor(r.framebuffer, 0, 0), '948473');
  assert.equal(sha256(r.framebuffer), GOLDEN['dma4-timing.hex'].fbHash);

  // Direct timing check: 4 words in request mode need 16 overhead + 4*4 = 32 cycles, not instant.
  const sys = new PsxSystem({ rewind: false });
  const spu = sys.spu;
  const d = sys.dma;
  d.write32(0x70, 0x076d4321);
  for (let i = 0; i < 4; i++) sys.bus.writeRam32(0x2000 + i * 4, 0x1000 + i);
  spu.write16(0x1a6, 0x300);
  spu.write16(0x1aa, 0xc021);
  d.write32(0x40, 0x2000);
  d.write32(0x44, 0x00010004);
  d.write32(0x48, 0x01000201);
  assert.equal(d.read32(0x48) & 0x01000000, 0x01000000, 'not finished at write time');
  d.tick(31);
  assert.equal(d.counters.spuWords, 3, '31 cycles transfer 3 words; the 4th needs 16+4*4=32');
  d.tick(1);
  assert.equal(d.counters.spuWords, 4, '32 cycles complete the 4-word request-mode block');
  assert.equal(d.counters.spuBlocks, 1);
  assert.equal(spu.readRam16(0x1800), 0x1000 & 0xffff);
  assert.equal(spu.readRam16(0x180c), 0x1003 & 0xffff);

  // Request-mode per-slice DICR flag with mask: BS=1 word x BA=2 sets ch4 flag at each block boundary.
  d.write32(0x74, 0x00900000);
  d.write32(0x40, 0x2000);
  d.write32(0x44, 0x00020001);
  d.write32(0x48, 0x01000201);
  d.tick(16);
  assert.equal(d.dicr & (1 << 28), 0, 'no per-slice flag before any block completed');
  d.write32(0x74, 0x10900000); // clear stale ch4 flag
  d.tick(4);
  assert.notEqual(d.dicr & (1 << 28), 0, 'per-slice flag set after first block (BS=1)');
  assert.equal(d.counters.spuWords, 5);
  d.tick(100);
  assert.equal(d.counters.spuBlocks, 3);
  assert.equal(d.counters.spuWords, 6);
});
