/**
 * PolyCore – PlayStation 1 SPU (Sound Processing Unit), Round 42.
 *
 * Sources:
 * - PSX-SPX "Sound Processing Unit (SPU)" (registers, ADPCM, pitch, ADSR,
 *   noise, transfer, IRQ, reverb registers/formula/presets):
 *   https://psx-spx.consoledev.net/soundprocessingunitspu/
 * - psx.wiki "SPU Registers", "SPU ADSR and Volume" and the hardware tests
 *   "SPU Registers and Envelope" (register map 1F801C00h-1F801FFFh, manual
 *   write FIFO sequence, envelope traces incl. Release FFFFh->0000h, noise
 *   period, current volume registers).
 * - DuckStation SPU (spu.cpp): reference behaviour for the 512-entry Gaussian
 *   table, ADPCM decode, ADSR/volume sweep machine, key-on delay, noise
 *   update, transfer timing (32 CPU cycles/halfword), FIR reverb resampler and
 *   the Mednafen-PSX reverb algorithm; used as a behaviour reference, not
 *   copied as code.
 *
 * Model values / not hardware-exact (see README Runde 42 and SPU_MODEL_VALUES):
 * - 768 CPU cycles per 44.1 kHz sample (33,868,800 / 44,100) is exact.
 * - KON/KOFF are latched and applied on every second output sample (DuckStation
 *   schedule); KON has a 4-sample delay before the first block fetch.
 * - Transfer FIFO drains/fills at TRANSFER_TICKS_PER_HALFWORD = 32 CPU cycles
 *   per halfword (DuckStation model, PSX-SPX gives no exact cycle count).
 * - SPUSTAT mode bits mirror SPUCNT bits 0-5 immediately (hardware delays
 *   changes by up to one sample).
 * - Reverb uses the 39-tap FIR coefficients and register/preset table from
 *   PSX-SPX/Mednafen (this is the documented model, not a silicon capture);
 *   reverb IRQs are not modelled.
 * - DMA channel 4 connects main RAM and SPU RAM through TSA (Round 48):
 *   dmaWriteWord()/dmaReadWord() push/pop two halfwords per 32-bit word via
 *   the DATA FIFO. The DATA FIFO register still works for manual transfers.
 * - Round 48: CD audio input (CD-DA/XA from Cdrom via cdAudioSource) is mixed
 *   into the stereo output when SPUCNT.CD_AUDIO_ENABLE (bit0) is set, scaled by
 *   AVOLL/AVOLR (1F801DB0h/DB2h). External input (BVOLL/BVOLR 1F801DB4h/DB6h)
 *   stays silent because no expansion-port audio source exists. Capture
 *   buffers receive the CD input samples (PSX-SPX: capture is always active).
 *   Model value: AVOL/BVOL 0x0080 = 100 % (task specification); PSX-SPX lists
 *   signed 16-bit -8000h..+7FFFh, this model scales by value/128 and clamps.
 * - RAM_CTRL is stored but other RAM-size addressing units are not modelled;
 *   all accesses use the 512 KiB layout.
 * - 8-bit writes: odd addresses are ignored; even addresses perform a 16-bit
 *   write with zero upper byte (PSX-SPX says the low half of the register,
 *   which the bus does not provide to devices).
 * - 32-bit writes are split into two 16-bit writes (hardware can lose them).
 */
import { applyCdAudioVolume } from './CdAudio.js';

export const PSX_SPU_BASE = 0x1f801c00;
export const PSX_SPU_END = 0x1f801fff;
export const SPU_RAM_SIZE = 0x80000;
export const SPU_RAM_MASK = SPU_RAM_SIZE - 1;
export const SPU_VOICE_COUNT = 24;
export const SPU_VOICE_REGISTER_COUNT = 8;
export const SPU_SAMPLE_RATE = 44100;
export const SPU_CPU_CYCLES_PER_SAMPLE = 768;
export const SPU_TRANSFER_CYCLES_PER_HALFWORD = 32;
export const SPU_FIFO_HALFWORDS = 32;
export const SPU_REVERB_REGISTER_COUNT = 32;
export const SPU_ADPCM_BLOCK_BYTES = 16;
export const SPU_SAMPLES_PER_ADPCM_BLOCK = 28;
export const SPU_REVERB_SAMPLE_RATE = 22050;
export const SPU_CAPTURE_BUFFER_BYTES = 0x400;

/** Register offsets relative to 0x1F801C00. */
export const SPU_REGISTER = Object.freeze({
  VOICE_BASE: 0x000,
  MVOLL: 0x180,
  MVOLR: 0x182,
  EVOLL: 0x184,
  EVOLR: 0x186,
  KON0: 0x188,
  KON1: 0x18a,
  KOFF0: 0x18c,
  KOFF1: 0x18e,
  PMON0: 0x190,
  PMON1: 0x192,
  NON0: 0x194,
  NON1: 0x196,
  EON0: 0x198,
  EON1: 0x19a,
  ENDX0: 0x19c,
  ENDX1: 0x19e,
  UNUSED_DA0: 0x1a0,
  ESA: 0x1a2,
  IRQA: 0x1a4,
  TSA: 0x1a6,
  DATA: 0x1a8,
  SPUCNT: 0x1aa,
  RAM_CTRL: 0x1ac,
  STATX: 0x1ae,
  AVOLL: 0x1b0,
  AVOLR: 0x1b2,
  BVOLL: 0x1b4,
  BVOLR: 0x1b6,
  MVOLXL: 0x1b8,
  MVOLXR: 0x1ba,
  UNUSED_DBC: 0x1bc,
  UNUSED_DBE: 0x1be,
  REVERB_BASE: 0x1c0,
  VOICE_VOLUME_BASE: 0x200,
  UNUSED_E60: 0x260,
});

export const SPU_VOICE_REGISTER = Object.freeze({
  VOLL: 0,
  VOLR: 1,
  PITCH: 2,
  SSA: 3,
  ADSR1: 4,
  ADSR2: 5,
  ENVX: 6,
  LSAX: 7,
});

export const SPU_CNT = Object.freeze({
  CD_AUDIO_ENABLE: 0x0001,
  EXTERNAL_AUDIO_ENABLE: 0x0002,
  CD_AUDIO_REVERB: 0x0004,
  EXTERNAL_AUDIO_REVERB: 0x0008,
  TRANSFER_MODE_MASK: 0x0030,
  TRANSFER_MODE_SHIFT: 4,
  TRANSFER_STOP: 0x0000,
  TRANSFER_MANUAL_WRITE: 0x0010,
  TRANSFER_DMA_WRITE: 0x0020,
  TRANSFER_DMA_READ: 0x0030,
  IRQ9_ENABLE: 0x0040,
  REVERB_MASTER_ENABLE: 0x0080,
  NOISE_STEP_MASK: 0x0300,
  NOISE_STEP_SHIFT: 8,
  NOISE_SHIFT_MASK: 0x3c00,
  NOISE_SHIFT_SHIFT: 10,
  MUTE_N: 0x4000,
  ENABLE: 0x8000,
});

export const SPU_STAT = Object.freeze({
  MODE_MASK: 0x003f,
  IRQ9_FLAG: 0x0040,
  DMA_REQUEST: 0x0080,
  DMA_READ_REQUEST: 0x0100,
  DMA_WRITE_REQUEST: 0x0200,
  TRANSFER_BUSY: 0x0400,
  SECOND_HALF_CAPTURE: 0x0800,
});

export const SPU_TRANSFER_MODE = Object.freeze({
  STOPPED: 0,
  MANUAL_WRITE: 1,
  DMA_WRITE: 2,
  DMA_READ: 3,
});

export const SPU_ADSR_PHASE = Object.freeze({
  OFF: 0,
  ATTACK: 1,
  DECAY: 2,
  SUSTAIN: 3,
  RELEASE: 4,
});

export const SPU_ADSR_PHASE_NAMES = Object.freeze(['Off', 'Attack', 'Decay', 'Sustain', 'Release']);

/** Next phase for each phase value (padded to 8; invalid values turn the voice off). */
const NEXT_ADSR_PHASE = Object.freeze([0, 2, 3, 3, 0, 0, 0, 0]);

export const SPU_ADPCM_FILTER_POS = Object.freeze([0, 60, 115, 98, 122, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
export const SPU_ADPCM_FILTER_NEG = Object.freeze([0, 0, -52, -55, -60, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

/**
 * Exact 512-entry PSX Gaussian interpolation table (PSX-SPX / DuckStation
 * GenerateInterpolationCoefficients). Signed s16 values; gauss[0..15] = -1.
 */
export const SPU_GAUSSIAN_TABLE = Object.freeze([
   -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,    -1,
    0,     0,     0,     0,     0,     0,     0,     1,     1,     1,     1,     2,     2,     2,     3,     3,
    3,     4,     4,     5,     5,     6,     7,     7,     8,     9,     9,    10,    11,    12,    13,    14,
   15,    16,    17,    18,    19,    21,    22,    24,    25,    27,    28,    30,    32,    33,    35,    37,
   39,    41,    44,    46,    48,    51,    53,    56,    58,    61,    64,    67,    70,    73,    77,    80,
   84,    87,    91,    95,    99,   103,   107,   111,   116,   120,   125,   130,   135,   140,   145,   150,
  156,   161,   167,   173,   179,   186,   192,   199,   205,   212,   219,   227,   234,   242,   250,   257,
  266,   274,   283,   291,   300,   309,   319,   328,   338,   348,   358,   369,   379,   390,   401,   412,
  424,   436,   448,   460,   473,   485,   498,   512,   525,   539,   553,   567,   582,   597,   612,   627,
  643,   659,   675,   692,   708,   726,   743,   761,   779,   797,   816,   835,   854,   874,   894,   914,
  935,   956,   977,   999,  1020,  1043,  1066,  1089,  1112,  1136,  1160,  1184,  1209,  1234,  1260,  1286,
 1312,  1339,  1366,  1394,  1422,  1450,  1479,  1508,  1537,  1567,  1598,  1628,  1660,  1691,  1723,  1756,
 1789,  1822,  1856,  1890,  1924,  1959,  1995,  2031,  2067,  2104,  2141,  2179,  2217,  2256,  2295,  2334,
 2374,  2415,  2456,  2497,  2539,  2582,  2624,  2668,  2712,  2756,  2801,  2846,  2892,  2938,  2985,  3032,
 3079,  3128,  3176,  3225,  3275,  3325,  3376,  3427,  3479,  3531,  3584,  3637,  3691,  3745,  3799,  3855,
 3910,  3967,  4023,  4081,  4138,  4197,  4255,  4315,  4374,  4435,  4495,  4557,  4619,  4681,  4744,  4807,
 4871,  4935,  5000,  5065,  5131,  5197,  5264,  5332,  5399,  5468,  5536,  5606,  5676,  5746,  5817,  5888,
 5959,  6032,  6104,  6177,  6251,  6325,  6400,  6475,  6550,  6626,  6702,  6779,  6856,  6934,  7012,  7091,
 7170,  7249,  7329,  7409,  7490,  7571,  7653,  7735,  7817,  7900,  7983,  8066,  8150,  8234,  8319,  8404,
 8489,  8575,  8661,  8748,  8834,  8922,  9009,  9097,  9185,  9273,  9362,  9451,  9541,  9630,  9720,  9811,
 9901,  9992, 10083, 10174, 10266, 10358, 10450, 10542, 10635, 10727, 10820, 10913, 11007, 11100, 11194, 11288,
11382, 11476, 11571, 11665, 11760, 11855, 11950, 12045, 12140, 12236, 12331, 12427, 12522, 12618, 12714, 12809,
12905, 13001, 13097, 13193, 13289, 13385, 13481, 13577, 13673, 13769, 13865, 13961, 14056, 14152, 14248, 14343,
14439, 14534, 14630, 14725, 14820, 14915, 15010, 15104, 15199, 15293, 15387, 15481, 15575, 15669, 15762, 15855,
15948, 16041, 16133, 16226, 16317, 16409, 16500, 16592, 16682, 16773, 16863, 16953, 17042, 17131, 17220, 17308,
17396, 17484, 17571, 17658, 17744, 17830, 17916, 18001, 18086, 18170, 18254, 18337, 18420, 18502, 18584, 18665,
18746, 18826, 18905, 18985, 19063, 19141, 19219, 19295, 19372, 19447, 19522, 19597, 19671, 19744, 19816, 19888,
19959, 20030, 20100, 20169, 20238, 20306, 20373, 20439, 20505, 20570, 20634, 20698, 20760, 20822, 20884, 20944,
21004, 21063, 21121, 21178, 21235, 21290, 21345, 21399, 21452, 21505, 21556, 21607, 21657, 21706, 21754, 21801,
21848, 21893, 21938, 21982, 22025, 22066, 22107, 22148, 22187, 22225, 22262, 22299, 22334, 22369, 22402, 22435,
22467, 22498, 22527, 22556, 22584, 22611, 22637, 22662, 22686, 22709, 22731, 22752, 22772, 22791, 22809, 22826,
22842, 22857, 22872, 22885, 22897, 22908, 22918, 22927, 22935, 22942, 22948, 22953, 22957, 22960, 22962, 22963,
]);

/**
 * 39-tap FIR resampling filter for the 44.1 kHz <-> 22.05 kHz reverb path
 * (PSX-SPX "SPU Reverb Formula" / DuckStation resample_coeff). Coefficients
 * are the documented model table; they are not a silicon measurement.
 */
export const SPU_REVERB_FIR_COEFFICIENTS = Object.freeze([
  -0x0001, 0, 0x0002, 0, -0x000a, 0, 0x0023, 0, -0x0067, 0,
   0x010a, 0, -0x0268, 0, 0x0534, 0, -0x0b90, 0, 0x2806, 0x4000,
   0x2806, 0, -0x0b90, 0, 0x0534, 0, -0x0268, 0, 0x010a, 0,
  -0x0067, 0, 0x0023, 0, -0x000a, 0, 0x0002, 0, -0x0001,
]);

/** The 20 non-zero FIR coefficients used by the 2x upsampler (DuckStation). */
export const SPU_REVERB_UPSAMPLE_COEFFICIENTS = Object.freeze([
  -0x0001, 0x0002, -0x000a, 0x0023, -0x0067, 0x010a, -0x0268, 0x0534, -0x0b90, 0x2806,
  0x2806, -0x0b90, 0x0534, -0x0268, 0x010a, -0x0067, 0x0023, -0x000a, 0x0002, -0x0001,
]);

const REVERB_39_COEFFICIENTS = SPU_REVERB_FIR_COEFFICIENTS;

function makeReverbPreset(name, size, registers, { required = false } = {}) {
  const regs = Object.freeze(registers.map((value) => value & 0xffff));
  return Object.freeze({
    name,
    size,
    esa: ((SPU_RAM_SIZE - size) / 8) & 0xffff,
    registers: regs,
    required,
  });
}

/**
 * Reverb presets from PSX-SPX "SPU Reverb Examples" (all ten template presets,
 * with Room and Hall marked required by the round-42 task; Hall is the default
 * "Standard Hall"). Register order 1DC0h..1DFEh matches SPU_REGISTER.REVERB_BASE.
 */
export const SPU_REVERB_PRESETS = Object.freeze({
  'Room': makeReverbPreset('Room', 0x26c0, [
    0x007d, 0x005b, 0x6d80, 0x54b8, 0xbed0, 0x0000, 0x0000, 0xba80,
    0x5800, 0x5300, 0x04d6, 0x0333, 0x03f0, 0x0227, 0x0374, 0x01ef,
    0x0334, 0x01b5, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x01b4, 0x0136, 0x00b8, 0x005c, 0x8000, 0x8000,
  ], { required: true }),
  'Studio Small': makeReverbPreset('Studio Small', 0x1f40, [
    0x0033, 0x0025, 0x70f0, 0x4fa8, 0xbce0, 0x4410, 0xc0f0, 0x9c00,
    0x5280, 0x4ec0, 0x03e4, 0x031b, 0x03a4, 0x02af, 0x0372, 0x0266,
    0x031c, 0x025d, 0x025c, 0x018e, 0x022f, 0x0135, 0x01d2, 0x00b7,
    0x018f, 0x00b5, 0x00b4, 0x0080, 0x004c, 0x0026, 0x8000, 0x8000,
  ]),
  'Studio Medium': makeReverbPreset('Studio Medium', 0x4840, [
    0x00b1, 0x007f, 0x70f0, 0x4fa8, 0xbce0, 0x4510, 0xbef0, 0xb4c0,
    0x5280, 0x4ec0, 0x0904, 0x076b, 0x0824, 0x065f, 0x07a2, 0x0616,
    0x076c, 0x05ed, 0x05ec, 0x042e, 0x050f, 0x0305, 0x0462, 0x02b7,
    0x042f, 0x0265, 0x0264, 0x01b2, 0x0100, 0x0080, 0x8000, 0x8000,
  ]),
  'Studio Large': makeReverbPreset('Studio Large', 0x6fe0, [
    0x00e3, 0x00a9, 0x6f60, 0x4fa8, 0xbce0, 0x4510, 0xbef0, 0xa680,
    0x5680, 0x52c0, 0x0dfb, 0x0b58, 0x0d09, 0x0a3c, 0x0bd9, 0x0973,
    0x0b59, 0x08da, 0x08d9, 0x05e9, 0x07ec, 0x04b0, 0x06ef, 0x03d2,
    0x05ea, 0x031d, 0x031c, 0x0238, 0x0154, 0x00aa, 0x8000, 0x8000,
  ]),
  'Hall': makeReverbPreset('Hall', 0xade0, [
    0x01a5, 0x0139, 0x6000, 0x5000, 0x4c00, 0xb800, 0xbc00, 0xc000,
    0x6000, 0x5c00, 0x15ba, 0x11bb, 0x14c2, 0x10bd, 0x11bc, 0x0dc1,
    0x11c0, 0x0dc3, 0x0dc0, 0x09c1, 0x0bc4, 0x07c1, 0x0a00, 0x06cd,
    0x09c2, 0x05c1, 0x05c0, 0x041a, 0x0274, 0x013a, 0x8000, 0x8000,
  ], { required: true }),
  'Half Echo': makeReverbPreset('Half Echo', 0x3c00, [
    0x0017, 0x0013, 0x70f0, 0x4fa8, 0xbce0, 0x4510, 0xbef0, 0x8500,
    0x5f80, 0x54c0, 0x0371, 0x02af, 0x02e5, 0x01df, 0x02b0, 0x01d7,
    0x0358, 0x026a, 0x01d6, 0x011e, 0x012d, 0x00b1, 0x011f, 0x0059,
    0x01a0, 0x00e3, 0x0058, 0x0040, 0x0028, 0x0014, 0x8000, 0x8000,
  ]),
  'Space Echo': makeReverbPreset('Space Echo', 0xf6c0, [
    0x033d, 0x0231, 0x7e00, 0x5000, 0xb400, 0xb000, 0x4c00, 0xb000,
    0x6000, 0x5400, 0x1ed6, 0x1a31, 0x1d14, 0x183b, 0x1bc2, 0x16b2,
    0x1a32, 0x15ef, 0x15ee, 0x1055, 0x1334, 0x0f2d, 0x11f6, 0x0c5d,
    0x1056, 0x0ae1, 0x0ae0, 0x07a2, 0x0464, 0x0232, 0x8000, 0x8000,
  ]),
  'Chaos Echo': makeReverbPreset('Chaos Echo', 0x18040, [
    0x0001, 0x0001, 0x7fff, 0x7fff, 0x0000, 0x0000, 0x0000, 0x8100,
    0x0000, 0x0000, 0x1fff, 0x0fff, 0x1005, 0x0005, 0x0000, 0x0000,
    0x1005, 0x0005, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x1004, 0x1002, 0x0004, 0x0002, 0x8000, 0x8000,
  ]),
  'Delay': makeReverbPreset('Delay', 0x18040, [
    0x0001, 0x0001, 0x7fff, 0x7fff, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x1fff, 0x0fff, 0x1005, 0x0005, 0x0000, 0x0000,
    0x1005, 0x0005, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x1004, 0x1002, 0x0004, 0x0002, 0x8000, 0x8000,
  ]),
  'Off': makeReverbPreset('Off', 0x0010, [
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0001, 0x0001, 0x0001, 0x0001, 0x0001, 0x0001,
    0x0000, 0x0000, 0x0001, 0x0001, 0x0001, 0x0001, 0x0001, 0x0001,
    0x0000, 0x0000, 0x0001, 0x0001, 0x0001, 0x0001, 0x0000, 0x0000,
  ]),
});

/** Default preset ("Standard Hall"); task requires Room and Hall. */
export const SPU_DEFAULT_REVERB_PRESET = 'Hall';

/** Documented model values, with where they come from. */
export const SPU_MODEL_VALUES = Object.freeze({
  cyclesPerSample: SPU_CPU_CYCLES_PER_SAMPLE,
  transferCyclesPerHalfword: SPU_TRANSFER_CYCLES_PER_HALFWORD,
  keyOnDelaySamples: 4,
  keyOnOffApplyEverySamples: 2,
  pitchStepCap: 0x3fff,
  interpolation: 'Exact 512-entry PSX Gaussian table (PSX-SPX / DuckStation); products summed then >>15.',
  reverbCoefficients: '39-tap FIR and 20-tap upsampler table from PSX-SPX/DuckStation; presets from PSX-SPX.',
  statxModeDelayCycles: 0,
  noisePhase: 'PSX-SPX timer formula, reset phase timer=0, LFSR seed=1 (DuckStation reset).',
  adsrReleaseUnderflow: 'Last linear decrease below zero shows FFFFh for one sample, then 0000h (psx.wiki 07 REL); negative wrap clamps as in DuckStation.',
});

/** Deliberately not modelled / known limits. */
export const SPU_NOT_MODELLED = Object.freeze([
  'DMA channel 4 (SPU) moves main RAM <-> SPU RAM through TSA (Round 48); CD audio is not moved by DMA4, and DMA timing/chopping/FIFO back-pressure remain model values.',
  'CD-DA / XA are decoded in Cdrom.js/CdAudio.js and mixed when SPUCNT.CD_AUDIO_ENABLE is set; external audio input (BVOLL/BVOLR) is stored but silent because no expansion-port source exists.',
  'Capture buffers receive the CD input before AVOL and voice 1/3 ADSR output; other voices are not captured.',
  'Reverb IRQs (reads/writes at IRQA) are not triggered; voice/capture/transfer IRQs are.',
  'SPUSTAT mode bits update immediately (no up-to-one-sample ATTR delay).',
  'ATTR/RAM_CTRL addressing units other than single 512 KiB banks are not modelled.',
  'Hardware requirement to initialize RAM_CTRL before reverb works is not enforced.',
  'Reverb FIR/coeff phases follow DuckStation; exact silicon timing and rounding are not cycle-verified.',
  'DMA/FIFO transfer timing (32 cycles/halfword) is a DuckStation model, not a measured PSX timing.',
  '32-bit writes are split into two 16-bit writes; 8-bit writes use zero upper byte on even addresses.',
]);

export const SPU_SAVE_STATE_SYSTEM = 'PSX';
export const SPU_SAVE_STATE_BLOCK = 'spu';
export const SPU_SAVE_STATE_VERSION = 1;

// ---------------------------------------------------------------------------
// Small numeric helpers.
const s16 = (value) => (value << 16) >> 16;
const u16 = (value) => value & 0xffff;
const s32 = (value) => value | 0;

function clamp16(value) {
  return value < -0x8000 ? -0x8000 : value > 0x7fff ? 0x7fff : value;
}

function truncate16(value) {
  return s16(value & 0xffff);
}

function applyVolume(sample, volume) {
  return (sample * volume) >> 15;
}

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
    if (code === 61) break; // '='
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

// ---------------------------------------------------------------------------
// Envelope and volume sweep helpers.

function createEnvelope() {
  return {
    counter: 0,
    counterIncrement: 0x8000,
    step: 0,
    rate: 0,
    rateMask: 0,
    decreasing: false,
    exponential: false,
    phaseInvert: false,
    tickActive: true,
  };
}

function resetEnvelope(env, rate, rateMask, decreasing, exponential, phaseInvert) {
  env.rate = rate & 0xff;
  env.rateMask = rateMask & 0xff;
  env.decreasing = !!decreasing;
  env.exponential = !!exponential;
  env.phaseInvert = !!phaseInvert;
  env.counter = 0;
  env.counterIncrement = 0x8000;
  env.tickActive = true;

  const baseStep = 7 - (env.rate & 3);
  const invert = (env.decreasing !== env.phaseInvert) || (env.decreasing && env.exponential);
  let step = invert ? ~baseStep : baseStep;
  if (env.rate < 44) {
    step <<= 11 - (env.rate >> 2);
  } else if (env.rate >= 48) {
    env.counterIncrement >>= (env.rate >> 2) - 11;
    if ((env.rate & env.rateMask) !== env.rateMask) {
      env.counterIncrement = Math.max(env.counterIncrement, 1);
    }
  }
  env.step = s16(step);
}

/**
 * One 44.1 kHz envelope tick. Returns the new signed 16-bit level; sets
 * env.tickActive for sweep termination. `level` is signed (-32768..32767).
 */
function tickEnvelope(env, level) {
  let thisIncrement = env.counterIncrement;
  let thisStep = env.step;
  if (env.exponential) {
    if (env.decreasing) {
      thisStep = (thisStep * level) >> 15;
    } else if (level >= 0x6000) {
      if (env.rate < 40) thisStep >>= 2;
      else if (env.rate >= 44) thisIncrement >>= 2;
      else {
        thisStep >>= 1;
        thisIncrement >>= 1;
      }
    }
  }

  env.counter = (env.counter + thisIncrement) >>> 0;
  if ((env.counter & 0x8000) === 0) {
    env.tickActive = true;
    return level;
  }
  env.counter = 0;

  if (!env.decreasing) {
    let next = level + thisStep;
    if (next < -0x8000) next = -0x8000;
    else if (next > 0x7fff) next = 0x7fff;
    env.tickActive = next !== (thisStep < 0 ? -0x8000 : 0x7fff);
    return next;
  }

  // Phase inverted decrease: snaps to zero from a positive volume; only
  // exponential decrease from a negative level moves towards zero.
  if (env.phaseInvert && (!env.exponential || level < 0)) {
    let next = level + thisStep;
    if (next < -0x8000) next = -0x8000;
    else if (next > 0) next = 0;
    env.tickActive = next < 0 && thisStep !== 0;
    return next;
  }

  // "ADSR >= 7FFFh then 0" underflow quirk (psx.wiki 07 REL hardware trace):
  // when a decrease undershoots zero, hardware shows FFFFh for exactly one
  // sample and clears the level to 0000h on the following tick.
  if (level < 0) {
    env.tickActive = false;
    return 0;
  }
  let next = level + thisStep;
  if (next < 0) {
    env.tickActive = true;
    return -1;
  }
  if (next > 0x7fff) next = 0x7fff;
  env.tickActive = next > 0;
  return next;
}

function createSweep() {
  return {
    register: 0,
    currentLevel: 0,
    pendingDirect: false,
    pendingDirectLevel: 0,
    envelopeActive: false,
    envelope: createEnvelope(),
  };
}

function resetSweepRegister(sweep, register) {
  sweep.register = register & 0xffff;
  if ((register & 0x8000) === 0) {
    sweep.pendingDirect = true;
    // Direct volume is 15-bit signed "volume/2", live level is twice that.
    sweep.pendingDirectLevel = ((register << 17) >> 17) * 2;
  } else {
    sweep.pendingDirect = false;
    const exponential = (register & 0x4000) !== 0;
    const decreasing = (register & 0x2000) !== 0;
    const phaseInvert = (register & 0x1000) !== 0;
    resetEnvelope(sweep.envelope, register & 0x7f, 0x7f, decreasing, exponential, phaseInvert);
    sweep.envelopeActive = sweep.envelope.counterIncrement > 0;
  }
}

function tickSweep(sweep) {
  if (!sweep.envelopeActive) return;
  const next = tickEnvelope(sweep.envelope, s16(sweep.currentLevel));
  sweep.currentLevel = s16(next);
  sweep.envelopeActive = sweep.envelope.tickActive;
}

function createVoice() {
  return {
    currentAddress: 0,
    regs: new Array(SPU_VOICE_REGISTER_COUNT).fill(0),
    counter: 0,
    blockFlags: 0,
    blockSamples: new Int16Array(3 + SPU_SAMPLES_PER_ADPCM_BLOCK),
    adpcmLastSamples: [0, 0],
    leftVolume: createSweep(),
    rightVolume: createSweep(),
    adsrEnvelope: createEnvelope(),
    adsrPhase: SPU_ADSR_PHASE.OFF,
    adsrTarget: 0,
    hasSamples: false,
    ignoreLoopAddress: false,
    keyOnDelay: 0,
  };
}

function serializeEnvelope(env) {
  return {
    counter: env.counter >>> 0,
    counterIncrement: env.counterIncrement & 0xffff,
    step: s16(env.step),
    rate: env.rate & 0xff,
    rateMask: env.rateMask & 0xff,
    decreasing: !!env.decreasing,
    exponential: !!env.exponential,
    phaseInvert: !!env.phaseInvert,
  };
}

function deserializeEnvelope(target, data) {
  if (!data || typeof data !== 'object') return;
  target.counter = (Number(data.counter) || 0) >>> 0;
  target.counterIncrement = (Number(data.counterIncrement) || 0) & 0xffff;
  target.step = s16(Number(data.step) || 0);
  target.rate = (Number(data.rate) || 0) & 0xff;
  target.rateMask = (Number(data.rateMask) || 0) & 0xff;
  target.decreasing = !!data.decreasing;
  target.exponential = !!data.exponential;
  target.phaseInvert = !!data.phaseInvert;
}

function serializeSweep(sweep) {
  return {
    register: sweep.register & 0xffff,
    currentLevel: s16(sweep.currentLevel),
    pendingDirect: !!sweep.pendingDirect,
    pendingDirectLevel: Number(sweep.pendingDirectLevel) | 0,
    envelopeActive: !!sweep.envelopeActive,
    envelope: serializeEnvelope(sweep.envelope),
  };
}

function deserializeSweep(target, data) {
  if (!data || typeof data !== 'object') return;
  target.register = (Number(data.register) || 0) & 0xffff;
  target.currentLevel = s16(Number(data.currentLevel) || 0);
  target.pendingDirect = !!data.pendingDirect;
  target.pendingDirectLevel = Number(data.pendingDirectLevel) || 0;
  target.envelopeActive = !!data.envelopeActive;
  deserializeEnvelope(target.envelope, data.envelope);
}

// ---------------------------------------------------------------------------
// Main SPU class.

export class PsxSpu {
  constructor(options = {}) {
    this.onIrqLine = typeof options.onIrqLine === 'function' ? options.onIrqLine : null;
    this.onSamples = typeof options.onSamples === 'function' ? options.onSamples : null;
    this.cdAudioSource = typeof options.cdAudioSource === 'function' ? options.cdAudioSource : null;
    this.onTransferModeChange = null;
    this.outputQueueLimit = options.outputQueueLimit ?? 262144; // numbers (L,R pairs -> frames*2)
    this.irqLine = false;
    this.ram = new Uint8Array(SPU_RAM_SIZE);
    /** Bumped only when SPU RAM bytes actually change (rewind cache). */
    this.ramVersion = 0;
    this.voices = Array.from({ length: SPU_VOICE_COUNT }, () => createVoice());
    this.reset();
  }

  _bumpRam() {
    this.ramVersion = (this.ramVersion + 1) >>> 0;
  }

  reset() {
    this.ram.fill(0);
    this._bumpRam();
    this.spuCnt = 0;
    this.cycles = 0;
    this.sampleAccumulator = 0;
    this.transferAccumulator = 0;
    this.generatedFrames = 0;
    this.fifo = [];
    this.fifoOverflowCount = 0;
    this.ignoredDataWrites = 0;
    this.ignored8BitWrites = 0;
    this.ignored8BitOddWrites = 0;
    this.ignoredRegisterWrites = 0;

    this.mainVolumeRegisters = [0, 0];
    this.mainVolumes = [createSweep(), createSweep()];
    this.reverbOutVolumes = [0, 0];
    this.cdAudioVolumes = [0, 0];
    this.externalVolumes = [0, 0];
    this.unusedDa0 = 0;
    this.unusedRegistersDbc = [0, 0];
    this.unusedRegistersE60 = new Array(16).fill(0);

    this.keyOnRegister = 0;
    this.keyOffRegister = 0;
    this.keyOnPending = 0;
    this.keyOffPending = 0;
    this.pitchModulationRegister = 0;
    this.noiseModeRegister = 0;
    this.reverbOnRegister = 0;
    this.endxRegister = 0;

    this.noiseLevel = 1;
    this.noiseTimer = 0;

    this.irqAddress = 0;
    this.irq9Flag = false;

    this.transferAddressReg = 0;
    this.transferAddress = 0;
    this.transferControl = 0;

    this.reverbMBase = 0;
    this.reverbBaseAddress = 0;
    this.reverbCurrentAddress = 0;
    this.reverbRegisters = new Array(SPU_REVERB_REGISTER_COUNT).fill(0);
    this.reverbDownsample = [new Int16Array(128), new Int16Array(128)];
    this.reverbUpsample = [new Int16Array(64), new Int16Array(64)];
    this.reverbResamplePosition = 0;

    this.captureBufferPosition = 0;

    for (const voice of this.voices) {
      voice.currentAddress = 0;
      voice.regs.fill(0);
      voice.counter = 0;
      voice.blockFlags = 0;
      voice.blockSamples.fill(0);
      voice.adpcmLastSamples[0] = 0;
      voice.adpcmLastSamples[1] = 0;
      Object.assign(voice.leftVolume, createSweep());
      Object.assign(voice.rightVolume, createSweep());
      resetEnvelope(voice.adsrEnvelope, 0, 0, false, false, false);
      voice.adsrPhase = SPU_ADSR_PHASE.OFF;
      voice.adsrTarget = 0;
      voice.hasSamples = false;
      voice.ignoreLoopAddress = false;
      voice.keyOnDelay = 0;
    }

    this._pendingOutput = [];
    this._outputQueue = [];
    this.droppedOutputSamples = 0;
    this.cdAudioFramesSupplied = 0;
    this.cdAudioFramesMixed = 0;
    this._voiceOutLeft = 0;
    this._voiceOutRight = 0;
    this._voiceOutVolume = 0;
    this._reverbOutLeft = 0;
    this._reverbOutRight = 0;

    this._driveIrqLine(false);
    return this;
  }

  // -------------------------------------------------------------------------
  // Public helper API.

  /** Install/replace the stereo sample callback (Int16Array of L,R pairs). */
  setSamplesCallback(callback) {
    this.onSamples = typeof callback === 'function' ? callback : null;
    return this;
  }

  /** Install/replace the INTC IRQ line callback. */
  setIrqLineCallback(callback) {
    this.onIrqLine = typeof callback === 'function' ? callback : null;
    return this;
  }

  /** Install/replace the CD audio input source: () => [left, right] | null. */
  setCdAudioSource(source) {
    this.cdAudioSource = typeof source === 'function' ? source : null;
    return this;
  }

  /** Flush pending samples to the callback/export queue. */
  flushSamples() {
    if (this._pendingOutput.length === 0) return;
    const samples = new Int16Array(this._pendingOutput.length);
    for (let i = 0; i < samples.length; i++) samples[i] = s16(this._pendingOutput[i]);
    this._pendingOutput.length = 0;
    if (this.onSamples) this.onSamples(samples);
    this._outputQueue.push(...samples);
    if (this._outputQueue.length > this.outputQueueLimit) {
      const drop = this._outputQueue.length - this.outputQueueLimit;
      this._outputQueue.splice(0, drop);
      this.droppedOutputSamples += drop;
    }
  }

  /** Return and clear all queued stereo samples (interleaved L,R Int16). */
  drainSamples() {
    this.flushSamples();
    const samples = Int16Array.from(this._outputQueue);
    this._outputQueue.length = 0;
    return samples;
  }

  /** Advance by CPU cycles (each instruction is one cycle in PsxSystem). */
  tick(cycles) {
    const count = Number(cycles) | 0;
    if (count <= 0) return 0;
    this.cycles += count;
    this.sampleAccumulator += count;
    this.transferAccumulator += count;

    let frames = 0;
    while (this.sampleAccumulator >= SPU_CPU_CYCLES_PER_SAMPLE) {
      this.sampleAccumulator -= SPU_CPU_CYCLES_PER_SAMPLE;
      this._generateSample();
      frames++;
    }

    let guard = 0;
    while (!this.pauseTransferMachine && this._transferHasWork() && this.transferAccumulator >= SPU_TRANSFER_CYCLES_PER_HALFWORD) {
      this.transferAccumulator -= SPU_TRANSFER_CYCLES_PER_HALFWORD;
      this._transferStep();
      if (++guard > 100000) break;
    }
    if (!this._transferHasWork()) this.transferAccumulator = 0;
    return frames;
  }

  /** Render N 44.1 kHz frames and return all queued samples. */
  renderFrames(frames) {
    this.tick(Math.max(0, Number(frames) | 0) * SPU_CPU_CYCLES_PER_SAMPLE);
    return this.drainSamples();
  }

  /** Apply one of the documented PSX-SPX reverb presets (sets ESA and base). */
  applyReverbPreset(name = SPU_DEFAULT_REVERB_PRESET, options = {}) {
    const preset = typeof name === 'string' ? SPU_REVERB_PRESETS[name] : name;
    if (!preset || !preset.registers) {
      throw new RangeError(`Unknown SPU reverb preset: ${String(name)}`);
    }
    for (let i = 0; i < SPU_REVERB_REGISTER_COUNT; i++) {
      this.reverbRegisters[i] = preset.registers[i] & 0xffff;
    }
    const esa = preset.esa ?? ((SPU_RAM_SIZE - preset.size) / 8) & 0xffff;
    this.reverbMBase = esa & 0xffff;
    this.reverbBaseAddress = (this.reverbMBase << 2) & 0x3ffff;
    this.reverbCurrentAddress = this.reverbBaseAddress;
    if (options.clearWorkArea) {
      const startByte = (this.reverbBaseAddress * 2) & SPU_RAM_MASK;
      this.ram.fill(0, startByte, SPU_RAM_SIZE);
      this._bumpRam();
    }
    return preset;
  }

  /** Return the active reverb preset name, or 'Unknown'/'Custom'. */
  getReverbPresetName() {
    for (const [name, preset] of Object.entries(SPU_REVERB_PRESETS)) {
      if ((this.reverbMBase & 0xffff) !== preset.esa) continue;
      let match = true;
      for (let i = 0; i < SPU_REVERB_REGISTER_COUNT; i++) {
        if ((this.reverbRegisters[i] & 0xffff) !== preset.registers[i]) { match = false; break; }
      }
      if (match) return name;
    }
    return 'Custom';
  }

  /** Reverb work-area size in bytes implied by ESA (base..7FFFFh). */
  get reverbWorkAreaSize() {
    return SPU_RAM_SIZE - ((this.reverbMBase & 0xffff) * 8);
  }

  /** Reverb work-area start byte address. */
  get reverbBaseByteAddress() {
    return (this.reverbBaseAddress * 2) & SPU_RAM_MASK;
  }

  /** Read a 16-bit halfword from SPU RAM (export/diagnostic). */
  readRam16(byteAddress) {
    const a = byteAddress & SPU_RAM_MASK;
    const b0 = this.ram[a & SPU_RAM_MASK];
    const b1 = this.ram[(a + 1) & SPU_RAM_MASK];
    return (b0 | (b1 << 8)) & 0xffff;
  }

  /** Write a 16-bit halfword to SPU RAM (export/diagnostic). */
  writeRam16(byteAddress, value) {
    const a = byteAddress & SPU_RAM_MASK;
    const i0 = a & SPU_RAM_MASK;
    const i1 = (a + 1) & SPU_RAM_MASK;
    const b0 = value & 0xff;
    const b1 = (value >>> 8) & 0xff;
    if (this.ram[i0] === b0 && this.ram[i1] === b1) return;
    this.ram[i0] = b0;
    this.ram[i1] = b1;
    this._bumpRam();
  }

  /**
   * Round 48 DMA4 helpers: transfer one 32-bit word through the SPU transfer
   * address (TSA), two halfwords in little-endian order, IRQ9 check on each
   * halfword, transferAddress advancing by 2 bytes per halfword. The TSA
   * register itself keeps its value (same model as manual/DMA FIFO transfers).
   */
  dmaWriteWord(word) {
    const value = Number(word) >>> 0;
    const lo = value & 0xffff;
    const hi = (value >>> 16) & 0xffff;
    this._writeRam16At(this.transferAddress, lo);
    this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
    if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
    this._writeRam16At(this.transferAddress, hi);
    this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
    if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
  }

  dmaReadWord() {
    const lo = this._readRam16At(this.transferAddress);
    this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
    if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
    const hi = this._readRam16At(this.transferAddress);
    this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
    if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
    return ((lo | (hi << 16)) >>> 0);
  }

  // -------------------------------------------------------------------------
  // Bus device interface.

  read8(offset, address) {
    const off = (Number(offset) >>> 0) & 0x3ff;
    const hw = this.read16(off & ~1, address);
    return (hw >>> ((off & 1) * 8)) & 0xff;
  }

  read16(offset) {
    const off = (Number(offset) >>> 0) & 0x3ff;
    const aligned = off & ~1;
    if (aligned < 0x180) return this._readVoiceRegister(aligned);
    if (aligned < 0x200) return this._readGlobalRegister(aligned);
    if (aligned < 0x260) {
      const voiceIndex = (aligned - 0x200) >> 2;
      if (voiceIndex >= 0 && voiceIndex < SPU_VOICE_COUNT) {
        const voice = this.voices[voiceIndex];
        const sweep = (aligned & 2) ? voice.rightVolume : voice.leftVolume;
        return sweep.currentLevel & 0xffff;
      }
      return 0xffff;
    }
    if (aligned < 0x280) return this.unusedRegistersE60[(aligned - 0x260) >> 1] & 0xffff;
    return 0xffff;
  }

  read32(offset, address) {
    const off = (Number(offset) >>> 0) & 0x3ff;
    const lo = this.read16(off, address);
    const hi = this.read16(off + 2, address);
    return ((lo | (hi << 16)) >>> 0);
  }

  write8(offset, physicalOrValue, maybeValue) {
    const off = (Number(offset) >>> 0) & 0x3ff;
    const value = (maybeValue === undefined ? physicalOrValue : maybeValue) & 0xff;
    if (off & 1) {
      this.ignored8BitWrites++;
      this.ignored8BitOddWrites++;
      return;
    }
    this.ignored8BitWrites++;
    // PSX-SPX: even byte writes execute as a 16-bit write. The bus only
    // supplies one byte, so the upper byte is modelled as zero.
    this.write16(off, 0, value);
  }

  write16(offset, physicalOrValue, maybeValue) {
    const off = (Number(offset) >>> 0) & 0x3ff;
    const aligned = off & ~1;
    const value = (maybeValue === undefined ? physicalOrValue : maybeValue) & 0xffff;
    if (aligned < 0x180) {
      this._writeVoiceRegister(aligned, value);
      return;
    }
    if (aligned < 0x200) {
      this._writeGlobalRegister(aligned, value);
      return;
    }
    if (aligned < 0x260) {
      const voiceIndex = (aligned - 0x200) >> 2;
      if (voiceIndex >= 0 && voiceIndex < SPU_VOICE_COUNT) {
        const voice = this.voices[voiceIndex];
        const sweep = (aligned & 2) ? voice.rightVolume : voice.leftVolume;
        sweep.pendingDirect = false;
        sweep.currentLevel = s16(value);
      }
      return;
    }
    if (aligned < 0x280) {
      this.unusedRegistersE60[(aligned - 0x260) >> 1] = value;
      return;
    }
    this.ignoredRegisterWrites++;
  }

  write32(offset, physicalOrValue, maybeValue) {
    const off = (Number(offset) >>> 0) & 0x3ff;
    const value = (maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0;
    // PSX-SPX: 32-bit writes are unstable on hardware; split into two 16-bit writes.
    this.write16(off, 0, value & 0xffff);
    this.write16(off + 2, 0, (value >>> 16) & 0xffff);
  }

  // -------------------------------------------------------------------------
  // Voice/global register access.

  _readVoiceRegister(offset) {
    const voiceIndex = offset >> 4;
    if (voiceIndex >= SPU_VOICE_COUNT) return 0xffff;
    const reg = (offset & 0x0f) >> 1;
    return this.voices[voiceIndex].regs[reg] & 0xffff;
  }

  _writeVoiceRegister(offset, value) {
    const voiceIndex = offset >> 4;
    if (voiceIndex >= SPU_VOICE_COUNT) return;
    const reg = (offset & 0x0f) >> 1;
    const voice = this.voices[voiceIndex];
    voice.regs[reg] = value & 0xffff;

    switch (reg) {
      case SPU_VOICE_REGISTER.VOLL:
        resetSweepRegister(voice.leftVolume, value);
        break;
      case SPU_VOICE_REGISTER.VOLR:
        resetSweepRegister(voice.rightVolume, value);
        break;
      case SPU_VOICE_REGISTER.PITCH:
      case SPU_VOICE_REGISTER.SSA:
        break;
      case SPU_VOICE_REGISTER.ADSR1:
      case SPU_VOICE_REGISTER.ADSR2:
        if (voice.adsrPhase !== SPU_ADSR_PHASE.OFF) this._updateAdsrEnvelope(voice);
        break;
      case SPU_VOICE_REGISTER.ENVX:
        // Manual jump: stored as signed 16-bit; generator overwrites on steps.
        voice.regs[6] = value & 0xffff;
        break;
      case SPU_VOICE_REGISTER.LSAX:
        voice.regs[7] = value & 0xffff;
        voice.ignoreLoopAddress = true;
        break;
      default:
        break;
    }
  }

  _readGlobalRegister(offset) {
    switch (offset) {
      case SPU_REGISTER.MVOLL: return this.mainVolumeRegisters[0] & 0xffff;
      case SPU_REGISTER.MVOLR: return this.mainVolumeRegisters[1] & 0xffff;
      case SPU_REGISTER.EVOLL: return this.reverbOutVolumes[0] & 0xffff;
      case SPU_REGISTER.EVOLR: return this.reverbOutVolumes[1] & 0xffff;
      case SPU_REGISTER.KON0: return this.keyOnRegister & 0xffff;
      case SPU_REGISTER.KON1: return (this.keyOnRegister >>> 16) & 0xffff;
      case SPU_REGISTER.KOFF0: return this.keyOffRegister & 0xffff;
      case SPU_REGISTER.KOFF1: return (this.keyOffRegister >>> 16) & 0xffff;
      case SPU_REGISTER.PMON0: return this.pitchModulationRegister & 0xffff;
      case SPU_REGISTER.PMON1: return (this.pitchModulationRegister >>> 16) & 0xffff;
      case SPU_REGISTER.NON0: return this.noiseModeRegister & 0xffff;
      case SPU_REGISTER.NON1: return (this.noiseModeRegister >>> 16) & 0xffff;
      case SPU_REGISTER.EON0: return this.reverbOnRegister & 0xffff;
      case SPU_REGISTER.EON1: return (this.reverbOnRegister >>> 16) & 0xffff;
      case SPU_REGISTER.ENDX0: return this.endxRegister & 0xffff;
      case SPU_REGISTER.ENDX1: return (this.endxRegister >>> 16) & 0xff;
      case SPU_REGISTER.UNUSED_DA0: return this.unusedDa0 & 0xffff;
      case SPU_REGISTER.ESA: return this.reverbMBase & 0xffff;
      case SPU_REGISTER.IRQA: return this.irqAddress & 0xffff;
      case SPU_REGISTER.TSA: return this.transferAddressReg & 0xffff;
      case SPU_REGISTER.DATA: {
        const mode = (this.spuCnt >> 4) & 3;
        if (mode === SPU_TRANSFER_MODE.DMA_READ) {
          if (this.fifo.length > 0) return this.fifo.shift() & 0xffff;
          return 0xffff;
        }
        return 0xffff;
      }
      case SPU_REGISTER.SPUCNT: return this.spuCnt & 0xffff;
      case SPU_REGISTER.RAM_CTRL: return this.transferControl & 0xffff;
      case SPU_REGISTER.STATX: return this._computeSpuStat();
      case SPU_REGISTER.AVOLL: return this.cdAudioVolumes[0] & 0xffff;
      case SPU_REGISTER.AVOLR: return this.cdAudioVolumes[1] & 0xffff;
      case SPU_REGISTER.BVOLL: return this.externalVolumes[0] & 0xffff;
      case SPU_REGISTER.BVOLR: return this.externalVolumes[1] & 0xffff;
      case SPU_REGISTER.MVOLXL: return this.mainVolumes[0].currentLevel & 0xffff;
      case SPU_REGISTER.MVOLXR: return this.mainVolumes[1].currentLevel & 0xffff;
      case SPU_REGISTER.UNUSED_DBC: return this.unusedRegistersDbc[0] & 0xffff;
      case SPU_REGISTER.UNUSED_DBE: return this.unusedRegistersDbc[1] & 0xffff;
      default:
        if (offset >= SPU_REGISTER.REVERB_BASE && offset < SPU_REGISTER.REVERB_BASE + 0x40) {
          return this.reverbRegisters[(offset - SPU_REGISTER.REVERB_BASE) >> 1] & 0xffff;
        }
        return 0xffff;
    }
  }

  _writeGlobalRegister(offset, value) {
    switch (offset) {
      case SPU_REGISTER.MVOLL:
        this.mainVolumeRegisters[0] = value & 0xffff;
        resetSweepRegister(this.mainVolumes[0], value);
        break;
      case SPU_REGISTER.MVOLR:
        this.mainVolumeRegisters[1] = value & 0xffff;
        resetSweepRegister(this.mainVolumes[1], value);
        break;
      case SPU_REGISTER.EVOLL:
        this.reverbOutVolumes[0] = s16(value);
        break;
      case SPU_REGISTER.EVOLR:
        this.reverbOutVolumes[1] = s16(value);
        break;
      case SPU_REGISTER.KON0:
        this.keyOnRegister = ((this.keyOnRegister & 0xffff0000) | value) >>> 0;
        this.keyOnPending = (this.keyOnPending & 0xffff0000) | value;
        break;
      case SPU_REGISTER.KON1:
        this.keyOnRegister = ((this.keyOnRegister & 0x0000ffff) | (value << 16)) >>> 0;
        this.keyOnPending = ((this.keyOnPending & 0x0000ffff) | (value << 16)) >>> 0;
        break;
      case SPU_REGISTER.KOFF0:
        this.keyOffRegister = ((this.keyOffRegister & 0xffff0000) | value) >>> 0;
        this.keyOffPending = (this.keyOffPending & 0xffff0000) | value;
        break;
      case SPU_REGISTER.KOFF1:
        this.keyOffRegister = ((this.keyOffRegister & 0x0000ffff) | (value << 16)) >>> 0;
        this.keyOffPending = ((this.keyOffPending & 0x0000ffff) | (value << 16)) >>> 0;
        break;
      case SPU_REGISTER.PMON0:
        this.pitchModulationRegister = ((this.pitchModulationRegister & 0xffff0000) | value) >>> 0;
        break;
      case SPU_REGISTER.PMON1:
        this.pitchModulationRegister = ((this.pitchModulationRegister & 0x0000ffff) | (value << 16)) >>> 0;
        break;
      case SPU_REGISTER.NON0:
        this.noiseModeRegister = ((this.noiseModeRegister & 0xffff0000) | value) >>> 0;
        break;
      case SPU_REGISTER.NON1:
        this.noiseModeRegister = ((this.noiseModeRegister & 0x0000ffff) | (value << 16)) >>> 0;
        break;
      case SPU_REGISTER.EON0:
        this.reverbOnRegister = ((this.reverbOnRegister & 0xffff0000) | value) >>> 0;
        break;
      case SPU_REGISTER.EON1:
        this.reverbOnRegister = ((this.reverbOnRegister & 0x0000ffff) | (value << 16)) >>> 0;
        break;
      case SPU_REGISTER.ENDX0:
      case SPU_REGISTER.ENDX1:
        // Read-only status; writes are ignored (hardware briefly echoes them).
        break;
      case SPU_REGISTER.UNUSED_DA0:
        this.unusedDa0 = value & 0xffff;
        break;
      case SPU_REGISTER.ESA:
        this.reverbMBase = value & 0xffff;
        this.reverbBaseAddress = (value << 2) & 0x3ffff;
        this.reverbCurrentAddress = this.reverbBaseAddress;
        break;
      case SPU_REGISTER.IRQA:
        this.irqAddress = value & 0xffff;
        if (this._irqTriggerable()) this._checkForLateRamIrqs();
        break;
      case SPU_REGISTER.TSA:
        this.transferAddressReg = value & 0xffff;
        this.transferAddress = (value * 8) & SPU_RAM_MASK;
        if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
        break;
      case SPU_REGISTER.DATA:
        this._writeDataRegister(value);
        break;
      case SPU_REGISTER.SPUCNT:
        this._writeSpuCnt(value);
        break;
      case SPU_REGISTER.RAM_CTRL:
        this.transferControl = value & 0xffff;
        break;
      case SPU_REGISTER.STATX:
        break;
      case SPU_REGISTER.AVOLL:
        this.cdAudioVolumes[0] = s16(value);
        break;
      case SPU_REGISTER.AVOLR:
        this.cdAudioVolumes[1] = s16(value);
        break;
      case SPU_REGISTER.BVOLL:
        this.externalVolumes[0] = s16(value);
        break;
      case SPU_REGISTER.BVOLR:
        this.externalVolumes[1] = s16(value);
        break;
      case SPU_REGISTER.MVOLXL:
        this.mainVolumes[0].pendingDirect = false;
        this.mainVolumes[0].currentLevel = s16(value);
        break;
      case SPU_REGISTER.MVOLXR:
        this.mainVolumes[1].pendingDirect = false;
        this.mainVolumes[1].currentLevel = s16(value);
        break;
      case SPU_REGISTER.UNUSED_DBC:
        this.unusedRegistersDbc[0] = value & 0xffff;
        break;
      case SPU_REGISTER.UNUSED_DBE:
        this.unusedRegistersDbc[1] = value & 0xffff;
        break;
      default:
        if (offset >= SPU_REGISTER.REVERB_BASE && offset < SPU_REGISTER.REVERB_BASE + 0x40) {
          this.reverbRegisters[(offset - SPU_REGISTER.REVERB_BASE) >> 1] = value & 0xffff;
        } else {
          this.ignoredRegisterWrites++;
        }
        break;
    }
  }

  _writeSpuCnt(value) {
    const old = this.spuCnt & 0xffff;
    const next = value & 0xffff;
    const oldMode = (old >> 4) & 3;
    const newMode = (next >> 4) & 3;

    if (newMode !== oldMode) {
      if (newMode === SPU_TRANSFER_MODE.STOPPED) {
        if (oldMode === SPU_TRANSFER_MODE.DMA_WRITE && this.fifo.length > 0) {
          // DuckStation: stopping a DMA write drains the FIFO to RAM.
          this._flushWriteFifo();
        } else {
          this.fifo.length = 0;
        }
      } else {
        if (newMode === SPU_TRANSFER_MODE.DMA_READ || oldMode === SPU_TRANSFER_MODE.DMA_READ) {
          this.fifo.length = 0;
        }
        this.transferAccumulator = 0;
      }
    }

    if (!(next & SPU_CNT.ENABLE) && (old & SPU_CNT.ENABLE)) {
      // SPU disabled: all voices are forced off immediately (DuckStation /
      // hardware observation), pending KON/KOFF are dropped.
      for (const voice of this.voices) this._forceOff(voice);
      this.keyOnPending = 0;
      this.keyOffPending = 0;
    }

    this.spuCnt = next;

    const enable = (this.spuCnt & SPU_CNT.ENABLE) !== 0;
    const irqEnable = (this.spuCnt & SPU_CNT.IRQ9_ENABLE) !== 0;
    if (!irqEnable || !enable) {
      this.irq9Flag = false;
      this._driveIrqLine(false);
    } else if (this._irqTriggerable() && this.irqAddress !== 0) {
      // IRQA=0 is in the capture-buffer area and fires on the next capture
      // write instead of immediately on the enable write.
      this._checkForLateRamIrqs();
    }
    if (typeof this.onTransferModeChange === 'function') this.onTransferModeChange(newMode, oldMode);
  }

  // -------------------------------------------------------------------------
  // Transfer FIFO.

  _writeDataRegister(value) {
    const mode = (this.spuCnt >> 4) & 3;
    if (mode === SPU_TRANSFER_MODE.DMA_READ) {
      this.ignoredDataWrites++;
      return;
    }
    if (this.fifo.length >= SPU_FIFO_HALFWORDS) {
      this.fifoOverflowCount++;
      return;
    }
    this.fifo.push(value & 0xffff);
  }

  _flushWriteFifo() {
    while (this.fifo.length > 0) {
      const value = this.fifo.shift();
      this._writeRam16At(this.transferAddress, value);
      this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
      if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
    }
  }

  _writeRam16At(byteAddress, value) {
    const a = byteAddress & SPU_RAM_MASK;
    const i0 = a;
    const i1 = (a + 1) & SPU_RAM_MASK;
    const b0 = value & 0xff;
    const b1 = (value >>> 8) & 0xff;
    if (this.ram[i0] === b0 && this.ram[i1] === b1) return;
    this.ram[i0] = b0;
    this.ram[i1] = b1;
    this._bumpRam();
  }

  _readRam16At(byteAddress) {
    const a = byteAddress & SPU_RAM_MASK;
    return (this.ram[a] | (this.ram[(a + 1) & SPU_RAM_MASK] << 8)) & 0xffff;
  }

  _transferMode() {
    return (this.spuCnt >> 4) & 3;
  }

  _transferHasWork() {
    const mode = this._transferMode();
    if (mode === SPU_TRANSFER_MODE.MANUAL_WRITE || mode === SPU_TRANSFER_MODE.DMA_WRITE) {
      return this.fifo.length > 0;
    }
    if (mode === SPU_TRANSFER_MODE.DMA_READ) return this.fifo.length < SPU_FIFO_HALFWORDS;
    return false;
  }

  _transferStep() {
    const mode = this._transferMode();
    if (mode === SPU_TRANSFER_MODE.MANUAL_WRITE || mode === SPU_TRANSFER_MODE.DMA_WRITE) {
      if (this.fifo.length === 0) return;
      const value = this.fifo.shift();
      this._writeRam16At(this.transferAddress, value);
      this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
      if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
    } else if (mode === SPU_TRANSFER_MODE.DMA_READ) {
      if (this.fifo.length >= SPU_FIFO_HALFWORDS) return;
      const value = this._readRam16At(this.transferAddress);
      this.fifo.push(value);
      this.transferAddress = (this.transferAddress + 2) & SPU_RAM_MASK;
      if (this._irqTriggerable() && (this.irqAddress * 8) === this.transferAddress) this._triggerIrq();
    }
  }

  _computeSpuStat() {
    const mode = this._transferMode();
    let stat = this.spuCnt & SPU_STAT.MODE_MASK;
    if (this.irq9Flag) stat |= SPU_STAT.IRQ9_FLAG;
    const dmaReadRequest = mode === SPU_TRANSFER_MODE.DMA_READ && this.fifo.length >= SPU_FIFO_HALFWORDS;
    const dmaWriteRequest = mode === SPU_TRANSFER_MODE.DMA_WRITE && this.fifo.length === 0;
    if (dmaReadRequest) stat |= SPU_STAT.DMA_READ_REQUEST;
    if (dmaWriteRequest) stat |= SPU_STAT.DMA_WRITE_REQUEST;
    if (dmaReadRequest || dmaWriteRequest) stat |= SPU_STAT.DMA_REQUEST;
    let busy = false;
    if (mode === SPU_TRANSFER_MODE.MANUAL_WRITE || mode === SPU_TRANSFER_MODE.DMA_WRITE) {
      busy = this.fifo.length > 0;
    } else if (mode === SPU_TRANSFER_MODE.DMA_READ) {
      busy = this.fifo.length < SPU_FIFO_HALFWORDS;
    }
    if (busy) stat |= SPU_STAT.TRANSFER_BUSY;
    if (this.captureBufferPosition >= SPU_CAPTURE_BUFFER_BYTES / 2) stat |= SPU_STAT.SECOND_HALF_CAPTURE;
    return stat & 0xffff;
  }

  // -------------------------------------------------------------------------
  // IRQ.

  _irqTriggerable() {
    return (this.spuCnt & SPU_CNT.ENABLE) !== 0
      && (this.spuCnt & SPU_CNT.IRQ9_ENABLE) !== 0
      && !this.irq9Flag;
  }

  _triggerIrq() {
    if (!this._irqTriggerable()) return;
    this.irq9Flag = true;
    this._driveIrqLine(true);
  }

  _checkForLateRamIrqs() {
    if (!this._irqTriggerable()) return;
    const irqByte = (this.irqAddress * 8) & SPU_RAM_MASK;
    if ((this.transferAddress & SPU_RAM_MASK) === irqByte) {
      this._triggerIrq();
      return;
    }
    for (const voice of this.voices) {
      if (!voice.hasSamples) continue;
      const addr = (voice.currentAddress * 8) & SPU_RAM_MASK;
      if (addr === irqByte || ((addr + 8) & SPU_RAM_MASK) === irqByte) {
        this._triggerIrq();
        return;
      }
    }
  }

  _driveIrqLine(active) {
    const on = !!active;
    if (on === this.irqLine) return;
    this.irqLine = on;
    if (this.onIrqLine) this.onIrqLine(on);
  }

  // -------------------------------------------------------------------------
  // Voice state machine.

  _forceOff(voice) {
    voice.keyOnDelay = 0;
    if (voice.adsrPhase === SPU_ADSR_PHASE.OFF) return;
    voice.regs[6] = 0;
    voice.adsrPhase = SPU_ADSR_PHASE.OFF;
  }

  _keyOn(voice) {
    voice.currentAddress = voice.regs[SPU_VOICE_REGISTER.SSA] & ~1;
    voice.counter = 3 << 12; // sample_index = 3, interpolation_index = 0
    voice.regs[SPU_VOICE_REGISTER.ENVX] = 0;
    voice.adpcmLastSamples[0] = 0;
    voice.adpcmLastSamples[1] = 0;
    voice.blockSamples[28] = 0;
    voice.blockSamples[29] = 0;
    voice.blockSamples[30] = 0;
    voice.hasSamples = false;
    voice.ignoreLoopAddress = false;
    voice.keyOnDelay = 4;
    voice.adsrPhase = SPU_ADSR_PHASE.ATTACK;
    this._updateAdsrEnvelope(voice);
  }

  _keyOff(voice) {
    if (voice.adsrPhase === SPU_ADSR_PHASE.OFF || voice.adsrPhase === SPU_ADSR_PHASE.RELEASE) return;
    voice.adsrPhase = SPU_ADSR_PHASE.RELEASE;
    this._updateAdsrEnvelope(voice);
  }

  _updateAdsrEnvelope(voice) {
    const adsr1 = voice.regs[SPU_VOICE_REGISTER.ADSR1] & 0xffff;
    const adsr2 = voice.regs[SPU_VOICE_REGISTER.ADSR2] & 0xffff;
    const attackExp = (adsr1 & 0x8000) !== 0;
    const attackRate = (((adsr1 >> 10) & 0x1f) << 2) | ((adsr1 >> 8) & 3);
    const decayShift = (adsr1 >> 4) & 0x0f;
    const sustainLevel = adsr1 & 0x0f;

    const sustainExp = (adsr2 & 0x8000) !== 0;
    const sustainDecreasing = (adsr2 & 0x4000) !== 0;
    const sustainRate = (((adsr2 >> 8) & 0x1f) << 2) | ((adsr2 >> 6) & 3);
    const releaseExp = (adsr2 & 0x0020) !== 0;
    const releaseShift = adsr2 & 0x1f;

    switch (voice.adsrPhase) {
      case SPU_ADSR_PHASE.OFF:
        voice.adsrTarget = 0;
        resetEnvelope(voice.adsrEnvelope, 0, 0, false, false, false);
        break;
      case SPU_ADSR_PHASE.ATTACK:
        voice.adsrTarget = 0x7fff;
        resetEnvelope(voice.adsrEnvelope, attackRate, 0x7f, false, attackExp, false);
        break;
      case SPU_ADSR_PHASE.DECAY:
        voice.adsrTarget = s16(Math.min((sustainLevel + 1) * 0x800, 0x7fff));
        resetEnvelope(voice.adsrEnvelope, decayShift << 2, 0x7c, true, true, false);
        break;
      case SPU_ADSR_PHASE.SUSTAIN:
        voice.adsrTarget = 0;
        resetEnvelope(voice.adsrEnvelope, sustainRate, 0x7f, sustainDecreasing, sustainExp, false);
        break;
      case SPU_ADSR_PHASE.RELEASE:
        voice.adsrTarget = 0;
        resetEnvelope(voice.adsrEnvelope, releaseShift << 2, 0x7c, true, releaseExp, false);
        break;
      default:
        break;
    }
  }

  _tickVoiceAdsr(voice) {
    if (voice.adsrEnvelope.counterIncrement > 0) {
      const level = s16(voice.regs[SPU_VOICE_REGISTER.ENVX]);
      const next = tickEnvelope(voice.adsrEnvelope, level);
      voice.regs[SPU_VOICE_REGISTER.ENVX] = next & 0xffff;
    }
    if (voice.adsrPhase === SPU_ADSR_PHASE.SUSTAIN) return;
    const level = s16(voice.regs[SPU_VOICE_REGISTER.ENVX]);
    let reached;
    if (voice.adsrPhase === SPU_ADSR_PHASE.DECAY) {
      reached = level >= 0 && level < voice.adsrTarget;
    } else if (voice.adsrEnvelope.decreasing) {
      // Release: -1 (FFFFh) is the hardware one-sample underflow; wait for 0.
      reached = level >= 0 && level <= voice.adsrTarget;
    } else {
      reached = level >= voice.adsrTarget;
    }
    if (reached) {
      voice.adsrPhase = NEXT_ADSR_PHASE[(voice.adsrPhase & 7) >>> 0];
      this._updateAdsrEnvelope(voice);
    }
  }

  _readAdpcmBlock(addressSlot) {
    const ramAddress = ((addressSlot & 0xffff) * 8) & SPU_RAM_MASK;
    if (this._irqTriggerable()) {
      const irqByte = (this.irqAddress * 8) & SPU_RAM_MASK;
      if (irqByte === ramAddress || irqByte === ((ramAddress + 8) & SPU_RAM_MASK)) this._triggerIrq();
    }
    const bytes = new Uint8Array(SPU_ADPCM_BLOCK_BYTES);
    for (let i = 0; i < SPU_ADPCM_BLOCK_BYTES; i++) {
      bytes[i] = this.ram[(ramAddress + i) & SPU_RAM_MASK];
    }
    return bytes;
  }

  _decodeBlock(voice, bytes) {
    // Preserve last three samples for interpolation.
    voice.blockSamples[2] = voice.blockSamples[30];
    voice.blockSamples[1] = voice.blockSamples[29];
    voice.blockSamples[0] = voice.blockSamples[28];

    const header = bytes[0];
    const flags = bytes[1];
    let shift = header & 0x0f;
    if (shift > 12) shift = 9; // reserved shifts 13..15 act as 9 (DuckStation)
    const filterIndex = (header >> 4) & 0x0f;
    const filterPos = SPU_ADPCM_FILTER_POS[filterIndex];
    const filterNeg = SPU_ADPCM_FILTER_NEG[filterIndex];

    let last0 = voice.adpcmLastSamples[0]; // most recent
    let last1 = voice.adpcmLastSamples[1]; // older
    let out = 3;

    if (filterPos === 0 && filterNeg === 0) {
      for (let i = 0; i < 14; i++) {
        const data = bytes[2 + i];
        const nibbleLow = data & 0x0f;
        const nibbleHigh = (data >> 4) & 0x0f;
        const s0 = s16(nibbleLow << 12) >> shift;
        const s1 = s16(nibbleHigh << 12) >> shift;
        voice.blockSamples[out++] = s0;
        voice.blockSamples[out++] = s1;
      }
      voice.adpcmLastSamples[0] = voice.blockSamples[30];
      voice.adpcmLastSamples[1] = voice.blockSamples[29];
    } else {
      for (let i = 0; i < 14; i++) {
        const data = bytes[2 + i];
        let s0 = s16((data & 0x0f) << 12) >> shift;
        let s1 = s16(((data >> 4) & 0x0f) << 12) >> shift;
        s0 += (last0 * filterPos) >> 6;
        s0 += (last1 * filterNeg) >> 6;
        s0 = clamp16(s0);
        s1 += (last0 * filterNeg) >> 6;
        s1 += (s0 * filterPos) >> 6;
        s1 = clamp16(s1);
        voice.blockSamples[out++] = truncate16(s0);
        voice.blockSamples[out++] = truncate16(s1);
        last1 = s0;
        last0 = s1;
      }
      voice.adpcmLastSamples[0] = truncate16(last0);
      voice.adpcmLastSamples[1] = truncate16(last1);
    }
    voice.blockFlags = flags & 0x07;
  }

  _interpolate(voice) {
    const i = (voice.counter >>> 4) & 0xff;
    const sampleIndex = (voice.counter >>> 12) & 0x1f;
    const s = 3 + sampleIndex;
    const samples = voice.blockSamples;
    const g = SPU_GAUSSIAN_TABLE;
    const oldest = samples[s - 3];
    const older = samples[s - 2];
    const old = samples[s - 1];
    const newest = samples[s];
    const sum = oldest * g[0x0ff - i]
      + older * g[0x1ff - i]
      + old * g[0x100 + i]
      + newest * g[i];
    return sum >> 15;
  }

  _sampleVoice(voice, index, noiseEnabled, pitchModEnabled, irq9Enabled, previousVoiceVolume) {
    this._voiceOutLeft = 0;
    this._voiceOutRight = 0;
    this._voiceOutVolume = 0;

    if (!voice.hasSamples) {
      if (voice.keyOnDelay > 0) {
        if (voice.keyOnDelay === 4) {
          this.endxRegister = (this.endxRegister & ~(1 << index)) & 0xffffff;
        }
        if (voice.keyOnDelay >= 2) {
          voice.ignoreLoopAddress = false;
          const flagByte = this.ram[((voice.currentAddress * 8) + 1) & SPU_RAM_MASK];
          if (flagByte & 0x04) voice.regs[SPU_VOICE_REGISTER.LSAX] = voice.currentAddress;
        }
        voice.keyOnDelay--;
        return;
      }
      const block = this._readAdpcmBlock(voice.currentAddress);
      this._decodeBlock(voice, block);
      voice.hasSamples = true;
      if ((voice.blockFlags & 0x04) && !voice.ignoreLoopAddress) {
        voice.regs[SPU_VOICE_REGISTER.LSAX] = voice.currentAddress;
      }
    }

    const envLevel = s16(voice.regs[SPU_VOICE_REGISTER.ENVX]);
    let volume = 0;
    if (envLevel !== 0) {
      const sample = noiseEnabled ? s16(this.noiseLevel) : this._interpolate(voice);
      volume = applyVolume(sample, envLevel);
    }

    if (voice.adsrPhase !== SPU_ADSR_PHASE.OFF) this._tickVoiceAdsr(voice);

    let step = voice.regs[SPU_VOICE_REGISTER.PITCH] & 0xffff;
    if (pitchModEnabled) {
      const factor = Math.max(-0x8000, Math.min(0x7fff, previousVoiceVolume)) + 0x8000;
      step = (((s16(step) * factor) >> 15) & 0xffff);
    }
    step = Math.min(step, 0x3fff);
    let counter = (voice.counter + step) >>> 0;
    voice.counter = counter;

    if (((counter >>> 12) & 0x1f) >= SPU_SAMPLES_PER_ADPCM_BLOCK) {
      voice.counter = (counter - (SPU_SAMPLES_PER_ADPCM_BLOCK << 12)) >>> 0;
      voice.hasSamples = false;
      voice.currentAddress = (voice.currentAddress + 2) & 0xffff;
      if (voice.blockFlags & 0x01) { // Loop End
        this.endxRegister = (this.endxRegister | (1 << index)) & 0xffffff;
        voice.currentAddress = voice.regs[SPU_VOICE_REGISTER.LSAX] & ~1;
        if (!(voice.blockFlags & 0x02)) { // no Loop Repeat: End+Mute
          // End+Mute is ignored when the voice runs in noise mode.
          if (!noiseEnabled) this._forceOff(voice);
        }
      }
    }

    const volL = s16(voice.leftVolume.currentLevel);
    const volR = s16(voice.rightVolume.currentLevel);
    this._voiceOutLeft = applyVolume(volume, volL);
    this._voiceOutRight = applyVolume(volume, volR);
    this._voiceOutVolume = volume;
    tickSweep(voice.leftVolume);
    tickSweep(voice.rightVolume);
  }

  _updateNoise() {
    const level = this.noiseLevel & 0xffff;
    const shift = (this.spuCnt >> SPU_CNT.NOISE_SHIFT_SHIFT) & 0x0f;
    const step = 4 + ((this.spuCnt >> SPU_CNT.NOISE_STEP_SHIFT) & 3);
    this.noiseTimer -= step;
    const parity = ((level >> 15) ^ (level >> 12) ^ (level >> 11) ^ (level >> 10) ^ 1) & 1;
    if (this.noiseTimer < 0) {
      this.noiseLevel = ((level << 1) | parity) & 0xffff;
      const reload = 0x20000 >> shift;
      this.noiseTimer += reload;
      if (this.noiseTimer < 0) this.noiseTimer += reload;
    }
  }

  // -------------------------------------------------------------------------
  // Reverb.

  _reverbMemoryAddress(halfwordAddress) {
    const base = this.reverbBaseAddress;
    let offset = this.reverbCurrentAddress + (halfwordAddress & 0x3ffff);
    if (offset & 0x40000) offset += base;
    return ((offset & 0x3ffff) * 2) & SPU_RAM_MASK;
  }

  _reverbRead(address, offsetHalfwords = 0) {
    const hw = ((((address & 0xffff) << 2) + offsetHalfwords) >>> 0);
    const real = this._reverbMemoryAddress(hw);
    return s16(this.ram[real] | (this.ram[(real + 1) & SPU_RAM_MASK] << 8));
  }

  _reverbWrite(address, value) {
    const real = this._reverbMemoryAddress((address & 0xffff) << 2);
    const i1 = (real + 1) & SPU_RAM_MASK;
    const b0 = value & 0xff;
    const b1 = (value >>> 8) & 0xff;
    if (this.ram[real] === b0 && this.ram[i1] === b1) return;
    this.ram[real] = b0;
    this.ram[i1] = b1;
    this._bumpRam();
  }

  _reverbIiasm(insamp) {
    const alpha = s16(this.reverbRegisters[2]);
    if (alpha === -32768) return insamp === -32768 ? 0 : insamp * -65536;
    return insamp * (32768 - alpha);
  }

  _processReverb(leftIn, rightIn) {
    const rs = (i) => s16(this.reverbRegisters[i]);
    const regs = this.reverbRegisters;
    const down = this.reverbDownsample;
    const up = this.reverbUpsample;
    const pos = this.reverbResamplePosition;
    const masterEnable = (this.spuCnt & SPU_CNT.REVERB_MASTER_ENABLE) !== 0;

    down[0][pos] = down[0][pos | 0x40] = truncate16(leftIn);
    down[1][pos] = down[1][pos | 0x40] = truncate16(rightIn);

    let outL = 0;
    let outR = 0;
    const neg = (samp) => (samp === -32768 ? 0x7fff : -samp);

    if (pos & 1) {
      if (masterEnable) {
        const downsampled = [0, 0];
        const baseDown = (pos - 38) & 0x3f;
        for (let ch = 0; ch < 2; ch++) {
          let acc = 0;
          for (let k = 0; k < 39; k++) {
            acc += REVERB_39_COEFFICIENTS[k] * down[ch][baseDown + k];
          }
          downsampled[ch] = clamp16(acc >> 15);
        }

        for (let ch = 0; ch < 2; ch++) {
          const iirInputA = clamp16((((this._reverbRead(regs[16 + ch]) * rs(7)) >> 14)
            + ((downsampled[ch] * rs(30 + ch)) >> 14)) >> 1);
          const iirInputB = clamp16((((this._reverbRead(regs[24 + (ch ^ 1)]) * rs(7)) >> 14)
            + ((downsampled[ch] * rs(30 + ch)) >> 14)) >> 1);
          const iirA = clamp16((((iirInputA * rs(2)) >> 14)
            + (this._reverbIiasm(this._reverbRead(regs[10 + ch], -1)) >> 14)) >> 1);
          const iirB = clamp16((((iirInputB * rs(2)) >> 14)
            + (this._reverbIiasm(this._reverbRead(regs[18 + ch], -1)) >> 14)) >> 1);
          this._reverbWrite(regs[10 + ch], truncate16(iirA));
          this._reverbWrite(regs[18 + ch], truncate16(iirB));
        }
      }

      for (let ch = 0; ch < 2; ch++) {
        const acc = ((this._reverbRead(regs[12 + ch]) * rs(3)) >> 14)
          + ((this._reverbRead(regs[14 + ch]) * rs(4)) >> 14)
          + ((this._reverbRead(regs[20 + ch]) * rs(5)) >> 14)
          + ((this._reverbRead(regs[22 + ch]) * rs(6)) >> 14);
        const fbA = this._reverbRead((regs[26 + ch] - regs[0]) & 0xffff);
        const fbB = this._reverbRead((regs[28 + ch] - regs[1]) & 0xffff);
        const mda = clamp16((acc + ((fbA * neg(rs(8))) >> 14)) >> 1);
        const mdb = clamp16(fbA + ((((mda * rs(8)) >> 14) + ((fbB * neg(rs(9))) >> 14)) >> 1));
        const sample = truncate16(clamp16(fbB + ((mdb * rs(9)) >> 15)));
        up[ch][(pos >> 1) | 0x20] = sample;
        up[ch][pos >> 1] = sample;
        if (masterEnable) {
          this._reverbWrite(regs[26 + ch], truncate16(mda));
          this._reverbWrite(regs[28 + ch], truncate16(mdb));
        }
      }

      this.reverbCurrentAddress = (this.reverbCurrentAddress + 1) & 0x3ffff;
      if (this.reverbCurrentAddress === 0) this.reverbCurrentAddress = this.reverbBaseAddress;

      const base = (pos >> 1) - 19 & 0x1f;
      const out = [0, 0];
      for (let ch = 0; ch < 2; ch++) {
        const volume = ch === 0 ? this.reverbOutVolumes[0] : this.reverbOutVolumes[1];
        if (volume === 0) {
          out[ch] = 0;
          continue;
        }
        let acc = 0;
        for (let k = 0; k < 20; k++) {
          acc += SPU_REVERB_UPSAMPLE_COEFFICIENTS[k] * up[ch][base + k];
        }
        out[ch] = clamp16(acc >> 14);
      }
      outL = out[0];
      outR = out[1];
    } else {
      const idx = (((pos >> 1) - 19) & 0x1f) + 9;
      outL = up[0][idx];
      outR = up[1][idx];
    }

    this.reverbResamplePosition = (pos + 1) & 0x3f;

    outL = applyVolume(outL, this.reverbOutVolumes[0]);
    outR = applyVolume(outR, this.reverbOutVolumes[1]);
    this._reverbOutLeft = outL;
    this._reverbOutRight = outR;
  }

  // -------------------------------------------------------------------------
  // Mixing.

  _writeCaptureBuffers(cdLeft, cdRight, voice1, voice3) {
    const values = [clamp16(cdLeft), clamp16(cdRight), clamp16(voice1), clamp16(voice3)];
    const position = this.captureBufferPosition & 0x3ff;
    const irqByte = (this.irqAddress * 8) & SPU_RAM_MASK;
    let triggerable = this._irqTriggerable();
    for (let index = 0; index < 4; index++) {
      const ramAddress = (index * SPU_CAPTURE_BUFFER_BYTES + position) & SPU_RAM_MASK;
      this._writeRam16At(ramAddress, values[index] & 0xffff);
      if (triggerable && irqByte === ramAddress) {
        this._triggerIrq();
        triggerable = false;
      }
    }
    this.captureBufferPosition = (position + 2) & (SPU_CAPTURE_BUFFER_BYTES - 1);
  }

  _generateSample() {
    // Round 48: pull one CD audio input frame (CD-DA or XA) per 44.1 kHz cycle.
    let cdLeft = 0;
    let cdRight = 0;
    let cdSupplied = false;
    if (this.cdAudioSource) {
      const frame = this.cdAudioSource();
      if (frame) {
        cdLeft = s16(Number(frame[0]) || 0);
        cdRight = s16(Number(frame[1]) || 0);
        cdSupplied = true;
        this.cdAudioFramesSupplied++;
      }
    }
    // Direct volume writes take effect at the next 44.1 kHz cycle.
    for (let side = 0; side < 2; side++) {
      const sweep = this.mainVolumes[side];
      if (sweep.pendingDirect) {
        sweep.currentLevel = s16(sweep.pendingDirectLevel);
        sweep.pendingDirect = false;
        sweep.envelopeActive = false;
      }
    }
    for (const voice of this.voices) {
      for (const sweep of [voice.leftVolume, voice.rightVolume]) {
        if (sweep.pendingDirect) {
          sweep.currentLevel = s16(sweep.pendingDirectLevel);
          sweep.pendingDirect = false;
          sweep.envelopeActive = false;
        }
      }
    }

    let sumL = 0;
    let sumR = 0;
    let revInL = 0;
    let revInR = 0;
    let previousVoiceVolume = 0;
    let captureVoice1 = 0;
    let captureVoice3 = 0;
    const irq9Enabled = (this.spuCnt & SPU_CNT.ENABLE) !== 0 && (this.spuCnt & SPU_CNT.IRQ9_ENABLE) !== 0;
    const noiseMode = this.noiseModeRegister;
    const pitchMod = this.pitchModulationRegister & ~1;
    const reverbOn = this.reverbOnRegister;

    for (let index = 0; index < SPU_VOICE_COUNT; index++) {
      const voice = this.voices[index];
      if (voice.adsrPhase === SPU_ADSR_PHASE.OFF && !irq9Enabled) {
        previousVoiceVolume = 0;
        continue;
      }
      const noiseEnabled = ((noiseMode >>> index) & 1) !== 0;
      const pitchModEnabled = index > 0 && ((pitchMod >>> index) & 1) !== 0;
      this._sampleVoice(voice, index, noiseEnabled, pitchModEnabled, irq9Enabled, previousVoiceVolume);
      const outL = this._voiceOutLeft;
      const outR = this._voiceOutRight;
      const voiceVolume = this._voiceOutVolume;
      sumL += outL;
      sumR += outR;
      if ((reverbOn >>> index) & 1) {
        revInL += outL;
        revInR += outR;
      }
      if (index === 1) captureVoice1 = voiceVolume;
      if (index === 3) captureVoice3 = voiceVolume;
      previousVoiceVolume = voiceVolume;
    }

    const unmuted = (this.spuCnt & SPU_CNT.MUTE_N) !== 0;
    if (!unmuted) {
      sumL = 0;
      sumR = 0;
      revInL = 0;
      revInR = 0;
    }

    // Round 48 CD audio mixing: SPUCNT.CD_AUDIO_ENABLE gates the mix; the
    // CD input is not affected by SPU enable/mute (PSX-SPX ATTR note).
    const cdEnabled = (this.spuCnt & SPU_CNT.CD_AUDIO_ENABLE) !== 0;
    const cdOutL = cdEnabled ? applyCdAudioVolume(cdLeft, this.cdAudioVolumes[0]) : 0;
    const cdOutR = cdEnabled ? applyCdAudioVolume(cdRight, this.cdAudioVolumes[1]) : 0;
    if (cdEnabled && cdSupplied) this.cdAudioFramesMixed++;
    if (cdEnabled && (this.spuCnt & SPU_CNT.CD_AUDIO_REVERB) !== 0) {
      revInL += cdOutL;
      revInR += cdOutR;
    }

    this._updateNoise();

    const reverbInL = clamp16(revInL);
    const reverbInR = clamp16(revInR);
    this._processReverb(reverbInL, reverbInR);

    const mixedL = clamp16(sumL + this._reverbOutLeft);
    const mixedR = clamp16(sumR + this._reverbOutRight);
    const voiceOutL = s16(applyVolume(mixedL, s16(this.mainVolumes[0].currentLevel)));
    const voiceOutR = s16(applyVolume(mixedR, s16(this.mainVolumes[1].currentLevel)));
    const outL = clamp16(voiceOutL + cdOutL);
    const outR = clamp16(voiceOutR + cdOutR);

    this._pendingOutput.push(outL, outR);
    this.generatedFrames++;
    if (this._pendingOutput.length >= 2048) this.flushSamples();

    tickSweep(this.mainVolumes[0]);
    tickSweep(this.mainVolumes[1]);

    // PSX-SPX: capture buffers hold CD audio before SPU volume processing and
    // stay active even when CD output is disabled in SPUCNT.
    this._writeCaptureBuffers(cdLeft, cdRight, captureVoice1, captureVoice3);

    // KON/KOFF are latched and applied on every second output sample.
    if ((this.captureBufferPosition & 2) === 0 && (this.keyOffPending !== 0 || this.keyOnPending !== 0)) {
      let off = this.keyOffPending >>> 0;
      let on = this.keyOnPending >>> 0;
      this.keyOffPending = 0;
      this.keyOnPending = 0;
      for (let index = 0; index < SPU_VOICE_COUNT; index++) {
        if (off & 1) this._keyOff(this.voices[index]);
        off >>>= 1;
        if (on & 1) this._keyOn(this.voices[index]);
        on >>>= 1;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Save state (versioned PSX block, with legacy loading).

  saveState(options = {}) {
    const ramCache = options && options.ramCache;
    const ram = ramCache && ramCache.version === this.ramVersion && typeof ramCache.text === 'string'
      ? ramCache.text
      : bytesToBase64(this.ram);
    const voices = this.voices.map((voice) => ({
      currentAddress: voice.currentAddress & 0xffff,
      regs: Array.from(voice.regs, (value) => value & 0xffff),
      counter: voice.counter >>> 0,
      blockFlags: voice.blockFlags & 0xff,
      blockSamples: Array.from(voice.blockSamples, (value) => s16(value)),
      adpcmLastSamples: [s16(voice.adpcmLastSamples[0]), s16(voice.adpcmLastSamples[1])],
      leftVolume: serializeSweep(voice.leftVolume),
      rightVolume: serializeSweep(voice.rightVolume),
      adsrEnvelope: serializeEnvelope(voice.adsrEnvelope),
      adsrPhase: voice.adsrPhase,
      adsrTarget: s16(voice.adsrTarget),
      hasSamples: !!voice.hasSamples,
      ignoreLoopAddress: !!voice.ignoreLoopAddress,
      keyOnDelay: voice.keyOnDelay & 0xff,
    }));

    return {
      system: SPU_SAVE_STATE_SYSTEM,
      block: SPU_SAVE_STATE_BLOCK,
      version: SPU_SAVE_STATE_VERSION,
      state: {
        ram,
        cycles: this.cycles,
        sampleAccumulator: this.sampleAccumulator,
        transferAccumulator: this.transferAccumulator,
        generatedFrames: this.generatedFrames,
        spuCnt: this.spuCnt & 0xffff,
        irqAddress: this.irqAddress & 0xffff,
        irq9Flag: !!this.irq9Flag,
        fifo: this.fifo.slice(0, SPU_FIFO_HALFWORDS),
        fifoOverflowCount: this.fifoOverflowCount,
        ignoredDataWrites: this.ignoredDataWrites,
        ignored8BitWrites: this.ignored8BitWrites,
        ignored8BitOddWrites: this.ignored8BitOddWrites,
        ignoredRegisterWrites: this.ignoredRegisterWrites,
        transferAddressReg: this.transferAddressReg & 0xffff,
        transferAddress: this.transferAddress & SPU_RAM_MASK,
        transferControl: this.transferControl & 0xffff,
        mainVolumeRegisters: this.mainVolumeRegisters.map((value) => value & 0xffff),
        mainVolumes: this.mainVolumes.map(serializeSweep),
        reverbOutVolumes: this.reverbOutVolumes.map((value) => s16(value)),
        cdAudioVolumes: this.cdAudioVolumes.map((value) => s16(value)),
        externalVolumes: this.externalVolumes.map((value) => s16(value)),
        unusedDa0: this.unusedDa0 & 0xffff,
        unusedRegistersDbc: this.unusedRegistersDbc.map((value) => value & 0xffff),
        unusedRegistersE60: this.unusedRegistersE60.map((value) => value & 0xffff),
        keyOnRegister: this.keyOnRegister >>> 0,
        keyOffRegister: this.keyOffRegister >>> 0,
        keyOnPending: this.keyOnPending >>> 0,
        keyOffPending: this.keyOffPending >>> 0,
        pitchModulationRegister: this.pitchModulationRegister >>> 0,
        noiseModeRegister: this.noiseModeRegister >>> 0,
        reverbOnRegister: this.reverbOnRegister >>> 0,
        endxRegister: this.endxRegister >>> 0,
        noiseLevel: this.noiseLevel & 0xffff,
        noiseTimer: this.noiseTimer,
        reverbMBase: this.reverbMBase & 0xffff,
        reverbBaseAddress: this.reverbBaseAddress & 0x3ffff,
        reverbCurrentAddress: this.reverbCurrentAddress & 0x3ffff,
        reverbRegisters: this.reverbRegisters.map((value) => value & 0xffff),
        reverbDownsample: this.reverbDownsample.map((buffer) => Array.from(buffer, (value) => s16(value))),
        reverbUpsample: this.reverbUpsample.map((buffer) => Array.from(buffer, (value) => s16(value))),
        reverbResamplePosition: this.reverbResamplePosition & 0x3f,
        captureBufferPosition: this.captureBufferPosition & 0x3ff,
        cdAudioFramesSupplied: this.cdAudioFramesSupplied,
        cdAudioFramesMixed: this.cdAudioFramesMixed,
        voices,
      },
    };
  }

  /**
   * Load an SPU save-state block. Accepts the versioned PSX block
   * ({system:'PSX', block:'spu', version:1, state}), a raw state object, and
   * old (version 0 / missing version) partial states. Missing fields default
   * to the reset state, so old PSX states without an SPU block load silently.
   */
  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    let envelope = block;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== SPU_SAVE_STATE_BLOCK && blockName !== 'psx_spu' && blockName !== 'spu') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for SPU`);
    }
    const version = Number(envelope.version ?? 0);
    if (version > SPU_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported SPU save-state version ${version} (max ${SPU_SAVE_STATE_VERSION})`);
    }
    const state = envelope.state && typeof envelope.state === 'object' ? envelope.state : envelope;
    if (!state || typeof state !== 'object') return false;

    this._resetForLoad();

    // RAM can be base64 text (current and R1 legacy) or an array/Uint8Array.
    if (typeof state.ram === 'string') {
      base64ToBytes(normalizeBase64(state.ram), this.ram);
    } else if (typeof state.spuRam === 'string') {
      base64ToBytes(normalizeBase64(state.spuRam), this.ram);
    } else if (state.ram && typeof state.ram.length === 'number') {
      const count = Math.min(state.ram.length, SPU_RAM_SIZE);
      for (let i = 0; i < count; i++) this.ram[i] = Number(state.ram[i]) & 0xff;
    } else if (state.spuRam && typeof state.spuRam.length === 'number') {
      const count = Math.min(state.spuRam.length, SPU_RAM_SIZE);
      for (let i = 0; i < count; i++) this.ram[i] = Number(state.spuRam[i]) & 0xff;
    }
    this._bumpRam();

    const num = (value, fallback = 0) => (value === undefined || value === null ? fallback : Number(value));

    this.cycles = num(state.cycles, 0);
    this.sampleAccumulator = num(state.sampleAccumulator, 0);
    this.transferAccumulator = num(state.transferAccumulator, 0);
    this.generatedFrames = num(state.generatedFrames, 0);

    // Legacy aliases: spuControl/attr -> spuCnt, etc.
    this.spuCnt = num(state.spuCnt ?? state.spuControl ?? state.attr, 0) & 0xffff;
    this.irqAddress = num(state.irqAddress ?? state.irqa, 0) & 0xffff;
    this.irq9Flag = !!state.irq9Flag;
    this.transferAddressReg = num(state.transferAddressReg ?? state.tsa, 0) & 0xffff;
    this.transferAddress = num(state.transferAddress, (this.transferAddressReg * 8)) & SPU_RAM_MASK;
    this.transferControl = num(state.transferControl ?? state.ramCtrl, 0) & 0xffff;
    this.fifo = Array.isArray(state.fifo) ? state.fifo.slice(0, SPU_FIFO_HALFWORDS).map((v) => Number(v) & 0xffff) : [];
    this.fifoOverflowCount = num(state.fifoOverflowCount, 0);
    this.ignoredDataWrites = num(state.ignoredDataWrites, 0);
    this.ignored8BitWrites = num(state.ignored8BitWrites, 0);
    this.ignored8BitOddWrites = num(state.ignored8BitOddWrites, 0);
    this.ignoredRegisterWrites = num(state.ignoredRegisterWrites, 0);

    const mainRegs = Array.isArray(state.mainVolumeRegisters)
      ? state.mainVolumeRegisters
      : Array.isArray(state.mainVolume) ? state.mainVolume : [0, 0];
    for (let side = 0; side < 2; side++) {
      const register = num(mainRegs[side], 0) & 0xffff;
      this.mainVolumeRegisters[side] = register;
      if (Array.isArray(state.mainVolumes) && state.mainVolumes[side]) {
        deserializeSweep(this.mainVolumes[side], state.mainVolumes[side]);
      } else {
        // Legacy state only stores the register: seed the sweep as direct.
        resetSweepRegister(this.mainVolumes[side], register);
        if ((register & 0x8000) === 0) {
          this.mainVolumes[side].currentLevel = s16(this.mainVolumes[side].pendingDirectLevel);
          this.mainVolumes[side].pendingDirect = false;
        }
      }
    }

    const revOut = Array.isArray(state.reverbOutVolumes) ? state.reverbOutVolumes : [0, 0];
    this.reverbOutVolumes[0] = s16(num(revOut[0], 0) & 0xffff);
    this.reverbOutVolumes[1] = s16(num(revOut[1], 0) & 0xffff);
    const cdVol = Array.isArray(state.cdAudioVolumes) ? state.cdAudioVolumes : [0, 0];
    this.cdAudioVolumes[0] = s16(num(cdVol[0], 0) & 0xffff);
    this.cdAudioVolumes[1] = s16(num(cdVol[1], 0) & 0xffff);
    const extVol = Array.isArray(state.externalVolumes) ? state.externalVolumes : [0, 0];
    this.externalVolumes[0] = s16(num(extVol[0], 0) & 0xffff);
    this.externalVolumes[1] = s16(num(extVol[1], 0) & 0xffff);

    this.unusedDa0 = num(state.unusedDa0, 0) & 0xffff;
    if (Array.isArray(state.unusedRegistersDbc)) {
      this.unusedRegistersDbc[0] = num(state.unusedRegistersDbc[0], 0) & 0xffff;
      this.unusedRegistersDbc[1] = num(state.unusedRegistersDbc[1], 0) & 0xffff;
    }
    if (Array.isArray(state.unusedRegistersE60)) {
      for (let i = 0; i < 16 && i < state.unusedRegistersE60.length; i++) {
        this.unusedRegistersE60[i] = num(state.unusedRegistersE60[i], 0) & 0xffff;
      }
    }

    this.keyOnRegister = num(state.keyOnRegister, 0) >>> 0;
    this.keyOffRegister = num(state.keyOffRegister, 0) >>> 0;
    this.keyOnPending = num(state.keyOnPending, 0) >>> 0;
    this.keyOffPending = num(state.keyOffPending, 0) >>> 0;
    this.pitchModulationRegister = num(state.pitchModulationRegister ?? state.pmon, 0) >>> 0;
    this.noiseModeRegister = num(state.noiseModeRegister ?? state.non, 0) >>> 0;
    this.reverbOnRegister = num(state.reverbOnRegister ?? state.eon, 0) >>> 0;
    this.endxRegister = num(state.endxRegister ?? state.endx, 0) >>> 0;

    const flags = state.flags && typeof state.flags === 'object' ? state.flags : null;
    if (flags) {
      this.pitchModulationRegister = num(flags.pitchModulation, this.pitchModulationRegister) >>> 0;
      this.noiseModeRegister = num(flags.noise, this.noiseModeRegister) >>> 0;
      this.reverbOnRegister = num(flags.reverb, this.reverbOnRegister) >>> 0;
      this.endxRegister = num(flags.endx, this.endxRegister) >>> 0;
    }

    this.noiseLevel = num(state.noiseLevel, 1) & 0xffff;
    this.noiseTimer = num(state.noiseTimer, 0);

    this.reverbMBase = num(state.reverbMBase ?? state.mBase ?? state.esa, 0) & 0xffff;
    this.reverbBaseAddress = num(state.reverbBaseAddress, (this.reverbMBase << 2)) & 0x3ffff;
    this.reverbCurrentAddress = num(state.reverbCurrentAddress, this.reverbBaseAddress) & 0x3ffff;
    if (Array.isArray(state.reverbRegisters)) {
      for (let i = 0; i < SPU_REVERB_REGISTER_COUNT && i < state.reverbRegisters.length; i++) {
        this.reverbRegisters[i] = num(state.reverbRegisters[i], 0) & 0xffff;
      }
    } else if (Array.isArray(state.reverbRegs)) {
      for (let i = 0; i < SPU_REVERB_REGISTER_COUNT && i < state.reverbRegs.length; i++) {
        this.reverbRegisters[i] = num(state.reverbRegs[i], 0) & 0xffff;
      }
    }
    if (Array.isArray(state.reverbDownsample)) {
      for (let ch = 0; ch < 2; ch++) {
        const source = Array.isArray(state.reverbDownsample[ch]) ? state.reverbDownsample[ch] : [];
        for (let i = 0; i < 128 && i < source.length; i++) this.reverbDownsample[ch][i] = s16(num(source[i], 0));
      }
    }
    if (Array.isArray(state.reverbUpsample)) {
      for (let ch = 0; ch < 2; ch++) {
        const source = Array.isArray(state.reverbUpsample[ch]) ? state.reverbUpsample[ch] : [];
        for (let i = 0; i < 64 && i < source.length; i++) this.reverbUpsample[ch][i] = s16(num(source[i], 0));
      }
    }
    this.reverbResamplePosition = num(state.reverbResamplePosition, 0) & 0x3f;
    this.captureBufferPosition = num(state.captureBufferPosition, 0) & 0x3ff;
    this.cdAudioFramesSupplied = Math.max(0, Math.trunc(num(state.cdAudioFramesSupplied, 0)));
    this.cdAudioFramesMixed = Math.max(0, Math.trunc(num(state.cdAudioFramesMixed, 0)));

    const legacyVoiceRegs = Array.isArray(state.voiceRegisters)
      ? state.voiceRegisters
      : Array.isArray(state.voiceRegs) ? state.voiceRegs : null;

    if (Array.isArray(state.voices)) {
      for (let v = 0; v < SPU_VOICE_COUNT && v < state.voices.length; v++) {
        const source = state.voices[v];
        if (!source || typeof source !== 'object') continue;
        const voice = this.voices[v];
        voice.currentAddress = num(source.currentAddress, 0) & 0xffff;
        if (Array.isArray(source.regs)) {
          for (let r = 0; r < SPU_VOICE_REGISTER_COUNT && r < source.regs.length; r++) {
            voice.regs[r] = num(source.regs[r], 0) & 0xffff;
          }
        }
        voice.counter = num(source.counter, 0) >>> 0;
        voice.blockFlags = num(source.blockFlags, 0) & 0xff;
        if (Array.isArray(source.blockSamples)) {
          for (let i = 0; i < 31 && i < source.blockSamples.length; i++) {
            voice.blockSamples[i] = s16(num(source.blockSamples[i], 0));
          }
        }
        if (Array.isArray(source.adpcmLastSamples)) {
          voice.adpcmLastSamples[0] = s16(num(source.adpcmLastSamples[0], 0));
          voice.adpcmLastSamples[1] = s16(num(source.adpcmLastSamples[1], 0));
        }
        if (source.leftVolume) deserializeSweep(voice.leftVolume, source.leftVolume);
        else resetSweepRegister(voice.leftVolume, voice.regs[0]);
        if (source.rightVolume) deserializeSweep(voice.rightVolume, source.rightVolume);
        else resetSweepRegister(voice.rightVolume, voice.regs[1]);
        if (source.adsrEnvelope) deserializeEnvelope(voice.adsrEnvelope, source.adsrEnvelope);
        voice.adsrPhase = num(source.adsrPhase, 0) & 0xff;
        voice.adsrTarget = s16(num(source.adsrTarget, 0));
        voice.hasSamples = !!source.hasSamples;
        voice.ignoreLoopAddress = !!source.ignoreLoopAddress;
        voice.keyOnDelay = num(source.keyOnDelay, 0) & 0xff;
      }
    } else {
      // Legacy format: array of 24 voice register sets [VOLL, VOLR, ...].
      for (let v = 0; v < SPU_VOICE_COUNT; v++) {
        const regs = legacyVoiceRegs && Array.isArray(legacyVoiceRegs[v]) ? legacyVoiceRegs[v] : null;
        if (!regs) continue;
        const voice = this.voices[v];
        for (let r = 0; r < SPU_VOICE_REGISTER_COUNT && r < regs.length; r++) {
          voice.regs[r] = num(regs[r], 0) & 0xffff;
        }
        resetSweepRegister(voice.leftVolume, voice.regs[0]);
        resetSweepRegister(voice.rightVolume, voice.regs[1]);
        if ((voice.regs[0] & 0x8000) === 0) {
          voice.leftVolume.currentLevel = s16(voice.leftVolume.pendingDirectLevel);
          voice.leftVolume.pendingDirect = false;
        }
        if ((voice.regs[1] & 0x8000) === 0) {
          voice.rightVolume.currentLevel = s16(voice.rightVolume.pendingDirectLevel);
          voice.rightVolume.pendingDirect = false;
        }
      }
    }

    // Clear audio queues; callbacks stay installed.
    this._pendingOutput = [];
    this._outputQueue = [];
    this.droppedOutputSamples = 0;
    const line = !!this.irq9Flag;
    this.irqLine = line;
    if (this.onIrqLine) this.onIrqLine(line);
    return true;
  }

  _resetForLoad() {
    // Reset state but keep callbacks and output limits.
    this.ram.fill(0);
    this._bumpRam();
    this.spuCnt = 0;
    this.cycles = 0;
    this.sampleAccumulator = 0;
    this.transferAccumulator = 0;
    this.generatedFrames = 0;
    this.fifo = [];
    this.fifoOverflowCount = 0;
    this.ignoredDataWrites = 0;
    this.ignored8BitWrites = 0;
    this.ignored8BitOddWrites = 0;
    this.ignoredRegisterWrites = 0;
    this.mainVolumeRegisters = [0, 0];
    this.mainVolumes = [createSweep(), createSweep()];
    this.reverbOutVolumes = [0, 0];
    this.cdAudioVolumes = [0, 0];
    this.externalVolumes = [0, 0];
    this.unusedDa0 = 0;
    this.unusedRegistersDbc = [0, 0];
    this.unusedRegistersE60 = new Array(16).fill(0);
    this.keyOnRegister = 0;
    this.keyOffRegister = 0;
    this.keyOnPending = 0;
    this.keyOffPending = 0;
    this.pitchModulationRegister = 0;
    this.noiseModeRegister = 0;
    this.reverbOnRegister = 0;
    this.endxRegister = 0;
    this.noiseLevel = 1;
    this.noiseTimer = 0;
    this.irqAddress = 0;
    this.irq9Flag = false;
    this.transferAddressReg = 0;
    this.transferAddress = 0;
    this.transferControl = 0;
    this.reverbMBase = 0;
    this.reverbBaseAddress = 0;
    this.reverbCurrentAddress = 0;
    this.reverbRegisters = new Array(SPU_REVERB_REGISTER_COUNT).fill(0);
    this.reverbDownsample = [new Int16Array(128), new Int16Array(128)];
    this.reverbUpsample = [new Int16Array(64), new Int16Array(64)];
    this.reverbResamplePosition = 0;
    this.captureBufferPosition = 0;
    for (const voice of this.voices) {
      voice.currentAddress = 0;
      voice.regs.fill(0);
      voice.counter = 0;
      voice.blockFlags = 0;
      voice.blockSamples.fill(0);
      voice.adpcmLastSamples[0] = 0;
      voice.adpcmLastSamples[1] = 0;
      Object.assign(voice.leftVolume, createSweep());
      Object.assign(voice.rightVolume, createSweep());
      resetEnvelope(voice.adsrEnvelope, 0, 0, false, false, false);
      voice.adsrPhase = SPU_ADSR_PHASE.OFF;
      voice.adsrTarget = 0;
      voice.hasSamples = false;
      voice.ignoreLoopAddress = false;
      voice.keyOnDelay = 0;
    }
    this._pendingOutput = [];
    this._outputQueue = [];
    this.droppedOutputSamples = 0;
    this.cdAudioFramesSupplied = 0;
    this.cdAudioFramesMixed = 0;
  }
}

export { PsxSpu as Spu, PsxSpu as SPU };
export default PsxSpu;
