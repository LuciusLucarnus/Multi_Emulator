import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import {
  MemoryCard,
  MEMORY_CARD_SIZE,
  MEMORY_CARD_SECTOR_SIZE,
  MEMORY_CARD_SECTOR_COUNT,
  MEMORY_CARD_ADDRESS,
  MEMORY_CARD_READ,
  MEMORY_CARD_WRITE,
  MEMORY_CARD_GET_ID,
  MEMORY_CARD_FLAG_NEW,
  MEMORY_CARD_GOOD,
  MEMORY_CARD_BAD_CHECKSUM,
  MEMORY_CARD_BAD_SECTOR,
  MEMORY_CARD_ID_BYTES,
  MEMORY_CARD_NOT_MODELLED,
} from '../../systems/psx/MemoryCard.js';
import { GPU_FRAMEBUFFER_WIDTH } from '../../systems/psx/Gpu.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND50_MARKER_VALUE,
  ROUND50_MEMCARD,
  round50MemcardPattern,
} from '../../systems/psx/tools/psx-round50-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG = 0x8001f000;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG + offset) >>> 0;
}

function runProgram(file, maxSteps = 900000) {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, file), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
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

function exchangeMany(card, bytes) {
  return bytes.map((byte) => card.exchange(byte));
}

test('Round 50 MemoryCard: 128 KiB, GetID, sector read/write checksum, bad checksum/sector responses and ID flag', () => {
  assert.equal(MEMORY_CARD_SIZE, 128 * 1024);
  assert.equal(MEMORY_CARD_SECTOR_SIZE, 128);
  assert.equal(MEMORY_CARD_SECTOR_COUNT, 1024);

  const card = new MemoryCard();
  assert.equal(card.flag, MEMORY_CARD_FLAG_NEW);
  assert.equal(card.sector(1023).length, 128);
  assert.equal(card.sector(1024), null);
  assert.equal(card.readSector(1024), null);
  assert.equal(card.writeSector(1024, new Uint8Array(128)), false);

  // Get ID: 81 53, two dummy bytes, 8 ID bytes, last byte without /ACK.
  card.resetSession();
  const id = exchangeMany(card, [MEMORY_CARD_ADDRESS, MEMORY_CARD_GET_ID, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(id[0].response, 0xff);
  assert.equal(id[1].response, MEMORY_CARD_FLAG_NEW);
  assert.equal(id[2].response, 0x5a);
  assert.equal(id[3].response, 0x5d);
  assert.equal(Array.from(id.slice(2, 10), (entry) => entry.response).join(','), Array.from(MEMORY_CARD_ID_BYTES).join(','));
  assert.equal(id[9].ack, false, 'last ID byte ends transfer without /ACK');
  assert.equal(card.counters.getIds, 1);

  // Write sector 0x0100 (new card flag clears to 00h), then read it back.
  const pattern = Uint8Array.from({ length: 128 }, (_, i) => (i * 7 + 3) & 0xff);
  const checksum = card.sectorChecksum(0x0100, pattern);
  card.resetSession();
  const write = exchangeMany(card, [
    MEMORY_CARD_ADDRESS, MEMORY_CARD_WRITE, 0, 0, 0x01, 0x00,
    ...pattern, checksum, 0, 0, 0,
  ]);
  assert.equal(write[1].response, MEMORY_CARD_FLAG_NEW, 'write ACK carries flag 08h');
  assert.equal(write[write.length - 1].response, MEMORY_CARD_GOOD);
  assert.equal(write[write.length - 1].ack, false);
  assert.equal(card.flag, 0);
  assert.deepEqual(Array.from(card.readSector(0x0100)), Array.from(pattern));
  assert.equal(card.counters.writes, 1);

  card.resetSession();
  const read = exchangeMany(card, [
    MEMORY_CARD_ADDRESS, MEMORY_CARD_READ, 0, 0, 0x01, 0x00,
    0, 0, 0, 0, ...new Array(128).fill(0), 0, 0,
  ]);
  assert.equal(read[3].response, 0x5d, 'second dummy returns ID2 5Dh');
  assert.equal(read[4].response, 0x00, 'address MSB pre-reply');
  assert.equal(read[5].response, 0x01, 'address LSB pre-reply is address MSB');
  assert.equal(read[6].response, 0x5c, 'ACK1');
  assert.equal(read[7].response, 0x5d, 'ACK2');
  assert.equal(read[8].response, 0x01, 'confirmed address MSB');
  assert.equal(read[9].response, 0x00, 'confirmed address LSB');
  assert.deepEqual(Array.from(read.slice(10, 138), (entry) => entry.response), Array.from(pattern));
  assert.equal(read[138].response, checksum);
  assert.equal(read[139].response, MEMORY_CARD_GOOD);
  assert.equal(read[139].ack, false);

  // Wrong checksum -> end 4Eh, data unchanged, error counted.
  const bad = new Uint8Array(128).fill(0xaa);
  card.resetSession();
  const badWrite = exchangeMany(card, [
    MEMORY_CARD_ADDRESS, MEMORY_CARD_WRITE, 0, 0, 0x02, 0x00,
    ...bad, (card.sectorChecksum(0x0200, bad) ^ 0xff) & 0xff, 0, 0, 0,
  ]);
  assert.equal(badWrite[badWrite.length - 1].response, MEMORY_CARD_BAD_CHECKSUM);
  assert.equal(card.counters.checksumErrors, 1);
  assert.deepEqual(Array.from(card.readSector(0x0200)), new Array(128).fill(0));

  // Out-of-range sector -> lower address byte FFh, no ACK, end FFh, badSectors++.
  const huge = new Uint8Array(128).fill(0x11);
  card.resetSession();
  const hugeWrite = exchangeMany(card, [
    MEMORY_CARD_ADDRESS, MEMORY_CARD_WRITE, 0, 0, 0x04, 0x00,
    ...huge, card.sectorChecksum(0x0400, huge), 0, 0, 0,
  ]);
  assert.equal(hugeWrite[hugeWrite.length - 1].response, MEMORY_CARD_BAD_SECTOR);
  assert.equal(card.counters.badSectors, 1);
  assert.ok(MEMORY_CARD_NOT_MODELLED.some((line) => /128 KiB/.test(line) || /write-protect/.test(line)));

  // Save/load keeps flag, data, counters and sparse representation.
  const saved = card.saveState();
  const restored = new MemoryCard();
  assert.equal(restored.loadState(saved), restored);
  assert.equal(restored.flag, 0);
  assert.deepEqual(Array.from(restored.readSector(0x0100)), Array.from(pattern));
  assert.deepEqual(restored.counters, card.counters);
  assert.equal(Array.isArray(saved.pages), true);
});

test('Round 50 memcard-roundtrip.hex: port 1 write/read roundtrip, port 2 missing card FFh without /ACK, framebuffer golden', () => {
  const pattern = round50MemcardPattern();
  assert.equal(pattern.checksum, 0x90);
  const { sys, framebuffer } = runProgram('memcard-roundtrip.hex');
  assert.equal(log32(sys, 0x00), 1, 'memcard-roundtrip pass word');
  assert.equal(log32(sys, 0x04), ROUND50_MARKER_VALUE);
  assert.equal(log32(sys, 0x08), MEMORY_CARD_FLAG_NEW, 'flag before first write');
  assert.equal(log32(sys, 0x0c), 0, 'response mismatches during write (0)');
  assert.equal(log32(sys, 0x10), pattern.checksum, 'XOR checksum');
  assert.equal(log32(sys, 0x14), MEMORY_CARD_GOOD, 'write end byte 47h');
  assert.equal(log32(sys, 0x18), 0x00, 'flag after successful write');
  assert.equal(log32(sys, 0x1c), MEMORY_CARD_GOOD, 'read end byte 47h');
  assert.equal(log32(sys, 0x20), 0xff, 'missing card on port 2 returns FFh');
  assert.equal(log32(sys, 0x24), 0x05, 'JOY_STAT after missing transfer: DSR (/ACK) bit 7 clear');
  assert.equal(log32(sys, 0x28), 0, 'payload compare mismatches');
  assert.equal(log32(sys, 0x2c), 0);

  const cards = sys.sio.cards;
  assert.ok(cards[0] instanceof MemoryCard);
  assert.equal(cards[1], null);
  const card = cards[0];
  assert.equal(card.flag, 0);
  assert.equal(ROUND50_MEMCARD.sector, 0x0010);
  assert.deepEqual(Array.from(card.readSector(ROUND50_MEMCARD.sector)), pattern.bytes);
  assert.equal(card.sectorChecksum(ROUND50_MEMCARD.sector), pattern.checksum);
  assert.equal(card.counters.writes, 1);
  assert.equal(card.counters.reads, 1);
  assert.equal(card.counters.getIds, 2);
  assert.equal(card.counters.checksumErrors, 0);
  assert.equal(card.counters.badSectors, 0);
  assert.ok(sys.sio.cardMissing >= 1, 'port 2 accesses counted as missing-card responses');
  assert.ok(sys.sio.cardResponses >= 280, 'port 1 bytes answered by the card');
  assert.equal(sha256(framebuffer), 'ee3857d61ad7db88aa7480a0551662c9fb75783ba529fb8a9be66b9f7d83ffe9');
  const i = (100 * GPU_FRAMEBUFFER_WIDTH + 100) * 3;
  assert.equal(((framebuffer[i] << 16) | (framebuffer[i + 1] << 8) | framebuffer[i + 2]).toString(16).padStart(6, '0'), '736352');

  // Save-state stores card content in sio.state.cards and survives a roundtrip.
  const saved = sys.saveState();
  assert.equal(saved.version, 5);
  assert.equal(saved.blocks.sio.block, 'sio');
  assert.equal(saved.blocks.sio.state.cards.length, 2);
  assert.equal(saved.blocks.sio.state.cards[1], null);
  assert.equal(saved.blocks.sio.state.cards[0].flag, 0);
  assert.equal(saved.blocks.sio.state.sessionDevice, sys.sio.sessionDevice);
  const restored = new PsxSystem({ rewind: false });
  restored.loadState(saved);
  assert.deepEqual(Array.from(restored.sio.cards[0].readSector(ROUND50_MEMCARD.sector)), pattern.bytes);
  assert.deepEqual(restored.sio.cards[0].counters, card.counters);
  assert.equal(restored.sio.cards[1], null);
  assert.equal(restored.sio.cardMissing, sys.sio.cardMissing);
  assert.equal(restored.sio.cardResponses, sys.sio.cardResponses);
});
