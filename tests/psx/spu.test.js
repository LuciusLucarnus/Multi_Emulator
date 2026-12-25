import test from 'node:test';
import assert from 'node:assert/strict';
import { PsxSystem } from '../../systems/psx/System.js';
import {
  PsxSpu,
  Spu,
  SPU,
  PSX_SPU_BASE,
  PSX_SPU_END,
  SPU_RAM_SIZE,
  SPU_SAMPLE_RATE,
  SPU_CPU_CYCLES_PER_SAMPLE,
  SPU_TRANSFER_CYCLES_PER_HALFWORD,
  SPU_FIFO_HALFWORDS,
  SPU_REGISTER,
  SPU_VOICE_REGISTER,
  SPU_CNT,
  SPU_STAT,
  SPU_ADSR_PHASE,
  SPU_GAUSSIAN_TABLE,
  SPU_REVERB_PRESETS,
  SPU_DEFAULT_REVERB_PRESET,
  SPU_SAVE_STATE_SYSTEM,
  SPU_SAVE_STATE_BLOCK,
  SPU_SAVE_STATE_VERSION,
} from '../../systems/psx/Spu.js';
import { R3000A_COP0, R3000A_STATUS } from '../../systems/psx/R3000A.js';
import { PSX_I_MASK, PSX_I_STAT } from '../../systems/psx/Interrupt.js';

const S = SPU_REGISTER;
const V = SPU_VOICE_REGISTER;

function makeBlock(header, flags, nibble) {
  const hw = [((header & 0xff) | ((flags & 0xff) << 8)) & 0xffff];
  const byte = ((nibble & 0x0f) << 4) | (nibble & 0x0f);
  for (let i = 0; i < 7; i++) hw.push((byte << 8) | byte);
  return hw;
}

function rampBlock(header, flags) {
  const pattern = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const bytes = [header & 0xff, flags & 0xff];
  for (let i = 0; i < 14; i++) bytes.push((pattern[(2 * i + 1) % 16] << 4) | pattern[(2 * i) % 16]);
  const hw = [];
  for (let i = 0; i < 16; i += 2) hw.push(bytes[i] | (bytes[i + 1] << 8));
  return hw;
}

function writeBlock(spu, byteAddress, halfwords) {
  for (let i = 0; i < halfwords.length; i++) spu.writeRam16((byteAddress + i * 2) & 0x7ffff, halfwords[i]);
}

function setupVoice(spu, voice, options = {}) {
  const base = voice * 0x10;
  const b = voice * 0x10;
  spu.write16(base + S.VOICE_BASE, options.volL ?? 0x3fff);
  spu.write16(base + 2, options.volR ?? 0x3fff);
  spu.write16(base + 4, options.pitch ?? 0x1000);
  spu.write16(base + 6, options.ssa ?? 0x0400);
  spu.write16(base + 8, options.adsr1 ?? 0x000f);
  spu.write16(base + 10, options.adsr2 ?? 0x1fc0);
  if (options.extra) {
    for (let i = 0; i < options.extra.length; i += 2) spu.write16(b + options.extra[i], options.extra[i + 1]);
  }
  return base;
}

function newSpu(options = {}) {
  const spu = new PsxSpu(options);
  spu.write16(S.MVOLL, 0x3fff);
  spu.write16(S.MVOLR, 0x3fff);
  spu.write16(S.SPUCNT, 0xc000);
  return spu;
}

function render(spu, frames) {
  return spu.renderFrames(frames);
}

function frameEnergy(samples) {
  let e = 0;
  for (const v of samples) e = Math.max(e, Math.abs(v));
  return e;
}

function sha256Samples(samples) {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('hex');
}

test('Round 42 SPU exports: constants, exact Gaussian table, presets and helper aliases', () => {
  assert.equal(PSX_SPU_BASE, 0x1f801c00);
  assert.equal(PSX_SPU_END, 0x1f801fff);
  assert.equal(SPU_RAM_SIZE, 0x80000);
  assert.equal(SPU_SAMPLE_RATE, 44100);
  assert.equal(SPU_CPU_CYCLES_PER_SAMPLE, 768);
  assert.equal(SPU_TRANSFER_CYCLES_PER_HALFWORD, 32);
  assert.equal(SPU_FIFO_HALFWORDS, 32);
  assert.equal(Spu, PsxSpu);
  assert.equal(SPU, PsxSpu);
  // 512-entry signed Gaussian table (PSX-SPX / DuckStation order).
  assert.equal(SPU_GAUSSIAN_TABLE.length, 512);
  for (let i = 0; i < 16; i++) assert.equal(SPU_GAUSSIAN_TABLE[i], -1, `gauss[${i}]`);
  assert.equal(SPU_GAUSSIAN_TABLE[255], 4807);
  assert.equal(SPU_GAUSSIAN_TABLE[256], 4871);
  assert.equal(SPU_GAUSSIAN_TABLE[511], 22963);
  // Paired taps stay near 32640 (sum of 4 gauss weights >> 15).
  for (const i of [0, 64, 128, 192, 255]) {
    const sum = SPU_GAUSSIAN_TABLE[255 - i] + SPU_GAUSSIAN_TABLE[511 - i]
      + SPU_GAUSSIAN_TABLE[256 + i] + SPU_GAUSSIAN_TABLE[i];
    assert.ok(Math.abs(sum - 32640) <= 2, `gauss sum at ${i}: ${sum}`);
  }
  // Presets: Room and Hall are required; Hall is the standard default.
  assert.equal(SPU_DEFAULT_REVERB_PRESET, 'Hall');
  assert.equal(SPU_REVERB_PRESETS.Room.required, true);
  assert.equal(SPU_REVERB_PRESETS.Hall.required, true);
  assert.equal(SPU_REVERB_PRESETS.Room.registers.length, 32);
  assert.equal(SPU_REVERB_PRESETS.Hall.registers.length, 32);
  assert.equal(SPU_REVERB_PRESETS.Room.size, 0x26c0);
  assert.equal(SPU_REVERB_PRESETS.Hall.size, 0xade0);
  assert.equal(SPU_REVERB_PRESETS.Room.esa, 0xfb28);
  assert.equal(SPU_REVERB_PRESETS.Hall.esa, 0xea44);
  assert.equal(Object.keys(SPU_REVERB_PRESETS).length, 10);
  for (const [name, preset] of Object.entries(SPU_REVERB_PRESETS)) {
    assert.equal(preset.name, name);
    assert.equal(preset.registers.length, 32);
    assert.equal(preset.esa, ((SPU_RAM_SIZE - preset.size) / 8) & 0xffff, `${name} ESA from work-area size`);
  }
  assert.equal(SPU_SAVE_STATE_SYSTEM, 'PSX');
  assert.equal(SPU_SAVE_STATE_BLOCK, 'spu');
  assert.equal(SPU_SAVE_STATE_VERSION, 1);
});

test('Round 42 SPU registers: bus decode, voice/global/reverb ranges, 8/16/32-bit access and readback', () => {
  const sys = new PsxSystem();
  const spu = sys.spu;
  assert.ok(sys.bus.findRegion(0x1f801c00, 1)?.name === 'spu');
  assert.ok(sys.bus.findRegion(0x1f801fff, 1)?.name === 'spu');
  // Voice registers through the system bus.
  for (let voice = 0; voice < 24; voice++) {
    const base = 0x1f801c00 + voice * 0x10;
    for (const [reg, value] of [[0, 0x1234 + voice], [1, 0x2345 + voice], [2, 0x3456 + voice], [3, 0x4567 + voice],
      [4, 0x5678 + voice], [5, 0x6789 + voice], [6, 0x789a + voice], [7, 0x89ab + voice]]) {
      sys.bus.write16(base + reg * 2, value);
      const expected = (reg === V.ENVX) ? value & 0xffff : (reg === V.LSAX ? value & 0xffff : value & 0xffff);
      assert.equal(sys.bus.read16(base + reg * 2), expected, `voice ${voice} reg ${reg}`);
    }
  }
  // 1F801D80h..1F801DFFh global/reverb registers through the bus.
  const base = 0x1f801c00;
  sys.bus.write16(base + S.MVOLL, 0x3fff);
  sys.bus.write16(base + S.MVOLR, 0x3ffe);
  assert.equal(sys.bus.read16(base + S.MVOLL), 0x3fff);
  assert.equal(sys.bus.read16(base + S.MVOLR), 0x3ffe);
  // All 32 reverb registers (including 1DE0h..1DFEh) read back what was written.
  for (let i = 0; i < 32; i++) {
    sys.bus.write16(0x1f801dc0 + i * 2, 0x1000 + i * 0x11);
    assert.equal(sys.bus.read16(0x1f801dc0 + i * 2), 0x1000 + i * 0x11, `reverb reg ${i}`);
  }
  // Unused DBC/DBE and E60-E7E readback; E80+ and unmapped high half read FFFFh.
  sys.bus.write16(base + S.UNUSED_DBC, 0x1122);
  sys.bus.write16(base + S.UNUSED_DBE, 0x3344);
  assert.equal(sys.bus.read16(base + S.UNUSED_DBC), 0x1122);
  assert.equal(sys.bus.read16(base + S.UNUSED_DBE), 0x3344);
  sys.bus.write16(base + S.UNUSED_E60, 0x5566);
  assert.equal(sys.bus.read16(base + S.UNUSED_E60), 0x5566);
  assert.equal(sys.bus.read16(base + 0x27e), 0x0000);
  assert.equal(sys.bus.read16(base + 0x280), 0xffff);
  assert.equal(sys.bus.read16(base + 0x3fe), 0xffff);
  // Current voice volumes 1E00h..1E5Eh reflect the live voice sweep levels.
  spu.write16(0x1e00, 0x4000);
  assert.equal(spu.read16(0x1e00), 0x4000);
  assert.equal(spu.read16(0x1e5e), 0); // voice 23 right initially 0
  // ENDX is read-only; KON/KOFF/PMON/NON/EON split into low/high words.
  sys.bus.write16(base + S.ENDX0, 0xffff);
  assert.equal(sys.bus.read16(base + S.ENDX0), 0);
  sys.bus.write16(base + S.KON0, 0x0005);
  sys.bus.write16(base + S.KON1, 0x0001);
  assert.equal(sys.bus.read16(base + S.KON0), 0x0005);
  assert.equal(sys.bus.read16(base + S.KON1), 0x0001);
  // 8-bit writes: even -> 16-bit write with zero upper byte, odd ignored (PSX-SPX).
  const bits = new PsxSpu();
  bits.write8(S.MVOLL, 0x34);
  assert.equal(bits.read16(S.MVOLL), 0x0034);
  bits.write8(S.MVOLL + 1, 0x12);
  assert.equal(bits.read16(S.MVOLL), 0x0034, 'odd 8-bit write ignored');
  assert.equal(bits.ignored8BitOddWrites, 1);
  assert.equal(bits.ignored8BitWrites, 2);
  bits.write8(S.MVOLR, 0x56);
  assert.equal(bits.read16(S.MVOLR), 0x0056);
  // 32-bit writes are split into two 16-bit writes.
  bits.write32(S.MVOLL, 0x11223344);
  assert.equal(bits.read16(S.MVOLL), 0x3344);
  assert.equal(bits.read16(S.MVOLR), 0x1122);
  // SPUCNT/STATX mode bits reflect the transfer mode immediately.
  bits.write16(S.SPUCNT, 0x8000 | SPU_CNT.TRANSFER_MANUAL_WRITE);
  assert.equal(bits.read16(S.SPUCNT), 0x8010);
  assert.equal(bits.read16(S.STATX) & SPU_STAT.MODE_MASK, 0x10);
  // Alias instances expose the same class.
  assert.ok(spu instanceof PsxSpu);
});

test('Round 42 SPU transfer FIFO: 32 halfwords, overflow, busy, 32-cycle timing and TSA readback', () => {
  const spu = new PsxSpu();
  spu.write16(S.SPUCNT, 0xc000);
  spu.write16(S.TSA, 0x0500); // byte 0x2800
  // FIFO writes while stopped are accepted; mode Manual Write drains over time.
  for (let i = 0; i < 40; i++) spu.write16(S.DATA, 0x1100 + i);
  assert.equal(spu.fifo.length, 32);
  assert.equal(spu.fifoOverflowCount, 8);
  assert.equal(spu.readRam16(0x2800), 0, 'not written before Manual Write mode');
  spu.write16(S.SPUCNT, 0x8000 | SPU_CNT.TRANSFER_MANUAL_WRITE);
  assert.ok((spu.read16(S.STATX) & SPU_STAT.TRANSFER_BUSY) !== 0, 'busy with FIFO loaded');
  assert.equal(spu.read16(S.STATX) & SPU_STAT.MODE_MASK, 0x10);
  spu.tick(SPU_TRANSFER_CYCLES_PER_HALFWORD * 31);
  assert.equal(spu.readRam16(0x2800), 0x1100);
  assert.equal(spu.readRam16(0x2800 + 30 * 2), 0x111e);
  assert.equal(spu.readRam16(0x2800 + 31 * 2), 0, 'last halfword not yet transferred');
  assert.ok((spu.read16(S.STATX) & SPU_STAT.TRANSFER_BUSY) !== 0);
  spu.tick(SPU_TRANSFER_CYCLES_PER_HALFWORD);
  assert.equal(spu.readRam16(0x2800 + 31 * 2), 0x111f);
  assert.equal(spu.read16(S.STATX) & SPU_STAT.TRANSFER_BUSY, 0, 'busy clears when FIFO empty');
  assert.equal(spu.transferAddress, 0x2800 + 32 * 2, 'internal transfer address advances');
  assert.equal(spu.read16(S.TSA), 0x0500, 'TSA register itself does not increment');
  // A stopped transfer reads FFFFh and writes are ignored in DMA Read mode.
  assert.equal(spu.read16(S.DATA), 0xffff);
  spu.write16(S.SPUCNT, 0x8000 | SPU_CNT.TRANSFER_DMA_READ);
  spu.write16(S.DATA, 0x1234);
  assert.equal(spu.ignoredDataWrites, 1);
  spu.write16(S.SPUCNT, 0xc000);
  // Stopping a Manual Write clears pending FIFO entries instead of writing them.
  spu.write16(S.TSA, 0x0600);
  spu.write16(S.DATA, 0xabcd);
  spu.write16(S.DATA, 0xabce);
  spu.write16(S.SPUCNT, 0x8010);
  spu.write16(S.SPUCNT, 0x8000);
  assert.equal(spu.fifo.length, 0);
  spu.tick(200);
  assert.equal(spu.readRam16(0x3000), 0);
});

test('Round 42 SPU DMA write/read transfer modes and STATX DMA-Request flags', () => {
  const spu = new PsxSpu();
  spu.write16(S.SPUCNT, 0xc000);
  spu.write16(S.TSA, 0x0520); // byte 0x2900
  spu.write16(S.SPUCNT, 0xc000 | SPU_CNT.TRANSFER_DMA_WRITE);
  let stat = spu.read16(S.STATX);
  assert.equal(stat & SPU_STAT.MODE_MASK, 0x20);
  assert.ok(stat & SPU_STAT.DMA_WRITE_REQUEST);
  assert.ok(stat & SPU_STAT.DMA_REQUEST);
  assert.equal(stat & SPU_STAT.DMA_READ_REQUEST, 0);
  for (let i = 0; i < 4; i++) spu.write16(S.DATA, 0xb001 + i);
  assert.ok((spu.read16(S.STATX) & SPU_STAT.TRANSFER_BUSY) !== 0);
  spu.tick(32 * 4);
  stat = spu.read16(S.STATX);
  assert.equal(stat & SPU_STAT.TRANSFER_BUSY, 0);
  assert.ok(stat & SPU_STAT.DMA_WRITE_REQUEST, 'request returns when FIFO is empty again');
  for (let i = 0; i < 4; i++) assert.equal(spu.readRam16(0x2900 + i * 2), 0xb001 + i);
  spu.write16(S.SPUCNT, 0xc000);
  // DMA read fills a 32-halfword FIFO from the current TSA and raises DMA Read Request.
  spu.write16(S.TSA, 0x0520);
  spu.write16(S.SPUCNT, 0xc000 | SPU_CNT.TRANSFER_DMA_READ);
  stat = spu.read16(S.STATX);
  assert.ok(stat & SPU_STAT.TRANSFER_BUSY, 'busy while FIFO is filling');
  assert.equal(stat & SPU_STAT.DMA_READ_REQUEST, 0);
  spu.tick(32 * 32);
  stat = spu.read16(S.STATX);
  assert.equal(stat & SPU_STAT.MODE_MASK, 0x30);
  assert.ok(stat & SPU_STAT.DMA_READ_REQUEST);
  assert.ok(stat & SPU_STAT.DMA_REQUEST);
  assert.equal(stat & SPU_STAT.TRANSFER_BUSY, 0, 'FIFO full ends busy');
  assert.equal(spu.fifo.length, 32);
  assert.equal(spu.read16(S.DATA), 0xb001);
  assert.equal(spu.read16(S.DATA), 0xb002);
  assert.equal(spu.read16(S.STATX) & SPU_STAT.DMA_READ_REQUEST, 0, 'request drops after pop');
  spu.tick(32);
  assert.equal(spu.read16(S.DATA), 0xb003);
  assert.equal(spu.read16(S.TSA), 0x0520);
  spu.write16(S.SPUCNT, 0xc000);
  assert.equal(spu.fifo.length, 0, 'stopping DMA read clears the read FIFO');
});

test('Round 42 SPU ADPCM decode: filters, reserved shifts and exact Gaussian interpolation', () => {
  const spu = new PsxSpu();
  const voice = spu.voices[0];
  // Filter 0, shift 0: nibble 1 -> 0x1000, nibble 8 -> -0x8000, nibble 15 -> -0x1000.
  const block = [0x0000 | 0x0000, 0x0000];
  const bytes = new Uint8Array(16);
  bytes[0] = 0x00; // shift 0, filter 0
  bytes[1] = 0x00;
  bytes[2] = 0x81; // low nibble 1, high nibble 8
  for (let i = 3; i < 16; i++) bytes[i] = 0xf1;
  spu._decodeBlock(voice, bytes);
  assert.equal(voice.blockSamples[3], 0x1000);
  assert.equal(voice.blockSamples[4], -0x8000);
  assert.equal(voice.blockSamples[5], 0x1000);
  assert.equal(voice.blockSamples[6], -0x1000);
  assert.equal(voice.blockSamples[30], -0x1000);
  // Shift 1 halves the decoded magnitude.
  bytes[0] = 0x01;
  spu._decodeBlock(voice, bytes);
  assert.equal(voice.blockSamples[3], 0x0800);
  assert.equal(voice.blockSamples[4], -0x4000);
  // Reserved shifts 13..15 act like shift 9 (DuckStation / psx-spx model).
  for (const shift of [13, 14, 15]) {
    bytes[0] = shift;
    spu._decodeBlock(voice, bytes);
    assert.equal(voice.blockSamples[3], 0x1000 >> 9, `shift ${shift}`);
    assert.equal(voice.blockSamples[4], (-0x8000) >> 9, `shift ${shift} negative`);
  }
  // Filter 1 (PSX-SPX table +60/-52) through the general path.
  for (let i = 0; i < 31; i++) voice.blockSamples[i] = 0;
  voice.adpcmLastSamples = [0, 0];
  bytes[0] = 0x10; // filter 1, shift 0
  bytes[2] = 0x11;
  bytes[3] = 0x00;
  spu._decodeBlock(voice, bytes);
  const first = 0x1000;
  const second = 0x1000 + ((first * 60) >> 6);
  assert.equal(voice.blockSamples[3], first);
  assert.equal(voice.blockSamples[4], second);
  assert.equal(voice.adpcmLastSamples[0], voice.blockSamples[30]);
  // Gaussian interpolation uses the exact table coefficients, summed then >>15.
  const samples = [100, -200, 300, -400, 500];
  for (let i = 0; i < 5; i++) voice.blockSamples[i] = samples[i];
  const i = 0x80;
  const counter = (0 << 12) | (i << 4);
  voice.counter = counter;
  const oldest = samples[0];
  const older = samples[1];
  const old = samples[2];
  const newest = samples[3];
  const expected = (oldest * SPU_GAUSSIAN_TABLE[0x0ff - i] + older * SPU_GAUSSIAN_TABLE[0x1ff - i]
    + old * SPU_GAUSSIAN_TABLE[0x100 + i] + newest * SPU_GAUSSIAN_TABLE[i]) >> 15;
  assert.equal(spu._interpolate(voice), expected);
  // A constant non-zero sample stays constant after the interpolation history settles.
  const spu2 = newSpu();
  writeBlock(spu2, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(spu2, 0, { ssa: 0x0400 });
  spu2.write16(S.KON0, 1);
  spu2.tick(20 * 768);
  const out = spu2.drainSamples();
  assert.ok(frameEnergy(out) > 0);
  const lastFrame = out.slice(-2);
  assert.ok(Math.abs(lastFrame[0] - lastFrame[1]) <= 1, 'constant sample in both channels');
});

test('Round 42 SPU ADSR: attack/decay/sustain/release trace and FFFFh one-sample underflow', () => {
  const spu = newSpu();
  writeBlock(spu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(spu, 0, { ssa: 0x0400 });
  spu.write16(S.KON0, 0x0001);
  const trace = [];
  for (let f = 0; f < 14; f++) {
    spu.tick(768);
    trace.push(spu.voices[0].regs[V.ENVX] & 0xffff);
  }
  // KON is latched every second sample plus 4-sample delay: 0..5 silent, then
  // 3800h, 7000h, 7FFFh attack, then decay to 3FFFh (sustain level 15, decay shift 0).
  assert.deepEqual(trace.slice(0, 6), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(trace.slice(6, 10), [0x3800, 0x7000, 0x7fff, 0x3fff]);
  assert.equal(spu.voices[0].adsrPhase, SPU_ADSR_PHASE.SUSTAIN);
  assert.deepEqual(trace.slice(10), [0x3fff, 0x3fff, 0x3fff, 0x3fff], 'sustain rate 7Fh freezes');
  // Key Off -> Release; hardware trace 3FFFh -> FFFFh (one sample) -> 0000h.
  spu.write16(S.KOFF0, 0x0001);
  const rel = [];
  for (let f = 0; f < 5; f++) {
    spu.tick(768);
    rel.push({ env: spu.voices[0].regs[V.ENVX] & 0xffff, phase: spu.voices[0].adsrPhase });
  }
  assert.equal(rel[0].env, 0x3fff);
  assert.equal(rel[0].phase, SPU_ADSR_PHASE.SUSTAIN);
  assert.equal(rel[1].env, 0x3fff, 'KOFF is latched at the next every-second-sample boundary');
  assert.equal(rel[1].phase, SPU_ADSR_PHASE.RELEASE);
  assert.equal(rel[2].env, 0xffff, 'release underflow shows FFFFh for exactly one sample');
  assert.equal(rel[2].phase, SPU_ADSR_PHASE.RELEASE);
  assert.equal(rel[3].env, 0x0000);
  assert.equal(rel[3].phase, SPU_ADSR_PHASE.OFF);
  assert.equal(rel[4].env, 0);
  // Negative: an unkeyed voice stays Off with ENVX 0; KOFF on an Off voice is ignored.
  spu.write16(S.KOFF0, 0x0002);
  spu.tick(768);
  assert.equal(spu.voices[1].adsrPhase, SPU_ADSR_PHASE.OFF);
  assert.equal(spu.voices[1].regs[V.ENVX], 0);
});

test('Round 42 SPU ADSR: exponential attack, exponential decay and sustain rate modes', () => {
  // Exponential attack (rate 0x10, exp bit 0x8000) reaches 7FFFh slower than linear.
  const expSpu = newSpu();
  writeBlock(expSpu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(expSpu, 0, { ssa: 0x0400, adsr1: 0x800f, adsr2: 0x1fc0 });
  expSpu.write16(S.KON0, 1);
  const levels = [];
  let sawMax = false;
  for (let f = 0; f < 20; f++) {
    expSpu.tick(768);
    levels.push(expSpu.voices[0].regs[V.ENVX] & 0xffff);
    if (levels[levels.length - 1] === 0x7fff) sawMax = true;
  }
  assert.ok(sawMax, 'exponential attack reaches 7FFFh');
  assert.ok(levels.includes(0x7e00), 'exponential attack slows above 6000h (step 3800h -> 0E00h)');
  assert.equal(expSpu.voices[0].adsrPhase, SPU_ADSR_PHASE.SUSTAIN);
  for (let i = 1; i < levels.length; i++) {
    const prev = levels[i - 1];
    const cur = levels[i];
    if (prev !== 0x3fff && cur !== 0x3fff) assert.ok(cur >= prev, 'monotonic increase during attack');
  }
  // Exponential decay to sustain level 0 (target 0800h): steps shrink by level/32768.
  const decSpu = newSpu();
  writeBlock(decSpu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(decSpu, 0, { ssa: 0x0400, adsr1: 0x0000, adsr2: 0x1fc0 });
  decSpu.write16(S.KON0, 1);
  const decayLevels = [];
  for (let f = 0; f < 30; f++) {
    decSpu.tick(768);
    if (decSpu.voices[0].adsrPhase === SPU_ADSR_PHASE.DECAY) {
      decayLevels.push(decSpu.voices[0].regs[V.ENVX] & 0xffff);
    }
  }
  assert.equal(decSpu.voices[0].adsrPhase, SPU_ADSR_PHASE.SUSTAIN);
  // Attack reaches 7FFFh in the same frame that enters Decay; exponential
  // steps halve the remaining level each tick until 07FFh < target 0800h.
  assert.deepEqual(decayLevels.slice(0, 4), [0x7fff, 0x3fff, 0x1fff, 0x0fff]);
  assert.equal(decSpu.voices[0].regs[V.ENVX] & 0xffff, 0x07ff, 'sustain freeze holds 07FFh');
  // Sustain decreasing linear from 07FFh moves down and reaches Off when phase changes?
  // Sustain only changes on register write; ending Sustain requires Key Off.
  decSpu.write16(S.KOFF0, 1);
  decSpu.tick(2 * 768);
  assert.equal(decSpu.voices[0].adsrPhase, SPU_ADSR_PHASE.RELEASE);
  // Rate 0x7F attack never ticks (all bits set special case).
  const frozen = newSpu();
  writeBlock(frozen, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(frozen, 0, { ssa: 0x0400, adsr1: 0x7f00 | 0x000f, adsr2: 0x1fc0 });
  frozen.write16(S.KON0, 1);
  frozen.tick(20 * 768);
  assert.equal(frozen.voices[0].regs[V.ENVX], 0);
  assert.equal(frozen.voices[0].adsrPhase, SPU_ADSR_PHASE.ATTACK);
});

test('Round 42 SPU volume sweep: direct half/full volumes, linear sweep, phase inversion and current-level registers', () => {
  const spu = new PsxSpu();
  // Direct volume write takes effect at the next 44.1 kHz cycle; current level doubles.
  spu.write16(0, 0x3fff);
  spu.write16(2, 0x2000);
  assert.equal(spu.read16(0x1e00), 0, 'not applied before sample tick');
  spu.tick(768);
  assert.equal(spu.voices[0].leftVolume.currentLevel, 0x7ffe);
  assert.equal(spu.voices[0].rightVolume.currentLevel, 0x4000);
  assert.equal(spu.read16(0x1e00), 0x7ffe);
  assert.equal(spu.read16(0x1e02), 0x4000);
  // Helper: activate one voice (so its volume sweep ticks) with a direct volume.
  function activeVoice(volL) {
    const v = newSpu();
    writeBlock(v, 0x2000, makeBlock(0x00, 0x07, 0x11));
    setupVoice(v, 0, { ssa: 0x0400, volL, volR: volL });
    v.write16(S.KON0, 1);
    v.tick(10 * 768);
    return v;
  }
  // Linear increasing sweep rate 0 from 0: 0 -> 3800 -> 7000 -> 7FFF, then stops.
  const sweep = activeVoice(0x0000);
  sweep.write16(0, 0x8000);
  const levels = [];
  for (let i = 0; i < 6; i++) {
    sweep.tick(768);
    levels.push(sweep.voices[0].leftVolume.currentLevel & 0xffff);
  }
  assert.deepEqual(levels.slice(0, 4), [0x3800, 0x7000, 0x7fff, 0x7fff]);
  assert.equal(sweep.voices[0].leftVolume.envelopeActive, false);
  // Linear decreasing sweep from direct 3FFFh (level 7FFEh) goes down.
  const down = activeVoice(0x3fff);
  down.write16(0, 0x8000 | 0x2000 | 0x0000); // sweep, decreasing, linear, rate 0
  down.tick(768);
  assert.ok(down.voices[0].leftVolume.currentLevel < 0x7ffe);
  // Phase-negative sweep ends negative instead of clamping at zero.
  const inv = activeVoice(0x0000);
  inv.write16(0, 0x8000 | 0x1000 | 0x0000); // sweep, phase invert, linear, rate 0
  for (let i = 0; i < 6; i++) inv.tick(768);
  assert.ok(inv.voices[0].leftVolume.currentLevel < 0, 'phase-inverted sweep reaches negative volume');
  assert.ok(inv.voices[0].leftVolume.currentLevel >= -0x8000);
  // Main volume register uses the same sweep engine (MVOLXL/MVOLXR readback).
  const main = new PsxSpu();
  main.write16(S.MVOLL, 0x3fff);
  main.write16(S.MVOLR, 0x1000);
  main.tick(768);
  assert.equal(main.read16(S.MVOLXL), 0x7ffe);
  assert.equal(main.read16(S.MVOLXR), 0x2000);
  // Main volume sweep from 0: 0 -> 3800 -> 7000 -> 7FFF.
  const mainSweep = new PsxSpu();
  mainSweep.write16(S.MVOLL, 0x8000);
  mainSweep.tick(768);
  assert.equal(mainSweep.read16(S.MVOLXL), 0x3800);
  mainSweep.tick(768);
  assert.equal(mainSweep.read16(S.MVOLXL), 0x7000);
  mainSweep.tick(768);
  assert.equal(mainSweep.read16(S.MVOLXL), 0x7fff);
});

test('Round 42 SPU key on/off, loop flags, ENDX, LSAX and End+Mute', () => {
  const spu = newSpu();
  // A: loop start + loop end + repeat; B: loop start + loop end (End+Mute); C: plain.
  writeBlock(spu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  writeBlock(spu, 0x2010, makeBlock(0x00, 0x05, 0x22));
  writeBlock(spu, 0x2020, makeBlock(0x00, 0x00, 0x33));
  setupVoice(spu, 0, { ssa: 0x0400 });
  setupVoice(spu, 1, { ssa: 0x0402 });
  setupVoice(spu, 2, { ssa: 0x0404 });
  spu.write16(S.KON0, 0x0003); // voices 0 and 1
  spu.tick(70 * 768);
  const endx = spu.read16(S.ENDX0);
  assert.ok(endx & 0x0001, 'voice 0 loop end sets ENDX.0');
  assert.ok(endx & 0x0002, 'voice 1 End+Mute sets ENDX.1');
  assert.equal(endx & 0x0004, 0, 'unkeyed voice 2 has ENDX.2 clear');
  assert.equal(spu.read16(S.ENDX1), 0);
  assert.equal(spu.voices[0].regs[V.LSAX], 0x0400, 'loop-start flag updates repeat address');
  assert.equal(spu.voices[1].regs[V.LSAX], 0x0402);
  assert.equal(spu.voices[0].currentAddress, 0x0400, 'repeat loop wraps to LSAX');
  assert.notEqual(spu.voices[0].adsrPhase, SPU_ADSR_PHASE.OFF, 'loop+repeat keeps the voice on');
  assert.equal(spu.voices[0].regs[V.ENVX] & 0xffff, 0x3fff);
  assert.equal(spu.voices[1].adsrPhase, SPU_ADSR_PHASE.OFF, 'End+Mute stops voice 1');
  assert.equal(spu.voices[1].regs[V.ENVX], 0);
  assert.equal(spu.voices[2].adsrPhase, SPU_ADSR_PHASE.OFF, 'unkeyed voice 2 stays off');
  // End+Mute + Loop Start sets repeat address to LSAX as well (0x0402).
  assert.equal(spu.voices[1].currentAddress, 0x0402);
  // Key On on a running voice retriggers: ENVX resets to 0 then attacks again, ENDX clears.
  spu.write16(S.KON0, 0x0001);
  spu.tick(4 * 768);
  assert.equal(spu.read16(S.ENDX0) & 0x0001, 0, 'ENDX.0 cleared by retrigger');
  assert.ok([SPU_ADSR_PHASE.ATTACK, SPU_ADSR_PHASE.DECAY].includes(spu.voices[0].adsrPhase));
  spu.tick(40 * 768);
  assert.ok(spu.read16(S.ENDX0) & 0x0001, 'ENDX.0 set again after the looped block');
  assert.equal(spu.voices[0].regs[V.ENVX] & 0xffff, 0x3fff);
  // Negative: End+Mute is ignored when the voice runs in noise mode.
  const noise = newSpu();
  writeBlock(noise, 0x2000, makeBlock(0x00, 0x01, 0x11)); // loop end, no repeat, no loop start
  setupVoice(noise, 0, { ssa: 0x0400 });
  noise.write16(S.NON0, 0x0001);
  noise.write16(S.KON0, 1);
  noise.tick(50 * 768);
  assert.ok(noise.read16(S.ENDX0) & 0x0001, 'noise voice still sets ENDX');
  assert.notEqual(noise.voices[0].adsrPhase, SPU_ADSR_PHASE.OFF, 'End+Mute ignored in noise mode');
  // Disabling the SPU forces every voice off and drops pending KON/KOFF.
  spu.write16(S.KON0, 0x0004);
  spu.write16(S.SPUCNT, 0x4000);
  assert.equal(spu.voices[0].adsrPhase, SPU_ADSR_PHASE.OFF);
  assert.equal(spu.voices[0].regs[V.ENVX], 0);
  assert.equal(spu.voices[2].adsrPhase, SPU_ADSR_PHASE.OFF);
  spu.tick(4 * 768);
  assert.equal(spu.voices[2].adsrPhase, SPU_ADSR_PHASE.OFF, 'KON dropped while disabled');
});

test('Round 42 SPU noise generator: LFSR formula, step/shift clocking and noise voice output', () => {
  // Exact PSX-SPX noise timer/LFSR simulation for a few clock settings.
  for (const [step, shift] of [[3, 15], [0, 8], [2, 12]]) {
    const spu = new PsxSpu();
    const noiseStep = 4 + step;
    spu.write16(S.SPUCNT, 0xc000 | (step << 8) | (shift << 10));
    let level = 1;
    let timer = 0;
    const reload = 0x20000 >> shift;
    for (let f = 0; f < 80; f++) {
      spu.tick(768);
      timer -= noiseStep;
      const parity = (((level >> 15) ^ (level >> 12) ^ (level >> 11) ^ (level >> 10) ^ 1) & 1);
      if (timer < 0) {
        level = ((level << 1) | parity) & 0xffff;
        timer += reload;
        if (timer < 0) timer += reload;
      }
      assert.equal(spu.noiseLevel, level, `step ${step} shift ${shift} frame ${f}`);
    }
  }
  // Noise ignores ADPCM data/pitch and uses the same LFSR for all noise voices.
  const spu = newSpu();
  writeBlock(spu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  writeBlock(spu, 0x2010, makeBlock(0x00, 0x07, 0x77));
  setupVoice(spu, 1, { ssa: 0x0400, pitch: 0x1000 });
  setupVoice(spu, 3, { ssa: 0x0402, pitch: 0x2000 });
  spu.write16(S.SPUCNT, 0xc000 | (3 << 8) | (15 << 10));
  spu.write16(S.NON0, 0x000a); // voices 1 and 3 noise
  spu.write16(S.KON0, 0x000a);
  spu.tick(40 * 768);
  // Capture buffer voice 1 at byte 0x800 and voice 3 at 0xC00, both ADSR-scaled.
  let nonzero = 0;
  let maxDiff = 0;
  for (let i = 0; i < 8; i++) {
    const a = spu.readRam16(0x800 + 0x40 + i * 2);
    const b = spu.readRam16(0xc00 + 0x40 + i * 2);
    if (a !== 0) nonzero++;
    maxDiff = Math.max(maxDiff, Math.abs(a - b));
  }
  assert.equal(nonzero, 8, 'noise voices produce non-zero captured samples');
  assert.equal(maxDiff, 0, 'both noise voices share the same LFSR sequence despite different ADPCM/pitch');
  // Negative: with NON clear the two voices differ (ADPCM nibbles 1 vs 7).
  const pitched = newSpu();
  writeBlock(pitched, 0x2000, makeBlock(0x00, 0x07, 0x11));
  writeBlock(pitched, 0x2010, makeBlock(0x00, 0x07, 0x77));
  setupVoice(pitched, 1, { ssa: 0x0400, pitch: 0x1000 });
  setupVoice(pitched, 3, { ssa: 0x0402, pitch: 0x2000 });
  pitched.write16(S.KON0, 0x000a);
  pitched.tick(40 * 768);
  let diff = 0;
  for (let i = 0; i < 4; i++) {
    const a = pitched.readRam16(0x800 + 0x40 + i * 2);
    const b = pitched.readRam16(0xc00 + 0x40 + i * 2);
    if (a !== b) diff++;
  }
  assert.ok(diff > 0, 'ADPCM voices with different data do not share noise output');
});

test('Round 42 SPU pitch and pitch modulation: step scaling, voice 0 ignored and 3FFFh cap', () => {
  const spu = newSpu();
  writeBlock(spu, 0x2000, rampBlock(0x00, 0x07));
  setupVoice(spu, 0, { ssa: 0x0400, pitch: 0x1000 });
  setupVoice(spu, 1, { ssa: 0x0400, pitch: 0x1000 });
  setupVoice(spu, 3, { ssa: 0x0400, pitch: 0x1000 });
  spu.write16(S.PMON0, 0x0002); // voice 1 modulated by voice 0
  spu.write16(S.KON0, 0x000b); // voices 0, 1, 3
  spu.tick(15 * 768);
  // voice 1 and voice 3 start at the same address/counter; voice 0's positive
  // volume raises voice 1's step above pitch 1000h.
  assert.ok(spu.voices[1].counter > spu.voices[3].counter, 'PMON speeds up voice 1');
  assert.ok(spu.voices[3].counter > (10 << 12), 'voice 3 advances at pitch 1000h');
  // Voice 0 cannot be pitch-modulated (PMON bit 0 is ignored): compare against
  // a fresh voice 0 at the same pitch without PMON.
  const plain = newSpu();
  writeBlock(plain, 0x2000, rampBlock(0x00, 0x07));
  setupVoice(plain, 0, { ssa: 0x0400, pitch: 0x1000 });
  plain.write16(S.KON0, 0x0001);
  plain.tick(15 * 768);
  assert.equal(spu.voices[0].counter, plain.voices[0].counter, 'PMON bit 0 has no effect');
  // Negative previous volume slows the modulated voice below its base pitch.
  const neg = newSpu();
  writeBlock(neg, 0x2000, makeBlock(0x00, 0x07, 0x88)); // negative sample -8000h
  setupVoice(neg, 0, { ssa: 0x0400, pitch: 0x1000 });
  setupVoice(neg, 1, { ssa: 0x0400, pitch: 0x1000 });
  setupVoice(neg, 3, { ssa: 0x0400, pitch: 0x1000 });
  neg.write16(S.PMON0, 0x0002);
  neg.write16(S.KON0, 0x000b);
  neg.tick(15 * 768);
  assert.ok(neg.voices[1].counter < neg.voices[3].counter, 'negative volume lowers modulated step');
  // Pitch values above 3FFFh are capped (pitch 7FFFh behaves like 3FFFh).
  const cap = newSpu();
  writeBlock(cap, 0x2000, rampBlock(0x00, 0x07));
  setupVoice(cap, 0, { ssa: 0x0400, pitch: 0x7fff });
  setupVoice(cap, 1, { ssa: 0x0400, pitch: 0x3fff });
  cap.write16(S.KON0, 0x0003);
  cap.tick(10 * 768);
  assert.equal(cap.voices[0].counter, cap.voices[1].counter, 'pitch cap 3FFFh');
  // Step never exceeds 3FFFh per sample in noise-free playback.
  assert.ok(cap.voices[0].counter > 0);
});

test('Round 42 SPU reverb: all PSX-SPX presets, ESA/work-area, register map and Room/Hall tails', () => {
  const spu = new PsxSpu();
  assert.equal(spu.getReverbPresetName(), 'Custom', 'power-on reverb registers are all zero');
  spu.applyReverbPreset('Off');
  assert.equal(spu.getReverbPresetName(), 'Off');
  assert.equal(spu.read16(S.ESA), 0xfffe);
  spu.applyReverbPreset();
  assert.equal(spu.getReverbPresetName(), 'Hall');
  assert.equal(spu.read16(S.ESA), 0xea44);
  assert.equal(spu.reverbWorkAreaSize, 0xade0);
  assert.equal(spu.reverbBaseByteAddress, 0x75220);
  spu.applyReverbPreset('Room');
  assert.equal(spu.getReverbPresetName(), 'Room');
  assert.equal(spu.read16(S.ESA), 0xfb28);
  assert.equal(spu.reverbWorkAreaSize, 0x26c0);
  assert.equal(spu.reverbBaseByteAddress, 0x80000 - 0x26c0);
  for (const [name, preset] of Object.entries(SPU_REVERB_PRESETS)) {
    spu.applyReverbPreset(name);
    assert.equal(spu.getReverbPresetName(), name);
    assert.equal(spu.reverbMBase, preset.esa);
    for (let i = 0; i < 32; i++) {
      assert.equal(spu.reverbRegisters[i], preset.registers[i], `${name} reg ${i}`);
    }
  }
  assert.throws(() => spu.applyReverbPreset('No Such Preset'), /Unknown SPU reverb preset/);
  // Writing ESA through the register map updates base/current address and size.
  spu.write16(S.ESA, 0xf000);
  assert.equal(spu.reverbMBase, 0xf000);
  assert.equal(spu.reverbBaseAddress, (0xf000 << 2) & 0x3ffff);
  assert.equal(spu.reverbCurrentAddress, spu.reverbBaseAddress);
  assert.equal(spu.reverbWorkAreaSize, 0x80000 - 0xf000 * 8);
  assert.equal(spu.getReverbPresetName(), 'Custom');
  // Reverb register 30/31 live at 1F801DFCh/1DFEh and are not voice volume aliases.
  spu.write16(0x1dc0 + 30 * 2, 0x8000);
  spu.write16(0x1dc0 + 31 * 2, 0x7fff);
  assert.equal(spu.read16(0x1dfc), 0x8000);
  assert.equal(spu.read16(0x1dfe), 0x7fff);
  assert.equal(spu.read16(0x1e00), 0, '1E00h remains the current voice volume register');

  function runImpulse(presetName, { evol = 0x3fff, master = true, eon = true, warmup = 1900 } = {}) {
    const s = newSpu();
    s.applyReverbPreset(presetName);
    s.write16(S.EVOLL, evol);
    s.write16(S.EVOLR, evol);
    s.write16(S.EON0, eon ? 0x0001 : 0);
    s.write16(S.SPUCNT, 0xc000 | (master ? SPU_CNT.REVERB_MASTER_ENABLE : 0));
    writeBlock(s, 0x2000, makeBlock(0x00, 0x05, 0x77)); // End+Mute after one block
    setupVoice(s, 0, { ssa: 0x0400 });
    s.write16(S.KON0, 0x0001);
    s.tick(78 * 768);
    assert.equal(s.voices[0].adsrPhase, SPU_ADSR_PHASE.OFF);
    s.drainSamples();
    // The reverb output is an echo train; warm up into the first tail burst.
    s.tick(warmup * 768);
    s.drainSamples();
    return s.renderFrames(300);
  }
  const hall = runImpulse('Hall');
  const room = runImpulse('Room');
  assert.equal(hall.length, 600);
  assert.equal(room.length, 600);
  assert.ok(frameEnergy(hall) > 100, 'Hall tail is audible in the 300-frame window');
  assert.ok(frameEnergy(room) > 100, 'Room tail is audible in the 300-frame window');
  const hallHash = sha256Samples(hall);
  const roomHash = sha256Samples(room);
  assert.notEqual(hallHash, roomHash, 'Room and Hall produce different tails');
  assert.equal(hallHash, sha256Samples(runImpulse('Hall')), 'reverb tail is deterministic');
  // Negative controls: zero EVOL, EON clear or reverb master disabled silence the tail.
  assert.equal(frameEnergy(runImpulse('Hall', { evol: 0 })), 0, 'EVOL=0 silences the tail');
  assert.equal(frameEnergy(runImpulse('Hall', { eon: false })), 0, 'EON=0 sends no voice into reverb');
  assert.equal(frameEnergy(runImpulse('Hall', { master: false })), 0, 'reverb master bit off');
  // Work area respects ESA: bytes below the Hall base address must not be touched.
  const bounds = newSpu();
  bounds.applyReverbPreset('Hall');
  for (let a = 0x70000; a < 0x75220; a++) bounds.ram[a] = 0x5a;
  writeBlock(bounds, 0x2000, makeBlock(0x00, 0x05, 0x77));
  bounds.write16(S.EVOLL, 0x3fff);
  bounds.write16(S.EVOLR, 0x3fff);
  bounds.write16(S.EON0, 1);
  bounds.write16(S.SPUCNT, 0xc080);
  setupVoice(bounds, 0, { ssa: 0x0400 });
  bounds.write16(S.KON0, 1);
  bounds.tick(6000 * 768);
  let touched = 0;
  for (let a = 0x70000; a < 0x75220; a++) if (bounds.ram[a] !== 0x5a) touched++;
  assert.equal(touched, 0, 'reverb never writes below its work-area base');
  // Small custom work area wraps inside its region (Off preset size 10h, ESA FFFEh).
  const small = newSpu();
  small.write16(S.ESA, 0xfffe);
  small.write16(S.EVOLL, 0x3fff);
  small.write16(S.EVOLR, 0x3fff);
  small.write16(S.EON0, 1);
  small.write16(S.SPUCNT, 0xc080);
  writeBlock(small, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(small, 0, { ssa: 0x0400 });
  small.write16(S.KON0, 1);
  // Use a sentinel range outside the capture buffers (which occupy 0000h..0FFFh).
  for (let i = 0x1000; i < 0x1100; i++) small.ram[i] = 0x33;
  small.tick(200 * 768);
  let lowTouched = 0;
  for (let i = 0x1000; i < 0x1100; i++) if (small.ram[i] !== 0x33) lowTouched++;
  assert.equal(lowTouched, 0, 'reverb with ESA=FFFEh stays in the top 16 bytes');
});

test('Round 42 SPU mixing: 15-bit volumes, clipping, mute, main volume and silent CD/ext inputs', () => {
  const spu = newSpu();
  // Four loud negative voices: -8000h * 3FFFh ADSR * 7FFEh volume each, summed and clipped.
  for (let v = 0; v < 4; v++) writeBlock(spu, 0x2000 + v * 0x10, makeBlock(0x00, 0x07, 0x88));
  for (let v = 0; v < 4; v++) setupVoice(spu, v, { ssa: 0x0400 + v * 2 });
  spu.write16(S.KON0, 0x000f);
  spu.write16(S.MVOLXL, 0x7fff); // direct full-scale current main volume
  spu.write16(S.MVOLXR, 0x7fff);
  spu.tick(20 * 768);
  spu.drainSamples();
  const clipped = spu.renderFrames(4);
  assert.ok(frameEnergy(clipped) > 0);
  // Mixed sum clips at -8000h internally; full-scale main volume (7FFFh) then
  // applies (-32768*32767)>>15 = -32767 (no wrap-around to positive).
  for (let i = 0; i < clipped.length; i++) assert.equal(clipped[i], -32767, 'negative sum clips instead of wrapping');
  // Positive loud voices clip at +7FFFh.
  const pos = newSpu();
  for (let v = 0; v < 4; v++) writeBlock(pos, 0x2000 + v * 0x10, makeBlock(0x00, 0x07, 0x77));
  for (let v = 0; v < 4; v++) setupVoice(pos, v, { ssa: 0x0400 + v * 2 });
  pos.write16(S.KON0, 0x000f);
  pos.write16(S.MVOLXL, 0x7fff);
  pos.write16(S.MVOLXR, 0x7fff);
  pos.tick(20 * 768);
  pos.drainSamples();
  const clippedPos = pos.renderFrames(4);
  // Mixed sum clips at +7FFFh internally; full-scale main volume (7FFFh) then
  // applies (32767*32767)>>15 = 32766 (no wrap-around to negative).
  for (let i = 0; i < clippedPos.length; i++) assert.equal(clippedPos[i], 32766, 'positive sum clips instead of wrapping');
  // Mute bit 14 (0=mute, 1=unmute): SPUCNT without bit 14 gives zero output.
  pos.write16(S.SPUCNT, 0x8000);
  pos.drainSamples();
  const muted = pos.renderFrames(4);
  for (const v of muted) assert.equal(v, 0);
  pos.write16(S.SPUCNT, 0xc000);
  pos.drainSamples();
  assert.ok(frameEnergy(pos.renderFrames(4)) > 0);
  // Main volume halves the output; direct volume 2000h gives live level 4000h.
  const one = newSpu();
  writeBlock(one, 0x2000, makeBlock(0x00, 0x07, 0x22));
  setupVoice(one, 0, { ssa: 0x0400, volL: 0x2000, volR: 0x3fff });
  one.write16(S.KON0, 1);
  one.tick(12 * 768);
  one.drainSamples();
  const full = one.renderFrames(2);
  assert.ok(frameEnergy(full) > 0);
  const leftFull = full[0];
  const rightFull = full[1];
  assert.ok(Math.abs(leftFull) < Math.abs(rightFull), 'half direct volume is quieter than full direct volume');
  one.write16(S.MVOLL, 0x2000);
  one.write16(S.MVOLR, 0x2000);
  one.drainSamples();
  const halfMain = one.renderFrames(2);
  assert.ok(Math.abs(halfMain[1]) < Math.abs(rightFull) && Math.abs(halfMain[1]) > Math.abs(rightFull) / 2 - 2);
  // CD/external audio registers store values but mix as silence.
  const silent = new PsxSpu();
  silent.write16(S.SPUCNT, 0xc000);
  silent.write16(S.AVOLL, 0x3fff);
  silent.write16(S.AVOLR, 0x3fff);
  silent.write16(S.BVOLL, 0x3fff);
  silent.write16(S.BVOLR, 0x3fff);
  assert.equal(silent.read16(S.AVOLL), 0x3fff);
  assert.equal(frameEnergy(silent.renderFrames(10)), 0);
});

test('Round 42 SPU audio output: callback, drainSamples, renderFrames and queue limit', () => {
  const spu = newSpu();
  writeBlock(spu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(spu, 0, { ssa: 0x0400 });
  spu.write16(S.KON0, 1);
  const received = [];
  spu.setSamplesCallback((samples) => {
    assert.ok(samples instanceof Int16Array);
    received.push(Int16Array.from(samples));
  });
  const rendered = spu.renderFrames(5);
  assert.equal(rendered.length, 10);
  assert.ok(received.length >= 1);
  const cbStream = [];
  for (const chunk of received) cbStream.push(...chunk);
  assert.deepEqual(cbStream.slice(0, rendered.length), Array.from(rendered), 'callback receives the same L/R samples');
  assert.equal(spu.drainSamples().length, 0, 'drainSamples clears the export queue');
  // Automatic callback flush when the pending buffer reaches 2048 numbers (1024 frames).
  received.length = 0;
  spu.tick(1024 * 768);
  assert.equal(received.length, 1);
  assert.equal(received[0].length, 2048);
  spu.setSamplesCallback(null);
  spu.drainSamples();
  // Queue limit drops the oldest samples and counts them.
  const limited = newSpu({ outputQueueLimit: 8 });
  writeBlock(limited, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(limited, 0, { ssa: 0x0400 });
  limited.write16(S.KON0, 1);
  limited.renderFrames(10);
  // renderFrames drains once; queue internally flushes while generating 10 frames.
  limited._pendingOutput.push(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
  limited.flushSamples();
  assert.ok(limited.droppedOutputSamples > 0);
  assert.equal(limited._outputQueue.length, 8);
  // Callback replaced via constructor option is also supported.
  let cb = 0;
  const withCb = new PsxSpu({ onSamples: (s) => { cb += s.length; } });
  withCb.setSamplesCallback((s) => { cb += s.length; });
  withCb.tick(768);
  withCb.flushSamples();
  assert.equal(cb, 2);
});

test('Round 42 SPU IRQ: IRQA voice/transfer trigger, STATX flag, acknowledge and INTC source 9', () => {
  const events = [];
  const spu = new PsxSpu({ onIrqLine: (active) => events.push(active) });
  spu.write16(S.SPUCNT, 0xc000);
  writeBlock(spu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(spu, 0, { ssa: 0x0400 });
  spu.write16(S.IRQA, 0x0400); // byte 0x2000
  spu.write16(S.TSA, 0x0600); // transfer address elsewhere
  spu.write16(S.SPUCNT, 0xc040); // enable+unmute+IRQ9 enable
  assert.equal(spu.read16(S.STATX) & SPU_STAT.IRQ9_FLAG, 0);
  spu.write16(S.KON0, 1);
  spu.tick(12 * 768);
  assert.ok(spu.read16(S.STATX) & SPU_STAT.IRQ9_FLAG, 'voice block read at IRQA sets STATX.IRQ9');
  assert.deepEqual(events, [true]);
  assert.equal(spu.irqLine, true);
  // Acknowledge by clearing SPUCNT bit 6: flag and line clear.
  spu.write16(S.SPUCNT, 0xc000);
  assert.equal(spu.read16(S.STATX) & SPU_STAT.IRQ9_FLAG, 0);
  assert.equal(spu.irqLine, false);
  assert.deepEqual(events, [true, false]);
  // Late IRQ on TSA write matching IRQA while IRQ9 is enabled.
  events.length = 0;
  const t = new PsxSpu({ onIrqLine: (active) => events.push(active) });
  t.write16(S.SPUCNT, 0xc000);
  t.write16(S.IRQA, 0x0500);
  t.write16(S.TSA, 0x0600);
  t.write16(S.SPUCNT, 0xc040);
  assert.deepEqual(events, [], 'no IRQ when TSA differs from IRQA');
  t.write16(S.TSA, 0x0500);
  assert.ok(t.read16(S.STATX) & SPU_STAT.IRQ9_FLAG, 'writing TSA=IRQA triggers late IRQ');
  assert.deepEqual(events, [true]);
  t.write16(S.SPUCNT, 0xc000);
  assert.deepEqual(events, [true, false]);
  // Negative: with IRQ9 disabled, RAM/transfer accesses never set the flag or line.
  const off = new PsxSpu();
  off.write16(S.SPUCNT, 0xc000);
  off.write16(S.IRQA, 0x0500);
  off.write16(S.TSA, 0x0500);
  assert.equal(off.read16(S.STATX) & SPU_STAT.IRQ9_FLAG, 0);
  assert.equal(off.irqLine, false);
  // IRQ9 line reaches the INTC as source 9 and the CPU interrupt vector.
  const sys = new PsxSystem();
  sys.bus.loadWords(0x80000000, [0, 0, 0, 0, 0, 0, 0, 0]);
  sys.cpu.pc = 0x80000000;
  sys.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400;
  sys.bus.write32(PSX_I_STAT, 0);
  sys.bus.write32(PSX_I_MASK, 0x200);
  sys.bus.write16(0x1f801c00 + S.SPUCNT, 0xc000);
  sys.bus.write16(0x1f801c00 + S.IRQA, 0x0500);
  sys.bus.write16(0x1f801c00 + S.TSA, 0x0600);
  sys.bus.write16(0x1f801c00 + S.SPUCNT, 0xc040);
  assert.equal(sys.intc.read32(0) & 0x200, 0);
  sys.bus.write16(0x1f801c00 + S.TSA, 0x0500); // late IRQ
  assert.ok(sys.spu.read16(S.STATX) & SPU_STAT.IRQ9_FLAG);
  assert.equal(sys.intc.read32(0) & 0x200, 0x200, 'I_STAT.9 set by SPU IRQ');
  sys.step();
  assert.ok(sys.cpu.lastException !== null);
  assert.equal(sys.cpu.lastException.code, 0);
  assert.equal(sys.cpu.lastException.vector, 0x80000080);
  assert.equal(sys.cpu.pc, 0x80000080);
  assert.equal(sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0x0400);
  // Negative: masked SPU IRQ sets I_STAT.9 but never enters the CPU handler.
  const masked = new PsxSystem();
  masked.bus.loadWords(0x80000000, [0, 0, 0, 0, 0, 0, 0, 0]);
  masked.cpu.pc = 0x80000000;
  masked.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400;
  masked.bus.write32(PSX_I_STAT, 0);
  masked.bus.write32(PSX_I_MASK, 0);
  masked.bus.write16(0x1f801c00 + S.SPUCNT, 0xc040);
  masked.bus.write16(0x1f801c00 + S.IRQA, 0x0500);
  masked.bus.write16(0x1f801c00 + S.TSA, 0x0500);
  masked.step();
  assert.equal(masked.intc.read32(0) & 0x200, 0x200);
  assert.equal(masked.intc.irqLine, false);
  assert.equal(masked.cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0);
  assert.equal(masked.cpu.lastException, null);
});

test('Round 42 SPU save-state: versioned PSX block, full round-trip, legacy states and version guard', () => {
  const spu = newSpu();
  spu.applyReverbPreset('Hall');
  spu.write16(S.EVOLL, 0x3fff);
  spu.write16(S.EVOLR, 0x3fff);
  spu.write16(S.EON0, 1);
  spu.write16(S.SPUCNT, 0xc080);
  writeBlock(spu, 0x2000, rampBlock(0x00, 0x07));
  writeBlock(spu, 0x2040, makeBlock(0x00, 0x07, 0x11));
  setupVoice(spu, 0, { ssa: 0x0400 });
  setupVoice(spu, 1, { ssa: 0x0408, pitch: 0x1400 });
  spu.write16(S.NON0, 0x0002);
  spu.write16(S.KON0, 0x0003);
  spu.write16(S.TSA, 0x0500);
  spu.write16(S.DATA, 0x1234); // pending FIFO entry at save time?
  spu.tick(24 * 768);
  spu.write16(S.KOFF0, 0x0001);
  spu.tick(3 * 768);
  spu.write16(S.DATA, 0x5678);
  const saved = spu.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.block, 'spu');
  assert.equal(saved.version, 1);
  for (const key of ['ram', 'cycles', 'sampleAccumulator', 'transferAccumulator', 'generatedFrames', 'spuCnt',
    'irqAddress', 'irq9Flag', 'fifo', 'fifoOverflowCount', 'transferAddressReg', 'transferAddress', 'transferControl',
    'mainVolumeRegisters', 'mainVolumes', 'reverbOutVolumes', 'cdAudioVolumes', 'externalVolumes', 'keyOnRegister',
    'keyOffRegister', 'keyOnPending', 'keyOffPending', 'pitchModulationRegister', 'noiseModeRegister',
    'reverbOnRegister', 'endxRegister', 'noiseLevel', 'noiseTimer', 'reverbMBase', 'reverbBaseAddress',
    'reverbCurrentAddress', 'reverbRegisters', 'reverbDownsample', 'reverbUpsample', 'reverbResamplePosition',
    'captureBufferPosition', 'voices']) {
    assert.ok(Object.prototype.hasOwnProperty.call(saved.state, key), `state.${key}`);
  }
  assert.equal(saved.state.voices.length, 24);
  assert.equal(saved.state.reverbRegisters.length, 32);
  assert.equal(typeof saved.state.ram, 'string');
  spu.drainSamples();
  const originalNext = spu.renderFrames(120);
  const restored = new PsxSpu();
  assert.equal(restored.loadState(saved), true);
  assert.deepEqual(restored.saveState(), saved, 'saveState after loadState is identical');
  const restoredNext = restored.renderFrames(120);
  assert.deepEqual(Array.from(restoredNext), Array.from(originalNext), 'audio continues identically after load');
  assert.equal(restored.getReverbPresetName(), 'Hall');
  assert.equal(restored.readRam16(0x2000), rampBlock(0x00, 0x07)[0]);
  // Old version 0 / missing version state loads with defaults for missing fields.
  const legacy = new PsxSpu();
  assert.equal(legacy.loadState({
    block: 'spu',
    version: 0,
    state: {
      spuRam: saved.state.ram,
      spuControl: 0xc000,
      irqa: 0x0500,
      tsa: 0x0600,
      ramCtrl: 4,
      mainVolume: [0x3fff, 0x2000],
      voiceRegisters: [[0x3fff, 0x2000, 0x1000, 0x0400, 0x000f, 0x1fc0, 0x1234, 0x0400]],
      pmon: 0x0002,
      non: 0x0004,
      eon: 0x0008,
      endx: 0x0010,
      mBase: 0xea44,
      reverbRegs: saved.state.reverbRegisters,
    },
  }), true);
  assert.equal(legacy.spuCnt, 0xc000);
  assert.equal(legacy.irqAddress, 0x0500);
  assert.equal(legacy.transferAddressReg, 0x0600);
  assert.equal(legacy.transferAddress, 0x0600 * 8);
  assert.equal(legacy.transferControl, 4);
  assert.deepEqual(legacy.mainVolumeRegisters, [0x3fff, 0x2000]);
  assert.deepEqual(legacy.voices[0].regs, [0x3fff, 0x2000, 0x1000, 0x0400, 0x000f, 0x1fc0, 0x1234, 0x0400]);
  assert.equal(legacy.pitchModulationRegister, 0x0002);
  assert.equal(legacy.noiseModeRegister, 0x0004);
  assert.equal(legacy.reverbOnRegister, 0x0008);
  assert.equal(legacy.endxRegister, 0x0010);
  assert.equal(legacy.reverbMBase, 0xea44);
  assert.equal(legacy.reverbRegisters[30], saved.state.reverbRegisters[30]);
  assert.equal(legacy.readRam16(0x2000), spu.readRam16(0x2000), 'legacy spuRam base64 decoded into SPU RAM');
  // Raw legacy partial state (no block/version wrapper) defaults the rest.
  const partial = new PsxSpu();
  assert.equal(partial.loadState({ attr: 0xc000, voiceRegs: [], flags: { pitchModulation: 2, noise: 4 } }), true);
  assert.equal(partial.spuCnt, 0xc000);
  assert.equal(partial.pitchModulationRegister, 2);
  assert.equal(partial.noiseModeRegister, 4);
  assert.equal(partial.noiseLevel, 1);
  assert.equal(partial.fifo.length, 0);
  assert.equal(partial.loadState(null), false);
  assert.throws(() => partial.loadState({ system: 'PSX', block: 'spu', version: 2, state: {} }), /Unsupported SPU save-state version/);
  assert.throws(() => partial.loadState({ block: 'cpu', version: 1, state: {} }), /Unsupported PSX save-state block/);
});

test('Round 42 SPU System save-state: cpu+gte+spu blocks round-trip, old states without SPU block reset SPU', () => {
  const sys = new PsxSystem();
  sys.bus.loadWords(0x80000000, [0x24010007, 0x00000000, 0x00000000, 0x00000000]); // addiu $at,$zero,7
  sys.cpu.pc = 0x80000000;
  sys.step();
  const spu = sys.spu;
  spu.write16(S.SPUCNT, 0xc000);
  writeBlock(spu, 0x2000, makeBlock(0x00, 0x07, 0x11));
  setupVoice(spu, 0, { ssa: 0x0400 });
  spu.write16(S.KON0, 1);
  spu.write16(S.IRQA, 0x0410);
  spu.write16(S.TSA, 0x0500);
  spu.write16(S.DATA, 0xbeef);
  spu.write16(S.SPUCNT, 0xc010);
  spu.tick(64);
  spu.write16(S.SPUCNT, 0xc000);
  spu.tick(12 * 768);
  const saved = sys.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5);
  assert.equal(saved.blocks.cpu.pc, sys.cpu.pc);
  assert.equal(saved.blocks.tlb.block, 'tlb');
  assert.equal(saved.blocks.tlb.version, 1);
  assert.equal(saved.blocks.cache.block, 'cache');
  assert.equal(saved.blocks.cache.version, 1);
  assert.equal(saved.blocks.gte.block, 'gte');
  assert.equal(saved.blocks.gte.version, 1);
  assert.equal(saved.blocks.spu.block, 'spu');
  assert.equal(saved.blocks.spu.version, 1);
  spu.drainSamples();
  const nextFrames = spu.renderFrames(30);
  const restored = new PsxSystem();
  assert.equal(restored.loadState(saved), true);
  assert.equal(restored.cpu.pc, sys.cpu.pc);
  assert.equal(restored.cpu.regs[1], 7);
  assert.equal(restored.spu.read16(S.IRQA), 0x0410);
  assert.equal(restored.spu.readRam16(0x2800), 0xbeef);
  assert.deepEqual(Array.from(restored.spu.renderFrames(30)), Array.from(nextFrames));
  // Old PSX state with only a CPU block: CPU loads, SPU resets to power-on.
  const restoredOld = new PsxSystem();
  restoredOld.spu.write16(S.SPUCNT, 0xc000);
  restoredOld.spu.writeRam16(0x2000, 0x1234);
  assert.equal(restoredOld.loadState({ blocks: { cpu: saved.blocks.cpu } }), true);
  assert.equal(restoredOld.cpu.regs[1], 7);
  assert.equal(restoredOld.spu.spuCnt, 0);
  assert.equal(restoredOld.spu.readRam16(0x2000), 0);
  assert.equal(restoredOld.spu.readRam16(0x2800), 0);
  // Raw legacy CPU snapshot also loads and resets the SPU.
  const rawOld = new PsxSystem();
  rawOld.spu.write16(S.SPUCNT, 0xc000);
  assert.equal(rawOld.loadState(saved.blocks.cpu), true);
  assert.equal(rawOld.cpu.pc, sys.cpu.pc);
  assert.equal(rawOld.spu.spuCnt, 0);
});
