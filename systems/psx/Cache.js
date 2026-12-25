/**
 * PolyCore – PlayStation 1 cache and Cache-Control (Round 44 model).
 *
 * Hardware background (PSX-SPX "Caches", Nocash PSX Specifications):
 * - The PSX R3000A has a 4 KiB instruction cache (256 lines x 4 words / 16
 *   bytes; index bits [11:4], tag = physical address bits [31:12] plus 4
 *   valid bits) and no general-purpose data cache; the 1 KiB "D-cache" is
 *   the scratchpad at 1F800000h-1F8003FFh. KSEG1 bypasses the I-cache.
 * - Cache-Control is the CPU-internal register at FF800000h/FFFE0130h
 *   (BIU/BCC). With IsC set in CP0 Status bit 16, loads/stores go to the
 *   cache instead of the TLB/main memory. With BCC.TAG and BCC.IS1 set, the
 *   I-cache tag memory is accessed at 0000h-0FFFh: a store writes
 *   (data & 0Fh) | (offset & FFFFF000h), a load returns valid bits [3:0] and
 *   bit 4 = stored tag address matches the read address. With IS1 only,
 *   stores write I-cache code words and loads read code words without a tag
 *   comparison. Otherwise isolated accesses hit the D-cache (data = 1 KiB
 *   scratchpad in this model): isolated loads ignore tags and set Status.CM
 *   (bit 19) on a tag miss; a full-word isolated store sets tag+valid, a
 *   partial-word isolated store invalidates the line.
 * - The R3000A/MIPS I architecture has NO CACHE instruction (CACHE is MIPS
 *   III / R4000+); software flushes caches through IsC, BCC.TAG/IS1 and SwC.
 *   SwC is accepted by the CPU but has no modelled side effect.
 * - Reset value of BCC is not documented in PSX-SPX; PolyCore starts at
 *   0001E988h (the value written by the PSX BIOS cache initialisation; model
 *   value). Bits 6 and 10 are unused and read as zero.
 *
 * D-cache normal mode: BCC.RAM=0 and BCC.DS=1 select the generic R3000A
 * data-cache mode (write-through, read-allocate, word tags). The PSX does not
 * use this mode; it is modelled for tests and documented as a model value.
 */
export const PSX_ICACHE_SIZE = 0x1000;
export const PSX_ICACHE_LINES = 256;
export const PSX_ICACHE_LINE_BYTES = 16;
export const PSX_ICACHE_WORDS = 1024;
export const PSX_DCACHE_SIZE = 0x400;
export const PSX_DCACHE_LINES = 256;
export const PSX_DCACHE_WORDS = 256;
export const PSX_CACHE_CONTROL_START = 0xfffe0000;
export const PSX_CACHE_CONTROL_END = 0xfffe01ff;
export const PSX_CACHE_CONTROL_ADDRESS = 0xfffe0130;
export const PSX_CACHE_CONTROL_RESET = 0x0001e988;
/** BCC bits 6 and 10 are unused and read as zero. */
export const PSX_CACHE_CONTROL_WRITE_MASK = 0xfffffbbf;
export const PSX_CACHE_SAVE_STATE_SYSTEM = 'PSX';
export const PSX_CACHE_SAVE_STATE_BLOCK = 'cache';
export const PSX_CACHE_SAVE_STATE_VERSION = 1;

export const PSX_BIU = Object.freeze({
  LOCK: 0x00000001,
  INV: 0x00000002,
  TAG: 0x00000004,
  RAM: 0x00000008,
  DBLKSZ_MASK: 0x00000030,
  DS: 0x00000080,
  IBLKSZ_SHIFT: 8,
  IBLKSZ_MASK: 0x00000300,
  IS0: 0x00000400,
  IS1: 0x00000800,
  RDPRI: 0x00002000,
  NOPAD: 0x00004000,
  BGNT: 0x00008000,
  LDSCH: 0x00010000,
});

export const PSX_CACHE_ISOLATED_MODE = Object.freeze({
  D_CACHE: 'd-cache',
  ICACHE_DATA: 'icache-data',
  ICACHE_TAG: 'icache-tag',
});

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

function bytesToBase64(bytes) {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < len ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < len ? B64_CHARS[b2 & 63] : '=';
  }
  return out;
}

function base64ToBytes(text, target) {
  const bytes = new Uint8Array(target.length);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 61) break;
    const value = code < 128 ? B64_LOOKUP[code] : -1;
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (outIndex < bytes.length) bytes[outIndex++] = (buffer >> bits) & 0xff;
    }
  }
  target.set(bytes.subarray(0, outIndex));
  for (let i = outIndex; i < target.length; i++) target[i] = 0;
  return outIndex;
}

function normalizeBase64(text) {
  return String(text).replace(/\s+/g, '');
}

function wordsToBytes(words) {
  const bytes = new Uint8Array(words.length * 4);
  for (let i = 0; i < words.length; i++) {
    const value = words[i] >>> 0;
    bytes[i * 4] = value & 0xff;
    bytes[i * 4 + 1] = (value >>> 8) & 0xff;
    bytes[i * 4 + 2] = (value >>> 16) & 0xff;
    bytes[i * 4 + 3] = (value >>> 24) & 0xff;
  }
  return bytes;
}

function bytesToWords(text, target) {
  const bytes = new Uint8Array(target.length * 4);
  base64ToBytes(normalizeBase64(text), bytes);
  for (let i = 0; i < target.length; i++) {
    target[i] = (
      bytes[i * 4] |
      (bytes[i * 4 + 1] << 8) |
      (bytes[i * 4 + 2] << 16) |
      (bytes[i * 4 + 3] << 24)
    ) >>> 0;
  }
}

function emptyStats() {
  return {
    iHits: 0,
    iMisses: 0,
    iFills: 0,
    iFlushes: 0,
    dHits: 0,
    dMisses: 0,
    dFills: 0,
    isolatedReads: 0,
    isolatedWrites: 0,
    tagReads: 0,
    tagWrites: 0,
  };
}

export class PsxCache {
  /**
   * @param {{scratchpad?: Uint8Array}} [options] shared 1 KiB scratchpad memory
   *   (bus.scratchpad in PsxSystem); used as D-cache data in this model.
   */
  constructor(options = {}) {
    const scratchpad = options.scratchpad instanceof Uint8Array && options.scratchpad.length >= PSX_DCACHE_SIZE
      ? options.scratchpad
      : new Uint8Array(PSX_DCACHE_SIZE);
    this.scratchpad = scratchpad;
    this.iData = new Uint32Array(PSX_ICACHE_WORDS);
    this.iTags = new Uint32Array(PSX_ICACHE_LINES);
    this.dTags = new Uint32Array(PSX_DCACHE_LINES);
    this.dValid = new Uint8Array(PSX_DCACHE_LINES);
    this.control = PSX_CACHE_CONTROL_RESET;
    this.stats = emptyStats();
    this.reset();
  }

  reset() {
    this.control = PSX_CACHE_CONTROL_RESET;
    this.iData.fill(0);
    this.iTags.fill(0);
    this.dTags.fill(0);
    this.dValid.fill(0);
    this.stats = emptyStats();
    return this;
  }

  // ---- Cache-Control (BIU/BCC) ---------------------------------------------

  readControl() {
    return this.control >>> 0;
  }

  writeControl(value) {
    this.control = (Number(value) >>> 0) & PSX_CACHE_CONTROL_WRITE_MASK;
    return this.control;
  }

  get ramEnabled() {
    return (this.control & PSX_BIU.RAM) !== 0;
  }

  /** Scratchpad enable: RAM=1 and DS=1 (model per PSX-SPX BCC bits 3/7). */
  get scratchpadEnabled() {
    return this.ramEnabled && (this.control & PSX_BIU.DS) !== 0;
  }

  /** Generic R3000A D-cache mode: RAM=0 and DS=1. */
  get dcacheModeEnabled() {
    return !this.ramEnabled && (this.control & PSX_BIU.DS) !== 0;
  }

  /** I-cache enable: BCC.IS1 (bit 11). */
  get instructionCacheEnabled() {
    return (this.control & PSX_BIU.IS1) !== 0;
  }

  /** I-cache tag-memory isolated mode: BCC.TAG + BCC.IS1. */
  get tagMode() {
    return (this.control & PSX_BIU.TAG) !== 0 && (this.control & PSX_BIU.IS1) !== 0;
  }

  /** I-cache code-word isolated mode: BCC.IS1 without BCC.TAG. */
  get isolatedInstructionDataMode() {
    return (this.control & PSX_BIU.IS1) !== 0 && (this.control & PSX_BIU.TAG) === 0;
  }

  /** CP0 Status.IsC (bit 16). */
  isIsolated(status) {
    return ((status >>> 0) & 0x00010000) !== 0;
  }

  isolatedMode() {
    if (this.tagMode) return PSX_CACHE_ISOLATED_MODE.ICACHE_TAG;
    if (this.isolatedInstructionDataMode) return PSX_CACHE_ISOLATED_MODE.ICACHE_DATA;
    return PSX_CACHE_ISOLATED_MODE.D_CACHE;
  }

  // ---- I-cache fill / fetch ------------------------------------------------

  /**
   * Fetch one instruction word through the 4 KiB I-cache. `peek(physical)`
   * must be side-effect free (PsxBus.peekPhysical32): a fill never invokes a
   * peripheral device. A miss fills from the requested word to the end of the
   * line; with IBLKSZ=0 and word 0 only words 0..1 are filled (PSX-SPX).
   */
  fetchInstruction(physical, peek) {
    const address = physical >>> 0;
    const tagAddress = address & 0xfffff000;
    const lineStart = address & 0xfffffff0;
    const line = (address >>> 4) & 0xff;
    const word = (address >>> 2) & 3;
    const index = (line << 2) | word;
    const tag = this.iTags[line] >>> 0;
    if ((tag & 0xfffff000) === tagAddress && ((tag >>> word) & 1) !== 0) {
      this.stats.iHits++;
      return this.iData[index] >>> 0;
    }
    this.stats.iMisses++;
    const iblksiz = (this.control >>> PSX_BIU.IBLKSZ_SHIFT) & 3;
    const lastWord = (iblksiz === 0 && word === 0) ? 1 : 3;
    let validMask = (tag & 0xfffff000) === tagAddress ? (tag & 0x0f) : 0;
    for (let w = word; w <= lastWord; w++) {
      const physicalWord = (lineStart + (w * 4)) >>> 0;
      const value = typeof peek === 'function' ? (peek(physicalWord) >>> 0) : 0;
      this.iData[(line << 2) | w] = value;
      validMask |= (1 << w);
    }
    this.iTags[line] = (tagAddress | (validMask & 0x0f)) >>> 0;
    this.stats.iFills++;
    return this.iData[index] >>> 0;
  }

  /** Debug/test helper; the R3000A has no cache-flush instruction. */
  invalidateInstructionCache() {
    this.iTags.fill(0);
    this.iData.fill(0);
    this.stats.iFlushes++;
  }

  // ---- D-cache normal mode (write-through, read-allocate, word tags) ------

  _dReadWord(index) {
    const offset = (index & 0xff) * 4;
    const sp = this.scratchpad;
    return (
      sp[offset] |
      (sp[offset + 1] << 8) |
      (sp[offset + 2] << 16) |
      (sp[offset + 3] << 24)
    ) >>> 0;
  }

  _dWriteWord(index, value) {
    const offset = (index & 0xff) * 4;
    const v = value >>> 0;
    const sp = this.scratchpad;
    sp[offset] = v & 0xff;
    sp[offset + 1] = (v >>> 8) & 0xff;
    sp[offset + 2] = (v >>> 16) & 0xff;
    sp[offset + 3] = (v >>> 24) & 0xff;
  }

  lookupDataWord(physical) {
    const address = physical >>> 0;
    const tag = address & 0xfffffc00;
    const index = (address >>> 2) & 0xff;
    const hit = this.dValid[index] !== 0 && this.dTags[index] === tag;
    return { hit, index, tag, word: this._dReadWord(index) };
  }

  /** Read a 32-bit word through the D-cache; miss allocates a line via `read`. */
  readDataWord(physical, read) {
    const address = physical >>> 0;
    const tag = address & 0xfffffc00;
    const index = (address >>> 2) & 0xff;
    if (this.dValid[index] !== 0 && this.dTags[index] === tag) {
      this.stats.dHits++;
      return this._dReadWord(index);
    }
    this.stats.dMisses++;
    const value = typeof read === 'function' ? (read(address) >>> 0) : 0;
    this._dWriteWord(index, value);
    this.dTags[index] = tag;
    this.dValid[index] = 1;
    this.stats.dFills++;
    return value;
  }

  /** Update a cached word on a write-through store if the line is present. */
  writeDataWord(physical, value) {
    const address = physical >>> 0;
    const tag = address & 0xfffffc00;
    const index = (address >>> 2) & 0xff;
    if (this.dValid[index] !== 0 && this.dTags[index] === tag) {
      this._dWriteWord(index, value >>> 0);
      this.stats.dHits++;
      return true;
    }
    this.stats.dMisses++;
    return false;
  }

  /** Sub-word write-through update: merge into a present line. */
  writeDataSubWord(physical, width, value) {
    const address = physical >>> 0;
    const tag = address & 0xfffffc00;
    const index = (address >>> 2) & 0xff;
    if (this.dValid[index] === 0 || this.dTags[index] !== tag) return false;
    const old = this._dReadWord(index);
    const shift = (address & 3) * 8;
    const mask = width === 1 ? 0xff : 0xffff;
    const merged = ((old & ~(mask << shift)) | ((value & mask) << shift)) >>> 0;
    this._dWriteWord(index, merged);
    return true;
  }

  invalidateDataLine(physical) {
    const address = physical >>> 0;
    const tag = address & 0xfffffc00;
    const index = (address >>> 2) & 0xff;
    if (this.dValid[index] !== 0 && this.dTags[index] === tag) this.dValid[index] = 0;
  }

  // ---- Isolated access (IsC set): bypasses TLB and main memory ------------

  _isoByteReadI(address) {
    const a = address & 0xfff;
    const word = this.iData[(a >>> 2) & 0x3ff] >>> 0;
    return (word >>> ((a & 3) * 8)) & 0xff;
  }

  _isoByteWriteI(address, value) {
    const a = address & 0xfff;
    const index = (a >>> 2) & 0x3ff;
    const shift = (a & 3) * 8;
    const word = this.iData[index] >>> 0;
    const merged = ((word & ~(0xff << shift)) | ((value & 0xff) << shift)) >>> 0;
    this.iData[index] = merged;
  }

  /**
   * Isolated read. Returns { value, cmMiss } where cmMiss is true/false for a
   * D-cache isolated load (drives Status.CM bit 19) and null for I-cache modes.
   */
  isolatedRead(address, width = 4) {
    const addr = address >>> 0;
    const size = width === 1 || width === 2 || width === 4 ? width : 4;
    this.stats.isolatedReads++;
    if (this.tagMode) {
      this.stats.tagReads++;
      const line = (addr >>> 4) & 0xff;
      const tag = this.iTags[line] >>> 0;
      const valid = tag & 0x0f;
      const match = ((tag & 0xfffff000) === (addr & 0xfffff000)) ? 0x10 : 0;
      const word = (valid | match) >>> 0;
      let value = word;
      if (size !== 4) {
        const shift = (addr & 3) * 8;
        const mask = size === 1 ? 0xff : 0xffff;
        value = (word >>> shift) & mask;
      }
      return { value: value >>> 0, cmMiss: null };
    }
    if (this.isolatedInstructionDataMode) {
      let value = 0;
      for (let i = 0; i < size; i++) value |= this._isoByteReadI(addr + i) << (i * 8);
      return { value: value >>> 0, cmMiss: null };
    }
    const index = (addr >>> 2) & 0xff;
    const word = this._dReadWord(index);
    const hit = this.dValid[index] !== 0 && this.dTags[index] === (addr & 0xfffffc00);
    let value = word;
    if (size !== 4) {
      const shift = (addr & 3) * 8;
      const mask = size === 1 ? 0xff : 0xffff;
      value = (word >>> shift) & mask;
    }
    return { value: value >>> 0, cmMiss: !hit };
  }

  isolatedWrite(address, width = 4, value = 0) {
    const addr = address >>> 0;
    const size = width === 1 || width === 2 || width === 4 ? width : 4;
    const v = value >>> 0;
    this.stats.isolatedWrites++;
    if (this.tagMode) {
      this.stats.tagWrites++;
      const line = (addr >>> 4) & 0xff;
      this.iTags[line] = ((addr & 0xfffff000) | (v & 0x0f)) >>> 0;
      return;
    }
    if (this.isolatedInstructionDataMode) {
      for (let i = 0; i < size; i++) this._isoByteWriteI(addr + i, (v >>> (i * 8)) & 0xff);
      return;
    }
    const index = (addr >>> 2) & 0xff;
    if (size === 4) {
      this._dWriteWord(index, v);
      this.dTags[index] = addr & 0xfffffc00;
      this.dValid[index] = 1;
      return;
    }
    // Partial-word store in isolated D-cache mode invalidates the line.
    const old = this._dReadWord(index);
    const shift = (addr & 3) * 8;
    const mask = size === 1 ? 0xff : 0xffff;
    const merged = ((old & ~(mask << shift)) | ((v & mask) << shift)) >>> 0;
    this._dWriteWord(index, merged);
    this.dValid[index] = 0;
  }

  // -------------------------------------------------------------------------
  // Save state (versioned block)

  saveState() {
    return {
      system: PSX_CACHE_SAVE_STATE_SYSTEM,
      block: PSX_CACHE_SAVE_STATE_BLOCK,
      version: PSX_CACHE_SAVE_STATE_VERSION,
      state: {
        control: this.control >>> 0,
        icacheData: bytesToBase64(wordsToBytes(this.iData)),
        icacheTags: bytesToBase64(wordsToBytes(this.iTags)),
        dcacheData: bytesToBase64(this.scratchpad.subarray(0, PSX_DCACHE_SIZE)),
        dcacheTags: bytesToBase64(wordsToBytes(this.dTags)),
        dcacheValid: bytesToBase64(this.dValid),
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== PSX_CACHE_SAVE_STATE_BLOCK && blockName !== 'psx_cache' && blockName !== 'cache') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for cache`);
    }
    const version = Number(block.version ?? 0);
    if (version > PSX_CACHE_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported cache save-state version ${version} (max ${PSX_CACHE_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;

    this.control = (Number(state.control ?? PSX_CACHE_CONTROL_RESET) >>> 0) & PSX_CACHE_CONTROL_WRITE_MASK;
    this.iData.fill(0);
    this.iTags.fill(0);
    this.dTags.fill(0);
    this.dValid.fill(0);
    if (typeof state.icacheData === 'string') bytesToWords(state.icacheData, this.iData);
    if (typeof state.icacheTags === 'string') bytesToWords(state.icacheTags, this.iTags);
    if (typeof state.dcacheTags === 'string') bytesToWords(state.dcacheTags, this.dTags);
    if (typeof state.dcacheValid === 'string') {
      base64ToBytes(normalizeBase64(state.dcacheValid), this.dValid);
    }
    if (typeof state.dcacheData === 'string') {
      const bytes = new Uint8Array(PSX_DCACHE_SIZE);
      base64ToBytes(normalizeBase64(state.dcacheData), bytes);
      this.scratchpad.set(bytes, 0);
    }
    this.stats = emptyStats();
    return true;
  }
}

export { PsxCache as Cache };
export default PsxCache;
