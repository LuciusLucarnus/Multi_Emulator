import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { PsxBus, PSX_BIOS_SIZE } from '../../systems/psx/Memory.js';
import { R3000A_COP0 } from '../../systems/psx/R3000A.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND44_TEST_SOURCES,
  ROUND44_OUT_DIR,
  ROUND44_ORIGIN,
  ROUND44_LOG_BASE,
  ROUND44_FIXTURES,
  buildRound44TestBinaries,
} from '../../systems/psx/tools/psx-mmu-cache-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = ROUND44_LOG_BASE;

const EXPECTED_FILES = [
  'tlb-registers.hex',
  'tlb-probe.hex',
  'tlb-random.hex',
  'tlb-map-ram.hex',
  'tlb-map-pair.hex',
  'tlb-page-mask.hex',
  'tlb-context.hex',
  'tlb-exception-refill.hex',
  'tlb-exception-invalid.hex',
  'tlb-exception-modified.hex',
  'tlb-exception-delay.hex',
  'kseg-access.hex',
  'memory-ram-mirror.hex',
  'memory-scratchpad.hex',
  'memory-hw-register.hex',
  'memory-bios.hex',
  'memory-expansion.hex',
  'memory-unmapped.hex',
  'cache-control.hex',
  'cache-icache.hex',
  'cache-isolate.hex',
  'cache-tag-flush.hex',
  'cache-dcache.hex',
  'cache-fill-sideeffect.hex',
];

// Independent log snapshot table (not derived from the generator's checks).
const EXPECTED_LOG_SNAPSHOTS = {
  'tlb-registers.hex': {
    entryhi_mask: 0xfffff0ff,
    entrylo0_mask: 0xffffff07,
    entrylo1_mask: 0xffffff07,
    pagemask_mask: 0x01ffe000,
    index_mask: 0x00003f00,
    context_base: 0x80000000,
    random: 0x00003300,
    tlb_entryhi: 0xfffff0ff,
    tlb_entrylo0: 0xffffff07,
    tlb_entrylo1: 0x12345600,
    tlb_pagemask: 0x01ffe000,
    tlb63_entryhi: 0x0000e000,
  },
  'tlb-probe.hex': {
    probe_hit: 0x00000200,
    probe_pid_miss: 0x80000000,
    probe_global: 0x00000900,
    probe_entry63: 0x00003f00,
    probe_entry63_odd: 0x00003f00,
    probe_duplicate: 0x00000500,
    probe_miss: 0x80000000,
    translation_first: 0x12345678,
  },
  'tlb-random.hex': {
    random1: 0x00001600,
    random2: 0x00001400,
    random_diff: 0x00000200,
    tlbwr_index: 0x00002900,
    tlbwr_entryhi: 0x00024000,
    tlbwr_entrylo0: 0x0010d700,
    locked0_entryhi: 0x00020000,
    locked7_entryhi: 0x00022000,
  },
  'tlb-map-ram.hex': {
    tlb_word_virtual: 0x11112222,
    tlb_word_physical: 0x11112222,
    tlb_halfword: 0xbbccaa22,
    tlb_odd_page: 0x33334444,
    noncacheable_load: 0x55667788,
    noncacheable_store: 0x99aabbcc,
  },
  'tlb-map-pair.hex': {
    pair_even_phys: 0xaaaa0001,
    pair_odd_phys: 0xbbbb0002,
    single_page_entryhi: 0x00025000,
    single_page_virtual: 0xcccc0003,
    asid_miss_index: 0x80000000,
  },
  'tlb-page-mask.hex': {
    pagemask_64k: 0x0001e000,
    page16k_even: 0x11110001,
    page16k_odd: 0x22220002,
    page64k_even: 0x33330003,
    page64k_odd: 0x44440004,
    probe_16k_even: 0x00000500,
    probe_16k_odd: 0x00000500,
    probe_64k_even: 0x00000600,
    probe_64k_odd: 0x00000600,
  },
  'tlb-context.hex': {
    context_pte_base: 0x80000000,
    fault1_badvaddr: 0x00001234,
    fault1_context: 0x80000004,
    fault2_context: 0x8000008c,
    context_rebased: 0x2000008c,
    fault3_context: 0x200000d0,
  },
  'tlb-exception-refill.hex': {
    load_cause: 0x00000008,
    load_badvaddr: 0x00003020,
    store_cause: 0x0000000c,
    store_badvaddr: 0x00004044,
    fetch_cause: 0x00000008,
    fetch_epc: 0x00005000,
  },
  'tlb-exception-invalid.hex': {
    invalid_load_cause: 0x00000008,
    invalid_store_cause: 0x0000000c,
    invalid_odd_cause: 0x00000008,
  },
  'tlb-exception-modified.hex': {
    modified_load_ok: 0x11223344,
    modified_cause: 0x00000004,
    modified_badvaddr: 0x00014044,
    modified_after_dirty: 0xcafebabe,
    modified_odd_cause: 0x00000004,
  },
  'tlb-exception-delay.hex': {
    delay_taken_cause: 0xc0000008,
    delay_taken_epc: 0x80000440,
    delay_nottaken_cause: 0x80000008,
    delay_nottaken_epc: 0x80000554,
  },
  'kseg-access.hex': {
    kseg0_value: 0x11112222,
    kseg1_value: 0x11112222,
    scratchpad_kseg0: 0x12345678,
    bcc_default: 0x0001e988,
  },
  'memory-ram-mirror.hex': {
    mirror_4m: 0x11223344,
    mirror_6m: 0x11223344,
    mirror_last_word: 0x99aabbcc,
    outside_read: 0x00000000,
  },
  'memory-scratchpad.hex': {
    scratchpad_tlb_read: 0x11223344,
    scratchpad_halfword: 0x7788ee44,
    scratchpad_last_word: 0xaabbccdd,
    scratchpad_after_disable: 0x7788ee44,
  },
  'memory-hw-register.hex': {
    hw_kseg1_read: 0x12345678,
    hw_tlb_read: 0x12345678,
    hw_gap_read: 0x00000000,
  },
  'memory-bios.hex': {
    bios_word0: 0x11223344,
    bios_tlb_read: 0x11223344,
    bios_outside: 0x00000000,
  },
  'memory-expansion.hex': {
    expansion_word0: 0xa1b2c3d4,
    expansion_write: 0x55667788,
    expansion_last_word: 0x13579bdf,
    expansion_empty: 0x00000000,
  },
  'memory-unmapped.hex': {
    gap_ram_mirror_end: 0x00000000,
    gap_physical_1e: 0x00000000,
    gap_physical_1e_uncached: 0x00000000,
    gap_scratchpad_end: 0x00000000,
    gap_io: 0x00000000,
    empty_expansion2: 0x00000000,
    empty_expansion3: 0x00000000,
    bios_outside: 0x00000000,
    physical_end: 0x00000000,
  },
  'cache-control.hex': {
    bcc_default: 0x0001e988,
    bcc_write_mask: 0xfffffbbf,
    routine_full_return: 0x00001112,
    tag_full_valid: 0x0000000f,
    bcc_restored: 0x0001e988,
    tag_partial_valid: 0x00000003,
  },
  'cache-icache.hex': {
    first_call: 0x00000001,
    stale_after_patch2: 0x00000001,
    flushed_patch2: 0x00000002,
    stale_after_patch3: 0x00000002,
    kseg1_call: 0x00000003,
    flushed_patch3: 0x00000003,
  },
  'cache-isolate.hex': {
    intc_before: 0x00000005,
    isolated_value: 0xcafebabe,
    ram_after_isolation: 0x00000000,
    intc_after_isolation: 0x00000005,
    refill_cause: 0x00000008,
    dcache_isolated: 0x00000000,
  },
  'cache-tag-flush.hex': {
    tag_target_first: 0x00000055,
    tag_read_full: 0x0000000f,
    tag_read_stored: 0x00000019,
    tag_cleared: 0x00000010,
    iso_code_word: 0xdeadbeef,
    dcache_partial: 0x123456aa,
    tag_target_refilled: 0x00000055,
  },
  'cache-dcache.hex': {
    dcache_fill: 0x11111111,
    dcache_stale_hit: 0x11111111,
    dcache_disabled_read: 0x22222222,
    dcache_reenabled_stale: 0x11111111,
    dcache_subword: 0x3333aa33,
    scratchpad_off: 0x00000000,
    scratchpad_on_again: 0x44332211,
  },
  'cache-fill-sideeffect.hex': {
    fill_return: 0x00000077,
    fill_tag: 0x0000000f,
  },
};

function writeLe32(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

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

function makeSystem(file) {
  let bus;
  if (file === 'memory-expansion.hex') {
    const expansion = new Uint8Array(0x2000);
    writeLe32(expansion, 0, ROUND44_FIXTURES.expansionWord0);
    writeLe32(expansion, 0x100, ROUND44_FIXTURES.expansionWord100);
    bus = new PsxBus({ expansion });
  } else {
    bus = new PsxBus();
  }
  const sys = new PsxSystem({ bus });
  if (file === 'memory-bios.hex') {
    const bios = new Uint8Array(PSX_BIOS_SIZE);
    writeLe32(bios, 0, ROUND44_FIXTURES.biosWord0);
    writeLe32(bios, 0x7fffc, ROUND44_FIXTURES.biosWordLast);
    bus.loadBios(bios);
  }
  if (file === 'memory-hw-register.hex') {
    sys.hwDevice = makeDevice();
    bus.mapRegion(ROUND44_FIXTURES.hwRegisterBase, ROUND44_FIXTURES.hwRegisterEnd, sys.hwDevice, 'test-reg');
  }
  return sys;
}

function readLog(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset) >>> 0;
}

function runProgram(file) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const sys = makeSystem(file);
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  const maxSteps = 100000;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps += 1;
  }
  assert.ok(sys.isSelfJump(), `${file} reaches halt loop (steps=${steps})`);
  assert.equal(readLog(sys, 4), 0x600d, `${file} marker 600Dh at log+4`);
  const spec = ROUND44_TEST_SOURCES[file];
  const pass = readLog(sys, 0);
  assert.equal(pass, spec.passMask, `${file} pass mask ${spec.passMask.toString(16)}`);
  if (!spec.source.includes('_exception_handler:')) {
    assert.equal(sys.cpu.lastException, null, `${file} no unhandled CPU exception`);
  }
  return { sys, bin, steps };
}

test('Round 44 MMU/cache programs: 24 generated hex programs exist and match the generator byte-for-byte', () => {
  assert.deepEqual(Object.keys(ROUND44_TEST_SOURCES).sort(), [...EXPECTED_FILES].sort());
  const onDisk = readdirSync(PROGRAMS_DIR)
    .filter((file) => /^(tlb|kseg|memory|cache)-.*\.hex$/.test(file))
    .sort();
  assert.deepEqual(onDisk, [...EXPECTED_FILES].sort());
  const built = buildRound44TestBinaries();
  for (const file of EXPECTED_FILES) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, file), 'utf8'),
      built[file].hex,
      `${file} is in sync with psx-mmu-cache-test-bins.js`,
    );
    const spec = ROUND44_TEST_SOURCES[file];
    assert.equal(spec.origin, ROUND44_ORIGIN);
    assert.ok(spec.checks >= 2 && spec.checks <= 32, `${file} has a bounded check count`);
    assert.equal(spec.passMask, spec.checks === 32 ? 0xffffffff : (2 ** spec.checks - 1) >>> 0);
    assert.equal(ROUND44_OUT_DIR, PROGRAMS_DIR);
    assert.equal(ROUND44_LOG_BASE, LOG_BASE);
  }
});

for (const file of EXPECTED_FILES) {
  test(`Round 44 MMU/cache program ${file}: register/exception checks all pass and logged snapshots match`, () => {
    const spec = ROUND44_TEST_SOURCES[file];
    const { sys } = runProgram(file);
    assert.equal(readLog(sys, 0), spec.passMask, `${file} pass mask`);
    const expectedSnapshots = EXPECTED_LOG_SNAPSHOTS[file];
    assert.ok(expectedSnapshots && Object.keys(expectedSnapshots).length >= 2, `${file} has independent log expectations`);
    assert.deepEqual(Object.keys(spec.logs).sort(), Object.keys(expectedSnapshots).sort(), `${file} log keys`);
    for (const [key, expected] of Object.entries(expectedSnapshots)) {
      const log = spec.logs[key];
      assert.ok(log, `${file} logs ${key}`);
      assert.equal(readLog(sys, log.offset), expected >>> 0, `${file} ${key} log`);
    }
  });
}

test('Round 44 MMU/cache negatives: refill, invalid, modified, TLB miss, KSEG, scratchpad, HW register and isolation logs', () => {
  const refill = runProgram('tlb-exception-refill.hex').sys;
  const refillSpec = ROUND44_TEST_SOURCES['tlb-exception-refill.hex'];
  assert.equal(readLog(refill, refillSpec.logs.load_cause.offset), 2 << 2, 'TLBL cause 2 -> Cause[6:2]=8');
  assert.equal(readLog(refill, refillSpec.logs.store_cause.offset), 3 << 2, 'TLBS cause 3 -> Cause[6:2]=12');
  assert.equal(readLog(refill, refillSpec.logs.load_badvaddr.offset), 0x3020);
  assert.equal(readLog(refill, refillSpec.logs.store_badvaddr.offset), 0x4044);
  assert.equal(readLog(refill, ROUND44_TEST_SOURCES['tlb-exception-refill.hex'].logs.fetch_cause.offset), 2 << 2);

  const invalid = runProgram('tlb-exception-invalid.hex').sys;
  const invalidSpec = ROUND44_TEST_SOURCES['tlb-exception-invalid.hex'];
  assert.equal(readLog(invalid, invalidSpec.logs.invalid_load_cause.offset), 2 << 2);
  assert.equal(readLog(invalid, invalidSpec.logs.invalid_store_cause.offset), 3 << 2);
  assert.equal(readLog(invalid, invalidSpec.logs.invalid_odd_cause.offset), 2 << 2);

  const modified = runProgram('tlb-exception-modified.hex').sys;
  const modifiedSpec = ROUND44_TEST_SOURCES['tlb-exception-modified.hex'];
  assert.equal(readLog(modified, modifiedSpec.logs.modified_load_ok.offset), 0x11223344, 'load works with D=0');
  assert.equal(readLog(modified, modifiedSpec.logs.modified_cause.offset), 1 << 2, 'MOD cause 1 -> Cause[6:2]=4');
  assert.equal(readLog(modified, modifiedSpec.logs.modified_badvaddr.offset), 0x00014044);
  assert.equal(readLog(modified, modifiedSpec.logs.modified_after_dirty.offset), 0xcafebabe);

  const probe = runProgram('tlb-probe.hex').sys;
  const probeSpec = ROUND44_TEST_SOURCES['tlb-probe.hex'];
  assert.equal(readLog(probe, probeSpec.logs.probe_miss.offset), 0x80000000, 'TLBP miss sets bit 31');
  assert.equal(readLog(probe, probeSpec.logs.probe_duplicate.offset), 5 << 8, 'first duplicate entry wins');
  assert.equal(readLog(probe, probeSpec.logs.translation_first.offset), 0x12345678);

  const kseg = runProgram('kseg-access.hex').sys;
  const ksegSpec = ROUND44_TEST_SOURCES['kseg-access.hex'];
  assert.equal(readLog(kseg, ksegSpec.logs.kseg0_value.offset), 0x11112222);
  assert.equal(readLog(kseg, ksegSpec.logs.kseg1_value.offset), 0x11112222);
  assert.equal(readLog(kseg, ksegSpec.logs.scratchpad_kseg0.offset), 0x12345678);
  assert.equal(readLog(kseg, ksegSpec.logs.bcc_default.offset), 0x0001e988);

  const scratch = runProgram('memory-scratchpad.hex').sys;
  const scratchSpec = ROUND44_TEST_SOURCES['memory-scratchpad.hex'];
  assert.equal(readLog(scratch, scratchSpec.logs.scratchpad_tlb_read.offset), 0x11223344);
  assert.equal(readLog(scratch, scratchSpec.logs.scratchpad_last_word.offset), 0xaabbccdd);

  const hw = runProgram('memory-hw-register.hex').sys;
  const hwSpec = ROUND44_TEST_SOURCES['memory-hw-register.hex'];
  assert.equal(readLog(hw, hwSpec.logs.hw_kseg1_read.offset), 0x12345678);
  assert.equal(readLog(hw, hwSpec.logs.hw_tlb_read.offset), 0x12345678);
  assert.equal(readLog(hw, hwSpec.logs.hw_gap_read.offset), 0);

  const isolate = runProgram('cache-isolate.hex').sys;
  const isolateSpec = ROUND44_TEST_SOURCES['cache-isolate.hex'];
  assert.equal(readLog(isolate, isolateSpec.logs.intc_before.offset), 0x5);
  assert.equal(readLog(isolate, isolateSpec.logs.isolated_value.offset), 0xcafebabe);
  assert.equal(readLog(isolate, isolateSpec.logs.ram_after_isolation.offset), 0, 'IsC access does not write RAM');
  assert.equal(readLog(isolate, isolateSpec.logs.intc_after_isolation.offset), 0x5, 'IsC access does not touch INTC');
  assert.equal(readLog(isolate, isolateSpec.logs.refill_cause.offset), 2 << 2);
});

test('Round 44 cache fill side effect: I-cache fill peeks a peripheral address without calling the device (direct and TLB-mapped)', () => {
  // KSEG0 cached fetch of NOPs from a device-mapped physical address.
  const sys = new PsxSystem();
  const device = makeDevice();
  const deviceData = new Uint8Array(0x20);
  for (let i = 0; i < 0x20; i++) deviceData[i] = 0;
  device.read32 = (offset) => { device.calls.reads++; return 0; };
  sys.bus.mapRegion(0x1f802000, 0x1f80201f, device, 'test-device');
  // Sanity: a real physical read does call the device.
  assert.equal(sys.bus.readPhysical32(0x1f802000), 0);
  assert.equal(device.calls.reads, 1, 'mapped device is live for normal physical reads');
  sys.cache.writeControl(0x0001e988);
  assert.equal(sys.cache.instructionCacheEnabled, true);
  sys.cpu.pc = 0x9f802000; // KSEG0 -> physical 0x1f802000
  sys.cpu.cop0[R3000A_COP0.STATUS] = 0;
  const readsBefore = device.calls.reads;
  const fillsBefore = sys.cache.stats.iFills;
  const steps = sys.cpu.step();
  assert.equal(steps, 1);
  assert.equal(device.calls.reads, readsBefore, 'cache fill must not call the peripheral');
  assert.ok(sys.bus.peekDeviceSkips > 0, 'fill used peekPhysical32 and skipped the device');
  assert.equal(sys.cache.stats.iFills, fillsBefore + 1, 'I-cache line was filled');
  assert.equal(sys.cpu.pc, 0x9f802004, 'NOP from the skipped read executed');
  assert.equal(sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 0, 'no exception from the fill');
  const secondStepFills = sys.cache.stats.iFills;
  sys.cpu.step(); // next word in the same line may already be valid or fill again, but still no device read
  assert.equal(device.calls.reads, readsBefore, 'second cached fetch must not call the peripheral');
  assert.ok(sys.cache.stats.iFills >= secondStepFills);

  // TLB-mapped variant: KUSEG 00080000h -> physical 1F802000h.
  const mapped = new PsxSystem();
  const mappedDevice = makeDevice();
  mappedDevice.read32 = () => { mappedDevice.calls.reads++; return 0; };
  mapped.bus.mapRegion(0x1f802000, 0x1f80201f, mappedDevice, 'test-device');
  mapped.tlb.writeEntry(0, {
    entryHi: 0x00080000,
    entryLo0: 0x1f802000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  mapped.cache.writeControl(0x0001e988);
  mapped.cpu.pc = 0x00080000;
  mapped.cpu.cop0[R3000A_COP0.STATUS] = 0;
  const mappedFills = mapped.cache.stats.iFills;
  mapped.cpu.step();
  assert.equal(mappedDevice.calls.reads, 0, 'TLB-mapped cache fill must not call the peripheral');
  assert.ok(mapped.bus.peekDeviceSkips > 0);
  assert.equal(mapped.cache.stats.iFills, mappedFills + 1);
  assert.equal(mapped.cpu.pc, 0x00080004, 'NOP executed through the TLB mapping');
  assert.equal(mapped.cpu.tlb.translations > 0, true);
});
