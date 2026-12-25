import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PsxTlb,
  Tlb,
  PSX_TLB_ENTRIES,
  PSX_TLB_INDEX_MASK,
  PSX_TLB_INDEX_SHIFT,
  PSX_TLB_INDEX_PROBE_MISS,
  PSX_TLB_RANDOM_MIN,
  PSX_TLB_RANDOM_MAX,
  PSX_TLB_RANDOM_RESET,
  PSX_TLB_ENTRYHI_WRITE_MASK,
  PSX_TLB_ENTRYLO_WRITE_MASK,
  PSX_TLB_PAGEMASK_WRITE_MASK,
  PSX_TLB_CONTEXT_WRITE_MASK,
  PSX_TLB_SAVE_STATE_BLOCK,
  PSX_TLB_SAVE_STATE_SYSTEM,
  PSX_TLB_SAVE_STATE_VERSION,
  PSX_TLB_ENTRYLO,
  PSX_TLB_FAULT,
  tlbEntryLoValid,
  tlbEntryLoDirty,
  tlbEntryLoGlobal,
  tlbEntryLoNonCacheable,
  tlbPageSizeForMask,
} from '../../systems/psx/Tlb.js';
import {
  R3000A_COP0,
  R3000A_EXCEPTION,
  R3000A_STATUS,
  R3000A_GENERAL_VECTOR,
  R3000A_GENERAL_VECTOR_BEV,
} from '../../systems/psx/R3000A.js';
import {
  PsxBus,
  PSX_PHYSICAL_MASK,
  PSX_RAM_SIZE,
  PSX_MEMORY_REGIONS,
  PSX_SCRATCHPAD_SIZE,
  PSX_BIOS_SIZE,
  PSX_EXPANSION1_SIZE,
  PSX_EXPANSION2_SIZE,
  PSX_EXPANSION3_SIZE,
  PSX_IO_SIZE,
  psxAddressRegion,
  PSX_REGION,
} from '../../systems/psx/Memory.js';
import { PsxSystem } from '../../systems/psx/System.js';
import { assembleMips } from '../../systems/psx/tools/asm-mips.js';

const R = {
  v0: 2, v1: 3, a0: 4, t0: 8, t1: 9, t2: 10, t3: 11,
  s0: 16, s1: 17, s2: 18, s3: 19, s4: 20, s5: 21,
};

function runProgram(source, { sys = new PsxSystem(), maxSteps = 300 } = {}) {
  const program = assembleMips(source, { origin: 0x80000000 });
  sys.bus.loadWords(program.origin, program.words);
  sys.cpu.pc = program.origin;
  let steps = 0;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps += 1;
  }
  assert.ok(sys.isSelfJump(), `program halts (steps=${steps})`);
  assert.equal(sys.cpu.lastException, null);
  return { sys, steps, program };
}

function singleInstruction(source, setup = () => {}) {
  const sys = new PsxSystem();
  sys.cpu.cop0[R3000A_COP0.STATUS] = 0;
  const program = assembleMips(source, { origin: 0x80000000 });
  sys.bus.loadWords(program.origin, program.words);
  sys.cpu.pc = program.origin;
  setup(sys);
  const cycles = sys.cpu.step();
  return { sys, cycles, origin: program.origin };
}

test('Round 44 TLB exports and masks: 64 entries, register masks, flags and page sizes', () => {
  assert.equal(Tlb, PsxTlb);
  assert.equal(PSX_TLB_ENTRIES, 64);
  assert.equal(PSX_TLB_INDEX_MASK, 0x3f);
  assert.equal(PSX_TLB_INDEX_SHIFT, 8);
  assert.equal(PSX_TLB_INDEX_PROBE_MISS, 0x80000000);
  assert.equal(PSX_TLB_RANDOM_MIN, 8);
  assert.equal(PSX_TLB_RANDOM_MAX, 63);
  assert.equal(PSX_TLB_RANDOM_RESET, 63);
  assert.equal(PSX_TLB_ENTRYHI_WRITE_MASK, 0xfffff0ff);
  assert.equal(PSX_TLB_ENTRYLO_WRITE_MASK, 0xffffff07);
  assert.equal(PSX_TLB_PAGEMASK_WRITE_MASK, 0x01ffe000);
  assert.equal(PSX_TLB_CONTEXT_WRITE_MASK, 0xffe00000);
  assert.equal(PSX_TLB_ENTRYLO.N, 0x800);
  assert.equal(PSX_TLB_ENTRYLO.D, 0x400);
  assert.equal(PSX_TLB_ENTRYLO.V, 0x200);
  assert.equal(PSX_TLB_ENTRYLO.G, 0x100);
  assert.equal(PSX_TLB_ENTRYLO.D_ALT, 0x004);
  assert.equal(PSX_TLB_ENTRYLO.V_ALT, 0x002);
  assert.equal(PSX_TLB_ENTRYLO.G_ALT, 0x001);
  assert.equal(PSX_TLB_FAULT.REFILL, 'refill');
  assert.equal(PSX_TLB_FAULT.INVALID, 'invalid');
  assert.equal(PSX_TLB_FAULT.MODIFIED, 'modified');
  assert.equal(tlbEntryLoValid(0x200), true);
  assert.equal(tlbEntryLoValid(0x002), true);
  assert.equal(tlbEntryLoValid(0x100), false);
  assert.equal(tlbEntryLoDirty(0x400), true);
  assert.equal(tlbEntryLoDirty(0x004), true);
  assert.equal(tlbEntryLoDirty(0x200), false);
  assert.equal(tlbEntryLoGlobal(0x100), true);
  assert.equal(tlbEntryLoGlobal(0x001), true);
  assert.equal(tlbEntryLoGlobal(0x200), false);
  assert.equal(tlbEntryLoNonCacheable(0x800), true);
  assert.equal(tlbEntryLoNonCacheable(0x200), false);
  assert.equal(tlbPageSizeForMask(0), 0x1000);
  assert.equal(tlbPageSizeForMask(0x00006000), 0x4000);
  assert.equal(tlbPageSizeForMask(0x0001e000), 0x10000);
  assert.equal(tlbPageSizeForMask(0x01ffe000), 0x01000000);

  const tlb = new PsxTlb();
  assert.equal(tlb.entries.length, PSX_TLB_ENTRIES);
  assert.equal(tlb.random, PSX_TLB_RANDOM_RESET);
  assert.deepEqual(tlb.readEntry(0), { entryHi: 0, entryLo0: 0, entryLo1: 0, pageMask: 0 });
  assert.equal(tlb.readRandom(), 63 << 8);
  assert.equal(tlb.indexValue(0x7f), 0x3f00);
});

test('Round 44 TLB CPU commands: CP0 masks, TLBR/TLBWI/TLBP/TLBWR and SwC', () => {
  const { sys: masked } = runProgram(`
    li $t0, 0xffffffff
    mtc0 $t0, $index
    mtc0 $t0, $entryhi
    mtc0 $t0, $entrylo0
    mtc0 $t0, $entrylo1
    mtc0 $t0, $pagemask
    mtc0 $t0, $context
    mtc0 $t0, $random
    mfc0 $s0, $index
    nop
    mfc0 $s1, $entryhi
    nop
    mfc0 $s2, $entrylo0
    nop
    mfc0 $s3, $entrylo1
    nop
    mfc0 $s4, $pagemask
    nop
    mfc0 $s5, $context
    nop
_halt:
    j _halt
    nop
  `);
  assert.equal(masked.cpu.regs[R.s0], 0x00003f00);
  assert.equal(masked.cpu.regs[R.s1], 0xfffff0ff);
  assert.equal(masked.cpu.regs[R.s2], 0xffffff07);
  assert.equal(masked.cpu.regs[R.s3], 0xffffff07);
  assert.equal(masked.cpu.regs[R.s4], 0x01ffe000);
  assert.equal(masked.cpu.regs[R.s5], 0xffe00000);
  assert.equal(masked.cpu.readCop0(R3000A_COP0.RANDOM), masked.cpu.tlb.readRandom());
  assert.ok(masked.cpu.tlb.random >= PSX_TLB_RANDOM_MIN && masked.cpu.tlb.random <= PSX_TLB_RANDOM_MAX,
    'Random is read-only and stays in 8..63 after an MTC0');
  assert.equal(masked.cpu.cop0[R3000A_COP0.BADVADDR], 0, 'BadVAddr is read-only');

  const { sys: tlbCpu } = runProgram(`
    li $t0, 0x00012005
    mtc0 $t0, $entryhi
    li $t0, 0x00123407
    mtc0 $t0, $entrylo0
    li $t0, 0x00123506
    mtc0 $t0, $entrylo1
    li $t0, 0x00006000
    mtc0 $t0, $pagemask
    li $t0, 0x00000a00
    mtc0 $t0, $index
    tlbwi
    nop
    li $t0, 0
    mtc0 $t0, $entryhi
    mtc0 $t0, $entrylo0
    mtc0 $t0, $entrylo1
    mtc0 $t0, $pagemask
    tlbr
    mfc0 $s0, $entryhi
    nop
    mfc0 $s1, $entrylo0
    nop
    mfc0 $s2, $entrylo1
    nop
    mfc0 $s3, $pagemask
    nop
    li $t0, 0x00012005
    mtc0 $t0, $entryhi
    tlbp
    mfc0 $s4, $index
    nop
    li $t0, 0x00018005
    mtc0 $t0, $entryhi
    tlbp
    mfc0 $s5, $index
    nop
    swc
    nop
_halt:
    j _halt
    nop
  `);
  assert.equal(tlbCpu.cpu.regs[R.s0], 0x00012005);
  assert.equal(tlbCpu.cpu.regs[R.s1], 0x00123407);
  assert.equal(tlbCpu.cpu.regs[R.s2], 0x00123506);
  assert.equal(tlbCpu.cpu.regs[R.s3], 0x00006000);
  assert.equal(tlbCpu.cpu.regs[R.s4], 10 << 8, 'TLBP hit returns index << 8');
  assert.equal(tlbCpu.cpu.regs[R.s5], 0x80000000, 'TLBP miss sets bit 31 and clears index bits');
  assert.equal(tlbCpu.cpu.lastException, null, 'SwC is accepted without a side effect');
  assert.deepEqual(tlbCpu.tlb.readEntry(10), {
    entryHi: 0x00012005,
    entryLo0: 0x00123407,
    entryLo1: 0x00123506,
    pageMask: 0x00006000,
  });
  assert.equal(tlbCpu.cpu.cop0[R3000A_COP0.INDEX], 0x80000000);
  assert.equal(PSX_TLB_SAVE_STATE_SYSTEM, 'PSX');
  assert.equal(PSX_TLB_SAVE_STATE_BLOCK, 'tlb');
  assert.equal(PSX_TLB_SAVE_STATE_VERSION, 1);

  // TLBWR uses the current Random slot; wired entries 0..7 stay untouched.
  const tlbwr = new PsxSystem();
  tlbwr.tlb.writeEntry(0, {
    entryHi: 0x00020000,
    entryLo0: 0x00100000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  const tlbwrWord = assembleMips('tlbwr', { origin: 0x80000000 });
  tlbwr.bus.loadWords(tlbwrWord.origin, tlbwrWord.words);
  tlbwr.cpu.pc = tlbwrWord.origin;
  tlbwr.cpu.cop0[R3000A_COP0.ENTRYHI] = 0x00024005;
  tlbwr.cpu.cop0[R3000A_COP0.ENTRYLO0] = 0x0010d007;
  tlbwr.cpu.cop0[R3000A_COP0.ENTRYLO1] = 0;
  tlbwr.cpu.cop0[R3000A_COP0.PAGEMASK] = 0;
  tlbwr.tlb.random = 20;
  tlbwr.cpu.step();
  assert.equal(tlbwr.tlb.readEntry(20).entryHi, 0x00024005, 'TLBWR wrote Random slot 20');
  assert.equal(tlbwr.tlb.readEntry(20).entryLo0, 0x0010d007);
  assert.equal(tlbwr.tlb.readEntry(0).entryHi, 0x00020000, 'wired entry 0 unchanged');
  assert.equal(tlbwr.tlb.random, 19, 'Random ticks once per CPU step after TLBWR');
});

test('Round 44 TLB probe and duplicates: first match wins, ASID/global, entry 63, invalid entries', () => {
  const tlb = new PsxTlb();
  tlb.writeEntry(2, {
    entryHi: 0x00004005, // ASID 5, VPN2 0x4000
    entryLo0: 0x00100000 | 0x600,
    entryLo1: 0x00101000 | 0x600,
    pageMask: 0,
  });
  tlb.writeEntry(9, {
    entryHi: 0x00006006,
    entryLo0: 0x00102000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  tlb.writeEntry(63, {
    entryHi: 0x0000e005,
    entryLo0: 0x00104000 | 0x600,
    entryLo1: 0x00105000 | 0x600,
    pageMask: 0,
  });
  tlb.writeEntry(5, {
    entryHi: 0x0000a000,
    entryLo0: 0x0010a000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  tlb.writeEntry(10, {
    entryHi: 0x0000a000,
    entryLo0: 0x0010b000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  tlb.writeEntry(12, {
    entryHi: 0x0000c007,
    entryLo0: 0x0010c000 | 0x100, // invalid (V=0)
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(tlb.probe(0x00004005).register, 2 << 8);
  assert.equal(tlb.probe(0x00004005).index, 2);
  assert.equal(tlb.probe(0x00004006).register, 0x80000000, 'ASID mismatch');
  assert.equal(tlb.probe(0x00006006).register, 9 << 8, 'global ignores ASID');
  assert.equal(tlb.probe(0x0000e005).register, 63 << 8);
  assert.equal(tlb.probe(0x0000f005).register, 63 << 8, 'odd half of entry 63');
  assert.equal(tlb.probe(0x0000a000).register, 5 << 8, 'first duplicate entry wins');
  assert.equal(tlb.probe(0x00002007).register, 0x80000000);
  assert.equal(tlb.probe(0x0000c007).register, 12 << 8, 'invalid entries are probeable (model value)');

  const first = tlb.translate(0x0000a010, 'load', 0);
  assert.equal(first.ok, true);
  assert.equal(first.physical, 0x0010a010);
  assert.equal(first.entryIndex, 5);
  tlb.writeEntry(3, {
    entryHi: 0x0000a000,
    entryLo0: 0x0010f000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(tlb.translate(0x0000a010, 'load', 0).entryIndex, 3, 'lowest matching index wins');
  assert.equal(tlb.translate(0x0000a010, 'load', 0).physical, 0x0010f010);
  tlb.writeEntry(1, {
    entryHi: 0x0000a000,
    entryLo0: 0x0010e000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(tlb.translate(0x0000a010, 'load', 0).entryIndex, 1, 'updated first match wins');
});

test('Round 44 TLB translation: pages, PageMask, ASID/global, non-cacheable, KSEG0/KSEG1/KSEG2 and faults', () => {
  assert.deepEqual(psxAddressRegion(0x00001000), { name: PSX_REGION.KUSEG, cached: true });
  assert.deepEqual(psxAddressRegion(0x80001000), { name: PSX_REGION.KSEG0, cached: true });
  assert.deepEqual(psxAddressRegion(0xa0001000), { name: PSX_REGION.KSEG1, cached: false });
  assert.deepEqual(psxAddressRegion(0xc0001000), { name: PSX_REGION.KSEG2, cached: true });

  const sys = new PsxSystem();
  const bus = sys.bus;
  // KSEG0/KSEG1 direct maps do not touch the TLB.
  sys.cpu.writeMem32(0x80030500, 0x11223344);
  assert.equal(bus.readPhysical32(0x00030500), 0x11223344);
  assert.equal(sys.cpu.readMem32(0xa0030500), 0x11223344);
  assert.equal(sys.cpu.readMem32(0x80030500), 0x11223344);
  assert.equal(sys.tlb.translations, 0);
  assert.throws(() => sys.cpu.readMem32(0x00030500), (error) => {
    assert.equal(error.code, R3000A_EXCEPTION.TLBL);
    assert.equal(error.badVaddr, 0x00030500);
    return true;
  });
  assert.equal(sys.tlb.faults, 1);

  // Paired 4 KiB maps for KUSEG and KSEG2, including stores and odd pages.
  sys.tlb.writeEntry(0, {
    entryHi: 0x00030000,
    entryLo0: 0x00120000 | 0x700,
    entryLo1: 0x00121000 | 0x700,
    pageMask: 0,
  });
  sys.cpu.writeMem32(0x00030010, 0xaaaaaaaa);
  assert.equal(bus.readPhysical32(0x00120010), 0xaaaaaaaa);
  sys.cpu.writeMem32(0x00031020, 0xbbbbbbbb);
  assert.equal(bus.readPhysical32(0x00121020), 0xbbbbbbbb);
  assert.equal(sys.cpu.readMem32(0x00031020), 0xbbbbbbbb);
  sys.tlb.writeEntry(1, {
    entryHi: 0xc0000000,
    entryLo0: 0x00122000 | 0x700,
    entryLo1: 0x00123000 | 0x700,
    pageMask: 0,
  });
  sys.cpu.writeMem32(0xc0000040, 0xcccccccc);
  assert.equal(bus.readPhysical32(0x00122040), 0xcccccccc);
  assert.equal(sys.cpu.readMem32(0xc0001040), 0, 'odd KSEG2 page reads its own physical page');
  assert.throws(() => sys.cpu.readMem32(0xc1000000), (error) => error.code === R3000A_EXCEPTION.TLBL);
  assert.throws(() => sys.cpu.writeMem32(0xc1000000, 1), (error) => error.code === R3000A_EXCEPTION.TLBS);

  // Scratchpad enable and KSEG1 bypass.
  bus.scratchpad[0] = 0x78;
  bus.scratchpad[1] = 0x56;
  bus.scratchpad[2] = 0x34;
  bus.scratchpad[3] = 0x12;
  assert.equal(sys.cpu.readMem32(0x9f800000), 0x12345678, 'KSEG0 scratchpad enabled by BCC reset');
  assert.equal(sys.cpu.readMem32(0xbf800000), 0, 'KSEG1 always bypasses the scratchpad');

  // Single-page entry: EntryHi bit 12 = 1, EntryLo1 ignored.
  const single = new PsxTlb();
  single.writeEntry(0, {
    entryHi: 0x00015000,
    entryLo0: 0x00140000 | 0x700,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.deepEqual(single.translate(0x00015124, 'load'), {
    ok: true, physical: 0x00140124, entryIndex: 0, pageSize: 0x1000, odd: true, nonCacheable: false,
  });
  assert.equal(single.translate(0x00014124, 'load').fault, 'refill');
  assert.equal(single.translate(0x00016000, 'load').fault, 'refill');

  // Paired 16 KiB pages via PageMask 0x6000 (pair 32 KiB).
  const large = new PsxTlb();
  large.writeEntry(4, {
    entryHi: 0x00020000,
    entryLo0: 0x00120000 | 0x700,
    entryLo1: 0x00130000 | 0x700,
    pageMask: 0x00006000,
  });
  assert.deepEqual(large.translate(0x00021234, 'load'), {
    ok: true, physical: 0x00121234, entryIndex: 4, pageSize: 0x4000, odd: false, nonCacheable: false,
  });
  assert.deepEqual(large.translate(0x00025234, 'load'), {
    ok: true, physical: 0x00131234, entryIndex: 4, pageSize: 0x4000, odd: true, nonCacheable: false,
  });
  assert.equal(large.probe(0x00021234).register, 4 << 8);
  assert.equal(large.probe(0x00025234).register, 4 << 8);
  assert.equal(large.translate(0x00028000, 'load').fault, 'refill', 'outside the 32 KiB pair');

  // ASID and global matching.
  const asid = new PsxTlb();
  asid.writeEntry(0, {
    entryHi: 0x00030000 | 5,
    entryLo0: 0x00150000 | 0x600,
    entryLo1: 0x00151000 | 0x600,
    pageMask: 0,
  });
  assert.equal(asid.translate(0x00030000, 'load', 5).ok, true);
  assert.equal(asid.translate(0x00030000, 'load', 6).fault, 'refill');
  asid.writeEntry(0, {
    entryHi: 0x00030000 | 5,
    entryLo0: 0x00150000 | 0x600,
    entryLo1: 0x00151000 | 0x700, // G only in EntryLo1 makes both halves global
    pageMask: 0,
  });
  assert.equal(asid.translate(0x00030000, 'load', 6).ok, true);
  assert.equal(asid.translate(0x00030000, 'load', 6).physical, 0x00150000);

  // Faults: refill / invalid / modified, exact causes and BadVAddr.
  const faults = new PsxTlb();
  assert.deepEqual(faults.translate(0x00010000, 'load'), {
    ok: false, fault: 'refill', cause: 2, badVaddr: 0x00010000,
  });
  assert.deepEqual(faults.translate(0x00010000, 'store'), {
    ok: false, fault: 'refill', cause: 3, badVaddr: 0x00010000,
  });
  assert.deepEqual(faults.translate(0x00010000, 'fetch'), {
    ok: false, fault: 'refill', cause: 2, badVaddr: 0x00010000,
  });
  faults.writeEntry(0, {
    entryHi: 0x00010000,
    entryLo0: 0x00100000 | PSX_TLB_ENTRYLO.G,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.deepEqual(faults.translate(0x00010004, 'load'), {
    ok: false, fault: 'invalid', cause: 2, badVaddr: 0x00010004,
  });
  assert.equal(faults.translate(0x00010004, 'store').fault, 'invalid');
  assert.equal(faults.translate(0x00010004, 'store').cause, 3);
  faults.writeEntry(0, {
    entryHi: 0x00010000,
    entryLo0: 0x00100000 | PSX_TLB_ENTRYLO.V | PSX_TLB_ENTRYLO.G,
    entryLo1: 0,
    pageMask: 0,
  });
  const load = faults.translate(0x00010008, 'load');
  assert.equal(load.ok, true);
  assert.equal(load.physical, 0x00100008);
  assert.equal(load.nonCacheable, false);
  assert.deepEqual(faults.translate(0x00010008, 'store'), {
    ok: false, fault: 'modified', cause: 1, badVaddr: 0x00010008,
  });
  faults.writeEntry(0, {
    entryHi: 0x00010000,
    entryLo0: 0x00100000 | PSX_TLB_ENTRYLO.N | PSX_TLB_ENTRYLO.D | PSX_TLB_ENTRYLO.V | PSX_TLB_ENTRYLO.G,
    entryLo1: 0,
    pageMask: 0,
  });
  const store = faults.translate(0x0001000c, 'store');
  assert.equal(store.ok, true);
  assert.equal(store.physical, 0x0010000c);
  assert.equal(store.nonCacheable, true);

  // Alternate low-bit flags (D_ALT/V_ALT/G_ALT).
  faults.writeEntry(1, {
    entryHi: 0x00014000 | 5,
    entryLo0: 0x00110000 | PSX_TLB_ENTRYLO.V_ALT | PSX_TLB_ENTRYLO.G_ALT,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(faults.translate(0x00014000, 'load', 7).ok, true, 'G_ALT makes the entry global');
  assert.equal(faults.translate(0x00014000, 'store', 7).fault, 'modified');
  faults.writeEntry(2, {
    entryHi: 0x00018000,
    entryLo0: 0x00120000 | PSX_TLB_ENTRYLO.V_ALT | PSX_TLB_ENTRYLO.D_ALT | PSX_TLB_ENTRYLO.G_ALT,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(faults.translate(0x00018000, 'store').ok, true);

  // Missing V on one half of a pair faults that half.
  faults.writeEntry(3, {
    entryHi: 0x0001c000,
    entryLo0: 0x00130000 | PSX_TLB_ENTRYLO.V | PSX_TLB_ENTRYLO.D | PSX_TLB_ENTRYLO.G,
    entryLo1: 0x00131000 | PSX_TLB_ENTRYLO.G,
    pageMask: 0,
  });
  assert.equal(faults.translate(0x0001c000, 'load').physical, 0x00130000);
  assert.equal(faults.translate(0x0001d000, 'load').fault, 'invalid');
});

test('Round 44 TLB exceptions through the CPU exception path: cause codes, EPC, BadVAddr, Context, vectors', () => {
  // Load refill in KUSEG.
  const loadRefill = singleInstruction('lw $t1, 0($t0)', (sys) => {
    sys.cpu.regs[R.t0] = 0x00010000;
  });
  assert.equal(loadRefill.cycles, 1);
  assert.equal(loadRefill.sys.cpu.lastException.code, R3000A_EXCEPTION.TLBL);
  assert.equal(loadRefill.sys.cpu.lastException.epc, 0x80000000);
  assert.equal(loadRefill.sys.cpu.lastException.badVaddr, 0x00010000);
  assert.equal(loadRefill.sys.cpu.lastException.bd, false);
  assert.equal(loadRefill.sys.cpu.lastException.vector, R3000A_GENERAL_VECTOR);
  assert.equal(loadRefill.sys.cpu.pc, R3000A_GENERAL_VECTOR);
  assert.equal(loadRefill.sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 2 << 2);
  assert.equal(loadRefill.sys.cpu.cop0[R3000A_COP0.BADVADDR], 0x00010000);
  assert.equal(loadRefill.sys.cpu.cop0[R3000A_COP0.EPC], 0x80000000);
  assert.equal(loadRefill.sys.cpu.cop0[R3000A_COP0.CONTEXT], (0x00010000 >>> 10) & 0x001ffffc);

  // Store refill: TLBS code 3, no bus side effect.
  const storeRefill = singleInstruction('sw $t1, 0($t0)', (sys) => {
    sys.cpu.regs[R.t0] = 0x00020004;
    sys.cpu.regs[R.t1] = 0x11223344;
  });
  assert.equal(storeRefill.sys.cpu.lastException.code, R3000A_EXCEPTION.TLBS);
  assert.equal(storeRefill.sys.cpu.lastException.badVaddr, 0x00020004);
  assert.equal(storeRefill.sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 3 << 2);
  assert.equal(storeRefill.sys.bus.unmappedWrites, 0, 'faulting store never reaches the bus');

  // Invalid V=0: load -> TLBL, store -> TLBS.
  const invalidLoad = singleInstruction('lw $t1, 0($t0)', (sys) => {
    sys.tlb.writeEntry(0, {
      entryHi: 0x00030000,
      entryLo0: 0x00150000 | PSX_TLB_ENTRYLO.G, // V=0
      entryLo1: 0,
      pageMask: 0,
    });
    sys.cpu.regs[R.t0] = 0x00030008;
  });
  assert.equal(invalidLoad.sys.cpu.lastException.code, R3000A_EXCEPTION.TLBL);
  assert.equal(invalidLoad.sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 2 << 2);
  assert.equal(invalidLoad.sys.cpu.cop0[R3000A_COP0.BADVADDR], 0x00030008);
  assert.equal(invalidLoad.sys.cpu.cop0[R3000A_COP0.CONTEXT], (0x00030008 >>> 10) & 0x001ffffc);

  const invalidStore = singleInstruction('sw $t1, 0($t0)', (sys) => {
    sys.tlb.writeEntry(0, {
      entryHi: 0x00030000,
      entryLo0: 0x00150000 | PSX_TLB_ENTRYLO.G,
      entryLo1: 0,
      pageMask: 0,
    });
    sys.cpu.regs[R.t0] = 0x00030008;
    sys.cpu.regs[R.t1] = 0x55;
  });
  assert.equal(invalidStore.sys.cpu.lastException.code, R3000A_EXCEPTION.TLBS);
  assert.equal(invalidStore.sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 3 << 2);
  assert.equal(invalidStore.sys.bus.unmappedWrites, 0);

  // Modified D=0: load works, store raises MOD (code 1 / Cause 4) without writing.
  const modified = new PsxSystem();
  modified.bus.writePhysical32(0x00050004, 0xdeadbeef);
  modified.tlb.writeEntry(0, {
    entryHi: 0x00040000,
    entryLo0: 0x00050000 | PSX_TLB_ENTRYLO.V | PSX_TLB_ENTRYLO.G,
    entryLo1: 0,
    pageMask: 0,
  });
  assert.equal(modified.cpu.readMem32(0x00040004), 0xdeadbeef, 'D=0 load succeeds');
  const modifiedStore = singleInstruction('sw $t1, 0($t0)', (sys) => {
    sys.tlb.writeEntry(0, {
      entryHi: 0x00040000,
      entryLo0: 0x00050000 | PSX_TLB_ENTRYLO.V | PSX_TLB_ENTRYLO.G,
      entryLo1: 0,
      pageMask: 0,
    });
    sys.cpu.regs[R.t0] = 0x00040004;
    sys.cpu.regs[R.t1] = 0xcafebabe;
  });
  assert.equal(modifiedStore.sys.cpu.lastException.code, R3000A_EXCEPTION.MODIFIED);
  assert.equal(modifiedStore.sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 1 << 2);
  assert.equal(modifiedStore.sys.cpu.cop0[R3000A_COP0.BADVADDR], 0x00040004);
  assert.equal(modifiedStore.sys.cpu.cop0[R3000A_COP0.EPC], 0x80000000);
  assert.equal(modifiedStore.sys.cpu.cop0[R3000A_COP0.CONTEXT], (0x00040004 >>> 10) & 0x001ffffc);
  assert.equal(modifiedStore.sys.bus.unmappedWrites, 0);

  // BEV=1 uses the boot-ROM general vector BFC00180h.
  const bev = singleInstruction('lw $t1, 0($t0)', (sys) => {
    sys.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.BEV;
    sys.cpu.regs[R.t0] = 0x00060000;
  });
  assert.equal(bev.sys.cpu.lastException.code, R3000A_EXCEPTION.TLBL);
  assert.equal(bev.sys.cpu.lastException.vector, R3000A_GENERAL_VECTOR_BEV);
  assert.equal(bev.sys.cpu.pc, R3000A_GENERAL_VECTOR_BEV);
  assert.equal(bev.sys.cpu.cop0[R3000A_COP0.EPC], 0x80000000);

  // Instruction fetch from unmapped KUSEG: TLBL with EPC=BadVAddr=fetch PC.
  const fetchFault = new PsxSystem();
  fetchFault.cpu.cop0[R3000A_COP0.STATUS] = 0;
  fetchFault.cpu.pc = 0x00070000;
  fetchFault.cpu.step();
  assert.equal(fetchFault.cpu.lastException.code, R3000A_EXCEPTION.TLBL);
  assert.equal(fetchFault.cpu.lastException.epc, 0x00070000);
  assert.equal(fetchFault.cpu.lastException.badVaddr, 0x00070000);
  assert.equal(fetchFault.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, 2 << 2);
  assert.equal(fetchFault.cpu.pc, R3000A_GENERAL_VECTOR);
});

test('Round 44 physical regions: sizes, RAM mirror, scratchpad, BIOS, expansion and outside behaviour', () => {
  assert.equal(PSX_PHYSICAL_MASK, 0x1fffffff);
  assert.equal(PSX_RAM_SIZE, 2 * 1024 * 1024);
  assert.equal(PSX_SCRATCHPAD_SIZE, 0x400);
  assert.equal(PSX_IO_SIZE, 0x1000);
  assert.equal(PSX_BIOS_SIZE, 0x80000);
  assert.equal(PSX_EXPANSION1_SIZE, 0x800000);
  assert.equal(PSX_EXPANSION2_SIZE, 0x2000);
  assert.equal(PSX_EXPANSION3_SIZE, 0x200000);
  assert.deepEqual(PSX_MEMORY_REGIONS.map((region) => region.name), [
    'main-ram', 'scratchpad', 'expansion1', 'io', 'expansion2', 'expansion3', 'bios',
  ]);
  const byName = Object.fromEntries(PSX_MEMORY_REGIONS.map((region) => [region.name, region]));
  assert.equal(byName['main-ram'].size, 0x200000);
  assert.equal(byName['main-ram'].window, 0x800000);
  assert.equal(byName['main-ram'].mirrored, true);
  assert.equal(byName.scratchpad.size, 0x400);
  assert.equal(byName.expansion1.window, 0x800000);
  assert.equal(byName.bios.size, 0x80000);
  assert.equal(byName.bios.writable, false);

  const bus = new PsxBus();
  // RAM mirrored modulo 2 MiB across the first 8 MiB.
  bus.writePhysical32(0x00000100, 0x11223344);
  assert.equal(bus.readPhysical32(0x00200100, { allowScratchpad: false }), 0x11223344);
  assert.equal(bus.readPhysical32(0x00400100, { allowScratchpad: false }), 0x11223344);
  assert.equal(bus.readPhysical32(0x00600100, { allowScratchpad: false }), 0x11223344);
  bus.writePhysical32(0x007ffffc, 0x99aabbcc);
  assert.equal(bus.readPhysical32(0x001ffffc, { allowScratchpad: false }), 0x99aabbcc);
  assert.equal(bus.readPhysical32(0x00800000, { allowScratchpad: false }), 0, 'past the 8 MiB mirror');
  assert.ok(bus.unmappedReads > 0);
  const writesBefore = bus.unmappedWrites;
  bus.writePhysical32(0x00800000, 0x12345678, { allowScratchpad: false });
  assert.equal(bus.unmappedWrites, writesBefore + 1);
  assert.equal(bus.readPhysical32(0x00800000, { allowScratchpad: false }), 0);

  // Scratchpad 1 KiB, enabled/disabled and KSEG1 bypass.
  bus.writePhysical32(0x1f800000, 0x55667788, { allowScratchpad: true });
  assert.equal(bus.readPhysical32(0x1f800000, { allowScratchpad: true }), 0x55667788);
  assert.equal(bus.readPhysical32(0x1f800000, { allowScratchpad: false }), 0, 'disabled scratchpad is unmapped');
  bus.writePhysical32(0x1f8003fc, 0xaabbccdd, { allowScratchpad: true });
  assert.equal(bus.readPhysical32(0x1f8003fc, { allowScratchpad: true }), 0xaabbccdd);
  assert.equal(bus.readPhysical32(0x1f800400, { allowScratchpad: true }), 0, 'past the 1 KiB scratchpad');
  assert.equal(bus.readPhysical32(0x3f800000, { allowScratchpad: true }), 0, 'physical 3F800000h is unmapped');
  const scratchBefore = bus.unmappedReads;
  assert.equal(bus.readPhysical32(0x1f800400, { allowScratchpad: false }), 0);
  assert.equal(bus.unmappedReads, scratchBefore + 1);

  // BIOS backing: read-only, counted writes, outside 1FC7FFFFh unmapped.
  const bios = new Uint8Array(PSX_BIOS_SIZE);
  bios[0] = 0x44; bios[1] = 0x33; bios[2] = 0x22; bios[3] = 0x11;
  bios[0x7fffc] = 0xcc; bios[0x7fffd] = 0xbb; bios[0x7fffe] = 0xaa; bios[0x7ffff] = 0x99;
  const biosBus = new PsxBus({ bios });
  assert.equal(biosBus.readPhysical32(0x1fc00000), 0x11223344);
  assert.equal(biosBus.readPhysical32(0x1fc7fffc), 0x99aabbcc);
  const biosWritesBefore = biosBus.biosWrites;
  biosBus.writePhysical32(0x1fc00000, 0xdeadbeef);
  assert.equal(biosBus.biosWrites, biosWritesBefore + 1);
  assert.equal(biosBus.readPhysical32(0x1fc00000), 0x11223344, 'BIOS write is ignored');
  assert.equal(biosBus.readPhysical32(0x1fc80000), 0);
  assert.equal(new PsxBus().readPhysical32(0x1fc00000), 0, 'no BIOS backing reads 0');

  // Expansion 1 backing and empty windows 2/3.
  const expansion = new Uint8Array(0x2000);
  expansion[0] = 0xd4; expansion[1] = 0xc3; expansion[2] = 0xb2; expansion[3] = 0xa1;
  const expBus = new PsxBus({ expansion });
  assert.equal(expBus.readPhysical32(0x1f000000), 0xa1b2c3d4);
  expBus.writePhysical32(0x1f000100, 0x10203040);
  assert.equal(expBus.readPhysical32(0x1f000100), 0x10203040);
  expBus.writePhysical32(0x1f7ffffc, 0x13579bdf);
  assert.equal(expBus.readPhysical32(0x1f7ffffc), 0x13579bdf, 'expansion 1 window is 8 MiB');
  const emptyBus = new PsxBus();
  const expReadsBefore = emptyBus.expansionReads;
  assert.equal(emptyBus.readPhysical32(0x1f000100), 0, 'unpopulated expansion 1 reads 0');
  assert.equal(emptyBus.expansionReads, expReadsBefore + 1);
  const expWritesBefore = emptyBus.expansionWrites;
  emptyBus.writePhysical32(0x1f000100, 0x55667788);
  assert.equal(emptyBus.expansionWrites, expWritesBefore + 1);
  assert.equal(emptyBus.readPhysical32(0x1f000100), 0, 'unpopulated expansion 1 write ignored');
  assert.equal(emptyBus.readPhysical32(0x1f802000), 0, 'expansion 2 empty');
  assert.equal(emptyBus.readPhysical32(0x1fa00000), 0, 'expansion 3 empty');
  const unmappedBefore = emptyBus.unmappedWrites;
  const expWritesBefore2 = emptyBus.expansionWrites;
  emptyBus.writePhysical32(0x1f803000, 0x1234);
  emptyBus.writePhysical32(0x1fa00000, 0x1234);
  assert.equal(emptyBus.expansionWrites, expWritesBefore2 + 2, 'expansion 2/3 windows ignore writes and count them');
  assert.equal(emptyBus.unmappedWrites, unmappedBefore, 'writes inside the empty expansion windows are not unmapped');
  assert.equal(emptyBus.readPhysical32(0x1f7ffffc), 0);
  assert.equal(emptyBus.readPhysical32(0x1fc80000), 0);
  assert.equal(emptyBus.readPhysical32(0x20000000), 0, 'physical space end');
});

test('Round 44 Random register: countdown 63..8, wrap, reset and CPU tick', () => {
  const tlb = new PsxTlb();
  assert.equal(tlb.random, 63);
  assert.equal(tlb.readRandom(), 63 << 8);
  assert.equal(tlb.tick(1), 62);
  assert.equal(tlb.readRandom(), 62 << 8);
  assert.equal(tlb.tick(3), 59);
  tlb.random = 9;
  assert.equal(tlb.tick(1), 8);
  assert.equal(tlb.tick(1), 63, 'counts 8 -> 63 (wrap, no wired range below 8)');
  tlb.random = 20;
  assert.equal(tlb.tick(0), 20, 'zero cycles do not change Random');
  const wr = tlb.writeRandom({ entryHi: 0x00088000, entryLo0: 0x700, entryLo1: 0, pageMask: 0 });
  assert.equal(wr.index, 20);
  assert.equal(tlb.readEntry(20).entryHi, 0x00088000);

  const sys = new PsxSystem();
  sys.bus.loadWords(0x80000000, [0, 0, 0, 0, 0, 0, 0, 0]);
  sys.cpu.pc = 0x80000000;
  sys.cpu.tlb.random = 63;
  for (let i = 0; i < 5; i++) sys.cpu.step();
  assert.equal(sys.cpu.tlb.random, 58, 'one Random tick per executed CPU step');
});

test('Round 44 TLB/Cache save-state: versioned blocks, CPU snapshots and old v1/v2 states reset missing engines', () => {
  const sys = new PsxSystem();
  sys.bus.loadWords(0x80000000, [0x24010007, 0, 0, 0]); // addiu $at,$zero,7
  sys.cpu.pc = 0x80000000;
  sys.step();
  sys.tlb.writeEntry(3, {
    entryHi: 0x00012005,
    entryLo0: 0x00123407,
    entryLo1: 0x00123506,
    pageMask: 0x00006000,
  });
  sys.tlb.random = 42;
  sys.cache.writeControl(0x00000804);
  sys.cache.isolatedWrite(0x400, 4, 9);
  sys.cache.writeControl(0x00000080);
  sys.cache.isolatedWrite(0x40, 4, 0xa1b2c3d4);
  sys.cache.writeControl(0x0001e988);
  sys.cache.fetchInstruction(0x1000, () => 0xdeadbeef);

  const tlbBlock = sys.tlb.saveState();
  assert.equal(tlbBlock.system, 'PSX');
  assert.equal(tlbBlock.block, 'tlb');
  assert.equal(tlbBlock.version, 1);
  assert.equal(tlbBlock.state.entries.length, 64);
  assert.equal(tlbBlock.state.random, 42);
  const restoredTlb = new PsxTlb();
  assert.equal(restoredTlb.loadState(tlbBlock), true);
  assert.deepEqual(restoredTlb.saveState(), tlbBlock);
  assert.deepEqual(restoredTlb.readEntry(3), sys.tlb.readEntry(3));
  assert.equal(restoredTlb.random, 42);
  assert.equal(restoredTlb.loadState(null), false);
  assert.throws(() => restoredTlb.loadState({ block: 'cache', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restoredTlb.loadState({ block: 'tlb', version: 2, state: {} }), /Unsupported TLB save-state version/);

  const saved = sys.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5);
  assert.deepEqual(Object.keys(saved.blocks).sort(), ['cache', 'cdrom', 'cpu', 'debug', 'dma', 'gpu', 'gte', 'intc', 'memory', 'ot', 'pads', 'sio', 'spu', 'timers', 'tlb']);
  assert.equal(saved.blocks.tlb.block, 'tlb');
  assert.equal(saved.blocks.cache.block, 'cache');
  assert.equal(saved.blocks.cpu.tlb.block, 'tlb');
  assert.equal(saved.blocks.cpu.cache.block, 'cache');
  assert.equal(saved.blocks.cache.state.control, 0x0001e988);

  const restored = new PsxSystem();
  assert.equal(restored.loadState(saved), true);
  assert.equal(restored.cpu.pc, sys.cpu.pc);
  assert.equal(restored.cpu.regs[1], 7);
  assert.deepEqual(restored.tlb.readEntry(3), sys.tlb.readEntry(3));
  assert.equal(restored.tlb.random, 42);
  assert.equal(restored.cache.readControl(), 0x0001e988);
  assert.deepEqual(restored.cache.lookupDataWord(0x40), { hit: true, index: 16, tag: 0, word: 0xa1b2c3d4 });
  assert.equal(restored.cache.fetchInstruction(0x1000, () => 0), 0xdeadbeef, 'I-cache data restored');
  restored.cache.writeControl(0x00000804);
  assert.equal(restored.cache.isolatedRead(0x400, 4).value, 0x19, 'I-cache tag restored (valid + tag match)');

  // Old CPU snapshot without TLB/cache fields resets both engines.
  const oldCpu = { ...saved.blocks.cpu };
  delete oldCpu.tlb;
  delete oldCpu.cache;
  const oldCpuSys = new PsxSystem();
  oldCpuSys.tlb.writeEntry(0, { entryHi: 0x10000, entryLo0: 0x700, entryLo1: 0, pageMask: 0 });
  oldCpuSys.cache.writeControl(0x00000080);
  oldCpuSys.cpu.loadState(oldCpu);
  assert.equal(oldCpuSys.cpu.pc, sys.cpu.pc);
  assert.equal(oldCpuSys.cpu.regs[1], 7);
  assert.deepEqual(oldCpuSys.tlb.readEntry(0), { entryHi: 0, entryLo0: 0, entryLo1: 0, pageMask: 0 });
  assert.equal(oldCpuSys.tlb.random, 63);
  assert.equal(oldCpuSys.cache.readControl(), 0x0001e988);

  // Old v2 PSX state (R43: cpu+gte+spu without tlb/cache) still loads.
  const oldV2 = {
    system: 'PSX',
    version: 2,
    blocks: {
      cpu: oldCpu,
      gte: saved.blocks.gte,
      spu: saved.blocks.spu,
    },
  };
  const oldV2Sys = new PsxSystem();
  oldV2Sys.tlb.writeEntry(0, { entryHi: 0x20000, entryLo0: 0x700, entryLo1: 0x00006000, pageMask: 0 });
  oldV2Sys.cache.writeControl(0x00000080);
  oldV2Sys.cache.isolatedWrite(0x40, 4, 0x77777777);
  assert.equal(oldV2Sys.loadState(oldV2), true);
  assert.equal(oldV2Sys.cpu.regs[1], 7);
  assert.deepEqual(oldV2Sys.tlb.readEntry(0), { entryHi: 0, entryLo0: 0, entryLo1: 0, pageMask: 0 });
  assert.equal(oldV2Sys.tlb.random, 63);
  assert.equal(oldV2Sys.cache.readControl(), 0x0001e988);
  assert.equal(oldV2Sys.cache.lookupDataWord(0x40).hit, false, 'old state resets D-cache tags');

  // Old v1 PSX state and raw legacy CPU snapshot also load.
  const oldV1Sys = new PsxSystem();
  assert.equal(oldV1Sys.loadState({ system: 'PSX', version: 1, blocks: { cpu: oldCpu, gte: saved.blocks.gte, spu: saved.blocks.spu } }), true);
  assert.equal(oldV1Sys.cpu.regs[1], 7);
  assert.deepEqual(oldV1Sys.tlb.readEntry(0), { entryHi: 0, entryLo0: 0, entryLo1: 0, pageMask: 0 });
  const rawOld = new PsxSystem();
  rawOld.tlb.writeEntry(0, { entryHi: 0x30000, entryLo0: 0x700, entryLo1: 0, pageMask: 0 });
  rawOld.cache.writeControl(0x00000080);
  assert.equal(rawOld.loadState(oldCpu), true);
  assert.equal(rawOld.cpu.regs[1], 7);
  assert.deepEqual(rawOld.tlb.readEntry(0), { entryHi: 0, entryLo0: 0, entryLo1: 0, pageMask: 0 });
  assert.equal(rawOld.cache.readControl(), 0x0001e988);
});

test('Round 44 legacy PsxBus.loadWords KUSEG preload keeps the old direct KUSEG mapping', () => {
  const bus = new PsxBus();
  const program = assembleMips(`
    addiu $t0, $zero, -1
  _halt:
    j _halt
    nop
  `, { origin: 0x00001000 });
  assert.equal(bus.legacyKusegPreloaded, false);
  bus.loadWords(program.origin, program.words);
  assert.equal(bus.legacyKusegPreloaded, true, 'KUSEG loadWords marks the legacy compatibility mode');
  const sys = new PsxSystem({ bus });
  assert.equal(sys.cpu.legacyKusegDirect, true);
  sys.cpu.pc = program.origin;
  let steps = 0;
  while (steps < 50 && !sys.isSelfJump()) {
    sys.step();
    steps += 1;
  }
  assert.ok(sys.isSelfJump(), 'legacy KUSEG program reaches its halt loop');
  assert.equal(sys.cpu.lastException, null);
  assert.equal(sys.cpu.regs[R.t0] >>> 0, 0xffffffff);
  assert.equal(sys.cpu.pc >>> 0, 0x00001004);
  // A fresh system without a legacy KUSEG preload still translates KUSEG via the TLB.
  assert.equal(new PsxSystem().cpu.legacyKusegDirect, false);
});
