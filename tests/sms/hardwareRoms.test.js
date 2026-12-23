import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createSmsSystem, parseSmsRom } from '../../systems/sms/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROMS = join(ROOT, 'tests/roms/sms');

function rgbAt(sys, x, y) {
  const i = (y * sys.width + x) * 4;
  const fb = sys.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function checkHeader(file, model, sizeCode, productCode, size) {
  const data = readFileSync(file);
  assert.equal(data.length, size, `${file} size`);
  assert.equal(data.subarray(0x7ff0, 0x7ff8).toString('latin1'), 'TMR SEGA');
  assert.equal(data[0x7fff] >> 4, model === 'gg' ? 6 : 4);
  assert.equal(data[0x7fff] & 0x0f, sizeCode);
  let sum = 0;
  for (let i = 0; i < 0x7ff0; i++) sum = (sum + data[i]) & 0xffff;
  assert.equal(data[0x7ffa] | (data[0x7ffb] << 8), sum, `${file} checksum`);
  const cart = parseSmsRom(data);
  assert.equal(cart.model, model);
  assert.equal(cart.mapper, 'sega');
  assert.equal(cart.header.productCode, productCode);
  assert.equal(cart.header.sizeCode, sizeCode);
  return data;
}

test('hardware test ROMs: files, headers and checksums', () => {
  checkHeader(join(ROMS, 'polycore-sms-vdp.sms'), 'sms', 0x0c, 2001, 0x8000);
  checkHeader(join(ROMS, 'polycore-sms-sound.sms'), 'sms', 0x0c, 2002, 0x8000);
  checkHeader(join(ROMS, 'polycore-gg-sound.gg'), 'gg', 0x0c, 2003, 0x8000);
  checkHeader(join(ROMS, 'polycore-mapper-test.sms'), 'sms', 0x0d, 2004, 0x10000);
  checkHeader(join(ROMS, 'polycore-sms-psg-ramp.sms'), 'sms', 0x0c, 2005, 0x8000);
  assert.equal(parseSmsRom(readFileSync(join(ROMS, 'polycore-sms-psg-ramp.sms'))).battery, false);
});

test('VDP test ROM: 9-sprite line overflow, line IRQ and frame IRQ counters', () => {
  const data = readFileSync(join(ROMS, 'polycore-sms-vdp.sms'));
  const sys = createSmsSystem(data);
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.equal(sys.cpu.halted, true);
  assert.equal(sys.vdp.regs[0] & 0x10, 0x10); // line IRQ enabled
  const lineIrqs = sys.read8(0xc011);
  const frameIrqs = sys.read8(0xc012);
  const overflowSeen = sys.read8(0xc013);
  assert.ok(frameIrqs >= 3, `frame IRQs ${frameIrqs}`);
  assert.ok(lineIrqs >= 4, `line IRQs ${lineIrqs}`);
  assert.ok(overflowSeen >= 3, `overflow seen ${overflowSeen}`);
  assert.equal(sys.read8(0xc014) & 0x80, 0x80); // last status was frame IRQ
  // 9 sprites at Y=50 (lines 51..58), X = 8 + i*16, tile 1 solid blue.
  for (let i = 0; i < 8; i++) {
    assert.equal(rgbAt(sys, 8 + i * 16 + 3, 51), 0x0000ff, `sprite ${i}`);
  }
  // 9th sprite must be dropped and the line flagged as overflow.
  assert.equal(rgbAt(sys, 136 + 3, 51), 0x000000);
  assert.equal(rgbAt(sys, 12, 58), 0x0000ff);
  assert.equal(rgbAt(sys, 140, 58), 0x000000);

  // Same ROM works in PAL timing (313 lines per frame).
  const pal = createSmsSystem(data, { region: 'pal' });
  for (let i = 0; i < 4; i++) pal.runFrame();
  assert.equal(pal.vdp.linesPerFrame, 313);
  assert.ok(pal.read8(0xc012) >= 2);
  assert.ok(pal.read8(0xc011) >= 3);
  assert.equal(pal.cpu.halted, true);
});

test('SMS sound test ROM: PSG tone/noise setup and changing volume pattern', () => {
  const data = readFileSync(join(ROMS, 'polycore-sms-sound.sms'));
  const sys = createSmsSystem(data);
  const vols = new Set();
  for (let i = 0; i < 4; i++) {
    sys.runFrame();
    vols.add(sys.psg.volume[0]);
  }
  assert.deepEqual(sys.psg.tone, [0x1fc, 0x1a3, 0x0f0]);
  assert.equal(sys.psg.noise, 4); // white noise, rate 0
  assert.equal(sys.psg.volume[1], 5);
  assert.equal(sys.psg.volume[2], 9);
  assert.equal(sys.psg.volume[3], 4);
  assert.ok(vols.size >= 2, `channel 0 volume should vary: ${[...vols]}`);
  assert.equal(sys.psg.stereo, 0xff); // SMS mono

  sys.drainSamples();
  sys.runFrame();
  const samples = sys.drainSamples();
  assert.ok(samples.length > 700);
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.1, `peak ${peak}`);
});

test('GG sound test ROM: per-channel stereo pattern produces distinct L/R', () => {
  const data = readFileSync(join(ROMS, 'polycore-gg-sound.gg'));
  const sys = createSmsSystem(data);
  assert.equal(sys.model, 'gg');
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.psg.stereo, 0x5a);
  assert.equal(sys.ioRead(0x06), 0x5a);
  assert.deepEqual(sys.psg.channelStereo(0), { left: true, right: false });
  assert.deepEqual(sys.psg.channelStereo(1), { left: false, right: true });
  assert.deepEqual(sys.psg.channelStereo(2), { left: true, right: false });
  assert.deepEqual(sys.psg.channelStereo(3), { left: false, right: true });
  assert.deepEqual(sys.psg.tone, [0x1fc, 0x1a3, 0x0f0]);
  assert.equal(sys.psg.volume[1], 5);
  assert.equal(sys.psg.volume[2], 9);
  assert.equal(sys.psg.volume[3], 4);
  assert.equal(sys.psg.noise, 4);

  // Drop boot samples (before stereo was programmed), then measure one frame.
  sys.drainSamples();
  sys.runFrame();
  const samples = sys.drainSamples();
  assert.equal(samples.length % 2, 0);
  assert.ok(samples.length > 1400);
  let maxL = 0, maxR = 0, differing = 0;
  for (let i = 0; i < samples.length; i += 2) {
    const l = samples[i], r = samples[i + 1];
    maxL = Math.max(maxL, Math.abs(l));
    maxR = Math.max(maxR, Math.abs(r));
    if (l !== r) differing++;
  }
  assert.ok(maxL > 0.05, `left peak ${maxL}`);
  assert.ok(maxR > 0.05, `right peak ${maxR}`);
  assert.ok(differing > 100, `stereo pairs differing: ${differing}`);
});

test('PSG ramp test ROM: all 16 volume steps, noise mode pattern and filtered samples', () => {
  const data = readFileSync(join(ROMS, 'polycore-sms-psg-ramp.sms'));
  const sys = createSmsSystem(data);
  const vols = new Set();
  const noiseModes = new Set();
  const targetFrame = sys.vdp.frame + 4;
  while (sys.vdp.frame < targetFrame) {
    sys.step();
    vols.add(sys.psg.volume[0]);
    noiseModes.add(sys.psg.noise & 4);
  }
  for (let v = 0; v < 16; v++) assert.ok(vols.has(v), `ramp volume ${v} seen: ${[...vols]}`);
  assert.ok(noiseModes.has(0), 'periodic noise mode seen');
  assert.ok(noiseModes.has(4), 'white noise mode seen');
  assert.equal(sys.psg.tone[0], 15);
  assert.equal(sys.psg.volume[1], 15);
  assert.equal(sys.psg.volume[2], 15);
  assert.equal(sys.psg.volume[3], 0);
  assert.equal(sys.psg.nonlinearDac, true);
  assert.equal(sys.psg.lowPassHz, 8000);

  sys.drainSamples();
  sys.runFrame();
  const samples = sys.drainSamples();
  assert.ok(samples.length > 700);
  for (const s of samples) assert.ok(Number.isFinite(s) && Math.abs(s) <= 1);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  assert.ok(peak > 0.1, `peak ${peak}`);

  // With the filter disabled the raw unfiltered samples differ from the filtered run.
  const rawSys = createSmsSystem(data, { psgLowPassHz: 0, psgNonlinearDac: false });
  for (let i = 0; i < 4; i++) rawSys.runFrame();
  rawSys.drainSamples();
  rawSys.runFrame();
  const rawSamples = rawSys.drainSamples();
  assert.ok(Math.abs(rawSamples[0] - samples[0]) > 1e-6);
});

test('Mapper test ROM: bank switching, cart RAM and flash write enable', () => {
  const data = readFileSync(join(ROMS, 'polycore-mapper-test.sms'));
  const sourceMarker = data[0x4000];
  assert.equal(sourceMarker, 0x11);

  const sys = createSmsSystem(data);
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.mapperKind, 'sega');
  assert.equal(sys.read8(0xc000), 0x11); // slot 1 bank 1 marker
  assert.equal(sys.read8(0xc001), 0x22); // slot 1 bank 2 marker
  assert.equal(sys.read8(0xc002), 0x5a); // cart RAM write/read at $9000
  assert.equal(sys.read8(0xc003), 0x11); // flash write ignored without option
  assert.equal(data[0x4000], 0x11);

  const flash = createSmsSystem(data, { flash: true });
  for (let i = 0; i < 2; i++) flash.runFrame();
  assert.equal(flash.read8(0xc000), 0x11);
  assert.equal(flash.read8(0xc001), 0x22);
  assert.equal(flash.read8(0xc002), 0x5a);
  assert.equal(flash.read8(0xc003), 0x7e); // $FFFC bit 7 enabled the ROM write
  assert.equal(flash.mapper.rom[0x4000], 0x7e);
  assert.equal(data[0x4000], 0x11); // source image untouched
});
