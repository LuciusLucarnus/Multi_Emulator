import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PsxCache,
  Cache,
  PSX_ICACHE_SIZE,
  PSX_ICACHE_LINES,
  PSX_ICACHE_LINE_BYTES,
  PSX_ICACHE_WORDS,
  PSX_DCACHE_SIZE,
  PSX_DCACHE_LINES,
  PSX_DCACHE_WORDS,
  PSX_CACHE_CONTROL_START,
  PSX_CACHE_CONTROL_END,
  PSX_CACHE_CONTROL_ADDRESS,
  PSX_CACHE_CONTROL_RESET,
  PSX_CACHE_CONTROL_WRITE_MASK,
  PSX_CACHE_SAVE_STATE_BLOCK,
  PSX_CACHE_SAVE_STATE_VERSION,
  PSX_BIU,
  PSX_CACHE_ISOLATED_MODE,
} from '../../systems/psx/Cache.js';
import { PsxSystem } from '../../systems/psx/System.js';
import { PsxBus } from '../../systems/psx/Memory.js';
import { R3000A_COP0, R3000A_STATUS, R3000A_EXCEPTION } from '../../systems/psx/R3000A.js';

function makeDevice() {
  const data = new Uint8Array(0x20);
  const calls = { reads: 0, writes: 0 };
  const get = (offset) => data[offset] ?? 0;
  const set = (offset, value) => { if (offset < data.length) data[offset] = value & 0xff; };
  return {
    calls,
    data,
    read8(offset) { calls.reads++; return get(offset); },
    read16(offset) { calls.reads++; return (get(offset) | (get(offset + 1) << 8)) & 0xffff; },
    read32(offset) { calls.reads++; return (get(offset) | (get(offset + 1) << 8) | (get(offset + 2) << 16) | (get(offset + 3) << 24)) >>> 0; },
    write8(offset, address, value) { calls.writes++; set(offset, value); },
    write16(offset, address, value) { calls.writes++; set(offset, value); set(offset + 1, value >>> 8); },
    write32(offset, address, value) { calls.writes++; for (let i = 0; i < 4; i++) set(offset + i, value >>> (i * 8)); },
  };
}

test('Round 44 Cache exports and Cache-Control masks: sizes, BCC reset/mask, BIU getters and isolated modes', () => {
  assert.equal(Cache, PsxCache);
  assert.equal(PSX_ICACHE_SIZE, 0x1000);
  assert.equal(PSX_ICACHE_LINES, 256);
  assert.equal(PSX_ICACHE_LINE_BYTES, 16);
  assert.equal(PSX_ICACHE_WORDS, 1024);
  assert.equal(PSX_DCACHE_SIZE, 0x400);
  assert.equal(PSX_DCACHE_LINES, 256);
  assert.equal(PSX_DCACHE_WORDS, 256);
  assert.equal(PSX_CACHE_CONTROL_START, 0xfffe0000);
  assert.equal(PSX_CACHE_CONTROL_END, 0xfffe01ff);
  assert.equal(PSX_CACHE_CONTROL_ADDRESS, 0xfffe0130);
  assert.equal(PSX_CACHE_CONTROL_RESET, 0x0001e988);
  assert.equal(PSX_CACHE_CONTROL_WRITE_MASK, 0xfffffbbf);
  assert.equal(PSX_BIU.LOCK, 0x1);
  assert.equal(PSX_BIU.INV, 0x2);
  assert.equal(PSX_BIU.TAG, 0x4);
  assert.equal(PSX_BIU.RAM, 0x8);
  assert.equal(PSX_BIU.DS, 0x80);
  assert.equal(PSX_BIU.IS1, 0x800);
  assert.deepEqual(Object.values(PSX_CACHE_ISOLATED_MODE).sort(), ['d-cache', 'icache-data', 'icache-tag']);
  assert.equal(PSX_CACHE_SAVE_STATE_BLOCK, 'cache');
  assert.equal(PSX_CACHE_SAVE_STATE_VERSION, 1);

  const cache = new PsxCache();
  assert.equal(cache.readControl(), 0x0001e988);
  assert.equal(cache.ramEnabled, true);
  assert.equal(cache.scratchpadEnabled, true);
  assert.equal(cache.dcacheModeEnabled, false);
  assert.equal(cache.instructionCacheEnabled, true);
  assert.equal(cache.tagMode, false);
  assert.equal(cache.isolatedInstructionDataMode, true);
  assert.equal(cache.isolatedMode(), 'icache-data');
  assert.equal(cache.isIsolated(0x00010000), true);
  assert.equal(cache.isIsolated(0x00000000), false);
  cache.writeControl(0xffffffff);
  assert.equal(cache.readControl(), 0xfffffbbf, 'bits 6 and 10 are not writable');
  assert.equal(cache.readControl() & (0x40 | 0x400), 0);
  cache.writeControl(0x00000804);
  assert.equal(cache.tagMode, true);
  assert.equal(cache.isolatedMode(), 'icache-tag');
  cache.writeControl(0x00000080);
  assert.equal(cache.ramEnabled, false);
  assert.equal(cache.scratchpadEnabled, false);
  assert.equal(cache.dcacheModeEnabled, true);
  assert.equal(cache.instructionCacheEnabled, false);
  assert.equal(cache.isolatedMode(), 'd-cache');
  cache.writeControl(0);
  assert.equal(cache.ramEnabled, false);
  assert.equal(cache.dcacheModeEnabled, false);
  assert.equal(cache.instructionCacheEnabled, false);
  cache.writeControl(0x00000040 | 0x00000400);
  assert.equal(cache.readControl(), 0, 'unused bits 6/10 are dropped');
  cache.reset();
  assert.equal(cache.readControl(), 0x0001e988);
});

test('Round 44 I-cache fill: IBLKSZ=0 partial word fills, valid bits, hits, tag replacement and debug flush', () => {
  const cache = new PsxCache();
  cache.writeControl(0); // IS1=0 (disabled), IBLKSZ=0
  const peeked = [];
  const peek = (physical) => {
    peeked.push(physical);
    return (0xa0000000 + physical) >>> 0;
  };
  // Word 0 miss with IBLKSZ=0 fills only words 0 and 1 of the 16-byte line.
  assert.equal(cache.fetchInstruction(0x1000, peek), 0xa0001000);
  assert.deepEqual(peeked, [0x1000, 0x1004]);
  assert.equal(cache.iTags[0], 0x1000 | 0x3);
  assert.equal(cache.iData[0], 0xa0001000);
  assert.equal(cache.iData[1], 0xa0001004);
  assert.equal(cache.stats.iMisses, 1);
  assert.equal(cache.stats.iFills, 1);
  assert.equal(cache.fetchInstruction(0x1004, peek), 0xa0001004, 'word 1 hit');
  assert.equal(peeked.length, 2);
  assert.equal(cache.stats.iHits, 1);
  // Word 2 miss fills words 2..3 and keeps valid bits 0..1 (now 0xF).
  assert.equal(cache.fetchInstruction(0x1008, peek), 0xa0001008);
  assert.deepEqual(peeked, [0x1000, 0x1004, 0x1008, 0x100c]);
  assert.equal(cache.iTags[0], 0x1000 | 0xf);
  assert.equal(cache.stats.iMisses, 2);
  assert.equal(cache.stats.iFills, 2);
  // All words 0..3 now hit without peeking.
  assert.equal(cache.fetchInstruction(0x1000, peek), 0xa0001000);
  assert.equal(cache.fetchInstruction(0x100c, peek), 0xa000100c);
  assert.equal(peeked.length, 4);
  assert.equal(cache.stats.iHits, 3);
  // Different tag on the same line (index bits [11:4]) replaces the line.
  assert.equal(cache.fetchInstruction(0x2000, peek), 0xa0002000);
  assert.equal(cache.iTags[0], 0x2000 | 0x3);
  assert.deepEqual(peeked.slice(4), [0x2000, 0x2004]);
  assert.equal(cache.fetchInstruction(0x1000, peek), 0xa0001000, 'old tag misses again');
  assert.equal(cache.iTags[0], 0x1000 | 0x3);

  // IBLKSZ=1 fills all four words starting at the requested word.
  cache.writeControl(0x00000100);
  assert.equal((cache.readControl() >>> 8) & 3, 1);
  const allPeeked = [];
  const peekAll = (physical) => { allPeeked.push(physical); return 0x50000000 + physical; };
  assert.equal(cache.fetchInstruction(0x3008, peekAll), 0x50003008, 'fill starts at the requested word');
  assert.deepEqual(allPeeked, [0x3008, 0x300c]);
  assert.equal(cache.iTags[(0x3008 >>> 4) & 0xff], 0x3000 | 0xc, 'only words 2..3 are filled when starting at word 2');
  allPeeked.length = 0;
  assert.equal(cache.fetchInstruction(0x3004, peekAll), 0x50003004, 'word 1 misses and fills words 1..3');
  assert.deepEqual(allPeeked, [0x3004, 0x3008, 0x300c]);
  assert.equal(cache.iTags[(0x3008 >>> 4) & 0xff], 0x3000 | 0xe);
  allPeeked.length = 0;
  assert.equal(cache.fetchInstruction(0x3800, peekAll), 0x50003800, 'IBLKSZ=1 word 0 fills all four words');
  assert.deepEqual(allPeeked, [0x3800, 0x3804, 0x3808, 0x380c]);
  assert.equal(cache.iTags[(0x3800 >>> 4) & 0xff], 0x3000 | 0xf, 'tag holds address bits [31:12]');

  // Debug invalidation clears tags/data and bumps iFlushes; next access misses.
  cache.invalidateInstructionCache();
  assert.equal(cache.stats.iFlushes, 1);
  assert.ok(cache.iTags.every((tag) => tag === 0));
  assert.ok(cache.iData.every((word) => word === 0));
  const afterFlush = [];
  assert.equal(cache.fetchInstruction(0x3000, (physical) => { afterFlush.push(physical); return 0x77; }), 0x77);
  assert.deepEqual(afterFlush, [0x3000, 0x3004, 0x3008, 0x300c]);
});

test('Round 44 isolated I-cache tag/data modes and D-cache isolated mode with CM miss flag', () => {
  const cache = new PsxCache();
  // Tag mode: BCC.TAG + BCC.IS1.
  cache.writeControl(0x00000804);
  assert.equal(cache.isolatedRead(0x1500, 4).value, 0, 'fresh tag line reads valid=0, match=0');
  assert.equal(cache.isolatedRead(0x1500, 4).cmMiss, null);
  cache.isolatedWrite(0x400, 4, 0x9);
  assert.equal(cache.stats.tagWrites, 1);
  assert.equal(cache.iTags[0x40], 0x00000009, 'tag stores address bits [31:12] (0 for 00000400h) plus low nibble');
  assert.equal(cache.isolatedRead(0x400, 4).value, 0x19, 'valid 9 + bit4 match');
  assert.equal(cache.isolatedRead(0x1400, 4).value, 0x09, 'same line, different tag: no match');
  cache.isolatedWrite(0x1400, 4, 0x7);
  assert.equal(cache.iTags[0x40], 0x1000 | 0x7, 'tag address bits [31:12] for 1400h');
  assert.equal(cache.isolatedRead(0x1400, 4).value, 0x17, 'valid 7 + bit4 match at 1400h');
  assert.equal(cache.isolatedRead(0x400, 4).value, 0x07, 'same line, old address has no tag match');
  cache.isolatedWrite(0x400, 4, 0);
  assert.equal(cache.isolatedRead(0x400, 4).value, 0x10, 'valid cleared, match bit remains');
  cache.isolatedWrite(0x400, 4, 0xffffffff);
  assert.equal(cache.iTags[0x40], 0x0f, 'only the low nibble is stored as valid bits');
  assert.equal(cache.isolatedRead(0x400, 4).value, 0x1f);

  // I-cache code-word data mode: BCC.IS1 without BCC.TAG.
  cache.writeControl(0x00000800);
  cache.isolatedWrite(0x1234, 4, 0xa1b2c3d4);
  assert.equal(cache.isolatedRead(0x0234, 4).value, 0xa1b2c3d4, 'addresses 0000h-0FFFh alias in the I-cache');
  assert.equal(cache.isolatedRead(0x1234, 4).value, 0xa1b2c3d4);
  assert.equal(cache.isolatedRead(0x0235, 1).value, 0xc3);
  assert.equal(cache.isolatedRead(0x0236, 2).value, 0xa1b2);
  assert.equal(cache.isolatedRead(0x0234, 4).cmMiss, null);

  // D-cache isolated mode: neither TAG nor IS1.
  cache.writeControl(0x00000080);
  const scratchpad = cache.scratchpad;
  cache.isolatedWrite(0x40, 4, 0xa1b2c3d4);
  assert.equal(cache.isolatedRead(0x40, 4).value, 0xa1b2c3d4);
  assert.equal(cache.isolatedRead(0x40, 4).cmMiss, false, 'tag hit');
  assert.equal(scratchpad[0x40], 0xd4);
  assert.equal(scratchpad[0x41], 0xc3);
  assert.equal(scratchpad[0x42], 0xb2);
  assert.equal(scratchpad[0x43], 0xa1);
  const miss = cache.isolatedRead(0x440, 4);
  assert.equal(miss.value, 0xa1b2c3d4, 'isolated loads ignore tags');
  assert.equal(miss.cmMiss, true, 'same index, different tag -> CM miss');
  assert.equal(cache.isolatedRead(0x42, 2).value, 0xa1b2);
  cache.isolatedWrite(0x40, 2, 0xbeef); // partial store invalidates the line
  assert.equal(cache.dValid[16], 0);
  assert.equal(cache.isolatedRead(0x40, 4).value, 0xa1b2beef);
  assert.equal(cache.isolatedRead(0x40, 4).cmMiss, true);
  // Full-word isolated store allocates tag+valid again.
  cache.isolatedWrite(0x40, 4, 0x55667788);
  assert.equal(cache.isolatedRead(0x40, 4).cmMiss, false);
  assert.ok(cache.stats.isolatedReads >= 9);
  assert.ok(cache.stats.isolatedWrites >= 5);
});

test('Round 44 D-cache normal mode: read-allocate fill, hit/miss, write-through updates and invalidate', () => {
  const scratchpad = new Uint8Array(0x400);
  const cache = new PsxCache({ scratchpad });
  assert.equal(cache.scratchpad, scratchpad, 'D-cache shares the bus scratchpad');
  cache.writeControl(0x00000080);
  const reads = [];
  const read = (physical) => { reads.push(physical); return 0x11111111; };
  assert.equal(cache.readDataWord(0x00120000, read), 0x11111111);
  assert.deepEqual(reads, [0x00120000]);
  assert.deepEqual(cache.lookupDataWord(0x00120000), {
    hit: true, index: 0, tag: 0x00120000, word: 0x11111111,
  });
  assert.equal(cache.stats.dMisses, 1);
  assert.equal(cache.stats.dFills, 1);
  assert.equal(cache.readDataWord(0x00120000, () => { throw new Error('hit must not read'); }), 0x11111111);
  assert.equal(cache.stats.dHits, 1);
  assert.equal(cache.writeDataWord(0x00120000, 0x33333333), true);
  assert.equal(cache.lookupDataWord(0x00120000).word, 0x33333333);
  assert.deepEqual(Array.from(scratchpad.subarray(0, 4)), [0x33, 0x33, 0x33, 0x33]);
  assert.equal(cache.writeDataSubWord(0x00120000, 2, 0xbeef), true);
  assert.equal(cache.lookupDataWord(0x00120000).word, 0x3333beef);
  assert.equal(cache.writeDataSubWord(0x00120004, 2, 0xbeef), false, 'sub-word write misses without allocation');
  assert.equal(cache.writeDataWord(0x00120004, 0x22222222), false, 'word write misses without allocation');
  assert.equal(cache.lookupDataWord(0x00120004).hit, false);
  assert.equal(cache.writeDataWord(0x00120400, 0x44444444), false, 'same line index, other tag -> miss');
  cache.writeDataWord(0x00120000, 0x55555555);
  assert.equal(cache.lookupDataWord(0x00120400).hit, false, 'tag still points to 120000h');
  assert.equal(cache.invalidateDataLine(0x00120000), undefined);
  assert.equal(cache.lookupDataWord(0x00120000).hit, false);
  const reread = [];
  assert.equal(cache.readDataWord(0x00120000, (physical) => { reread.push(physical); return 0x66666666; }), 0x66666666);
  assert.deepEqual(reread, [0x00120000], 'invalidated line is refilled');
  // Address 120400h shares index 0 but has a different tag and replaces the line.
  assert.equal(cache.readDataWord(0x00120400, () => 0x77777777), 0x77777777);
  assert.deepEqual(cache.lookupDataWord(0x00120400), {
    hit: true, index: 0, tag: 0x00120400, word: 0x77777777,
  });
  assert.equal(cache.lookupDataWord(0x00120000).hit, false);
});

test('Round 44 CPU Cache-Control window, IsC bypass of TLB/RAM/peripherals and Status.CM behaviour', () => {
  const sys = new PsxSystem();
  assert.equal(sys.cpu.readMem32(0xfffe0130), 0x0001e988);
  sys.cpu.writeMem32(0xfffe0130, 0xffffffff);
  assert.equal(sys.cache.readControl(), 0xfffffbbf);
  assert.equal(sys.cpu.readMem32(0xfffe0130), 0xfffffbbf);
  sys.cpu.writeMem32(0xfffe0130, 0x0001e988);
  assert.equal(sys.cpu.readMem32(0xfffe0100), 0, 'other Cache-Control window addresses read 0');
  sys.cpu.writeMem32(0xfffe0100, 0x12345678);
  assert.equal(sys.cache.readControl(), 0x0001e988, 'write outside BCC ignored');
  assert.equal(sys.cpu.lastException, null);
  assert.throws(() => sys.cpu.readMem32(0xfffe0200), (error) => error.code === R3000A_EXCEPTION.TLBL,
    'outside FFFE0000h-FFFE01FFh falls back to the TLB');
  // Sub-word BCC accesses merge into the correct byte lane.
  sys.cpu.writeMem8(0xfffe0131, 0x12);
  assert.equal(sys.cpu.readMem8(0xfffe0131), 0x12);
  assert.equal(sys.cache.readControl(), 0x00011288);
  sys.cpu.writeMem16(0xfffe0132, 0x0000);
  assert.equal(sys.cache.readControl(), 0x00001288);
  sys.cpu.writeMem32(0xfffe0130, 0x0001e988);

  // D-cache isolated mode via Status.IsC: no TLB lookup, no RAM write, CM on tag miss.
  const iso = new PsxSystem();
  iso.cache.writeControl(0x00000080);
  iso.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.ISC;
  assert.equal(iso.tlb.translations, 0);
  assert.equal(iso.cpu.readMem32(0x00000100), 0, 'isolated miss reads scratchpad data');
  assert.equal(iso.cpu.cop0[R3000A_COP0.STATUS] & R3000A_STATUS.CM, R3000A_STATUS.CM, 'CM set on tag miss');
  iso.cpu.writeMem32(0x00000100, 0xcafebabe);
  assert.equal(iso.bus.readPhysical32(0x00000100, { allowScratchpad: false }), 0, 'RAM untouched under IsC');
  assert.equal(iso.cpu.readMem32(0x00000100), 0xcafebabe);
  assert.equal(iso.cpu.cop0[R3000A_COP0.STATUS] & R3000A_STATUS.CM, 0, 'hit clears CM');
  assert.equal(iso.cpu.readMem32(0x00000500), 0xcafebabe, 'isolated load ignores tag mismatch');
  assert.equal(iso.cpu.cop0[R3000A_COP0.STATUS] & R3000A_STATUS.CM, R3000A_STATUS.CM, 'tag mismatch sets CM');
  assert.equal(iso.cpu.readMem32(0x00000100), 0xcafebabe);
  assert.equal(iso.cpu.cop0[R3000A_COP0.STATUS] & R3000A_STATUS.CM, 0);
  assert.equal(iso.tlb.translations, 0, 'IsC accesses bypass the TLB');
  assert.equal(iso.bus.readPhysical32(0x00000100, { allowScratchpad: false }), 0);

  // I-cache data isolated mode via IsC.
  iso.cache.writeControl(0x00000800);
  iso.cpu.writeMem32(0x00000100, 0xdeadbeef);
  assert.equal(iso.cpu.readMem32(0x00000100), 0xdeadbeef);
  assert.equal(iso.cpu.readMem32(0x00001234), 0, 'only 0000h-0FFFh cache addresses are used');
  assert.equal(iso.bus.readPhysical32(0x00000100, { allowScratchpad: false }), 0, 'RAM untouched in I-cache data mode');
  // I-cache tag isolated mode via IsC.
  iso.cache.writeControl(0x00000804);
  iso.cpu.writeMem32(0x00000400, 0x9);
  assert.equal(iso.cpu.readMem32(0x00000400), 0x19);
  iso.cpu.writeMem32(0x00000400, 0);
  assert.equal(iso.cpu.readMem32(0x00000400), 0x10);
  assert.equal(iso.bus.unmappedWrites, 0);

  // IsC with KSEG1 peripheral address writes the cache, not INTC.
  iso.cache.writeControl(0x0001e988);
  iso.bus.write32(0x1f801074, 0x5);
  iso.cpu.writeMem32(0xbf801074, 0xffff);
  iso.cpu.cop0[R3000A_COP0.STATUS] = 0;
  assert.equal(iso.cpu.readMem32(0xbf801074), 0x5, 'INTC untouched while IsC was set');
  assert.equal(iso.tlb.translations, 0);
});

test('Round 44 CPU I-cache: KSEG1 bypass, TLB non-cacheable (N) bypass and normal KSEG0 fill', () => {
  const sys = new PsxSystem();
  sys.bus.writePhysical32(0x00002000, 0x24020001); // addiu $v0,$zero,1
  sys.cache.writeControl(0x0001e988);
  assert.equal(sys.cache.instructionCacheEnabled, true);
  const fills = sys.cache.stats.iFills;
  assert.equal(sys.cpu.fetchInstructionWord(0x80002000), 0x24020001);
  assert.equal(sys.cache.stats.iFills, fills + 1);
  const hits = sys.cache.stats.iHits;
  assert.equal(sys.cpu.fetchInstructionWord(0x80002000), 0x24020001);
  assert.equal(sys.cache.stats.iHits, hits + 1, 'second KSEG0 fetch hits the I-cache');
  const fillsNow = sys.cache.stats.iFills;
  assert.equal(sys.cpu.fetchInstructionWord(0xa0002000), 0x24020001, 'KSEG1 direct fetch');
  assert.equal(sys.cache.stats.iFills, fillsNow, 'KSEG1 bypasses the I-cache');

  // TLB non-cacheable (N flag) bypasses the I-cache too.
  const tlbSys = new PsxSystem();
  tlbSys.bus.writePhysical32(0x00003000, 0x24030005); // addiu $v1,$zero,5
  tlbSys.cache.writeControl(0x0001e988);
  tlbSys.tlb.writeEntry(0, {
    entryHi: 0x00050000,
    entryLo0: 0x00003000 | 0x00000f00, // N|D|V|G
    entryLo1: 0,
    pageMask: 0,
  });
  const tlbFills = tlbSys.cache.stats.iFills;
  assert.equal(tlbSys.cpu.fetchInstructionWord(0x00050000), 0x24030005);
  assert.equal(tlbSys.cache.stats.iFills, tlbFills, 'N=1 mapping bypasses I-cache fill');
  tlbSys.tlb.writeEntry(1, {
    entryHi: 0x00060000,
    entryLo0: 0x00003000 | 0x00000700,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(tlbSys.cpu.fetchInstructionWord(0x00060000), 0x24030005);
  assert.equal(tlbSys.cache.stats.iFills, tlbFills + 1, 'cacheable mapping fills the I-cache');

  // Debug self-jump peek must not fill or read device side effects.
  const peekSys = new PsxSystem();
  const device = makeDevice();
  const code = 0x24020001;
  device.read32 = () => { device.calls.reads++; return code; };
  peekSys.bus.mapRegion(0x1f802000, 0x1f80201f, device, 'test-device');
  const peekFills = peekSys.cache.stats.iFills;
  assert.equal(peekSys.cpu.peekInstructionWord(0x9f802000), 0, 'device peek returns 0 without calling the device');
  assert.equal(peekSys.cache.stats.iFills, peekFills, 'peekInstructionWord never fills the I-cache');
  assert.equal(device.calls.reads, 0, 'peek skips peripheral devices');
});

test('Round 44 cache fill side effect and bus peek: mapped device never called during fill', () => {
  const bus = new PsxBus();
  const device = makeDevice();
  device.read32 = () => { device.calls.reads++; return 0x24010001; };
  bus.mapRegion(0x1f802000, 0x1f80201f, device, 'test-device');
  assert.equal(bus.peekPhysical32(0x1f802000), 0, 'peek returns 0 for a device region');
  assert.equal(device.calls.reads, 0);
  assert.equal(bus.peekDeviceSkips, 1);
  const cache = new PsxCache();
  cache.writeControl(0x0001e988);
  device.read32 = () => { device.calls.reads++; return 0x24010001; };
  assert.equal(cache.fetchInstruction(0x1f802000, (physical) => bus.peekPhysical32(physical)), 0, 'fill sees NOP (0) from device skip');
  assert.equal(device.calls.reads, 0, 'I-cache fill did not touch the peripheral');
  assert.ok(bus.peekDeviceSkips > 1);
  assert.equal(cache.stats.iFills, 1);
  assert.equal(cache.stats.iMisses, 1);
  // Sanity: a normal physical read does call the device.
  assert.equal(bus.readPhysical32(0x1f802000), 0x24010001);
  assert.equal(device.calls.reads, 1);
});

test('Round 44 cache save-state: versioned block round-trip, restore I/D tags and guards', () => {
  const scratchpad = new Uint8Array(0x400);
  const cache = new PsxCache({ scratchpad });
  cache.writeControl(0x00000804);
  cache.isolatedWrite(0x400, 4, 9);
  cache.writeControl(0x00000080);
  cache.isolatedWrite(0x40, 4, 0xa1b2c3d4);
  cache.writeControl(0x0001e988);
  cache.fetchInstruction(0x1000, (physical) => (0xdead0000 + physical) >>> 0);

  const saved = cache.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.block, 'cache');
  assert.equal(saved.version, 1);
  for (const key of ['control', 'icacheData', 'icacheTags', 'dcacheData', 'dcacheTags', 'dcacheValid']) {
    assert.ok(Object.prototype.hasOwnProperty.call(saved.state, key), `state.${key}`);
  }
  assert.equal(saved.state.control, 0x0001e988);
  assert.equal(typeof saved.state.icacheData, 'string');
  assert.equal(typeof saved.state.icacheTags, 'string');
  assert.equal(typeof saved.state.dcacheData, 'string');
  assert.equal(typeof saved.state.dcacheTags, 'string');
  assert.equal(typeof saved.state.dcacheValid, 'string');

  const restoredScratch = new Uint8Array(0x400);
  const restored = new PsxCache({ scratchpad: restoredScratch });
  restored.loadState(saved);
  assert.equal(restored.readControl(), 0x0001e988);
  assert.deepEqual(Array.from(restored.iTags), Array.from(cache.iTags));
  assert.deepEqual(Array.from(restored.iData), Array.from(cache.iData));
  assert.deepEqual(Array.from(restored.dTags), Array.from(cache.dTags));
  assert.deepEqual(Array.from(restored.dValid), Array.from(cache.dValid));
  assert.equal(restored.lookupDataWord(0x40).word, 0xa1b2c3d4, 'D-cache data restored from dcacheData');
  assert.equal(Array.from(restoredScratch.subarray(0x40, 0x44)).join(','), [0xd4, 0xc3, 0xb2, 0xa1].join(','));
  assert.equal(
    restored.fetchInstruction(0x1000, () => { throw new Error('restored I-cache must hit'); }),
    0xdead1000,
  );
  restored.writeControl(0x00000804);
  assert.equal(restored.isolatedRead(0x400, 4).value, 0x19, 'I-cache tag restored');
  assert.equal(restored.stats.iHits, 1, 'stats start fresh after loadState');

  assert.equal(restored.loadState(null), false);
  assert.throws(() => restored.loadState({ block: 'tlb', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restored.loadState({ block: 'cache', version: 2, state: {} }), /Unsupported cache save-state version/);
  const legacy = new PsxCache();
  assert.equal(legacy.loadState({ block: 'cache', version: 0, state: { control: 0x00000080 } }), true);
  assert.equal(legacy.readControl(), 0x00000080);
  assert.ok(legacy.iTags.every((tag) => tag === 0));
  assert.ok(legacy.dValid.every((valid) => valid === 0));
});
