/**
 * PolyCore – PlayStation 1 Macroblock Decoder (MDEC), Round 50.
 *
 * Sources: PSX-SPX "Macroblock Decoder (MDEC)" (I/O ports, commands,
 * decompression, data format), https://psx-spx.consoledev.net/dev/ps1/cpu/mdec/
 * and psx.wiki / nocash PSX-SPX MDEC pages. All model values are marked.
 *
 * Registers (1F801820h-1F801827h):
 * - 1F801820h MDEC0 (W: command/parameter words, R: decoded output words)
 * - 1F801824h MDEC1 (R: status, W: bit31 reset, bit30 enable Data-In request
 *   / DMA0, bit29 enable Data-Out request / DMA1; bits 28-0 ignored)
 *
 * MDEC1 status (PSX-SPX):
 *   31 FIFO1 output FIFO empty (1 = empty)
 *   30 FIFO0 input FIFO full / last word received
 *   29 BUSY  receiving or processing parameters
 *   28 DREQ0 Data-In request (enableIn && command waiting for input words)
 *   27 DREQ1 Data-Out request (enableOut && output words available)
 *   26-25 output depth from command bits 28-27 (0=4bpp, 1=8bpp, 2=24bpp,
 *         3=15bpp)
 *   24 signed output from command bit 26
 *   23 bit15 value (STP) from command bit 25 (15bpp only)
 *   22 model error flag (1 after a malformed/truncated stream or RL run
 *      past coefficient 63; hardware leaves bit 22 zero, documented model
 *      extension so software/tests can see the error flag)
 *   18-16 current block (0..3 Y1..Y4, 4 Cr, 5 Cb; mono always 4)
 *   15-0 number of parameter words remaining minus 1 (FFFFh = none)
 * Reset (MDEC1 bit31) aborts a command, clears both FIFOs and sets status
 * to 80040000h; quant/scale tables survive a reset (PSX-SPX).
 *
 * Commands:
 * - 1 Decode Macroblock(s): bits 28-27 depth, bit26 signed, bit25 bit15,
 *   bits 15-0 number of following parameter words.
 * - 2 Set Quant Table(s): bit0 0 = 64 luminance bytes (16 words), bit0 1 =
 *   64 luminance + 64 colour bytes (32 words); bytes little-endian per word.
 * - 3 Set Scale Table: 64 signed halfwords (32 words), low halfword first.
 * - 0 and 4..7: no function (bits 25-28 mirrored to status, bits 0-15 to
 *   status low word without the minus-1 effect).
 *
 * Decoder model (bit-exact fixed-point path from PSX-SPX/measured hardware):
 * - RL blocks: halfword 15-10 = run/quant scale, 9-0 = signed 10-bit level;
 *   DC = signed10 * qt[0] * 2 (q_scale != 0) with odd-and-saturate to
 *   +/-7FFh (half units), q_scale = 0 uses level * 4 with no quant/zigzag.
 *   AC = oddAndSaturated((level * qt[k] * q_scale) >> 2) stored at zigzag
 *   index k. FE00h is the end/padding ("restart") marker: at a block start or
 *   after EOB it is skipped as padding, inside a block it ends the block.
 * - IDCT: two matrix passes using the uploaded scale table (13-bit entries
 *   in pass 0 with >>3 then >>7 per product, 12-bit in pass 1 with >>4 then
 *   >>7, 13-bit wrap between passes, final 17-bit wrap, round and clamp to
 *   signed 8-bit).
 * - YUV->RGB: R = 359*Cr/256, G = -183*Cr/256 - 88*Cb/256 (Cb product lower
 *   5 bits cleared), B = 454*Cb/256, added to Y*256, final level wrap/round
 *   and clamp; unsigned output adds 128 (0x80), 24bpp bytes are R,G,B.
 * - Mono output: 8bpp = one byte per pixel; 4bpp = high nibble of
 *   min((level+8)>>4,15), two pixels per byte (even pixel low nibble).
 * - Colour output stream: four 8x8 blocks Y1,Y2,Y3,Y4 (each 8 rows of
 *   6 words at 24bpp or 4 words at 15bpp). DMA1 reorders those four blocks
 *   into the 16x16 raster (24bpp: 6-word rows at 12-word stride; 15bpp:
 *   4-word rows at 8-word stride) via rasterWordIndex().
 * - Coloured macroblocks decode Cr, Cb, Y1..Y4; monochrome decodes one Y.
 *   Unconsumed trailing FE00h halfwords are padding.
 * - Malformed input (truncated block/macroblock, run past coefficient 63)
 *   never throws: it sets errorFlag (status bit 22), increments
 *   counters.decodeErrors/streamErrors and stops decoding cleanly.
 *
 * Not modelled (also in MDEC_NOT_MODELLED): exact cycle timing (1 block per
 * 512 clks), 32-word input FIFO stall/33rd-word loss, the 25-word partial
 * output request threshold beyond the documented check, odd-block 4/8bpp
 * misalignment quirk, the <7 clk reset/enable write-loss glitch, and the
 * hardware stale-FIFO fill when the parameter word count is not a multiple
 * of 20h words (this model treats missing words as an error).
 */
export const PSX_MDEC_BASE = 0x1f801820;
export const PSX_MDEC_END = 0x1f801827;

export const MDEC_SAVE_STATE_SYSTEM = 'PSX';
export const MDEC_SAVE_STATE_BLOCK = 'mdec';
export const MDEC_SAVE_STATE_VERSION = 1;

export const MDEC_STATUS = Object.freeze({
  OUT_EMPTY: 0x80000000,
  IN_FULL: 0x40000000,
  BUSY: 0x20000000,
  DREQ_IN: 0x10000000,
  DREQ_OUT: 0x08000000,
  DEPTH_SHIFT: 25,
  DEPTH_MASK: 0x06000000,
  SIGNED: 0x01000000,
  BIT15: 0x00800000,
  ERROR: 0x00400000,
  BLOCK_SHIFT: 16,
  BLOCK_MASK: 0x00070000,
  REMAINING_MASK: 0x0000ffff,
});

export const MDEC_COMMAND = Object.freeze({
  NOP: 0,
  DECODE: 1,
  SET_QUANT: 2,
  SET_SCALE: 3,
});

export const MDEC_OUTPUT_DEPTH = Object.freeze({
  BPP4: 0,
  BPP8: 1,
  BPP24: 2,
  BPP15: 3,
});

export const MDEC_RESET_STATUS = 0x80040000;
export const MDEC_END_MARKER = 0xfe00;
export const MDEC_ZIGZAG = Object.freeze([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

/** Standard MDEC(3) scale table (PSX-SPX set_scale_table, signed 16-bit). */
export const MDEC_STANDARD_SCALE_TABLE = Object.freeze([
  0x5a82, 0x5a82, 0x5a82, 0x5a82, 0x5a82, 0x5a82, 0x5a82, 0x5a82,
  0x7d8a, 0x6a6d, 0x471c, 0x18f8, 0xe707, 0xb8e3, 0x9592, 0x8275,
  0x7641, 0x30fb, 0xcf04, 0x89be, 0x89be, 0xcf04, 0x30fb, 0x7641,
  0x6a6d, 0xe707, 0x8275, 0xb8e3, 0x471c, 0x7d8a, 0x18f8, 0x9592,
  0x5a82, 0xa57d, 0xa57d, 0x5a82, 0x5a82, 0xa57d, 0xa57d, 0x5a82,
  0x471c, 0x8275, 0x18f8, 0x6a6d, 0x9592, 0xe707, 0x7d8a, 0xb8e3,
  0x30fb, 0x89be, 0x7641, 0xcf04, 0xcf04, 0x7641, 0x89be, 0x30fb,
  0x18f8, 0xb8e3, 0x6a6d, 0x8275, 0x7d8a, 0x9592, 0x471c, 0xe707,
]);

export const MDEC_MODEL_VALUES = Object.freeze([
  'decode is synchronous when the last parameter word arrives; no 512-cycle/block decoder timing',
  'input FIFO is unbounded for parameters; no 32-word stall or 33rd-word loss',
  'output request is asserted for any output when idle, or >25 words while parameters are still pending',
  'stale-FIFO fill for missing parameter words is treated as a truncated-stream error, not hardware garbage output',
  'error flag is status bit22 (unused on hardware) plus counters; malformed streams never throw',
]);

export const MDEC_NOT_MODELLED = Object.freeze([
  'MDEC decoder cycle timing (512 clks per 8x8 block) and the first-output latency are not modelled; parameters decode when the last word arrives',
  'input FIFO stall/33rd-word loss, odd-block 4bpp/8bpp output misalignment and the <7 clk reset/enable write-loss glitch are not modelled',
  'malformed/truncated streams set model error flag status bit22 and counters instead of producing hardware stale-FIFO garbage',
  'fast_idct_core is not used; the exact measured fixed-point real IDCT path (13/12-bit scale entries, 17-bit wrap) is used',
  'DMA0/DMA1 complete inside the CHCR write or MDEC request callback without per-word cycle timing',
]);

function toSigned(value, bits) {
  const mask = (1 << bits) - 1;
  const v = (value >>> 0) & mask;
  const sign = 1 << (bits - 1);
  return v >= sign ? v - (1 << bits) : v;
}

function signed10(value) {
  return toSigned(value & 0x3ff, 10);
}

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function wrapSigned(value, bits) {
  return toSigned(value, bits);
}

function oddAndSaturated(value) {
  let w = value | 0;
  if (w !== 0 && (w & 1) === 0) w -= w > 0 ? 1 : -1;
  return clamp(w, -2047, 2047);
}

function toLevel(value) {
  const v = wrapSigned(value, 17);
  return clamp((v + 128) >> 8, -128, 127);
}

function component(luma, chroma) {
  return (toLevel(luma * 256 + chroma) + 128) & 0xff;
}

function round5(value) {
  return Math.min((value + 4) >> 3, 31);
}

function chromaFactors(cr, cb) {
  return {
    r: 359 * cr,
    g: (((-88 * cb) & ~31) - 183 * cr),
    b: 454 * cb,
  };
}

/** Run-length decode one 8x8 block; returns new halfword index. */
function decodeBlock(blk, qt, scale, halfwords, start, state) {
  const w = new Int32Array(64);
  let pos = start;
  // Skip FE00 padding at the start of a block.
  while (pos < halfwords.length && halfwords[pos] === MDEC_END_MARKER) pos++;
  if (pos >= halfwords.length) {
    state.anomaly = 'truncated';
    return pos;
  }
  const first = halfwords[pos++];
  const qScale = (first >>> 10) & 0x3f;
  const dc = signed10(first & 0x3ff);
  w[0] = qScale ? oddAndSaturated(dc * qt[0] * 2) : dc * 4;
  let k = 0;
  for (;;) {
    if (pos >= halfwords.length) {
      state.anomaly = 'truncated';
      break;
    }
    const rl = halfwords[pos++];
    if (rl === MDEC_END_MARKER) break;
    k += ((rl >>> 10) & 0x3f) + 1;
    if (k > 63) {
      state.anomaly = 'runPast63';
      break;
    }
    const level = signed10(rl & 0x3ff);
    if (qScale) {
      w[MDEC_ZIGZAG[k]] = oddAndSaturated((level * qt[k] * qScale) >> 2);
    } else {
      w[k] = level * 4;
    }
  }
  idct(blk, w, scale);
  return pos;
}

/** Two-pass fixed-point IDCT (measured hardware path, PSX-SPX real_idct_core). */
function idct(blk, w, scale) {
  const columns = new Int32Array(64);
  const used = new Uint8Array(8);
  for (let i = 0; i < 64; i++) {
    if (w[i] === 0) continue;
    const rowBase = i & ~7;
    const col = i % 8;
    used[col] = 1;
    for (let y = 0; y < 8; y++) {
      columns[col * 8 + y] += (w[i] * (scale[rowBase + y] >> 3)) >> 7;
    }
  }
  const sums = new Int32Array(64);
  for (let u = 0; u < 8; u++) {
    if (!used[u]) continue;
    const row = new Int32Array(8);
    for (let x = 0; x < 8; x++) row[x] = scale[u * 8 + x] >> 4;
    for (let y = 0; y < 8; y++) {
      const d = wrapSigned(columns[u * 8 + y] >> 4, 13);
      for (let x = 0; x < 8; x++) sums[y * 8 + x] += (d * row[x]) >> 7;
    }
  }
  for (let i = 0; i < 64; i++) blk[i] = toLevel(sums[i]);
}

function emitMonoWords(blk, depth, signed, out) {
  const flip = signed ? 0x80 : 0;
  if (depth === MDEC_OUTPUT_DEPTH.BPP8) {
    const bytes = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      bytes[i] = component(blk[i], 0) ^ flip;
    }
    for (let i = 0; i < 64; i += 4) {
      out.push((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0);
    }
    return;
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 64; i += 2) {
    const y0 = component(blk[i], 0);
    const y1 = component(blk[i + 1], 0);
    const n0 = (Math.min((y0 + 8) >> 4, 15) ^ (flip >> 4)) & 0x0f;
    const n1 = (Math.min((y1 + 8) >> 4, 15) ^ (flip >> 4)) & 0x0f;
    bytes[i >> 1] = n0 | (n1 << 4);
  }
  for (let i = 0; i < 32; i += 4) {
    out.push((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0);
  }
}

function emitColorWords(blocks, depth, signed, bit15, out) {
  const flip = signed ? 0x80 : 0;
  const chr = blocks[0];
  const cb = blocks[1];
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    const luma = blocks[2 + quadrant];
    for (let y = 0; y < 8; y++) {
      const rowBytes = [];
      for (let x = 0; x < 8; x++) {
        const at = (((y >> 1) + (quadrant & 2) * 2) * 8) + (x >> 1) + ((quadrant & 1) * 4);
        const factors = chromaFactors(chr[at], cb[at]);
        const Y = luma[y * 8 + x];
        const r = component(Y, factors.r);
        const g = component(Y, factors.g);
        const b = component(Y, factors.b);
        if (depth === MDEC_OUTPUT_DEPTH.BPP24) {
          rowBytes.push(r ^ flip, g ^ flip, b ^ flip);
        } else {
          let pixel = round5(r) | (round5(g) << 5) | (round5(b) << 10);
          if (signed) pixel ^= 0x4210;
          if (bit15) pixel |= 0x8000;
          rowBytes.push(pixel & 0xff, (pixel >>> 8) & 0xff);
        }
      }
      for (let i = 0; i < rowBytes.length; i += 4) {
        out.push((rowBytes[i] | (rowBytes[i + 1] << 8) | (rowBytes[i + 2] << 16) | (rowBytes[i + 3] << 24)) >>> 0);
      }
    }
  }
}

/** Words per macroblock for a depth: 4bpp 8, 8bpp 16, 24bpp 192, 15bpp 128. */
export function mdecMacroblockWords(depth) {
  switch (depth) {
    case MDEC_OUTPUT_DEPTH.BPP4: return 8;
    case MDEC_OUTPUT_DEPTH.BPP8: return 16;
    case MDEC_OUTPUT_DEPTH.BPP24: return 192;
    default: return 128;
  }
}

/**
 * Destination word offset for a block-order output word of one coloured
 * macroblock (DMA1 reorder): 24bpp 6-word rows at 12-word stride, 15bpp
 * 4-word rows at 8-word stride. Mono depths are written sequentially.
 */
export function mdecRasterWordIndex(wordIndex, depth) {
  if (depth !== MDEC_OUTPUT_DEPTH.BPP24 && depth !== MDEC_OUTPUT_DEPTH.BPP15) return wordIndex;
  const total = mdecMacroblockWords(depth);
  const perRow = total / 32; // 6 or 4
  const perBlock = total / 4; // 48 or 32
  const block = Math.floor(wordIndex / perBlock);
  const inBlock = wordIndex % perBlock;
  const row = Math.floor(inBlock / perRow);
  const w = inBlock % perRow;
  return ((block >> 1) * 8 + row) * (perRow * 2) + (block & 1) * perRow + w;
}

/** Build little-endian parameter words from bytes (command 2 tables). */
export function bytesToMdecWords(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += 4) {
    out.push((bytes[i] | ((bytes[i + 1] ?? 0) << 8) | ((bytes[i + 2] ?? 0) << 16) | ((bytes[i + 3] ?? 0) << 24)) >>> 0);
  }
  return out;
}

/** Build command-3 parameter words from 64 signed halfwords (low half first). */
export function scaleTableToMdecWords(table) {
  const out = [];
  for (let i = 0; i < 64; i += 2) {
    out.push((((table[i] ?? 0) & 0xffff) | (((table[i + 1] ?? 0) & 0xffff) << 16)) >>> 0);
  }
  return out;
}

/** Pack a decode stream (array of 16-bit halfwords) into little-endian words. */
export function halfwordsToMdecWords(halfwords) {
  const out = [];
  for (let i = 0; i < halfwords.length; i += 2) {
    out.push(((halfwords[i] & 0xffff) | ((halfwords[i + 1] ?? 0xfe00) & 0xffff) << 16) >>> 0);
  }
  return out;
}

/** Decode a halfword stream with the MDEC arithmetic; throws nothing. */
export function decodeMdecStream(halfwords, options = {}) {
  const depth = (options.depth ?? MDEC_OUTPUT_DEPTH.BPP24) & 3;
  const signed = !!options.signed;
  const bit15 = !!options.bit15;
  const qtY = options.qtY ?? new Uint8Array(64);
  const qtUV = options.qtUV ?? qtY;
  const scale = options.scale ?? new Int16Array(64);
  const out = [];
  const state = { anomaly: null, blocks: 0, macros: 0 };
  let pos = 0;
  while (pos < halfwords.length) {
    while (pos < halfwords.length && halfwords[pos] === MDEC_END_MARKER) pos++;
    if (pos >= halfwords.length) break;
    state.macros++;
    if (depth <= MDEC_OUTPUT_DEPTH.BPP8) {
      const blk = new Int32Array(64);
      const before = state.anomaly;
      pos = decodeBlock(blk, qtY, scale, halfwords, pos, state);
      state.blocks++;
      emitMonoWords(blk, depth, signed, out);
      if (state.anomaly !== before) break;
    } else {
      const blocks = [];
      let anomalyBefore = state.anomaly;
      for (let i = 0; i < 6; i++) {
        const blk = new Int32Array(64);
        pos = decodeBlock(blk, i >= 2 ? qtY : qtUV, scale, halfwords, pos, state);
        state.blocks++;
        blocks.push(blk);
        if (state.anomaly !== anomalyBefore) break;
      }
      if (blocks.length === 6) emitColorWords(blocks, depth, signed, bit15, out);
      if (state.anomaly !== anomalyBefore) break;
    }
  }
  return { words: out, anomaly: state.anomaly, blocks: state.blocks, macros: state.macros };
}

export class PsxMdec {
  constructor(options = {}) {
    this.onInputRequest = typeof options.onInputRequest === 'function' ? options.onInputRequest : null;
    this.onOutputReady = typeof options.onOutputReady === 'function' ? options.onOutputReady : null;
    this.reset();
  }

  reset() {
    this.qtY = new Uint8Array(64);
    this.qtUV = new Uint8Array(64);
    this.scale = new Int16Array(64);
    this._clearCommand();
    this.enableIn = false;
    this.enableOut = false;
    this.depth = 0;
    this.signed = false;
    this.bit15 = false;
    this.errorFlag = false;
    this.lastError = '';
    this.lastStatus = MDEC_RESET_STATUS;
    this.lastBusValue = 0;
    this.counters = {
      commands: 0,
      decodeCommands: 0,
      quantCommands: 0,
      scaleCommands: 0,
      nopCommands: 0,
      decodeErrors: 0,
      truncatedStreams: 0,
      runPast63Errors: 0,
      wordsIn: 0,
      wordsOut: 0,
      blocksDecoded: 0,
      macroblocksDecoded: 0,
      resets: 0,
    };
    return this;
  }

  _clearCommand() {
    this.command = null;
    this.busy = false;
    this.remainingWords = 0;
    this.paramWords = [];
    this.inputFifoFull = false;
    this.currentBlock = 4;
    this.outputWords = [];
    this.idleLow = 0;
  }

  _note(message) {
    this.lastError = message;
  }

  _setError(kind) {
    this.errorFlag = true;
    this.counters.decodeErrors++;
    if (kind === 'truncated') this.counters.truncatedStreams++;
    else if (kind === 'runPast63') this.counters.runPast63Errors++;
    this._note(kind === 'truncated' ? 'MDEC stream truncated: missing block data' : 'MDEC run-length code ran past coefficient 63');
  }

  // ---- register access -----------------------------------------------------

  _readStatus() {
    let status = 0;
    if (this.outputWords.length === 0) status |= MDEC_STATUS.OUT_EMPTY;
    if (this.inputFifoFull) status |= MDEC_STATUS.IN_FULL;
    if (this.busy) status |= MDEC_STATUS.BUSY;
    if (this.enableIn && this.busy && this.remainingWords > 0) status |= MDEC_STATUS.DREQ_IN;
    if (this.enableOut) {
      if (this.busy && this.remainingWords > 0) {
        if (this.outputWords.length > 25) status |= MDEC_STATUS.DREQ_OUT;
      } else if (this.outputWords.length > 0) {
        status |= MDEC_STATUS.DREQ_OUT;
      }
    }
    status |= (this.depth & 3) << MDEC_STATUS.DEPTH_SHIFT;
    if (this.signed) status |= MDEC_STATUS.SIGNED;
    if (this.bit15) status |= MDEC_STATUS.BIT15;
    if (this.errorFlag) status |= MDEC_STATUS.ERROR;
    status |= (this.currentBlock & 7) << MDEC_STATUS.BLOCK_SHIFT;
    status |= this.busy && this.remainingWords > 0
      ? (this.remainingWords - 1) & 0xffff
      : (this.idleLow & 0xffff);
    this.lastStatus = status >>> 0;
    return this.lastStatus;
  }

  _readDataWord() {
    if (this.outputWords.length === 0) return this.lastBusValue >>> 0;
    const word = this.outputWords.shift() >>> 0;
    this.counters.wordsOut++;
    this.lastBusValue = word;
    return word;
  }

  _writeControl(value) {
    if ((value & 0x80000000) !== 0) {
      this._clearCommand();
      this.depth = 0;
      this.signed = false;
      this.bit15 = false;
      this.errorFlag = false;
      this.lastError = '';
      this.enableIn = false;
      this.enableOut = false;
      this.lastStatus = MDEC_RESET_STATUS;
      this.counters.resets++;
      return;
    }
    this.enableIn = (value & 0x40000000) !== 0;
    this.enableOut = (value & 0x20000000) !== 0;
    if (this.enableIn && this.hasInputRequest() && typeof this.onInputRequest === 'function') this.onInputRequest();
    if (this.enableOut && this.hasOutputRequest() && typeof this.onOutputReady === 'function') this.onOutputReady();
  }

  _writeCommandWord(word) {
    const command = (word >>> 29) & 7;
    this.depth = (word >>> 27) & 3;
    this.signed = ((word >>> 26) & 1) !== 0;
    this.bit15 = ((word >>> 25) & 1) !== 0;
    this.counters.commands++;
    if (command === MDEC_COMMAND.DECODE) {
      const count = word & 0xffff;
      this.command = MDEC_COMMAND.DECODE;
      this.busy = count > 0;
      this.remainingWords = count;
      this.paramWords = [];
      this.inputFifoFull = false;
      this.currentBlock = this.depth <= MDEC_OUTPUT_DEPTH.BPP8 ? 4 : 4;
      this.idleLow = 0xffff;
      this.counters.decodeCommands++;
      if (!this.busy) {
        this.command = null;
        this.idleLow = 0xffff;
      } else if (typeof this.onInputRequest === 'function') {
        this.onInputRequest();
      }
      return;
    }
    if (command === MDEC_COMMAND.SET_QUANT) {
      const count = (word & 1) ? 32 : 16;
      this.command = MDEC_COMMAND.SET_QUANT;
      this.quantColor = (word & 1) !== 0;
      this.busy = true;
      this.remainingWords = count;
      this.paramWords = [];
      this.inputFifoFull = false;
      this.currentBlock = 4;
      this.idleLow = 0xffff;
      this.counters.quantCommands++;
      if (typeof this.onInputRequest === 'function') this.onInputRequest();
      return;
    }
    if (command === MDEC_COMMAND.SET_SCALE) {
      this.command = MDEC_COMMAND.SET_SCALE;
      this.busy = true;
      this.remainingWords = 32;
      this.paramWords = [];
      this.inputFifoFull = false;
      this.currentBlock = 4;
      this.idleLow = 0xffff;
      this.counters.scaleCommands++;
      if (typeof this.onInputRequest === 'function') this.onInputRequest();
      return;
    }
    // Command 0 and 4..7 act as no function.
    this.command = null;
    this.busy = false;
    this.remainingWords = 0;
    this.paramWords = [];
    this.inputFifoFull = false;
    this.currentBlock = 4;
    this.idleLow = word & 0xffff;
    this.counters.nopCommands++;
  }

  _completeCommand() {
    const command = this.command;
    this.busy = false;
    this.command = null;
    this.remainingWords = 0;
    this.inputFifoFull = false;
    this.idleLow = 0xffff;
    this.currentBlock = 4;
    if (command === MDEC_COMMAND.SET_QUANT) {
      const words = this.paramWords;
      const bytes = new Uint8Array(words.length * 4);
      for (let i = 0; i < words.length; i++) {
        bytes[i * 4] = words[i] & 0xff;
        bytes[i * 4 + 1] = (words[i] >>> 8) & 0xff;
        bytes[i * 4 + 2] = (words[i] >>> 16) & 0xff;
        bytes[i * 4 + 3] = (words[i] >>> 24) & 0xff;
      }
      this.qtY.set(bytes.subarray(0, 64));
      if (this.quantColor) this.qtUV.set(bytes.subarray(64, 128));
      else this.qtUV.set(bytes.subarray(0, 64));
      this.paramWords = [];
      return;
    }
    if (command === MDEC_COMMAND.SET_SCALE) {
      const words = this.paramWords;
      for (let i = 0; i < 32; i++) {
        const word = words[i] >>> 0;
        this.scale[i * 2] = toSigned(word & 0xffff, 16);
        this.scale[i * 2 + 1] = toSigned((word >>> 16) & 0xffff, 16);
      }
      this.paramWords = [];
      return;
    }
    if (command === MDEC_COMMAND.DECODE) {
      const words = this.paramWords;
      const halfwords = new Uint16Array(words.length * 2);
      for (let i = 0; i < words.length; i++) {
        halfwords[i * 2] = words[i] & 0xffff;
        halfwords[i * 2 + 1] = (words[i] >>> 16) & 0xffff;
      }
      const result = decodeMdecStream(halfwords, {
        depth: this.depth,
        signed: this.signed,
        bit15: this.bit15,
        qtY: this.qtY,
        qtUV: this.qtUV,
        scale: this.scale,
      });
      this.paramWords = [];
      this.counters.blocksDecoded += result.blocks;
      this.counters.macroblocksDecoded += result.macros;
      if (result.anomaly) this._setError(result.anomaly);
      for (const word of result.words) this.outputWords.push(word >>> 0);
      if (this.outputWords.length > 0 && typeof this.onOutputReady === 'function') this.onOutputReady();
    }
  }

  _writeDataWord(word) {
    const value = word >>> 0;
    this.lastBusValue = value;
    if (!this.busy) {
      this._writeCommandWord(value);
      return;
    }
    if (this.remainingWords <= 0) return;
    this.paramWords.push(value);
    this.counters.wordsIn++;
    this.remainingWords--;
    if (this.remainingWords === 0) {
      this.inputFifoFull = true;
      this._completeCommand();
    } else if (this.paramWords.length >= 32) {
      this.inputFifoFull = true;
    }
  }

  /** True while a command waits for parameter words (DMA0 input request). */
  canAcceptInput() {
    return this.busy && this.remainingWords > 0;
  }

  hasOutput() {
    return this.outputWords.length > 0;
  }

  /** DREQ0: input enabled and a command waits for parameters. */
  hasInputRequest() {
    return !!this.enableIn && this.canAcceptInput();
  }

  /** DREQ1: output enabled and decoded words are available. */
  hasOutputRequest() {
    return !!this.enableOut && this.hasOutput();
  }

  read32(offset, physicalOrValue) {
    const off = (Number(offset) >>> 0) & 7;
    if (off === 4) return this._readStatus();
    if (off === 0) return this._readDataWord();
    return 0;
  }

  read16(offset) {
    return this.read32(offset) & 0xffff;
  }

  read8(offset) {
    return this.read32(offset) & 0xff;
  }

  write32(offset, physicalOrValue, maybeValue) {
    const value = (maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0;
    const off = (Number(offset) >>> 0) & 7;
    if (off === 0) this._writeDataWord(value);
    else if (off === 4) this._writeControl(value);
  }

  write16(offset, physicalOrValue, maybeValue) {
    this._note('MDEC 16-bit MMIO writes are not modelled; use 32-bit writes');
  }

  write8(offset, physicalOrValue, maybeValue) {
    this._note('MDEC 8-bit MMIO writes are not modelled; use 32-bit writes');
  }

  // ---- save state ----------------------------------------------------------

  saveState() {
    return {
      system: MDEC_SAVE_STATE_SYSTEM,
      block: MDEC_SAVE_STATE_BLOCK,
      version: MDEC_SAVE_STATE_VERSION,
      state: {
        qtY: Array.from(this.qtY),
        qtUV: Array.from(this.qtUV),
        scale: Array.from(this.scale),
        enableIn: !!this.enableIn,
        enableOut: !!this.enableOut,
        depth: this.depth & 3,
        signed: !!this.signed,
        bit15: !!this.bit15,
        errorFlag: !!this.errorFlag,
        lastError: this.lastError,
        lastStatus: this.lastStatus >>> 0,
        lastBusValue: this.lastBusValue >>> 0,
        command: this.command ?? null,
        quantColor: !!this.quantColor,
        busy: !!this.busy,
        remainingWords: Math.max(0, Math.trunc(this.remainingWords) || 0),
        paramWords: this.paramWords.map((word) => word >>> 0),
        inputFifoFull: !!this.inputFifoFull,
        currentBlock: this.currentBlock & 7,
        outputWords: this.outputWords.map((word) => word >>> 0),
        idleLow: this.idleLow & 0xffff,
        counters: { ...this.counters },
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== MDEC_SAVE_STATE_BLOCK && blockName !== 'psx_mdec') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for MDEC`);
    }
    const version = Number(block.version ?? 0);
    if (version > MDEC_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported MDEC save-state version ${version} (max ${MDEC_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const num = (value, fallback = 0) => {
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    };
    const count = (value) => Math.max(0, Math.trunc(num(value)));
    this.reset();
    if (Array.isArray(state.qtY)) {
      for (let i = 0; i < 64 && i < state.qtY.length; i++) this.qtY[i] = num(state.qtY[i]) & 0xff;
    }
    if (Array.isArray(state.qtUV)) {
      for (let i = 0; i < 64 && i < state.qtUV.length; i++) this.qtUV[i] = num(state.qtUV[i]) & 0xff;
    }
    if (Array.isArray(state.scale)) {
      for (let i = 0; i < 64 && i < state.scale.length; i++) this.scale[i] = toSigned(num(state.scale[i]) & 0xffff, 16);
    }
    this.enableIn = !!state.enableIn;
    this.enableOut = !!state.enableOut;
    this.depth = num(state.depth) & 3;
    this.signed = !!state.signed;
    this.bit15 = !!state.bit15;
    this.errorFlag = !!state.errorFlag;
    this.lastError = typeof state.lastError === 'string' ? state.lastError : '';
    this.lastStatus = num(state.lastStatus, MDEC_RESET_STATUS) >>> 0;
    this.lastBusValue = num(state.lastBusValue) >>> 0;
    this.command = state.command === 1 || state.command === 2 || state.command === 3 ? state.command : null;
    this.quantColor = !!state.quantColor;
    this.busy = !!state.busy;
    this.remainingWords = count(state.remainingWords);
    this.paramWords = Array.isArray(state.paramWords) ? state.paramWords.map((word) => num(word) >>> 0) : [];
    this.inputFifoFull = !!state.inputFifoFull;
    this.currentBlock = num(state.currentBlock, 4) & 7;
    this.outputWords = Array.isArray(state.outputWords) ? state.outputWords.map((word) => num(word) >>> 0) : [];
    this.idleLow = num(state.idleLow) & 0xffff;
    const savedCounters = state.counters && typeof state.counters === 'object' ? state.counters : {};
    const counters = {};
    for (const key of Object.keys(this.counters)) counters[key] = count(savedCounters[key]);
    this.counters = counters;
    return true;
  }
}

export { PsxMdec as Mdec };
