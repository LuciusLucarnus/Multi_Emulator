/**
 * PolyCore – PlayStation 1 TLB (Round 44 model).
 *
 * The real PlayStation 1 (R3000A on PSX) has no MMU/TLB; KUSEG/KSEG0/KSEG1 are
 * direct-mapped and TLB COP0 instructions are reserved (PSX-SPX, Nocash PSX
 * Specifications; IDT R30xx manual for the generic R3000). PolyCore models a
 * 64-entry TLB as requested for Round 44 so that KUSEG can be translated,
 * TLB exceptions can be raised and a real software-managed MMU can be tested.
 *
 * Model layout (documented in systems/psx/README.md):
 * - 64 entries ({entryHi, entryLo0, entryLo1, pageMask}) in probe order 0..63;
 *   the first matching entry wins (no duplicate detection / TS shutdown).
 * - Index and Random use bits [13:8] (value = index << 8); Random counts down
 *   through 8..63 (one step per CPU cycle) and resets to 63. TLBWR writes at
 *   the current Random index and never touches the wired entries 0..7.
 * - EntryLo flags follow the dual convention:
 *     N=0x800, D=0x400, V=0x200, G=0x100  (R3000A / PSX software convention)
 *     D=0x004, V=0x002, G=0x001           (R4000-style low-bit aliases)
 *   A page is valid/dirty/global when either the R3000A bit or the low alias
 *   bit is set.
 * - PageMask 0 selects the R3000A hybrid layout: EntryHi bit 12 = 1 marks a
 *   single 4 KiB page mapped by EntryLo0 (the odd page of the R3000 pair);
 *   EntryHi bit 12 = 0 marks a paired 4 KiB even/odd mapping via EntryLo0 /
 *   EntryLo1. PageMask != 0 selects a paired mapping of 2 * pageSize with the
 *   page size taken from the highest set PageMask bit (4 KiB..16 MiB).
 * - Global (G in either EntryLo) ignores the 8-bit ASID in EntryHi[7:0].
 * - Translation faults: no physical match -> 'refill' (TLBL/TLBS); V=0 ->
 *   'invalid' (TLBL/TLBS); store with D=0 -> 'modified' (MOD).
 */
export const PSX_TLB_ENTRIES = 64;
export const PSX_TLB_INDEX_MASK = 0x3f;
export const PSX_TLB_INDEX_SHIFT = 8;
export const PSX_TLB_INDEX_WRITE_MASK = 0x00003f00;
export const PSX_TLB_INDEX_PROBE_MISS = 0x80000000;
export const PSX_TLB_RANDOM_MIN = 8;
export const PSX_TLB_RANDOM_MAX = 63;
export const PSX_TLB_RANDOM_RESET = 63;
export const PSX_TLB_ENTRYHI_WRITE_MASK = 0xfffff0ff;
export const PSX_TLB_ENTRYLO_WRITE_MASK = 0xffffff07;
export const PSX_TLB_PAGEMASK_WRITE_MASK = 0x01ffe000;
export const PSX_TLB_CONTEXT_WRITE_MASK = 0xffe00000;
export const PSX_TLB_CONTEXT_BADVPN_MASK = 0x001ffffc;
export const PSX_TLB_ASID_MASK = 0xff;
export const PSX_TLB_PAGE_SIZE_4K = 0x1000;
export const PSX_TLB_PAGE_SIZE_MAX = 0x01000000;
export const PSX_TLB_SAVE_STATE_SYSTEM = 'PSX';
export const PSX_TLB_SAVE_STATE_BLOCK = 'tlb';
export const PSX_TLB_SAVE_STATE_VERSION = 1;

export const PSX_TLB_ENTRYLO = Object.freeze({
  N: 0x800,
  D: 0x400,
  V: 0x200,
  G: 0x100,
  D_ALT: 0x004,
  V_ALT: 0x002,
  G_ALT: 0x001,
});

export const PSX_TLB_FAULT = Object.freeze({
  REFILL: 'refill',
  INVALID: 'invalid',
  MODIFIED: 'modified',
});

export function tlbEntryLoValid(entryLo) {
  const lo = entryLo >>> 0;
  return (lo & PSX_TLB_ENTRYLO.V) !== 0 || (lo & PSX_TLB_ENTRYLO.V_ALT) !== 0;
}

export function tlbEntryLoDirty(entryLo) {
  const lo = entryLo >>> 0;
  return (lo & PSX_TLB_ENTRYLO.D) !== 0 || (lo & PSX_TLB_ENTRYLO.D_ALT) !== 0;
}

export function tlbEntryLoGlobal(entryLo) {
  const lo = entryLo >>> 0;
  return (lo & PSX_TLB_ENTRYLO.G) !== 0 || (lo & PSX_TLB_ENTRYLO.G_ALT) !== 0;
}

export function tlbEntryLoNonCacheable(entryLo) {
  return ((entryLo >>> 0) & PSX_TLB_ENTRYLO.N) !== 0;
}

/** Page size encoded by a PageMask (4 KiB when zero or no valid bit). */
export function tlbPageSizeForMask(pageMask) {
  const mask = (pageMask >>> 0) & PSX_TLB_PAGEMASK_WRITE_MASK;
  if (mask === 0) return PSX_TLB_PAGE_SIZE_4K;
  for (let bit = 31; bit >= 12; bit--) {
    if (((mask >>> bit) & 1) !== 0) {
      const size = 2 ** bit;
      return size > PSX_TLB_PAGE_SIZE_MAX ? PSX_TLB_PAGE_SIZE_MAX : size;
    }
  }
  return PSX_TLB_PAGE_SIZE_4K;
}

function u32(value) {
  return Number(value ?? 0) >>> 0;
}

function matchesEntryHiVpn(entry, vaddr) {
  const entryHi = entry.entryHi >>> 0;
  const vpn2 = (entryHi & 0xffffe000) >>> 0;
  const pageMask = (entry.pageMask >>> 0) & PSX_TLB_PAGEMASK_WRITE_MASK;
  if (pageMask !== 0) {
    const pageSize = tlbPageSizeForMask(pageMask);
    const pairMask = (~((pageSize * 2) - 1)) >>> 0;
    return ((vaddr & pairMask) >>> 0) === ((entryHi & pairMask) >>> 0);
  }
  if ((entryHi & 0x1000) !== 0) {
    // R3000A single-page entry (odd page marker in EntryHi bit 12).
    return ((vaddr & 0xfffff000) >>> 0) === ((entryHi & 0xfffff000) >>> 0);
  }
  return ((vaddr & 0xffffe000) >>> 0) === vpn2;
}

function matchesAsid(entry, asid) {
  if (tlbEntryLoGlobal(entry.entryLo0) || tlbEntryLoGlobal(entry.entryLo1)) return true;
  return ((entry.entryHi & PSX_TLB_ASID_MASK) === (asid & PSX_TLB_ASID_MASK));
}

function isSinglePageEntry(entry) {
  const pageMask = (entry.pageMask >>> 0) & PSX_TLB_PAGEMASK_WRITE_MASK;
  return pageMask === 0 && ((entry.entryHi >>> 0) & 0x1000) !== 0;
}

export class PsxTlb {
  constructor() {
    this.entries = Array.from({ length: PSX_TLB_ENTRIES }, () => ({
      entryHi: 0,
      entryLo0: 0,
      entryLo1: 0,
      pageMask: 0,
    }));
    this.reset();
  }

  reset() {
    for (const entry of this.entries) {
      entry.entryHi = 0;
      entry.entryLo0 = 0;
      entry.entryLo1 = 0;
      entry.pageMask = 0;
    }
    this.random = PSX_TLB_RANDOM_RESET;
    this.translations = 0;
    this.faults = 0;
    this.probes = 0;
    return this;
  }

  /** Advance the Random register by `cycles` CPU cycles (counts 63..8, wraps 8->63). */
  tick(cycles = 1) {
    const steps = Math.max(0, Math.trunc(Number(cycles) || 0));
    if (steps === 0) return this.random;
    const span = PSX_TLB_RANDOM_MAX - PSX_TLB_RANDOM_MIN + 1;
    const offset = this.random - PSX_TLB_RANDOM_MIN;
    this.random = PSX_TLB_RANDOM_MIN + ((offset - steps) % span + span) % span;
    return this.random;
  }

  /** Value returned by MFC0 Random: index in bits [13:8]. */
  readRandom() {
    return (this.random << PSX_TLB_INDEX_SHIFT) >>> 0;
  }

  indexValue(index) {
    return ((index & PSX_TLB_INDEX_MASK) << PSX_TLB_INDEX_SHIFT) >>> 0;
  }

  readEntry(index) {
    const entry = this.entries[index & PSX_TLB_INDEX_MASK];
    return {
      entryHi: entry.entryHi >>> 0,
      entryLo0: entry.entryLo0 >>> 0,
      entryLo1: entry.entryLo1 >>> 0,
      pageMask: entry.pageMask >>> 0,
    };
  }

  writeEntry(index, { entryHi = 0, entryLo0 = 0, entryLo1 = 0, pageMask = 0 } = {}) {
    const entry = this.entries[index & PSX_TLB_INDEX_MASK];
    entry.entryHi = u32(entryHi) & PSX_TLB_ENTRYHI_WRITE_MASK;
    entry.entryLo0 = u32(entryLo0) & PSX_TLB_ENTRYLO_WRITE_MASK;
    entry.entryLo1 = u32(entryLo1) & PSX_TLB_ENTRYLO_WRITE_MASK;
    entry.pageMask = u32(pageMask) & PSX_TLB_PAGEMASK_WRITE_MASK;
    return this.readEntry(index);
  }

  /** TLBWI: write the entry selected by Index (bits [13:8] in `indexRegister`). */
  writeIndexed(indexRegister, registers) {
    const index = ((indexRegister >>> PSX_TLB_INDEX_SHIFT) & PSX_TLB_INDEX_MASK);
    return this.writeEntry(index, registers);
  }

  /** TLBWR: write at the current Random register index. */
  writeRandom(registers) {
    const index = this.random & PSX_TLB_INDEX_MASK;
    return { index, entry: this.writeEntry(index, registers) };
  }

  /**
   * TLBP: search all 64 entries for EntryHi (VPN + ASID). Validity bits do not
   * matter; availability of an entry initially requires V=1 in real hardware,
   * but PolyCore probes every entry so software can find invalid entries too
   * (documented model value). Returns { index, register } where register is
   * index << 8 on a hit or 0x80000000 when no entry matches.
   */
  probe(entryHi) {
    this.probes++;
    const key = u32(entryHi);
    const asid = key & PSX_TLB_ASID_MASK;
    for (let i = 0; i < PSX_TLB_ENTRIES; i++) {
      const entry = this.entries[i];
      if (!matchesAsid(entry, asid)) continue;
      let match = false;
      if (isSinglePageEntry(entry)) {
        match = ((key & 0xfffff000) >>> 0) === ((entry.entryHi & 0xfffff000) >>> 0);
      } else {
        const pageMask = (entry.pageMask >>> 0) & PSX_TLB_PAGEMASK_WRITE_MASK;
        if (pageMask !== 0) {
          const pageSize = tlbPageSizeForMask(pageMask);
          const pairMask = (~((pageSize * 2) - 1)) >>> 0;
          match = ((key & pairMask) >>> 0) === ((entry.entryHi & pairMask) >>> 0);
        } else {
          match = ((key & 0xffffe000) >>> 0) === ((entry.entryHi & 0xffffe000) >>> 0);
        }
      }
      if (match) {
        return { index: i, register: this.indexValue(i) };
      }
    }
    return { index: -1, register: PSX_TLB_INDEX_PROBE_MISS };
  }

  /** Find the first matching entry and the selected EntryLo for a virtual address. */
  match(vaddr, asid = 0) {
    const address = u32(vaddr);
    for (let i = 0; i < PSX_TLB_ENTRIES; i++) {
      const entry = this.entries[i];
      if (!matchesAsid(entry, asid)) continue;
      if (!matchesEntryHiVpn(entry, address)) continue;
      if (isSinglePageEntry(entry)) {
        return {
          index: i,
          entry,
          entryLo: entry.entryLo0 >>> 0,
          pageSize: PSX_TLB_PAGE_SIZE_4K,
          odd: true,
        };
      }
      const pageMask = (entry.pageMask >>> 0) & PSX_TLB_PAGEMASK_WRITE_MASK;
      const pageSize = tlbPageSizeForMask(pageMask);
      const odd = ((address & pageSize) !== 0);
      return {
        index: i,
        entry,
        entryLo: (odd ? entry.entryLo1 : entry.entryLo0) >>> 0,
        pageSize,
        odd,
      };
    }
    return null;
  }

  /**
   * Translate a virtual address. `access` is 'fetch' | 'load' | 'store'.
   * Returns { ok: true, physical, entryIndex, pageSize, odd, nonCacheable }
   * or { ok: false, fault, badVaddr, cause } with fault one of refill /
   * invalid / modified and cause one of TLBL=2, TLBS=3, MOD=1.
   */
  translate(vaddr, access = 'load', asid = 0, count = true) {
    if (count) this.translations++;
    const address = u32(vaddr);
    const match = this.match(address, asid);
    if (!match) {
      if (count) this.faults++;
      return {
        ok: false,
        fault: PSX_TLB_FAULT.REFILL,
        cause: access === 'store' ? 3 : 2,
        badVaddr: address,
      };
    }
    if (!tlbEntryLoValid(match.entryLo)) {
      if (count) this.faults++;
      return {
        ok: false,
        fault: PSX_TLB_FAULT.INVALID,
        cause: access === 'store' ? 3 : 2,
        badVaddr: address,
      };
    }
    if (access === 'store' && !tlbEntryLoDirty(match.entryLo)) {
      if (count) this.faults++;
      return {
        ok: false,
        fault: PSX_TLB_FAULT.MODIFIED,
        cause: 1,
        badVaddr: address,
      };
    }
    const pageMaskBits = match.pageSize - 1;
    const pfn = (match.entryLo & 0xfffff000) & ~pageMaskBits;
    const physical = ((pfn | (address & pageMaskBits)) >>> 0);
    return {
      ok: true,
      physical,
      entryIndex: match.index,
      pageSize: match.pageSize,
      odd: match.odd,
      nonCacheable: tlbEntryLoNonCacheable(match.entryLo),
    };
  }

  // -------------------------------------------------------------------------
  // Save state (versioned block like GTE/SPU)

  saveState() {
    return {
      system: PSX_TLB_SAVE_STATE_SYSTEM,
      block: PSX_TLB_SAVE_STATE_BLOCK,
      version: PSX_TLB_SAVE_STATE_VERSION,
      state: {
        random: this.random,
        entries: this.entries.map((entry) => ({
          entryHi: entry.entryHi >>> 0,
          entryLo0: entry.entryLo0 >>> 0,
          entryLo1: entry.entryLo1 >>> 0,
          pageMask: entry.pageMask >>> 0,
        })),
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== PSX_TLB_SAVE_STATE_BLOCK && blockName !== 'psx_tlb' && blockName !== 'tlb') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for TLB`);
    }
    const version = Number(block.version ?? 0);
    if (version > PSX_TLB_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported TLB save-state version ${version} (max ${PSX_TLB_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;

    this.reset();
    if (Number.isFinite(Number(state.random))) {
      const random = Math.trunc(Number(state.random));
      if (random >= PSX_TLB_RANDOM_MIN && random <= PSX_TLB_RANDOM_MAX) this.random = random;
    }
    if (Array.isArray(state.entries)) {
      for (let i = 0; i < PSX_TLB_ENTRIES && i < state.entries.length; i++) {
        const entry = state.entries[i] ?? {};
        this.entries[i].entryHi = u32(entry.entryHi) & PSX_TLB_ENTRYHI_WRITE_MASK;
        this.entries[i].entryLo0 = u32(entry.entryLo0) & PSX_TLB_ENTRYLO_WRITE_MASK;
        this.entries[i].entryLo1 = u32(entry.entryLo1) & PSX_TLB_ENTRYLO_WRITE_MASK;
        this.entries[i].pageMask = u32(entry.pageMask) & PSX_TLB_PAGEMASK_WRITE_MASK;
      }
    }
    return true;
  }
}

export { PsxTlb as Tlb };
export default PsxTlb;
