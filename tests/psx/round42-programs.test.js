import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import { SPU_REGISTER } from '../../systems/psx/Spu.js';
import {
  ROUND42_TEST_SOURCES,
  ROUND42_OUT_DIR,
  buildRound42TestBinaries,
} from '../../systems/psx/tools/psx-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = 0x8001f000;
const REVERB_WARMUP_FRAMES = 1900;

// SHA-256 over the 320x240 RGB888 framebuffer and over 300 stereo frames
// (600 little-endian Int16 values) after halt. spu-reverb.hex warms up 1900
// frames first: its Room/Hall echo train arrives ~2000 frames after voice end.
const GOLDEN = {
  'spu-adsr.hex': {
    fbHash: 'c8b61573c306fd1993819f64f5204fe62b3d885b7ad7e27a07362edd577bf37a',
    color: '0000ff',
    audioHash: '5858d42f2086f352ba45d74e1a346f1c2afce9ecb6cd2586a89b8d3a110a2e99',
    pass: 0x3ff,
  },
  'spu-loop.hex': {
    fbHash: 'aecef8596d9ab284c3b903cf882edec9855401dc7c6e0e85d07500e3adb37dea',
    color: '0018ff',
    audioHash: '1a5823a40185e91d7f1b3ac4df971daad08f4c99f4fb73c79704a3898aa4e9c6',
    pass: 0xff,
  },
  'spu-noise.hex': {
    fbHash: 'd58961e7d4a41d33f1566ba112432870176e461d80ea0be9721f695be1ee979a',
    color: '5a107b',
    audioHash: '5445008937c1c8c85f73de6c5c7bb9e1bdd85c71b6151851c178c6d5fe3160de',
    pass: 0x7f,
  },
  'spu-pitch.hex': {
    fbHash: '65ad0ffd6cf2cbb143af676058eb03aaf1657dc3fb37a57d7985c80716bcd2cd',
    color: '10007b',
    audioHash: '36ea49bc47cba1b74dceb50368292330769615c7b6ac94d5769469be5f1887db',
    pass: 0x7f,
  },
  'spu-reverb.hex': {
    fbHash: '58896a24879ef80e43b8c162378cc50674274964a0923d5cdbc32adbbe3cea38',
    color: '0008ff',
    audioHash: 'd90f76f47d1b91aa02d8fa458167a1f43e39f96c7c0ac1acb2fa009e53e4e70e',
    pass: 0x1ff,
  },
  'spu-transfer.hex': {
    fbHash: 'c57e671eafedcbe84f663b28a6a8699c0e9c5033f7a9cfd83d468d6a602854ab',
    color: '0094ff',
    audioHash: '0b28457ec3253eef5f074bac86f331ca9d9c53c74caadd39c07e6de8b0c0cbaa',
    pass: 0x3ff,
  },
  'spu-irq.hex': {
    fbHash: 'c2ffa089be17e9e379aafff82eda7680e2003c35adf942b66b89bc7e6e37f56e',
    color: '4208ff',
    audioHash: '40186c1573b82843e89123568416463ed80ec7c83d6df515d7ef777af9f02974',
    pass: 0x3ff,
  },
};

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function hexColor(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return ((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]).toString(16).padStart(6, '0');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset) >>> 0;
}

function peak(samples) {
  let max = 0;
  for (const value of samples) max = Math.max(max, Math.abs(value));
  return max;
}

function runProgram(file) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const sys = new PsxSystem();
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  const maxSteps = 200000;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps++;
  }
  assert.ok(sys.isSelfJump(), `${file} reaches its halt loop (steps=${steps})`);
  if (file === 'spu-irq.hex') {
    assert.ok(sys.cpu.lastException, `${file} raised the SPU interrupt exception`);
    assert.equal(sys.cpu.lastException.code, 0, `${file} interrupt exception code 0`);
    assert.equal(sys.cpu.lastException.vector, 0x80000080, `${file} vector 80000080h`);
  } else {
    assert.equal(sys.cpu.lastException, null, `${file} no CPU exception`);
  }
  assert.equal(log32(sys, 0x04), 0x600d, `${file} marker 600Dh at log+4`);
  assert.equal(sys.gpu.pending, null, `${file} no incomplete GP0 command`);
  assert.equal(sys.gpu.unsupportedCommands.size, 0, `${file} no unsupported GPU command`);
  assert.equal(sys.gpu.noOpCommands, 0, `${file} no stray no-op GP0 words`);
  assert.equal(sys.gpu.cpuWrite, null, `${file} upload finished`);
  assert.equal(sys.gpu.vramRead, null, `${file} no active readback`);
  assert.equal(sys.dma.stubTransfers, 0, `${file} no DMA stub hit`);
  assert.equal(sys.dma.busErrors, 0, `${file} no DMA bus error`);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  assert.equal(framebuffer.length, GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3);
  return { sys, bin, steps, framebuffer };
}

function goldenAudio(sys, file) {
  sys.spu.drainSamples();
  if (file === 'spu-reverb.hex') {
    sys.spu.tick(REVERB_WARMUP_FRAMES * 768);
    sys.spu.drainSamples();
  }
  const samples = sys.spu.renderFrames(300);
  assert.equal(samples.length, 600, `${file} renders 300 stereo frames`);
  return samples;
}

test('Round 42 PSX SPU programs: seven checked-in hex files match the generator; older programs stay', () => {
  assert.equal(ROUND42_OUT_DIR, PROGRAMS_DIR);
  const expected = Object.keys(GOLDEN).sort();
  assert.deepEqual(Object.keys(ROUND42_TEST_SOURCES).sort(), expected);
  assert.deepEqual(expected, [
    'spu-adsr.hex', 'spu-irq.hex', 'spu-loop.hex', 'spu-noise.hex',
    'spu-pitch.hex', 'spu-reverb.hex', 'spu-transfer.hex',
  ]);
  // Round 43 adds 26 gte-*.hex programs, Round 44 adds 24 MMU/cache programs,
  // Round 45 adds 17 3d-*.hex GTE->GPU programs and Round 46 adds 3 dbg-*.hex
  // debug-counter programs; they are checked by the matching round tests.
  const present = readdirSync(PROGRAMS_DIR).filter((name) => name.endsWith('.hex')
    && !name.startsWith('gte-')
    && !name.startsWith('3d-')
    && !name.startsWith('dbg-')
    && !/^(tlb|kseg|memory|cache)-/.test(name)).sort();
  for (const name of expected) assert.ok(present.includes(name), `${name} exists in tests/psx/programs`);
  for (const old of [
    'gpu-fill.hex', 'gpu-line.hex', 'gpu-rect.hex', 'gpu-tri-flat.hex', 'gpu-tri-gouraud.hex',
    'gpu-sprite-textured.hex', 'gpu-mask.hex', 'dma-block.hex', 'dma-linked-list.hex',
    'timer-compare-irq.hex', 'timer-repeat-off.hex', 'intc-ack.hex', 'pad-query.hex',
    'cdrom-commands.hex', 'cdrom-read-mode1.hex', 'cdrom-read-form2-whole.hex', 'cdrom-error-paths.hex',
  ]) {
    assert.ok(present.includes(old), `${old} from earlier rounds remains`);
  }
  assert.equal(present.length, 35, '17 earlier programs + 7 Round 42 SPU programs + 3 Round 48 CD-audio/DMA4 programs + 5 Round 49 data-path programs + 3 Round 50 MDEC/CD-timing/MemoryCard programs (excluding 26 Round 43 GTE, 24 Round 44 MMU/cache, 17 Round 45 GTE->GPU and 5 Round 46/47 debug programs)');
  const built = buildRound42TestBinaries();
  assert.deepEqual(Object.keys(built).sort(), expected);
  for (const name of expected) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, name), 'utf8'),
      built[name].hex,
      `${name} is up to date (regenerate with node systems/psx/tools/psx-test-bins.js)`,
    );
  }
  assert.equal(readdirSync(join(HERE, 'bins')).filter((name) => name.endsWith('.hex')).length, 5);
});

test('Round 42 SPU golden framebuffers: all seven programs pass, fill the screen and differ', () => {
  const hashes = new Set();
  const colors = new Set();
  for (const [file, golden] of Object.entries(GOLDEN)) {
    const r = runProgram(file);
    assert.equal(log32(r.sys, 0x00), golden.pass, `${file} program-internal pass mask`);
    assert.equal(sha256(r.framebuffer), golden.fbHash, `${file} framebuffer golden hash`);
    assert.equal(hexColor(r.framebuffer, 0, 0), golden.color, `${file} fill colour`);
    assert.equal(hexColor(r.framebuffer, 319, 239), golden.color, `${file} fill covers full frame`);
    hashes.add(golden.fbHash);
    colors.add(golden.color);
  }
  assert.equal(hashes.size, 7, 'every program has a distinct framebuffer hash');
  assert.equal(colors.size, 7, 'every program has a distinct fill colour');
});

test('Round 42 SPU golden audio: SHA-256 over 300 stereo frames per program, all seven distinct', () => {
  const hashes = new Set();
  for (const [file, golden] of Object.entries(GOLDEN)) {
    const r = runProgram(file);
    const samples = goldenAudio(r.sys, file);
    const hash = sha256(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    assert.equal(hash, golden.audioHash, `${file} audio golden hash (300 frames)`);
    assert.ok(peak(samples) > 0, `${file} 300-frame window is audible`);
    hashes.add(hash);
  }
  assert.equal(hashes.size, 7, 'every program has a distinct audio hash');
});

test('Round 42 SPU program spu-adsr: ADSR trace 3800/7000/7FFF/3FFF, sustain, FFFF->0 release and unkeyed voice', () => {
  const r = runProgram('spu-adsr.hex');
  const { sys } = r;
  const trace = [0x08, 0x0c, 0x10, 0x14, 0x18, 0x1c, 0x20, 0x24, 0x28, 0x2c].map((offset) => log32(sys, offset));
  assert.deepEqual(trace, [0x3800, 0x7000, 0x7fff, 0x3fff, 0x3fff, 0x3fff, 0xffff, 0x0000, 0x0000, 0x0000]);
  assert.equal(log32(sys, 0x00), 0x3ff, 'all ten checks pass');
  // Negative: voice 1 was never keyed, its ENVX at log+2C stays 0; voice 0 is
  // still running the sustained tone that feeds the golden audio hash.
  assert.equal(sys.spu.voices[1].adsrPhase, 0, 'unkeyed voice 1 stays Off');
  assert.equal(sys.spu.voices[1].regs[6], 0);
  assert.equal(sys.spu.voices[0].regs[6] & 0xffff, 0x3fff, 'voice 0 sustained at 3FFFh');
  assert.notEqual(sys.spu.voices[0].adsrPhase, 0, 'voice 0 stays active');
});

test('Round 42 SPU program spu-loop: loop repeat to LSAX, ENDX bits, End+Mute and unkeyed voice', () => {
  const r = runProgram('spu-loop.hex');
  const { sys } = r;
  assert.equal(log32(sys, 0x08), 0x0003, 'ENDX0: voice 0 loop end + voice 1 End+Mute');
  assert.equal(log32(sys, 0x0c), 0x0000, 'ENDX1 clear');
  assert.equal(log32(sys, 0x10), 0x0400, 'voice 0 repeat address = LSAX 0400h');
  assert.equal(log32(sys, 0x14), 0x0402, 'voice 1 End+Mute sets LSAX 0402h');
  assert.equal(log32(sys, 0x18), 0x3fff, 'voice 0 keeps playing through the loop');
  assert.equal(log32(sys, 0x1c), 0x0000, 'voice 1 End+Mute stops it (ENVX 0)');
  assert.equal(log32(sys, 0x20), 0x0000, 'unkeyed voice 2 ENVX 0 (negative)');
  assert.equal(log32(sys, 0x00), 0xff, 'all eight checks pass');
  assert.equal(sys.spu.voices[0].currentAddress, 0x0400);
  assert.equal(sys.spu.voices[1].currentAddress, 0x0402);
  assert.notEqual(sys.spu.voices[0].adsrPhase, 0, 'loop voice stays active');
  assert.equal(sys.spu.voices[1].adsrPhase, 0, 'End+Mute voice is Off');
  assert.equal(sys.spu.voices[2].adsrPhase, 0, 'unkeyed voice is Off');
  // Negative: voice 1 stopped while voice 0 still loops, and the two tones
  // differ (golden audio hashes of spu-loop and spu-adsr are distinct).
  assert.notEqual(GOLDEN['spu-loop.hex'].audioHash, GOLDEN['spu-adsr.hex'].audioHash);
});

test('Round 42 SPU program spu-noise: NON readback, shared LFSR capture, distinct ADPCM voice and ENDX', () => {
  const r = runProgram('spu-noise.hex');
  const { sys } = r;
  assert.equal(log32(sys, 0x08), 0x0002, 'NON0 readback only voice 1');
  assert.equal(log32(sys, 0x0c), 0x000a, 'ENDX0 voices 1 and 3');
  assert.equal(log32(sys, 0x10), 0x3fff, 'noise voice 1 sustained');
  assert.equal(log32(sys, 0x14), 0x3fff, 'ADPCM voice 3 sustained');
  assert.equal(log32(sys, 0x00), 0x7f, 'all seven checks pass');
  // Voice 1 capture at 840h starts with the LFSR output scaled by 3FFFh;
  // voice 3 (NON clear) captures the constant ADPCM sample 07F7h.
  assert.equal(log32(sys, 0x40), 0xf981fcc0, 'voice 1 noise capture differs from voice 3');
  assert.equal(log32(sys, 0x80), 0x07f707f7, 'voice 3 ADPCM capture constant');
  assert.equal(log32(sys, 0x88), 0x07f707f7, 'voice 3 capture stays constant over time');
  assert.notEqual(log32(sys, 0x40), log32(sys, 0x80));
  assert.equal(sys.spu.voices[1].adsrPhase, 3, 'voice 1 sustaining');
  assert.equal(sys.spu.voices[3].adsrPhase, 3, 'voice 3 sustaining');
  // Negative: voice 3 does not run in noise mode (NON bit 3 clear).
  assert.equal(sys.spu.noiseModeRegister & 0x0008, 0);
});

test('Round 42 SPU program spu-pitch: PITCH/PMON readback, three voices end and two captures differ', () => {
  const r = runProgram('spu-pitch.hex');
  const { sys } = r;
  assert.equal(log32(sys, 0x08), 0x1000, 'PITCH0 readback');
  assert.equal(log32(sys, 0x0c), 0x0002, 'PMON0 voice 1 modulated by voice 0');
  assert.equal(log32(sys, 0x10), 0x3fff, 'voice 0 sustained');
  assert.equal(log32(sys, 0x14), 0x000b, 'ENDX0 voices 0, 1 and 3');
  assert.equal(log32(sys, 0x00), 0x7f, 'all seven checks pass');
  const capMod = [0x40, 0x44, 0x48, 0x4c].map((offset) => log32(sys, offset));
  const capPlain = [0x80, 0x84, 0x88, 0x8c].map((offset) => log32(sys, offset));
  assert.equal(capMod.some((value) => value !== 0), true, 'modulated voice 1 capture is non-zero');
  assert.equal(capPlain.some((value) => value !== 0), true, 'unmodulated voice 3 capture is non-zero');
  assert.notDeepEqual(capMod, capPlain, 'pitch modulation changes the captured voice 1 ramp');
  assert.notEqual(sys.spu.voices[0].adsrPhase, 0, 'voice 0 loops (flags 07h) and stays active');
});

test('Round 42 SPU program spu-reverb: Hall ESA/registers, work area bounds, echo train and silent early window', () => {
  const r = runProgram('spu-reverb.hex');
  const { sys } = r;
  assert.equal(log32(sys, 0x08), 0x0001, 'ENDX0 voice 0 loop end');
  assert.equal(log32(sys, 0x0c), 0x0000, 'voice 0 stopped by End+Mute');
  assert.equal(log32(sys, 0x10), 0xea44, 'ESA Hall work area');
  assert.equal(log32(sys, 0x14), 0x3fff, 'EVOLL readback');
  assert.equal(log32(sys, 0x18), 0x01a5, 'reverb reg 0 (FB_SRC_A)');
  assert.equal(log32(sys, 0x1c), 0xc080, 'SPUCNT enable+unmute+reverb master');
  assert.equal(log32(sys, 0x20), 0x8000, 'reverb reg 30 (IN_COEF L)');
  assert.equal(log32(sys, 0x24), 0x0000, 'EVOLL clear readback');
  assert.equal(log32(sys, 0x28), 0x3fff, 'EVOLL restore readback');
  assert.equal(log32(sys, 0x00), 0x1ff, 'all nine checks pass');
  assert.equal(sys.spu.reverbMBase, 0xea44);
  assert.equal(sys.spu.voices[0].adsrPhase, 0, 'voice 0 is Off at halt');
  // ESA is respected: nothing was written into SPU RAM between the ADPCM block
  // at 2000h and the Hall base at 75220h; the work area above it was touched.
  let below = 0;
  for (let address = 0x2100; address < 0x75220; address++) if (sys.spu.ram[address] !== 0) below++;
  assert.equal(below, 0, 'reverb never writes below its work-area base (ESA)');
  let above = 0;
  for (let address = 0x75220; address < 0x80000; address++) if (sys.spu.ram[address] !== 0) above++;
  assert.ok(above > 0, 'reverb writes inside its work area');

  // Negative: directly after halt the echo train has not arrived yet, so the
  // next 300 frames are silent. The golden window needs the 1900-frame warmup.
  const early = runProgram('spu-reverb.hex');
  early.sys.spu.drainSamples();
  assert.equal(peak(early.sys.spu.renderFrames(300)), 0, 'no reverb tail in the first 300 frames after halt');
  // Negative: with EVOL=0 the reverb return is muted even after warmup.
  const muted = runProgram('spu-reverb.hex');
  muted.sys.spu.write16(SPU_REGISTER.EVOLL, 0);
  muted.sys.spu.write16(SPU_REGISTER.EVOLR, 0);
  const silent = goldenAudio(muted.sys, 'spu-reverb.hex');
  assert.equal(peak(silent), 0, 'EVOL=0 silences the Hall tail');
  // The golden window itself (warmup 1900 frames) is audible.
  const audible = goldenAudio(r.sys, 'spu-reverb.hex');
  assert.ok(peak(audible) > 0, 'Hall tail is audible after the 1900-frame warmup');
});

test('Round 42 SPU program spu-transfer: ManualWrite/DMAWrite/DMARead, FIFO overflow, RAM contents and tone start', () => {
  const r = runProgram('spu-transfer.hex');
  const { sys } = r;
  assert.equal(log32(sys, 0x08) & 0x0410, 0x0410, 'STATX Transfer Busy + DMA Write Request');
  assert.equal(log32(sys, 0x0c), 0x0500, 'TSA readback');
  assert.equal(log32(sys, 0x10) & 0x02a0, 0x02a0, 'STATX DMA Write request bits');
  assert.equal(log32(sys, 0x14) & 0x01b0, 0x01b0, 'STATX DMA Read request bits');
  assert.equal(log32(sys, 0x40), 0x11011100, 'RAM 2800h via DMA read');
  assert.equal(log32(sys, 0x50), 0xa002a001, 'RAM 3000h via DMA read');
  assert.equal(log32(sys, 0x5c), 0xa008a007, 'RAM 300Eh via DMA read');
  assert.equal(log32(sys, 0x60), 0xb002b001, 'RAM 3200h via DMA read');
  assert.equal(log32(sys, 0x70), 0xa002a001, 'RAM 3000h via DMA read mode');
  assert.equal(log32(sys, 0x7c), 0xa008a007, 'RAM 300Eh via DMA read mode');
  assert.equal(log32(sys, 0x00), 0x3ff, 'all ten checks pass');
  // FIFO 32 halfwords: 40 writes -> first 32 stored (1100h..111Fh), rest dropped.
  for (let i = 0; i < 32; i++) assert.equal(sys.spu.readRam16(0x2800 + i * 2), 0x1100 + i, `ManualWrite RAM ${i}`);
  assert.equal(sys.spu.fifoOverflowCount, 8, '8 overflow writes counted');
  assert.equal(sys.spu.readRam16(0x3000), 0xa001);
  assert.equal(sys.spu.readRam16(0x300e), 0xa008);
  assert.equal(sys.spu.readRam16(0x3200), 0xb001);
  assert.equal(sys.spu.readRam16(0x3206), 0xb004);
  // The final uploaded block at 3800h starts the voice whose tone is hashed.
  assert.equal(sys.spu.readRam16(0x3800), 0x0700);
  assert.equal(sys.spu.readRam16(0x3802), 0x6666);
  assert.equal(sys.spu.voices[0].currentAddress >= 0x0700, true);
  assert.notEqual(sys.spu.voices[0].adsrPhase, 0, 'voice 0 is running at halt');
});

test('Round 42 SPU program spu-irq: hardware handler ran once, masked late IRQ stays pending, CPU restored', () => {
  const r = runProgram('spu-irq.hex');
  const { sys } = r;
  assert.equal(log32(sys, 0x08), 1, 'irqCount exactly once');
  assert.equal(log32(sys, 0x0c) & 0x0040, 0x0040, 'handler saw STATX.IRQ9');
  assert.equal(log32(sys, 0x10), 0xc000, 'handler cleared SPUCNT bit 6');
  assert.equal(log32(sys, 0x14), 0, 'handler cleared I_STAT.9');
  assert.equal(log32(sys, 0x18), 0x0200, 'I_MASK bit 9');
  assert.equal(log32(sys, 0x1c), 1, 'irqCount unchanged by masked late IRQ');
  assert.equal(log32(sys, 0x20), 0x0040, 'STATX.IRQ9 set by late RAM IRQ');
  assert.equal(log32(sys, 0x24), 0x0200, 'I_STAT.9 pending while masked');
  assert.equal(log32(sys, 0x28), 0, 'I_MASK cleared before late IRQ');
  assert.equal(log32(sys, 0x2c), 0x3fff, 'voice 0 keeps running');
  assert.equal(log32(sys, 0x00), 0x3ff, 'all ten checks pass');
  assert.equal(log32(sys, 0x40), 0x0040, 'IRQ handler STATX snapshot stored at log+40h');
  assert.equal(sys.cpu.cop0[12] & 0x401, 0x401, 'RFE restored Status.IEc/IM2');
  assert.equal(sys.intc.iStat & 0x200, 0, 'I_STAT.9 acknowledged at end');
  assert.equal(sys.intc.irqLine, false, 'INTC line idle at end');
  assert.equal(sys.spu.irqLine, false, 'SPU line idle at end');
  assert.equal(sys.spu.read16(SPU_REGISTER.SPUCNT), 0xc000, 'IRQ9 disabled at end');
});
