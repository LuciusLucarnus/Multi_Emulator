// Yamaha YM2413 (OPLL) FM add-on for the Master System / Mark III FM Sound Unit.
//
// Optional module: Sms creates it only with `fmEnabled: true` (default off).
// Register interface (SMS Power AudioControlPort / YM2413):
//   port $F0 = register address (write-only latch)
//   port $F1 = register data (write-only)
//   port $F2 = audio control: bit 0 = FM enable, bit 1 = PSG mute;
//              read returns the low two control bits (C-sync bits not modelled)
//
// The synthesis core is a JavaScript adaptation of emu2413's YM2413 tables and
// operator algorithm (MIT, Copyright (C) 2026 Mitsutaka Okazaki), extended to
// all 9 OPLL channels and the five rhythm voices. YM2413-ROM instruments come
// from the documented 15-entry table (NESdev / SMS Power / emu2413); entries
// 16-18 are the fixed rhythm operator patches. See systems/sms/MODEL.md for
// the source-vs-model table.

export const YM2413_CHANNELS = 9;
export const YM2413_OPERATORS_PER_CHANNEL = 2;
export const YM2413_OPERATOR_COUNT = YM2413_CHANNELS * YM2413_OPERATORS_PER_CHANNEL;
export const YM2413_MELODIC_CHANNELS_IN_RHYTHM = 6;
export const YM2413_PATCH_COUNT = 19; // 0 custom + 15 ROM instruments + 3 rhythm patches
export const YM2413_INSTRUMENT_COUNT = 15;
export const YM2413_OUTPUT_DIVIDER = 72;
export const YM2413_OUTPUT_SCALE = 8192;
export const YM2413_MIX_GAIN = 1.0;

export const YM2413_INSTRUMENT_NAMES = Object.freeze([
  'User', 'Violin', 'Guitar', 'Piano', 'Flute', 'Clarinet', 'Oboe', 'Trumpet',
  'Organ', 'Horn', 'Synthesizer', 'Harpsichord', 'Vibraphone',
  'Synth Bass', 'Acoustic Bass', 'Electric Guitar',
  'Bass Drum', 'High-Hat/Snare', 'Tom/Top Cymbal',
]);

// 19 entries x 8 bytes, in register order $00-$07:
// flags/ML, flags/ML, KSL/TL, KSL/WS/WS/FB, AR/DR, AR/DR, SL/RR, SL/RR.
// Index 0 is the user patch, 1-15 are the built-in melody instruments, and
// 16-18 are the fixed rhythm operator patches (from the YM2413/OPLL table).
export const YM2413_PATCH_ROM = Object.freeze([
  Object.freeze([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // 0 User
  Object.freeze([0x71, 0x61, 0x1e, 0x17, 0xd0, 0x78, 0x00, 0x17]), // 1 Violin
  Object.freeze([0x13, 0x41, 0x1a, 0x0d, 0xd8, 0xf7, 0x23, 0x13]), // 2 Guitar
  Object.freeze([0x13, 0x01, 0x99, 0x00, 0xf2, 0xc4, 0x21, 0x23]), // 3 Piano
  Object.freeze([0x11, 0x61, 0x0e, 0x07, 0x8d, 0x64, 0x70, 0x27]), // 4 Flute
  Object.freeze([0x32, 0x21, 0x1e, 0x06, 0xe1, 0x76, 0x01, 0x28]), // 5 Clarinet
  Object.freeze([0x31, 0x22, 0x16, 0x05, 0xe0, 0x71, 0x00, 0x18]), // 6 Oboe
  Object.freeze([0x21, 0x61, 0x1d, 0x07, 0x82, 0x81, 0x11, 0x07]), // 7 Trumpet
  Object.freeze([0x33, 0x21, 0x2d, 0x13, 0xb0, 0x70, 0x00, 0x07]), // 8 Organ
  Object.freeze([0x61, 0x61, 0x1b, 0x06, 0x64, 0x65, 0x10, 0x17]), // 9 Horn
  Object.freeze([0x41, 0x61, 0x0b, 0x18, 0x85, 0xf0, 0x81, 0x07]), // A Synthesizer
  Object.freeze([0x33, 0x01, 0x83, 0x11, 0xea, 0xef, 0x10, 0x04]), // B Harpsichord
  Object.freeze([0x17, 0xc1, 0x24, 0x07, 0xf8, 0xf8, 0x22, 0x12]), // C Vibraphone
  Object.freeze([0x61, 0x50, 0x0c, 0x05, 0xd2, 0xf5, 0x40, 0x42]), // D Synth Bass
  Object.freeze([0x01, 0x01, 0x55, 0x03, 0xe9, 0x90, 0x03, 0x02]), // E Acoustic Bass
  Object.freeze([0x41, 0x41, 0x89, 0x03, 0xf1, 0xe4, 0xc0, 0x13]), // F Electric Guitar
  Object.freeze([0x01, 0x01, 0x18, 0x0f, 0xdf, 0xf8, 0x6a, 0x6d]), // 16 Bass Drum
  Object.freeze([0x01, 0x01, 0x00, 0x00, 0xc8, 0xd8, 0xa7, 0x68]), // 17 HH/SD
  Object.freeze([0x05, 0x01, 0x00, 0x00, 0xf8, 0xaa, 0x59, 0x55]), // 18 Tom/Cym
]);

export const YM2413_MODEL = Object.freeze({
  source: 'SMS Power YM2413/AudioControlPort, Yamaha YM2413 Application Manual, MesenCE SmsFmAudio, emu2413 (MIT)',
  registerInterface: Object.freeze({
    kind: 'source',
    note: 'ports $F0 address, $F1 data, $F2 audio control bit0 FM enable / bit1 PSG mute; read returns low two bits; C-sync counter bits are not modelled',
  }),
  patchRom: Object.freeze({
    kind: 'source',
    note: '15 documented melody patches plus three fixed rhythm patches; index 0 is the user patch written through $00-$07',
  }),
  rhythm: Object.freeze({
    kind: 'source',
    note: 'six melodic channels plus five rhythm voices; BD slots 12/13, HH 14, SD 15, TOM 16, CYM 17; key bits $0E bits 4..0',
  }),
  synthesis: Object.freeze({
    kind: 'source',
    note: 'OPLL two-operator log-sine/exp synthesis, feedback, KSL/KSR, envelopes, AM/PM LFO and rhythm noise adapted from emu2413 (MIT)',
  }),
  output: Object.freeze({
    kind: 'model',
    note: 'one OPLL update per 72 CPU T-states (~49.7 kHz NTSC, ~49.3 kHz PAL); host output is zero-order hold, sum divided by 8192 and clamped to +/-1; FM+PSG mix gain 1.0',
  }),
  analog: Object.freeze({
    kind: 'model',
    note: 'no analog DAC, reconstruction filter or external FM/PSG mixer network is modelled',
  }),
});

export function decodeYm2413Patch(bytes) {
  const b = bytes;
  const operator = (flags, ad, sr) => ({
    tremolo: (flags & 0x80) !== 0,
    vibrato: (flags & 0x40) !== 0,
    sustain: (flags & 0x20) !== 0,
    keyRateScale: (flags & 0x10) !== 0,
    multiplierIndex: flags & 0x0f,
    multiplier: YM2413_MULTIPLIER_TABLE[flags & 0x0f],
    attackRate: (ad >> 4) & 0x0f,
    decayRate: ad & 0x0f,
    sustainLevel: (sr >> 4) & 0x0f,
    releaseRate: sr & 0x0f,
  });
  return {
    modulator: {
      ...operator(b[0], b[4], b[6]),
      keyLevelScale: (b[2] >> 6) & 0x03,
      outputLevel: b[2] & 0x3f,
      waveform: (b[3] >> 3) & 0x01,
      feedback: b[3] & 0x07,
    },
    carrier: {
      ...operator(b[1], b[5], b[7]),
      keyLevelScale: (b[3] >> 6) & 0x03,
      outputLevel: 0,
      waveform: (b[3] >> 4) & 0x01,
      feedback: 0,
    },
  };
}

export const YM2413_MULTIPLIER_TABLE = Object.freeze([
  0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15,
]);

const DP_BITS = 19;
const DP_WIDTH = 1 << DP_BITS;
const PG_BITS = 10;
const PG_WIDTH = 1 << PG_BITS;
const DP_BASE_BITS = DP_BITS - PG_BITS;
const EG_STEP = 0.375;
const EG_MUTE = 127;
const EG_MAX = 123;
const TL2EG = (d) => d << 1;
const ATTACK = 0;
const DECAY = 1;
const SUSTAIN = 2;
const RELEASE = 3;
const DAMP = 4;
const UPDATE_WS = 1;
const UPDATE_TLL = 2;
const UPDATE_RKS = 4;
const UPDATE_EG = 8;
const UPDATE_ALL = 255;
const SLOT_BD1 = 12;
const SLOT_BD2 = 13;
const SLOT_HH = 14;
const SLOT_SD = 15;
const SLOT_TOM = 16;
const SLOT_CYM = 17;

const EXP_TABLE = Uint16Array.from({ length: 256 }, (_, x) =>
  Math.round((Math.pow(2, x / 256) - 1) * 1024));

const FULLSIN_TABLE = new Uint16Array(PG_WIDTH);
const HALFSIN_TABLE = new Uint16Array(PG_WIDTH);
for (let x = 0; x < 256; x++) {
  const value = Math.round(-Math.log2(Math.sin((x + 0.5) * Math.PI / 512)) * 256);
  FULLSIN_TABLE[x] = value;
  FULLSIN_TABLE[511 - x] = value;
  FULLSIN_TABLE[512 + x] = 0x8000 | value;
  FULLSIN_TABLE[1023 - x] = 0x8000 | value;
}
for (let x = 0; x < 512; x++) HALFSIN_TABLE[x] = FULLSIN_TABLE[x];
for (let x = 512; x < PG_WIDTH; x++) HALFSIN_TABLE[x] = 0x0fff;

const PM_TABLE = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0, -1, 0],
  [0, 1, 2, 1, 0, -1, -2, -1],
  [0, 1, 3, 1, 0, -1, -3, -1],
  [0, 2, 4, 2, 0, -2, -4, -2],
  [0, 2, 5, 2, 0, -2, -5, -2],
  [0, 3, 6, 3, 0, -3, -6, -3],
  [0, 3, 7, 3, 0, -3, -7, -3],
];

const AM_TABLE = (() => {
  const out = [];
  for (let level = 0; level <= 12; level++) for (let i = 0; i < 8; i++) out.push(level);
  for (let i = 0; i < 3; i++) out.push(13);
  for (let level = 12; level >= 1; level--) for (let i = 0; i < 8; i++) out.push(level);
  for (let i = 0; i < 7; i++) out.push(0);
  return Uint8Array.from(out);
})();

const EG_STEP_TABLES = [
  [0, 1, 0, 1, 0, 1, 0, 1],
  [0, 1, 0, 1, 1, 1, 0, 1],
  [0, 1, 1, 1, 0, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 1],
];
const ML_TABLE = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 20, 24, 24, 30, 30];
const KL_TABLE = [
  0, 9, 12, 13.875, 15, 16.125, 16.875, 17.625,
  18, 18.75, 19.125, 19.5, 19.875, 20.25, 20.625, 21,
].map((value) => value * 2);
const TLL_TABLE = (() => {
  const table = Array.from({ length: 128 }, () => new Uint16Array(4));
  for (let fnum = 0; fnum < 16; fnum++) {
    for (let block = 0; block < 8; block++) {
      for (let kl = 0; kl < 4; kl++) {
        if (kl === 0) {
          table[(block << 4) | fnum][kl] = 0;
        } else {
          const tmp = KL_TABLE[fnum] - 6.0 * (7 - block);
          table[(block << 4) | fnum][kl] = tmp <= 0 ? 0 : (tmp >> (3 - kl)) / EG_STEP;
        }
      }
    }
  }
  return table;
})();
const RKS_TABLE = (() => {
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

function makePatches() {
  const patches = new Array(YM2413_PATCH_COUNT * 2);
  for (let i = 0; i < patches.length; i++) patches[i] = newPatch();
  for (let num = 0; num < YM2413_PATCH_COUNT; num++) {
    const dump = YM2413_PATCH_ROM[num];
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

function newSlot(number) {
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
    egState: RELEASE,
    volume: 0,
    keyFlag: 0,
    susFlag: 0,
    tll: 0,
    rks: 0,
    egRateH: 0,
    egRateL: 0,
    egShift: 0,
    egOut: EG_MUTE,
    updateRequests: 0,
  };
}

/**
 * YM2413 OPLL core: 9 melodic channels, or 6 melodic channels plus 5 rhythm
 * voices when register $0E bit 5 is set. One calc() call is one 49.7 kHz
 * OPLL update (72 CPU T-states on the SMS FM unit).
 */
export class Ym2413 {
  constructor() {
    this.reg = new Uint8Array(0x40);
    this.patches = makePatches();
    this.slots = Array.from({ length: YM2413_OPERATOR_COUNT }, (_, i) => newSlot(i));
    this.chOut = new Int16Array(14); // 0-8 melodic, 9 BD, 10 HH, 11 SD, 12 TOM, 13 CYM
    this.patchNumber = new Int32Array(YM2413_CHANNELS);
    this.address = 0;
    this.cycleAccumulator = 0;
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
    this.noise = 1;
    this.shortNoise = 0;
    this.chOut.fill(0);
    this.mixOut = 0;
    this.lastSample = 0;
    this.address = 0;
    this.cycleAccumulator = 0;
    this.patches = makePatches();
    for (let i = 0; i < this.slots.length; i++) this.resetSlot(this.slots[i], i);
    for (let ch = 0; ch < YM2413_CHANNELS; ch++) this.setPatch(ch, 0);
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
    slot.egState = RELEASE;
    slot.volume = 0;
    slot.keyFlag = 0;
    slot.susFlag = 0;
    slot.tll = 0;
    slot.rks = 0;
    slot.egRateH = 0;
    slot.egRateL = 0;
    slot.egShift = 0;
    slot.egOut = EG_MUTE;
    slot.updateRequests = 0;
  }

  writeAddress(value) {
    this.address = value & 0xff;
  }

  writeData(value) {
    this.writeReg(this.address, value & 0xff);
  }

  /** OPLL_writeIO-compatible helper: port 0 = address, port 1 = data. */
  writeIo(port, value) {
    if (port & 1) this.writeData(value);
    else this.writeAddress(value);
  }

  rebuildPatches() {
    this.patches = makePatches();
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
      case ATTACK: return slot.patch.AR;
      case DECAY: return slot.patch.DR;
      case SUSTAIN: return slot.patch.EG ? 0 : slot.patch.RR;
      case RELEASE:
        if (slot.susFlag) return 5;
        if (slot.patch.EG) return slot.patch.RR;
        return 7;
      case DAMP: return 12;
      default: return 0;
    }
  }

  commitSlotUpdate(slot) {
    const req = slot.updateRequests;
    if (req & UPDATE_TLL) {
      const tl = (slot.type & 1) === 0 ? slot.patch.TL : slot.volume;
      slot.tll = TLL_TABLE[slot.blkFnum >> 5][slot.patch.KL] + TL2EG(tl);
    }
    if (req & UPDATE_RKS) slot.rks = RKS_TABLE[slot.blkFnum >> 8][slot.patch.KR];
    if (req & (UPDATE_RKS | UPDATE_EG)) {
      const pRate = this.getParameterRate(slot);
      if (pRate === 0) {
        slot.egShift = 0;
        slot.egRateH = 0;
        slot.egRateL = 0;
      } else {
        slot.egRateH = Math.min(15, pRate + (slot.rks >> 2));
        slot.egRateL = slot.rks & 3;
        if (slot.egState === ATTACK) {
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
    slot.egState = DAMP;
    this.requestUpdate(slot, UPDATE_EG);
  }

  slotOff(index) {
    const slot = this.slots[index];
    slot.keyFlag = 0;
    if (slot.type & 1) {
      slot.egState = RELEASE;
      this.requestUpdate(slot, UPDATE_EG);
    }
  }

  updateKeyStatus() {
    let next = 0;
    for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
      if (this.reg[0x20 + ch] & 0x10) next |= 3 << (ch * 2);
    }
    if (this.rhythmMode) {
      const r14 = this.reg[0x0e];
      if (r14 & 0x10) next |= 3 << SLOT_BD1;
      if (r14 & 0x01) next |= 1 << SLOT_HH;
      if (r14 & 0x08) next |= 1 << SLOT_SD;
      if (r14 & 0x04) next |= 1 << SLOT_TOM;
      if (r14 & 0x02) next |= 1 << SLOT_CYM;
    }
    const updated = this.slotKeyStatus ^ next;
    if (updated) {
      for (let i = 0; i < YM2413_OPERATOR_COUNT; i++) {
        if ((updated >> i) & 1) {
          if ((next >> i) & 1) this.slotOn(i);
          else this.slotOff(i);
        }
      }
    }
    this.slotKeyStatus = next;
  }

  updateRhythmMode() {
    const newRhythm = (this.reg[0x0e] >> 5) & 1;
    if (this.rhythmMode === newRhythm) return;
    if (newRhythm) {
      this.slots[SLOT_HH].type = 3;
      this.slots[SLOT_HH].pgKeep = 1;
      this.slots[SLOT_SD].type = 3;
      this.slots[SLOT_TOM].type = 3;
      this.slots[SLOT_CYM].type = 3;
      this.slots[SLOT_CYM].pgKeep = 1;
      this.setPatch(6, 16);
      this.setPatch(7, 17);
      this.setPatch(8, 18);
      this.setSlotVolume(this.slots[SLOT_HH], ((this.reg[0x37] >> 4) & 15) << 2);
      this.setSlotVolume(this.slots[SLOT_TOM], ((this.reg[0x38] >> 4) & 15) << 2);
    } else {
      this.slots[SLOT_HH].type = 0;
      this.slots[SLOT_HH].pgKeep = 0;
      this.slots[SLOT_SD].type = 1;
      this.slots[SLOT_TOM].type = 0;
      this.slots[SLOT_CYM].type = 1;
      this.slots[SLOT_CYM].pgKeep = 0;
      this.setPatch(6, this.reg[0x36] >> 4);
      this.setPatch(7, this.reg[0x37] >> 4);
      this.setPatch(8, this.reg[0x38] >> 4);
    }
    this.rhythmMode = newRhythm;
  }

  setPatch(ch, num) {
    this.patchNumber[ch] = num & 0xff;
    const mod = this.slots[ch * 2];
    const car = this.slots[ch * 2 + 1];
    mod.patchIndex = (num * 2) % this.patches.length;
    car.patchIndex = (num * 2 + 1) % this.patches.length;
    mod.patch = this.patches[mod.patchIndex];
    car.patch = this.patches[car.patchIndex];
    this.requestUpdate(mod, UPDATE_ALL);
    this.requestUpdate(car, UPDATE_ALL);
  }

  setSusFlag(ch, flag) {
    const car = this.slots[ch * 2 + 1];
    car.susFlag = flag;
    this.requestUpdate(car, UPDATE_EG);
    const mod = this.slots[ch * 2];
    if (mod.type & 1) {
      mod.susFlag = flag;
      this.requestUpdate(mod, UPDATE_EG);
    }
  }

  setSlotVolume(slot, volume) {
    slot.volume = volume & 0x7f;
    this.requestUpdate(slot, UPDATE_TLL);
  }

  setVolume(ch, volume) {
    this.setSlotVolume(this.slots[ch * 2 + 1], volume);
  }

  setFnumber(ch, fnum) {
    const car = this.slots[ch * 2 + 1];
    const mod = this.slots[ch * 2];
    car.fnum = fnum & 0x1ff;
    car.blkFnum = (car.blkFnum & 0xe00) | (fnum & 0x1ff);
    mod.fnum = fnum & 0x1ff;
    mod.blkFnum = (mod.blkFnum & 0xe00) | (fnum & 0x1ff);
    this.requestUpdate(car, UPDATE_EG | UPDATE_RKS | UPDATE_TLL);
    this.requestUpdate(mod, UPDATE_EG | UPDATE_RKS | UPDATE_TLL);
  }

  setBlock(ch, blk) {
    const car = this.slots[ch * 2 + 1];
    const mod = this.slots[ch * 2];
    car.blk = blk & 7;
    car.blkFnum = ((blk & 7) << 9) | (car.blkFnum & 0x1ff);
    mod.blk = blk & 7;
    mod.blkFnum = ((blk & 7) << 9) | (mod.blkFnum & 0x1ff);
    this.requestUpdate(car, UPDATE_EG | UPDATE_RKS | UPDATE_TLL);
    this.requestUpdate(mod, UPDATE_EG | UPDATE_RKS | UPDATE_TLL);
  }

  writeReg(rawReg, rawData) {
    let reg = rawReg & 0xff;
    const data = rawData & 0xff;
    if (reg >= 0x40) return;
    if ((reg >= 0x19 && reg <= 0x1f) || (reg >= 0x29 && reg <= 0x2f) ||
        (reg >= 0x39 && reg <= 0x3f)) reg -= 9;
    this.reg[reg] = data;
    switch (reg) {
      case 0x00:
        this.patches[0].AM = (data >> 7) & 1;
        this.patches[0].PM = (data >> 6) & 1;
        this.patches[0].EG = (data >> 5) & 1;
        this.patches[0].KR = (data >> 4) & 1;
        this.patches[0].ML = data & 15;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], UPDATE_RKS | UPDATE_EG);
        }
        break;
      case 0x01:
        this.patches[1].AM = (data >> 7) & 1;
        this.patches[1].PM = (data >> 6) & 1;
        this.patches[1].EG = (data >> 5) & 1;
        this.patches[1].KR = (data >> 4) & 1;
        this.patches[1].ML = data & 15;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2 + 1], UPDATE_RKS | UPDATE_EG);
        }
        break;
      case 0x02:
        this.patches[0].KL = (data >> 6) & 3;
        this.patches[0].TL = data & 63;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], UPDATE_TLL);
        }
        break;
      case 0x03:
        this.patches[1].KL = (data >> 6) & 3;
        this.patches[1].WS = (data >> 4) & 1;
        this.patches[0].WS = (data >> 3) & 1;
        this.patches[0].FB = data & 7;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) {
            this.requestUpdate(this.slots[ch * 2], UPDATE_WS);
            this.requestUpdate(this.slots[ch * 2 + 1], UPDATE_WS | UPDATE_TLL);
          }
        }
        break;
      case 0x04:
        this.patches[0].AR = (data >> 4) & 15;
        this.patches[0].DR = data & 15;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], UPDATE_EG);
        }
        break;
      case 0x05:
        this.patches[1].AR = (data >> 4) & 15;
        this.patches[1].DR = data & 15;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2 + 1], UPDATE_EG);
        }
        break;
      case 0x06:
        this.patches[0].SL = (data >> 4) & 15;
        this.patches[0].RR = data & 15;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2], UPDATE_EG);
        }
        break;
      case 0x07:
        this.patches[1].SL = (data >> 4) & 15;
        this.patches[1].RR = data & 15;
        for (let ch = 0; ch < YM2413_CHANNELS; ch++) {
          if (this.patchNumber[ch] === 0) this.requestUpdate(this.slots[ch * 2 + 1], UPDATE_EG);
        }
        break;
      case 0x0e:
        this.updateRhythmMode();
        this.updateKeyStatus();
        break;
      case 0x0f:
        this.testFlag = data;
        break;
      case 0x10: case 0x11: case 0x12: case 0x13: case 0x14:
      case 0x15: case 0x16: case 0x17: case 0x18: {
        const ch = reg - 0x10;
        this.setFnumber(ch, data + ((this.reg[0x20 + ch] & 1) << 8));
        break;
      }
      case 0x20: case 0x21: case 0x22: case 0x23: case 0x24:
      case 0x25: case 0x26: case 0x27: case 0x28: {
        const ch = reg - 0x20;
        this.setFnumber(ch, ((data & 1) << 8) + this.reg[0x10 + ch]);
        this.setBlock(ch, (data >> 1) & 7);
        this.setSusFlag(ch, (data >> 5) & 1);
        this.updateKeyStatus();
        break;
      }
      case 0x30: case 0x31: case 0x32: case 0x33: case 0x34:
      case 0x35: case 0x36: case 0x37: case 0x38: {
        const ch = reg - 0x30;
        if (this.rhythmMode && reg >= 0x36) {
          if (reg === 0x37) this.setSlotVolume(this.slots[SLOT_HH], ((data >> 4) & 15) << 2);
          else if (reg === 0x38) this.setSlotVolume(this.slots[SLOT_TOM], ((data >> 4) & 15) << 2);
        } else {
          this.setPatch(ch, (data >> 4) & 15);
        }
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
    this.lfoAm = AM_TABLE[(this.amPhase >> 6) % AM_TABLE.length];
  }

  updateNoise(cycles) {
    for (let i = 0; i < cycles; i++) {
      if (this.noise & 1) this.noise ^= 0x800200;
      this.noise >>>= 1;
    }
  }

  updateShortNoise() {
    const pgHH = this.slots[SLOT_HH].pgOut;
    const pgCym = this.slots[SLOT_CYM].pgOut;
    const hBit2 = (pgHH >> 2) & 1;
    const hBit7 = (pgHH >> 7) & 1;
    const hBit3 = (pgHH >> 3) & 1;
    const cBit3 = (pgCym >> 3) & 1;
    const cBit5 = (pgCym >> 5) & 1;
    this.shortNoise = (hBit2 ^ hBit7) | (hBit3 ^ cBit5) | (cBit3 ^ cBit5);
  }

  lookupAttackStep(slot, counter) {
    switch (slot.egRateH) {
      case 12: return 4 - EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1];
      case 13: return 3 - EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1];
      case 14: return 2 - EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1];
      case 0:
      case 15: return 0;
      default: {
        const index = counter >>> slot.egShift;
        return EG_STEP_TABLES[slot.egRateL][index & 7] ? 4 : 0;
      }
    }
  }

  lookupDecayStep(slot, counter) {
    switch (slot.egRateH) {
      case 0: return 0;
      case 13: return EG_STEP_TABLES[slot.egRateL][((counter & 0xc) >> 1) | (counter & 1)];
      case 14: return EG_STEP_TABLES[slot.egRateL][(counter & 0xc) >> 1] + 1;
      case 15: return 2;
      default: {
        const index = counter >>> slot.egShift;
        return EG_STEP_TABLES[slot.egRateL][index & 7];
      }
    }
  }

  startEnvelope(slot) {
    if (Math.min(15, slot.patch.AR + (slot.rks >> 2)) === 15) {
      slot.egState = DECAY;
      slot.egOut = 0;
    } else {
      slot.egState = ATTACK;
    }
    this.requestUpdate(slot, UPDATE_EG);
  }

  calcEnvelope(slot, buddy, egCounter, test) {
    if (!test && (slot.egState === SUSTAIN || slot.egState === RELEASE) &&
        (slot.egOut >= EG_MUTE || slot.egRateH === 0)) return;
    const mask = (1 << slot.egShift) - 1;
    if (slot.egState === ATTACK) {
      if (slot.egOut > 0 && slot.egRateH > 0 && (egCounter & mask & ~3) === 0) {
        const step = this.lookupAttackStep(slot, egCounter);
        if (step > 0) slot.egOut = Math.max(0, slot.egOut - (slot.egOut >> step) - 1);
      }
    } else if (slot.egState === DECAY) {
      if ((slot.egOut >> 3) !== slot.patch.SL) {
        if (slot.egRateH > 0 && (egCounter & mask) === 0) {
          slot.egOut = Math.min(EG_MUTE, slot.egOut + this.lookupDecayStep(slot, egCounter));
        }
      }
    } else if (slot.egRateH > 0 && (egCounter & mask) === 0) {
      slot.egOut = Math.min(EG_MUTE, slot.egOut + this.lookupDecayStep(slot, egCounter));
    }
    switch (slot.egState) {
      case DAMP:
        if (slot.egOut >= EG_MAX && (egCounter & mask) === 0) {
          this.startEnvelope(slot);
          if (slot.type & 1) {
            if (!slot.pgKeep) slot.pgPhase = 0;
            if (buddy && !buddy.pgKeep) buddy.pgPhase = 0;
          }
        }
        break;
      case ATTACK:
        if (slot.egOut === 0) {
          slot.egState = DECAY;
          this.requestUpdate(slot, UPDATE_EG);
        }
        break;
      case DECAY:
        if ((slot.egOut >> 3) === slot.patch.SL) {
          slot.egState = SUSTAIN;
          this.requestUpdate(slot, UPDATE_EG);
        }
        break;
      default:
        break;
    }
    if (test) slot.egOut = 0;
  }

  calcPhase(slot, pmPhase, reset) {
    const pm = slot.patch.PM ? PM_TABLE[(slot.fnum >> 6) & 7][(pmPhase >> 10) & 7] : 0;
    if (reset) slot.pgPhase = 0;
    slot.pgPhase += ((((slot.fnum & 0x1ff) * 2 + pm) * ML_TABLE[slot.patch.ML]) << slot.blk) >> 2;
    slot.pgPhase &= DP_WIDTH - 1;
    slot.pgOut = slot.pgPhase >>> DP_BASE_BITS;
  }

  updateSlots() {
    this.egCounter = (this.egCounter + 1) >>> 0;
    const test = this.testFlag & 1;
    for (let i = 0; i < YM2413_OPERATOR_COUNT; i++) {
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
    const t = EXP_TABLE[(i & 0xff) ^ 0xff] + 1024;
    const res = t >> ((i & 0x7f00) >> 8);
    return ((i & 0x8000) ? ~res : res) << 1;
  }

  toLinear(h, slot, am) {
    if (slot.egOut > EG_MAX) return 0;
    const att = Math.min(EG_MUTE, slot.egOut + slot.tll + am) << 4;
    return this.lookupExpTable(h + att);
  }

  waveValue(slot, phase) {
    const table = slot.patch.WS ? HALFSIN_TABLE : FULLSIN_TABLE;
    return table[phase & (PG_WIDTH - 1)];
  }

  calcSlotCar(ch, fm) {
    const slot = this.slots[ch * 2 + 1];
    const patch = slot.patch;
    const am = patch.AM ? this.lfoAm : 0;
    slot.out1 = slot.out0;
    slot.out0 = this.toLinear(this.waveValue(slot, slot.pgOut + 2 * (fm >> 1)), slot, am);
    return slot.out0;
  }

  calcSlotMod(ch) {
    const slot = this.slots[ch * 2];
    const patch = slot.patch;
    const fm = patch.FB > 0 ? (slot.out1 + slot.out0) >> (9 - patch.FB) : 0;
    const am = patch.AM ? this.lfoAm : 0;
    slot.out1 = slot.out0;
    slot.out0 = this.toLinear(this.waveValue(slot, slot.pgOut + fm), slot, am);
    return slot.out0;
  }

  calcSlotTom() {
    const slot = this.slots[SLOT_TOM];
    return this.toLinear(this.waveValue(slot, slot.pgOut), slot, 0);
  }

  calcSlotSnare() {
    const slot = this.slots[SLOT_SD];
    const phase = (slot.pgOut & (1 << (PG_BITS - 2)))
      ? ((this.noise & 1) ? 0x300 : 0x200)
      : ((this.noise & 1) ? 0x000 : 0x100);
    return this.toLinear(this.waveValue(slot, phase), slot, 0);
  }

  calcSlotCym() {
    const slot = this.slots[SLOT_CYM];
    const phase = this.shortNoise ? 0x300 : 0x100;
    return this.toLinear(this.waveValue(slot, phase), slot, 0);
  }

  calcSlotHat() {
    const slot = this.slots[SLOT_HH];
    let phase;
    if (this.shortNoise) phase = (this.noise & 1) ? 0x2d0 : 0x234;
    else phase = (this.noise & 1) ? 0x034 : 0x0d0;
    return this.toLinear(this.waveValue(slot, phase), slot, 0);
  }

  /** Run one OPLL update and return the signed mixed output. */
  calc() {
    this.updateAmpm();
    this.updateShortNoise();
    this.updateSlots();
    const out = this.chOut;
    out.fill(0);
    for (let ch = 0; ch < 6; ch++) {
      const car = this.calcSlotCar(ch, this.calcSlotMod(ch));
      out[ch] = -(car) >> 1;
    }
    if (!this.rhythmMode) {
      for (let ch = 6; ch < 9; ch++) {
        const car = this.calcSlotCar(ch, this.calcSlotMod(ch));
        out[ch] = -(car) >> 1;
      }
    } else {
      out[9] = this.calcSlotCar(6, this.calcSlotMod(6));
    }
    this.updateNoise(14);
    if (!this.rhythmMode) {
      const car = this.calcSlotCar(7, this.calcSlotMod(7));
      out[7] = -(car) >> 1;
    } else {
      out[10] = this.calcSlotHat();
      out[11] = this.calcSlotSnare();
    }
    this.updateNoise(2);
    if (!this.rhythmMode) {
      const car = this.calcSlotCar(8, this.calcSlotMod(8));
      out[8] = -(car) >> 1;
    } else {
      out[12] = this.calcSlotTom();
      out[13] = this.calcSlotCym();
    }
    this.updateNoise(2);
    let sum = 0;
    for (let i = 0; i < 14; i++) sum += out[i];
    this.mixOut = sum;
    this.lastSample = Math.max(-1, Math.min(1, sum / YM2413_OUTPUT_SCALE));
    return sum;
  }

  /** Advance by CPU T-states; one OPLL update happens every 72 T-states. */
  step(cycles) {
    this.cycleAccumulator += Math.max(0, cycles | 0);
    while (this.cycleAccumulator >= YM2413_OUTPUT_DIVIDER) {
      this.cycleAccumulator -= YM2413_OUTPUT_DIVIDER;
      this.calc();
    }
  }

  sampleOutput() {
    return this.lastSample;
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
      noise: this.noise,
      shortNoise: this.shortNoise,
      patchNumber: Array.from(this.patchNumber),
      chOut: Array.from(this.chOut),
      mixOut: this.mixOut,
      lastSample: this.lastSample,
      address: this.address,
      cycleAccumulator: this.cycleAccumulator,
      slots: this.slots.map((slot) => ({
        number: slot.number, type: slot.type, patchIndex: slot.patchIndex,
        out0: slot.out0, out1: slot.out1, pgPhase: slot.pgPhase, pgOut: slot.pgOut,
        pgKeep: slot.pgKeep, blkFnum: slot.blkFnum, fnum: slot.fnum, blk: slot.blk,
        egState: slot.egState, volume: slot.volume, keyFlag: slot.keyFlag,
        susFlag: slot.susFlag, tll: slot.tll, rks: slot.rks,
        egRateH: slot.egRateH, egRateL: slot.egRateL, egShift: slot.egShift,
        egOut: slot.egOut, updateRequests: slot.updateRequests,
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
    this.noise = (num(state.noise, 1) >>> 0) & 0x7fffff;
    this.shortNoise = num(state.shortNoise) & 1;
    if (Array.isArray(state.patchNumber)) {
      for (let ch = 0; ch < YM2413_CHANNELS; ch++) this.patchNumber[ch] = num(state.patchNumber[ch]) & 0xff;
    } else {
      this.patchNumber.fill(0);
    }
    if (Array.isArray(state.chOut)) {
      for (let i = 0; i < this.chOut.length; i++) this.chOut[i] = num(state.chOut[i]);
    } else {
      this.chOut.fill(0);
    }
    this.mixOut = num(state.mixOut);
    this.lastSample = num(state.lastSample);
    this.address = num(state.address) & 0xff;
    this.cycleAccumulator = num(state.cycleAccumulator) & (YM2413_OUTPUT_DIVIDER - 1);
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
        slot.patchIndex = num(saved.patchIndex) & 0x3f;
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

export default Ym2413;
