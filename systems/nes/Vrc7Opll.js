/**
 * PolyCore – Konami VRC7 audio core.
 *
 * The VRC7 is a YM2413/OPLL derivative with six 2-operator FM channels, a
 * custom fixed patch ROM and a write-only register interface. This module is
 * a JavaScript port of emu2413 v1.7.1 (MIT, Copyright (C) 2026 Mitsutaka
 * Okazaki) restricted to the VRC7 configuration: no rhythm channels, no
 * YM2420 register layout, and no output rate converter (the mapper runs one
 * update per 49,716 Hz sample).
 *
 * Implemented per NESdev VRC7 audio:
 * - 6 channels x (modulator + carrier), OPLL log-sine/exp tables, feedback,
 *   key-level scaling, hardware multiplier table, per-operator ADSR envelope
 *   with key-rate scaling, sustain and release override, half-wave waveform,
 *   tremolo (AM) and vibrato (PM) LFOs, and the $0F test register.
 * - Registers $00-$07 custom patch, $0F test, $10-$15/$20-$25/$30-$35 channels;
 *   register mirrors $19-$1F, $29-$2F, $39-$3F fold to the base registers.
 *   $0E (rhythm mode) is stored but ignored, as on the real VRC7.
 * - The opcode outputs (chOut) are the signed OPLL channel values after the
 *   reference `-(carrier) >> 1` scaling; Vrc7Audio normalizes each channel to
 *   -15..15 for the APU expansion mixer.
 *
 * Remaining limits: the analog DAC/output mixer and the VRC7 debug mode are
 * not modelled, and the 72-clock multiplexed channel scan is treated as six
 * simultaneously mixed channels (one update per ~36 NES CPU cycles).
 */
export const VRC7_CHANNEL_COUNT = 6;
export const VRC7_OPERATORS_PER_CHANNEL = 2;
export const VRC7_OPERATOR_COUNT = VRC7_CHANNEL_COUNT * VRC7_OPERATORS_PER_CHANNEL;
export const VRC7_CUSTOM_PATCH_REGISTERS = 8;
export const VRC7_PATCH_COUNT = 16; // custom (0) + 15 built-in patches (1..15)
export const VRC7_BUILTIN_PATCH_COUNT = 15;

/** Multiplier table from the VRC7/OPLL manual (0-15). */
export const VRC7_MULTIPLIER_TABLE = Object.freeze([
  0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15,
]);

/**
 * Feedback / modulation index table (radians) for the 3-bit FFF field.
 * NESdev: 0, π/16, π/8, π/4, π/2, π, 2π, 4π. Kept for documentation and
 * legacy exports; the OPLL core uses the hardware-equivalent shift formula.
 */
export const VRC7_FEEDBACK_TABLE = Object.freeze([
  0, Math.PI / 16, Math.PI / 8, Math.PI / 4, Math.PI / 2, Math.PI, 2 * Math.PI, 4 * Math.PI,
]);

/** Legacy export kept for callers that imported the old approximation constant. */
export const VRC7_CARRIER_MOD_INDEX = 2 * Math.PI;

/**
 * Instrument ROM dump from the VRC7, index 0 is the custom patch slot.
 * Each row is eight bytes: regs $00-$07 as documented on NESdev.
 */
export const VRC7_PATCH_ROM = Object.freeze([
  Object.freeze([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // 0 custom
  Object.freeze([0x03, 0x21, 0x05, 0x06, 0xe8, 0x81, 0x42, 0x27]), // 1 Buzzy Bell
  Object.freeze([0x13, 0x41, 0x14, 0x0d, 0xd8, 0xf6, 0x23, 0x12]), // 2 Guitar
  Object.freeze([0x11, 0x11, 0x08, 0x08, 0xfa, 0xb2, 0x20, 0x12]), // 3 Wurly
  Object.freeze([0x31, 0x61, 0x0c, 0x07, 0xa8, 0x64, 0x61, 0x27]), // 4 Flute
  Object.freeze([0x32, 0x21, 0x1e, 0x06, 0xe1, 0x76, 0x01, 0x28]), // 5 Clarinet
  Object.freeze([0x02, 0x01, 0x06, 0x00, 0xa3, 0xe2, 0xf4, 0xf4]), // 6 Synth
  Object.freeze([0x21, 0x61, 0x1d, 0x07, 0x82, 0x81, 0x11, 0x07]), // 7 Trumpet
  Object.freeze([0x23, 0x21, 0x22, 0x17, 0xa2, 0x72, 0x01, 0x17]), // 8 Organ
  Object.freeze([0x35, 0x11, 0x25, 0x00, 0x40, 0x73, 0x72, 0x01]), // 9 Bells
  Object.freeze([0xb5, 0x01, 0x0f, 0x0f, 0xa8, 0xa5, 0x51, 0x02]), // A Vibes
  Object.freeze([0x17, 0xc1, 0x24, 0x07, 0xf8, 0xf8, 0x22, 0x12]), // B Vibraphone
  Object.freeze([0x71, 0x23, 0x11, 0x06, 0x65, 0x74, 0x18, 0x16]), // C Tutti
  Object.freeze([0x01, 0x02, 0xd3, 0x05, 0xc9, 0x95, 0x03, 0x02]), // D Fretless
  Object.freeze([0x61, 0x63, 0x0c, 0x00, 0x94, 0xc0, 0x33, 0xf6]), // E Synth Bass
  Object.freeze([0x21, 0x72, 0x0d, 0x00, 0xc1, 0xd5, 0x56, 0x06]), // F Sweep
]);

/** Decode the 8 patch bytes into modulator/carrier parameters. */
export function decodeVrc7Patch(bytes) {
  const b = bytes;
  const modulate = (flags, levelOrWave, ad, sr, isCarrier) => ({
    tremolo: (flags & 0x80) !== 0,
    vibrato: (flags & 0x40) !== 0,
    sustain: (flags & 0x20) !== 0,
    keyRateScale: (flags & 0x10) !== 0,
    multiplierIndex: flags & 0x0f,
    multiplier: VRC7_MULTIPLIER_TABLE[flags & 0x0f],
    keyLevelScale: (levelOrWave >> 6) & 0x03,
    outputLevel: isCarrier ? 0 : levelOrWave & 0x3f,
    waveform: isCarrier ? (levelOrWave >> 4) & 0x01 : (levelOrWave >> 3) & 0x01,
    feedback: isCarrier ? levelOrWave & 0x07 : 0,
    attackRate: (ad >> 4) & 0x0f,
    decayRate: ad & 0x0f,
    sustainLevel: (sr >> 4) & 0x0f,
    releaseRate: sr & 0x0f,
  });
  return {
    modulator: modulate(b[0], b[2], b[4], b[6], false),
    carrier: modulate(b[1], b[3], b[5], b[7], true),
  };
}

const PATCH_TABLE = Object.freeze(VRC7_PATCH_ROM.map(decodeVrc7Patch));

const OPLL_DP_BITS = 19;
const OPLL_DP_WIDTH = 1 << OPLL_DP_BITS;
const OPLL_PG_BITS = 10;
const OPLL_PG_WIDTH = 1 << OPLL_PG_BITS;
const OPLL_DP_BASE_BITS = OPLL_DP_BITS - OPLL_PG_BITS;
const OPLL_EG_STEP = 0.375;
const OPLL_EG_MUTE = 127;
const OPLL_EG_MAX = 123;
const OPLL_TL2EG = (d) => d << 1;
const OPLL_ATTACK = 0;
const OPLL_DECAY = 1;
const OPLL_SUSTAIN = 2;
const OPLL_RELEASE = 3;
const OPLL_DAMP = 4;
const OPLL_UPDATE_WS = 1;
const OPLL_UPDATE_TLL = 2;
const OPLL_UPDATE_RKS = 4;
const OPLL_UPDATE_EG = 8;
const OPLL_UPDATE_ALL = 255;

/* exp_table[x] = round((exp2((double)x / 256.0) - 1) * 1024) */
const OPLL_EXP_TABLE = new Uint16Array([
  0, 3, 6, 8, 11, 14, 17, 20, 22, 25, 28, 31, 34, 37, 40, 42,
  45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90,
  93, 96, 99, 102, 105, 108, 111, 114, 117, 120, 123, 126, 130, 133, 136, 139,
  142, 145, 148, 152, 155, 158, 161, 164, 168, 171, 174, 177, 181, 184, 187, 190,
  194, 197, 200, 204, 207, 210, 214, 217, 220, 224, 227, 231, 234, 237, 241, 244,
  248, 251, 255, 258, 262, 265, 268, 272, 276, 279, 283, 286, 290, 293, 297, 300,
  304, 308, 311, 315, 318, 322, 326, 329, 333, 337, 340, 344, 348, 352, 355, 359,
  363, 367, 370, 374, 378, 382, 385, 389, 393, 397, 401, 405, 409, 412, 416, 420,
  424, 428, 432, 436, 440, 444, 448, 452, 456, 460, 464, 468, 472, 476, 480, 484,
  488, 492, 496, 501, 505, 509, 513, 517, 521, 526, 530, 534, 538, 542, 547, 551,
  555, 560, 564, 568, 572, 577, 581, 585, 590, 594, 599, 603, 607, 612, 616, 621,
  625, 630, 634, 639, 643, 648, 652, 657, 661, 666, 670, 675, 680, 684, 689, 693,
  698, 703, 708, 712, 717, 722, 726, 731, 736, 741, 745, 750, 755, 760, 765, 770,
  774, 779, 784, 789, 794, 799, 804, 809, 814, 819, 824, 829, 834, 839, 844, 849,
  854, 859, 864, 869, 874, 880, 885, 890, 895, 900, 906, 911, 916, 921, 927, 932,
  937, 942, 948, 953, 959, 964, 969, 975, 980, 986, 991, 996, 1002, 1007, 1013, 1018,
]);

/* fullsin_table[x] = round(-log2(sin((x + 0.5) * PI / (PG_WIDTH / 4) / 2)) * 256) */
const OPLL_FULLSIN_TABLE = new Uint16Array(OPLL_PG_WIDTH);
const OPLL_HALFSIN_TABLE = new Uint16Array(OPLL_PG_WIDTH);
{
  const quarter = [
    2137, 1731, 1543, 1419, 1326, 1252, 1190, 1137, 1091, 1050, 1013, 979, 949, 920, 894, 869,
    846, 825, 804, 785, 767, 749, 732, 717, 701, 687, 672, 659, 646, 633, 621, 609,
    598, 587, 576, 566, 556, 546, 536, 527, 518, 509, 501, 492, 484, 476, 468, 461,
    453, 446, 439, 432, 425, 418, 411, 405, 399, 392, 386, 380, 375, 369, 363, 358,
    352, 347, 341, 336, 331, 326, 321, 316, 311, 307, 302, 297, 293, 289, 284, 280,
    276, 271, 267, 263, 259, 255, 251, 248, 244, 240, 236, 233, 229, 226, 222, 219,
    215, 212, 209, 205, 202, 199, 196, 193, 190, 187, 184, 181, 178, 175, 172, 169,
    167, 164, 161, 159, 156, 153, 151, 148, 146, 143, 141, 138, 136, 134, 131, 129,
    127, 125, 122, 120, 118, 116, 114, 112, 110, 108, 106, 104, 102, 100, 98, 96,
    94, 92, 91, 89, 87, 85, 83, 82, 80, 78, 77, 75, 74, 72, 70, 69,
    67, 66, 64, 63, 62, 60, 59, 57, 56, 55, 53, 52, 51, 49, 48, 47,
    46, 45, 43, 42, 41, 40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30,
    29, 28, 27, 26, 25, 24, 23, 23, 22, 21, 20, 20, 19, 18, 17, 17,
    16, 15, 15, 14, 13, 13, 12, 12, 11, 10, 10, 9, 9, 8, 8, 7,
    7, 7, 6, 6, 5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2,
    2, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0,
  ];
  for (let x = 0; x < 256; x++) {
    OPLL_FULLSIN_TABLE[x] = quarter[x];
    OPLL_FULLSIN_TABLE[511 - x] = quarter[x];
    OPLL_FULLSIN_TABLE[512 + x] = 0x8000 | quarter[x];
    OPLL_FULLSIN_TABLE[1023 - x] = 0x8000 | quarter[x];
  }
  for (let x = 0; x < 512; x++) OPLL_HALFSIN_TABLE[x] = OPLL_FULLSIN_TABLE[x];
  for (let x = 512; x < 1024; x++) OPLL_HALFSIN_TABLE[x] = 0x0fff;
}

const OPLL_PM_TABLE = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0, -1, 0],
  [0, 1, 2, 1, 0, -1, -2, -1],
  [0, 1, 3, 1, 0, -1, -3, -1],
  [0, 2, 4, 2, 0, -2, -4, -2],
  [0, 2, 5, 2, 0, -2, -5, -2],
  [0, 3, 6, 3, 0, -3, -6, -3],
  [0, 3, 7, 3, 0, -3, -7, -3],
];

/* Verified on real YM2413; each level repeats 64 cycles, 210 entries total. */
const OPLL_AM_TABLE = (() => {
  const out = [];
  for (let level = 0; level <= 12; level++) for (let i = 0; i < 8; i++) out.push(level);
  for (let i = 0; i < 3; i++) out.push(13);
  for (let level = 12; level >= 1; level--) for (let i = 0; i < 8; i++) out.push(level);
  for (let i = 0; i < 7; i++) out.push(0);
  return Uint8Array.from(out);
})();

const OPLL_EG_STEP_TABLES = [
  [0, 1, 0, 1, 0, 1, 0, 1],
  [0, 1, 0, 1, 1, 1, 0, 1],
  [0, 1, 1, 1, 0, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 1],
];
const OPLL_ML_TABLE = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 20, 24, 24, 30, 30];
const OPLL_KL_TABLE = [
  0, 9, 12, 13.875, 15, 16.125, 16.875, 17.625,
  18, 18.75, 19.125, 19.5, 19.875, 20.25, 20.625, 21,
].map((value) => value * 2);
const OPLL_TLL_TABLE = (() => {
  const table = Array.from({ length: 128 }, () => new Uint16Array(4));
  for (let fnum = 0; fnum < 16; fnum++) {
    for (let block = 0; block < 8; block++) {
      for (let kl = 0; kl < 4; kl++) {
        if (kl === 0) {
          table[(block << 4) | fnum][kl] = 0;
        } else {
          const tmp = OPLL_KL_TABLE[fnum] - 6.0 * (7 - block);
          table[(block << 4) | fnum][kl] = tmp <= 0 ? 0 : (tmp >> (3 - kl)) / OPLL_EG_STEP;
        }
      }
    }
  }
  return table;
})();
const OPLL_RKS_TABLE = (() => {
  const table = Array.from({ length: 16 }, () => new Uint8Array(2));
  for (let fnum8 = 0; fnum8 < 2; fnum8++) {
    for (let block = 0; block < 8; block++) {
      table[(block << 1) | fnum8][1] = (block << 1) + fnum8;
      table[(block << 1) | fnum8][0] = block >> 1;
    }
  }
  return table;
})();

function newPatch() {
  return { TL: 0, FB: 0, EG: 0, ML: 0, AR: 0, DR: 0, SL: 0, RR: 0, KR: 0, KL: 0, AM: 0, PM: 0, WS: 0 };
}

function makeVrc7Patches() {
  const patches = new Array(32);
  for (let i = 0; i < 32; i++) patches[i] = newPatch();
  for (let num = 0; num < 16; num++) {
    const dump = VRC7_PATCH_ROM[num];
    const mod = patches[num * 2];
    const car = patches[num * 2 + 1];
    mod.AM = (dump[0] >> 7) & 1;
    mod.PM = (dump[0] >> 6) & 1;
    mod.EG = (dump[0] >> 5) & 1;
    mod.KR = (dump[0] >> 4) & 1;
    mod.ML = dump[0] & 15;
    mod.KL = (dump[2] >> 6) & 3;
    mod.TL = dump[2] & 63;
    mod.FB = dump[3] & 7;
    mod.WS = (dump[3] >> 3) & 1;
    mod.AR = (dump[4] >> 4) & 15;
    mod.DR = dump[4] & 15;
    mod.SL = (dump[6] >> 4) & 15;
    mod.RR = dump[6] & 15;
    car.AM = (dump[1] >> 7) & 1;
    car.PM = (dump[1] >> 6) & 1;
    car.EG = (dump[1] >> 5) & 1;
    car.KR = (dump[1] >> 4) & 1;
    car.ML = dump[1] & 15;
    car.KL = (dump[3] >> 6) & 3;
    car.TL = 0;
    car.FB = 0;
    car.WS = (dump[3] >> 4) & 1;
    car.AR = (dump[5] >> 4) & 15;
    car.DR = dump[5] & 15;
    car.SL = (dump[7] >> 4) & 15;
    car.RR = dump[7] & 15;
  }
  return patches;
}

function newOpllSlot(number) {
  return {
    number,
    type: number & 1,
    patchIndex: 0,
    patch: null,
    out0: 0,
    out1: 0,
    pgPhase: 0,
    pgOut: 0,
    pgKeep: 0,
    blkFnum: 0,
    fnum: 0,
    blk: 0,
    egState: OPLL_RELEASE,
    volume: 0,
    keyFlag: 0,
    susFlag: 0,
    tll: 0,
    rks: 0,
    egRateH: 0,
    egRateL: 0,
    egShift: 0,
    egOut: OPLL_EG_MUTE,
    updateRequests: 0,
  };
}

/** Complete YM2413/VRC7 OPLL synthesis core for the six VRC7 FM channels. */
export class Vrc7Opll {
  constructor() {
    this.reg = new Uint8Array(0x40);
    this.patches = makeVrc7Patches();
    this.slots = Array.from({ length: VRC7_OPERATOR_COUNT }, (_, i) => newOpllSlot(i));
    this.chOut = new Int16Array(VRC7_CHANNEL_COUNT);
    this.patchNumber = new Int32Array(VRC7_CHANNEL_COUNT);
    this.chipType = 1; // OPLL_VRC7
    this.reset();
  }

  reset() {
    this.reg.fill(0);
    this.testFlag = 0;
    this.slotKeyStatus = 0;
    this.rhythmMode = 0;
    this.egCounter = 0;
    this.pmPhase = 0;
    this.amPhase = 0;
    this.lfoAm = 0;
    this.chOut.fill(0);
    this.mixOut = 0;
    this.patches = makeVrc7Patches();
    for (let i = 0; i < this.slots.length; i++) this.resetSlot(this.slots[i], i);
    for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) this.setPatch(ch, 0);
    for (let i = 0; i < 0x40; i++) this.writeReg(i, 0);
  }

  resetSlot(slot, number) {
    slot.number = number;
    slot.type = number & 1;
    slot.patchIndex = 0;
    slot.patch = this.patches[0];
    slot.out0 = 0;
    slot.out1 = 0;
    slot.pgPhase = 0;
    slot.pgOut = 0;
    slot.pgKeep = 0;
    slot.blkFnum = 0;
    slot.fnum = 0;
    slot.blk = 0;
    slot.egState = OPLL_RELEASE;
    slot.volume = 0;
    slot.keyFlag = 0;
    slot.susFlag = 0;
    slot.tll = 0;
    slot.rks = 0;
    slot.egRateH = 0;
    slot.egRateL = 0;
    slot.egShift = 0;
    slot.egOut = OPLL_EG_MUTE;
    slot.updateRequests = 0;
  }

  rebuildPatches() {
    this.patches = makeVrc7Patches();
    const r = this.reg;
    const mod = this.patches[0];
    const car = this.patches[1];
    mod.AM = (r[0] >> 7) & 1;
    mod.PM = (r[0] >> 6) & 1;
    mod.EG = (r[0] >> 5) & 1;
    mod.KR = (r[0] >> 4) & 1;
    mod.ML = r[0] & 15;
    mod.KL = (r[2] >> 6) & 3;
    mod.TL = r[2] & 63;
    mod.FB = r[3] & 7;
    mod.WS = (r[3] >> 3) & 1;
    mod.AR = (r[4] >> 4) & 15;
    mod.DR = r[4] & 15;
    mod.SL = (r[6] >> 4) & 15;
    mod.RR = r[6] & 15;
    car.AM = (r[1] >> 7) & 1;
    car.PM = (r[1] >> 6) & 1;
    car.EG = (r[1] >> 5) & 1;
    car.KR = (r[1] >> 4) & 1;
    car.ML = r[1] & 15;
    car.KL = (r[3] >> 6) & 3;
    car.TL = 0;
    car.FB = 0;
    car.WS = (r[3] >> 4) & 1;
    car.AR = (r[5] >> 4) & 15;
    car.DR = r[5] & 15;
    car.SL = (r[7] >> 4) & 15;
    car.RR = r[7] & 15;
    for (const slot of this.slots) {
      slot.patch = this.patches[slot.patchIndex] ?? this.patches[0];
    }
  }

  requestUpdate(slot, flag) {
    slot.updateRequests |= flag;
  }

  getParameterRate(slot) {
    if ((slot.type & 1) === 0 && slot.keyFlag === 0) return 0;
    switch (slot.egState) {
      case OPLL_ATTACK: return slot.patch.AR;
      case OPLL_DECAY: return slot.patch.DR;
      case OPLL_SUSTAIN: return slot.patch.EG ? 0 : slot.patch.RR;
      case OPLL_RELEASE:
        if (slot.susFlag) return 5;
        if (slot.patch.EG) return slot.patch.RR;
        return 7;
      case OPLL_DAMP: return 12;
      default: return 0;
    }
  }

  commitSlotUpdate(slot) {
    const req = slot.updateRequests;
    if (req & OPLL_UPDATE_TLL) {
      const tl = (slot.type & 1) === 0 ? slot.patch.TL : slot.volume;
      slot.tll = OPLL_TLL_TABLE[slot.blkFnum >> 5][slot.patch.KL] + OPLL_TL2EG(tl);
    }
    if (req & OPLL_UPDATE_RKS) {
      slot.rks = OPLL_RKS_TABLE[slot.blkFnum >> 8][slot.patch.KR];
    }
    if (req & (OPLL_UPDATE_RKS | OPLL_UPDATE_EG)) {
      const pRate = this.getParameterRate(slot);
      if (pRate === 0) {
        slot.egShift = 0;
        slot.egRateH = 0;
        slot.egRateL = 0;
      } else {
        slot.egRateH = Math.min(15, pRate + (slot.rks >> 2));
        slot.egRateL = slot.rks & 3;
        if (slot.egState === OPLL_ATTACK) {
          slot.egShift = slot.egRateH > 0 && slot.egRateH < 12 ? 13 - slot.egRateH : 0;
        } else {
          slot.egShift = slot.egRateH < 13 ? 13 - slot.egRateH : 0;
        }
      }
    }
    slot.updateRequests = 0;
  }

  slotOn(index) {
    const slot = this.slots[index];
    slot.keyFlag = 1;
    slot.egState = OPLL_DAMP;
    this.requestUpdate(slot, OPLL_UPDATE_EG);
  }

  slotOff(index) {
    const slot = this.slots[index];
    slot.keyFlag = 0;
    if (slot.type & 1) {
      slot.egState = OPLL_RELEASE;
      this.requestUpdate(slot, OPLL_UPDATE_EG);
    }
  }

  updateKeyStatus() {
    let next = 0;
    for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
      if (this.reg[0x20 + ch] & 0x10) next |= 3 << (ch * 2);
    }
    const updated = this.slotKeyStatus ^ next;
    if (updated) {
      for (let i = 0; i < VRC7_OPERATOR_COUNT; i++) {
        if ((updated >> i) & 1) {
          if ((next >> i) & 1) this.slotOn(i);
          else this.slotOff(i);
        }
      }
    }
    this.slotKeyStatus = next;
  }

  setPatch(ch, num) {
    this.patchNumber[ch] = num;
    const mod = this.slots[ch * 2];
    const car = this.slots[ch * 2 + 1];
    mod.patchIndex = num * 2;
    car.patchIndex = num * 2 + 1;
    mod.patch = this.patches[mod.patchIndex];
    car.patch = this.patches[car.patchIndex];
    this.requestUpdate(mod, OPLL_UPDATE_ALL);
    this.requestUpdate(car, OPLL_UPDATE_ALL);
  }

  setSusFlag(ch, flag) {
    const car = this.slots[ch * 2 + 1];
    car.susFlag = flag;
    this.requestUpdate(car, OPLL_UPDATE_EG);
    const mod = this.slots[ch * 2];
    if (mod.type & 1) {
      mod.susFlag = flag;
      this.requestUpdate(mod, OPLL_UPDATE_EG);
    }
  }

  setVolume(ch, volume) {
    const car = this.slots[ch * 2 + 1];
    car.volume = volume;
    this.requestUpdate(car, OPLL_UPDATE_TLL);
  }

  setFnumber(ch, fnum) {
    const car = this.slots[ch * 2 + 1];
    const mod = this.slots[ch * 2];
    car.fnum = fnum;
    car.blkFnum = (car.blkFnum & 0xe00) | (fnum & 0x1ff);
    mod.fnum = fnum;
    mod.blkFnum = (mod.blkFnum & 0xe00) | (fnum & 0x1ff);
    this.requestUpdate(car, OPLL_UPDATE_EG | OPLL_UPDATE_RKS | OPLL_UPDATE_TLL);
    this.requestUpdate(mod, OPLL_UPDATE_EG | OPLL_UPDATE_RKS | OPLL_UPDATE_TLL);
  }

  setBlock(ch, blk) {
    const car = this.slots[ch * 2 + 1];
    const mod = this.slots[ch * 2];
    car.blk = blk;
    car.blkFnum = ((blk & 7) << 9) | (car.blkFnum & 0x1ff);
    mod.blk = blk;
    mod.blkFnum = ((blk & 7) << 9) | (mod.blkFnum & 0x1ff);
    this.requestUpdate(car, OPLL_UPDATE_EG | OPLL_UPDATE_RKS | OPLL_UPDATE_TLL);
    this.requestUpdate(mod, OPLL_UPDATE_EG | OPLL_UPDATE_RKS | OPLL_UPDATE_TLL);
  }

  writeReg(rawReg, rawData) {
    let reg = rawReg & 0xff;
    const data = rawData & 0xff;
    if (reg >= 0x40) return;
    if ((reg >= 0x19 && reg <= 0x1f) || (reg >= 0x29 && reg <= 0x2f) || (reg >= 0x39 && reg <= 0x3f)) {
      reg -= 9;
    }
    this.reg[reg] = data;
    switch (reg) {
      case 0x00:
        this.patches[0].AM = (data >> 7) & 1;
        this.patches[0].PM = (data >> 6) & 1;
        this.patches[0].EG = (data >> 5) & 1;
        this.patches[0].KR = (data >> 4) & 1;
        this.patches[0].ML = data & 15;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], OPLL_UPDATE_RKS | OPLL_UPDATE_EG);
        }
        break;
      case 0x01:
        this.patches[1].AM = (data >> 7) & 1;
        this.patches[1].PM = (data >> 6) & 1;
        this.patches[1].EG = (data >> 5) & 1;
        this.patches[1].KR = (data >> 4) & 1;
        this.patches[1].ML = data & 15;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2 + 1], OPLL_UPDATE_RKS | OPLL_UPDATE_EG);
        }
        break;
      case 0x02:
        this.patches[0].KL = (data >> 6) & 3;
        this.patches[0].TL = data & 63;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], OPLL_UPDATE_TLL);
        }
        break;
      case 0x03:
        this.patches[1].KL = (data >> 6) & 3;
        this.patches[1].WS = (data >> 4) & 1;
        this.patches[0].WS = (data >> 3) & 1;
        this.patches[0].FB = data & 7;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) {
            this.requestUpdate(this.slots[ch * 2], OPLL_UPDATE_WS);
            this.requestUpdate(this.slots[ch * 2 + 1], OPLL_UPDATE_WS | OPLL_UPDATE_TLL);
          }
        }
        break;
      case 0x04:
        this.patches[0].AR = (data >> 4) & 15;
        this.patches[0].DR = data & 15;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], OPLL_UPDATE_EG);
        }
        break;
      case 0x05:
        this.patches[1].AR = (data >> 4) & 15;
        this.patches[1].DR = data & 15;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2 + 1], OPLL_UPDATE_EG);
        }
        break;
      case 0x06:
        this.patches[0].SL = (data >> 4) & 15;
        this.patches[0].RR = data & 15;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], OPLL_UPDATE_EG);
        }
        break;
      case 0x07:
        this.patches[1].SL = (data >> 4) & 15;
        this.patches[1].RR = data & 15;
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2 + 1], OPLL_UPDATE_EG);
        }
        break;
      case 0x0e:
        // VRC7 chip type: rhythm mode is ignored (register is stored only).
        break;
      case 0x0f:
        this.testFlag = data;
        break;
      case 0x10: case 0x11: case 0x12: case 0x13: case 0x14: case 0x15: {
        const ch = reg - 0x10;
        this.setFnumber(ch, data + ((this.reg[0x20 + ch] & 1) << 8));
        break;
      }
      case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: {
        const ch = reg - 0x20;
        this.setFnumber(ch, ((data & 1) << 8) + this.reg[0x10 + ch]);
        this.setBlock(ch, (data >> 1) & 7);
        this.setSusFlag(ch, (data >> 5) & 1);
        this.updateKeyStatus();
        break;
      }
      case 0x30: case 0x31: case 0x32: case 0x33: case 0x34: case 0x35: {
        const ch = reg - 0x30;
        this.setPatch(ch, (data >> 4) & 15);
        this.setVolume(ch, (data & 15) << 2);
        break;
      }
      default:
        break;
    }
  }

  updateAmpm() {
    if (this.testFlag & 2) {
      this.pmPhase = 0;
      this.amPhase = 0;
    } else {
      this.pmPhase = (this.pmPhase + ((this.testFlag & 8) ? 1024 : 1)) >>> 0;
      this.amPhase = (this.amPhase + ((this.testFlag & 8) ? 64 : 1)) >>> 0;
    }
    this.lfoAm = OPLL_AM_TABLE[(this.amPhase >> 6) % OPLL_AM_TABLE.length];
  }

  lookupAttackStep(slot, counter) {
    switch (slot.egRateH) {
      case 12: return 4 - OPLL_EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1];
      case 13: return 3 - OPLL_EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1];
      case 14: return 2 - OPLL_EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1];
      case 0:
      case 15: return 0;
      default: {
        const index = counter >>> slot.egShift;
        return OPLL_EG_STEP_TABLES[slot.egRateL][index & 7] ? 4 : 0;
      }
    }
  }

  lookupDecayStep(slot, counter) {
    switch (slot.egRateH) {
      case 0: return 0;
      case 13: return OPLL_EG_STEP_TABLES[slot.egRateL][((counter & 0xc) >> 1) | (counter & 1)];
      case 14: return OPLL_EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1] + 1;
      case 15: return 2;
      default: {
        const index = counter >>> slot.egShift;
        return OPLL_EG_STEP_TABLES[slot.egRateL][index & 7];
      }
    }
  }

  startEnvelope(slot) {
    if (Math.min(15, slot.patch.AR + (slot.rks >> 2)) === 15) {
      slot.egState = OPLL_DECAY;
      slot.egOut = 0;
    } else {
      slot.egState = OPLL_ATTACK;
    }
    this.requestUpdate(slot, OPLL_UPDATE_EG);
  }

  calcEnvelope(slot, buddy, egCounter, test) {
    if (!test && (slot.egState === OPLL_SUSTAIN || slot.egState === OPLL_RELEASE) &&
        (slot.egOut >= OPLL_EG_MUTE || slot.egRateH === 0)) {
      return;
    }
    const mask = (1 << slot.egShift) - 1;
    if (slot.egState === OPLL_ATTACK) {
      if (slot.egOut > 0 && slot.egRateH > 0 && (egCounter & mask & ~3) === 0) {
        const s = this.lookupAttackStep(slot, egCounter);
        if (s > 0) slot.egOut = Math.max(0, slot.egOut - (slot.egOut >> s) - 1);
      }
    } else if (slot.egState === OPLL_DECAY) {
      if ((slot.egOut >> 3) !== slot.patch.SL) {
        if (slot.egRateH > 0 && (egCounter & mask) === 0) {
          slot.egOut = Math.min(OPLL_EG_MUTE, slot.egOut + this.lookupDecayStep(slot, egCounter));
        }
      }
    } else if (slot.egRateH > 0 && (egCounter & mask) === 0) {
      slot.egOut = Math.min(OPLL_EG_MUTE, slot.egOut + this.lookupDecayStep(slot, egCounter));
    }
    switch (slot.egState) {
      case OPLL_DAMP:
        if (slot.egOut >= OPLL_EG_MAX && (egCounter & mask) === 0) {
          this.startEnvelope(slot);
          if (slot.type & 1) {
            if (!slot.pgKeep) slot.pgPhase = 0;
            if (buddy && !buddy.pgKeep) buddy.pgPhase = 0;
          }
        }
        break;
      case OPLL_ATTACK:
        if (slot.egOut === 0) {
          slot.egState = OPLL_DECAY;
          this.requestUpdate(slot, OPLL_UPDATE_EG);
        }
        break;
      case OPLL_DECAY:
        if ((slot.egOut >> 3) === slot.patch.SL) {
          slot.egState = OPLL_SUSTAIN;
          this.requestUpdate(slot, OPLL_UPDATE_EG);
        }
        break;
      default:
        break;
    }
    if (test) slot.egOut = 0;
  }

  calcPhase(slot, pmPhase, reset) {
    const pm = slot.patch.PM ? OPLL_PM_TABLE[(slot.fnum >> 6) & 7][(pmPhase >> 10) & 7] : 0;
    if (reset) slot.pgPhase = 0;
    slot.pgPhase += (((slot.fnum & 0x1ff) * 2 + pm) * OPLL_ML_TABLE[slot.patch.ML]) << slot.blk >> 2;
    slot.pgPhase &= OPLL_DP_WIDTH - 1;
    slot.pgOut = slot.pgPhase >>> OPLL_DP_BASE_BITS;
  }

  updateSlots() {
    this.egCounter = (this.egCounter + 1) >>> 0;
    const test = this.testFlag & 1;
    for (let i = 0; i < VRC7_OPERATOR_COUNT; i++) {
      const slot = this.slots[i];
      let buddy = null;
      if (slot.type === 0) buddy = this.slots[i + 1];
      else if (slot.type === 1) buddy = this.slots[i - 1];
      if (slot.updateRequests) this.commitSlotUpdate(slot);
      this.calcEnvelope(slot, buddy, this.egCounter, test);
      this.calcPhase(slot, this.pmPhase, this.testFlag & 4);
    }
  }

  lookupExpTable(i) {
    const t = OPLL_EXP_TABLE[(i & 0xff) ^ 0xff] + 1024;
    const res = t >> ((i & 0x7f00) >> 8);
    return ((i & 0x8000) ? ~res : res) << 1;
  }

  toLinear(h, slot, am) {
    if (slot.egOut > OPLL_EG_MAX) return 0;
    const att = Math.min(OPLL_EG_MUTE, slot.egOut + slot.tll + am) << 4;
    return this.lookupExpTable(h + att);
  }

  calcSlotCar(ch, fm) {
    const slot = this.slots[ch * 2 + 1];
    const patch = slot.patch;
    const am = patch.AM ? this.lfoAm : 0;
    const table = patch.WS ? OPLL_HALFSIN_TABLE : OPLL_FULLSIN_TABLE;
    slot.out1 = slot.out0;
    slot.out0 = this.toLinear(table[(slot.pgOut + 2 * (fm >> 1)) & (OPLL_PG_WIDTH - 1)], slot, am);
    return slot.out0;
  }

  calcSlotMod(ch) {
    const slot = this.slots[ch * 2];
    const patch = slot.patch;
    const fm = patch.FB > 0 ? (slot.out1 + slot.out0) >> (9 - patch.FB) : 0;
    const am = patch.AM ? this.lfoAm : 0;
    const table = patch.WS ? OPLL_HALFSIN_TABLE : OPLL_FULLSIN_TABLE;
    slot.out1 = slot.out0;
    slot.out0 = this.toLinear(table[(slot.pgOut + fm) & (OPLL_PG_WIDTH - 1)], slot, am);
    return slot.out0;
  }

  /** Run one 49,716 Hz OPLL update and return the signed mixed output. */
  calc() {
    this.updateAmpm();
    this.updateSlots();
    let sum = 0;
    for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
      const car = this.calcSlotCar(ch, this.calcSlotMod(ch));
      const out = -(car) >> 1;
      this.chOut[ch] = out;
      sum += out;
    }
    this.mixOut = sum;
    return sum;
  }

  saveState() {
    return {
      reg: Array.from(this.reg),
      testFlag: this.testFlag,
      slotKeyStatus: this.slotKeyStatus,
      rhythmMode: this.rhythmMode,
      egCounter: this.egCounter,
      pmPhase: this.pmPhase,
      amPhase: this.amPhase,
      lfoAm: this.lfoAm,
      patchNumber: Array.from(this.patchNumber),
      chOut: Array.from(this.chOut),
      mixOut: this.mixOut,
      slots: this.slots.map((slot) => ({
        number: slot.number,
        type: slot.type,
        patchIndex: slot.patchIndex,
        out0: slot.out0,
        out1: slot.out1,
        pgPhase: slot.pgPhase,
        pgOut: slot.pgOut,
        pgKeep: slot.pgKeep,
        blkFnum: slot.blkFnum,
        fnum: slot.fnum,
        blk: slot.blk,
        egState: slot.egState,
        volume: slot.volume,
        keyFlag: slot.keyFlag,
        susFlag: slot.susFlag,
        tll: slot.tll,
        rks: slot.rks,
        egRateH: slot.egRateH,
        egRateL: slot.egRateL,
        egShift: slot.egShift,
        egOut: slot.egOut,
        updateRequests: slot.updateRequests,
      })),
    };
  }

  loadState(state) {
    if (!state) {
      this.reset();
      return;
    }
    const num = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
    if (Array.isArray(state.reg)) {
      for (let i = 0; i < 0x40; i++) this.reg[i] = num(state.reg[i]) & 0xff;
    } else {
      this.reg.fill(0);
    }
    this.testFlag = num(state.testFlag) & 0xff;
    this.slotKeyStatus = num(state.slotKeyStatus) >>> 0;
    this.rhythmMode = num(state.rhythmMode) & 1;
    this.egCounter = num(state.egCounter) >>> 0;
    this.pmPhase = num(state.pmPhase) >>> 0;
    this.amPhase = num(state.amPhase) >>> 0;
    this.lfoAm = num(state.lfoAm) & 0xff;
    if (Array.isArray(state.patchNumber)) {
      for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) this.patchNumber[ch] = num(state.patchNumber[ch]) & 0xff;
    } else {
      this.patchNumber.fill(0);
    }
    if (Array.isArray(state.chOut)) {
      for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) this.chOut[ch] = num(state.chOut[ch]);
    } else {
      this.chOut.fill(0);
    }
    this.mixOut = num(state.mixOut);
    this.rebuildPatches();
    if (Array.isArray(state.slots)) {
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[i];
        const saved = state.slots[i];
        if (!saved) {
          this.resetSlot(slot, i);
          slot.patch = this.patches[0];
          continue;
        }
        slot.number = i;
        slot.type = num(saved.type, i & 1) & 3;
        slot.patchIndex = num(saved.patchIndex) & 0x1f;
        slot.patch = this.patches[slot.patchIndex] ?? this.patches[0];
        slot.out0 = num(saved.out0);
        slot.out1 = num(saved.out1);
        slot.pgPhase = num(saved.pgPhase) >>> 0;
        slot.pgOut = num(saved.pgOut) >>> 0;
        slot.pgKeep = num(saved.pgKeep) & 1;
        slot.blkFnum = num(saved.blkFnum) & 0x0fff;
        slot.fnum = num(saved.fnum) & 0x1ff;
        slot.blk = num(saved.blk) & 7;
        slot.egState = num(saved.egState) & 7;
        slot.volume = num(saved.volume) & 0x7f;
        slot.keyFlag = num(saved.keyFlag) & 1;
        slot.susFlag = num(saved.susFlag) & 1;
        slot.tll = num(saved.tll) & 0xffff;
        slot.rks = num(saved.rks) & 0xff;
        slot.egRateH = num(saved.egRateH) & 0x0f;
        slot.egRateL = num(saved.egRateL) & 3;
        slot.egShift = num(saved.egShift) & 0x1f;
        slot.egOut = num(saved.egOut) & 0xff;
        slot.updateRequests = num(saved.updateRequests) & 0xff;
      }
    }
  }
}

function opllStageName(slot) {
  if (slot.egOut >= OPLL_EG_MUTE) return 'off';
  switch (slot.egState) {
    case OPLL_ATTACK: return 'attack';
    case OPLL_DECAY: return 'decay';
    case OPLL_SUSTAIN: return 'sustain';
    case OPLL_RELEASE: return 'release';
    case OPLL_DAMP: return 'damp';
    default: return 'off';
  }
}

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

/** Legacy per-channel view of the six OPLL channel register pairs. */
export class Vrc7Channel {
  constructor(index) {
    this.index = index;
    this.reset();
  }

  reset() {
    this.regFreqLow = 0;
    this.regFreqHigh = 0;
    this.regInstrumentVolume = 0;
    this.frequency = 0;
    this.octave = 0;
    this.trigger = false;
    this.sustain = false;
    this.instrument = 0;
    this.volume = 0;
    this.freqValue = 0;
    this.modPhase = 0;
    this.carPhase = 0;
    this.prevMod1 = 0;
    this.prevMod2 = 0;
    this.envelope = {
      mod: { stage: 'off', level: 0 },
      car: { stage: 'off', level: 0 },
    };
    this.output = 0;
  }

  currentPatch() {
    return PATCH_TABLE[this.instrument & 0x0f] || PATCH_TABLE[0];
  }
}

/** VRC7 register wrapper around the OPLL core (6 channels, 49,716 Hz updates). */
export class Vrc7Audio {
  constructor() {
    this.opll = new Vrc7Opll();
    this.reset();
  }

  reset() {
    this.registerSelect = 0;
    this.patchBytes = new Uint8Array(VRC7_CUSTOM_PATCH_REGISTERS);
    this.testRegister = 0;
    this.channels = Array.from({ length: VRC7_CHANNEL_COUNT }, (_, i) => new Vrc7Channel(i));
    this.channelOutput = new Array(VRC7_CHANNEL_COUNT).fill(0);
    this.sampleAccumulator = 0;
    this._cachedCustomPatch = decodeVrc7Patch(Array.from(this.patchBytes));
    this._mix = {
      vrc7Channels: new Array(VRC7_CHANNEL_COUNT).fill(0),
      vrc7Mix: 0,
      vrc7ActiveChannels: 0,
      vrc7Level: 0,
    };
    this.opll.reset();
    this.syncMirrors();
  }

  /**
   * $E000 bit 6 audio reset: clears registers and tremolo LFO state, keeps
   * the vibrato LFO phase and the sample clock phase (NESdev VRC7 audio).
   */
  resetRegisters() {
    const pmPhase = this.opll.pmPhase;
    this.registerSelect = 0;
    this.opll.reset();
    this.opll.pmPhase = pmPhase;
    this.channelOutput.fill(0);
    this.syncMirrors();
    this.refreshMix();
  }

  writeSelect(value) {
    this.registerSelect = value & 0xff;
  }

  writeData(value) {
    const reg = this.registerSelect;
    value &= 0xff;
    if (reg === 0x0f) this.testRegister = value & 0x0f;
    this.opll.writeReg(reg, value);
    this.syncMirrors();
  }

  /** Copy OPLL register/state mirrors into the legacy channel objects. */
  syncMirrors() {
    for (let i = 0; i < VRC7_CUSTOM_PATCH_REGISTERS; i++) this.patchBytes[i] = this.opll.reg[i];
    this.testRegister = this.opll.testFlag;
    this._cachedCustomPatch = decodeVrc7Patch(Array.from(this.patchBytes));
    for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
      const channel = this.channels[ch];
      const low = this.opll.reg[0x10 + ch];
      const high = this.opll.reg[0x20 + ch];
      const iv = this.opll.reg[0x30 + ch];
      channel.regFreqLow = low;
      channel.regFreqHigh = high;
      channel.regInstrumentVolume = iv;
      channel.frequency = low | ((high & 1) << 8);
      channel.octave = (high >> 1) & 7;
      channel.trigger = (high & 0x10) !== 0;
      channel.sustain = (high & 0x20) !== 0;
      channel.instrument = (iv >> 4) & 15;
      channel.volume = iv & 15;
      channel.freqValue = channel.octave * 512 + channel.frequency;
      const mod = this.opll.slots[ch * 2];
      const car = this.opll.slots[ch * 2 + 1];
      channel.modPhase = mod.pgPhase / OPLL_DP_WIDTH;
      channel.carPhase = car.pgPhase / OPLL_DP_WIDTH;
      channel.prevMod1 = mod.out0 / 4096;
      channel.prevMod2 = mod.out1 / 4096;
      channel.envelope.mod.stage = opllStageName(mod);
      channel.envelope.mod.level = clamp(1 - mod.egOut / OPLL_EG_MUTE, 0, 1);
      channel.envelope.car.stage = opllStageName(car);
      channel.envelope.car.level = clamp(1 - car.egOut / OPLL_EG_MUTE, 0, 1);
    }
  }

  patchForChannel(channel) {
    if ((channel.instrument & 0x0f) === 0) return Array.from(this.patchBytes);
    return VRC7_PATCH_ROM[channel.instrument & 0x0f];
  }

  decodedPatchForChannel(channel) {
    const inst = channel.instrument & 0x0f;
    if (inst === 0) return this._cachedCustomPatch;
    return PATCH_TABLE[inst];
  }

  /** Advance the VRC7's 49,716 Hz OPLL update. */
  tickSample() {
    this.opll.calc();
    for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
      const normalized = (this.opll.chOut[ch] / 2048) * 15;
      this.channelOutput[ch] = clamp(normalized, -15, 15);
    }
    this.syncMirrors();
    this.refreshMix();
  }

  refreshMix() {
    const channels = this._mix.vrc7Channels;
    let sum = 0;
    let active = 0;
    let absSum = 0;
    for (let i = 0; i < VRC7_CHANNEL_COUNT; i++) {
      const value = this.channelOutput[i] || 0;
      channels[i] = value;
      sum += value;
      const abs = Math.abs(value);
      absSum += abs;
      if (abs > 1e-6) active += 1;
    }
    this._mix.vrc7Mix = sum / VRC7_CHANNEL_COUNT;
    this._mix.vrc7ActiveChannels = active;
    this._mix.vrc7Level = absSum / VRC7_CHANNEL_COUNT;
    return this._mix;
  }

  get audioMix() {
    this.refreshMix();
    return this._mix;
  }

  get audioLevel() {
    return this.audioMix.vrc7Mix;
  }

  saveState() {
    this.syncMirrors();
    return {
      registerSelect: this.registerSelect,
      patchBytes: Array.from(this.patchBytes),
      testRegister: this.testRegister,
      sampleAccumulator: this.sampleAccumulator,
      channelOutput: Array.from(this.channelOutput),
      channels: this.channels.map((channel) => ({
        regFreqLow: channel.regFreqLow,
        regFreqHigh: channel.regFreqHigh,
        regInstrumentVolume: channel.regInstrumentVolume,
        frequency: channel.frequency,
        octave: channel.octave,
        trigger: channel.trigger,
        sustain: channel.sustain,
        instrument: channel.instrument,
        volume: channel.volume,
        freqValue: channel.freqValue,
      })),
      opll: this.opll.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    this.registerSelect = (state.registerSelect ?? 0) & 0xff;
    this.sampleAccumulator = Number.isFinite(state.sampleAccumulator) ? state.sampleAccumulator : 0;
    if (state.opll) {
      this.opll.loadState(state.opll);
    } else {
      // Legacy (pre-OPLL) state: rebuild the audible register setup.
      this.opll.reset();
      if (Array.isArray(state.patchBytes)) {
        for (let i = 0; i < VRC7_CUSTOM_PATCH_REGISTERS; i++) {
          if (state.patchBytes[i] !== undefined) this.opll.writeReg(i, state.patchBytes[i]);
        }
      }
      if (Array.isArray(state.channels)) {
        for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
          const saved = state.channels[ch];
          if (!saved) continue;
          if (Number.isFinite(saved.regFreqLow)) this.opll.writeReg(0x10 + ch, saved.regFreqLow);
          if (Number.isFinite(saved.regFreqHigh)) this.opll.writeReg(0x20 + ch, saved.regFreqHigh);
          if (Number.isFinite(saved.regInstrumentVolume)) this.opll.writeReg(0x30 + ch, saved.regInstrumentVolume);
        }
      }
      if (Number.isFinite(state.testRegister)) {
        this.opll.writeReg(0x0f, state.testRegister);
      }
    }
    if (Array.isArray(state.channelOutput)) {
      for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
        this.channelOutput[ch] = Number.isFinite(state.channelOutput[ch])
          ? clamp(state.channelOutput[ch], -15, 15)
          : clamp((this.opll.chOut[ch] / 2048) * 15, -15, 15);
      }
    } else {
      for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
        this.channelOutput[ch] = clamp((this.opll.chOut[ch] / 2048) * 15, -15, 15);
      }
    }
    this.syncMirrors();
    this.refreshMix();
  }
}
