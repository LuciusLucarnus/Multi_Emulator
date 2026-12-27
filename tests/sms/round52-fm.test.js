import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSmsSystem, Ym2413, YM2413_MODEL, YM2413_PATCH_ROM, YM2413_INSTRUMENT_NAMES, YM2413_MULTIPLIER_TABLE, decodeYm2413Patch } from '../../systems/sms/index.js';
import { buildSmsFmRom, ROUND52_ROMS } from '../../scripts/round52-roms.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_PATH = join(ROOT, 'tests', 'roms', 'sms', 'polycore-r52-sms-fm.sms');

function setReg(fm, reg, value) {
  fm.writeAddress(reg);
  fm.writeData(value);
}

function peakOf(samples) {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  return peak;
}

test('Round 52 FM: builder, checked-in ROM, header and catalog entry match', () => {
  assert.equal(existsSync(ROM_PATH), true);
  const data = new Uint8Array(readFileSync(ROM_PATH));
  assert.deepEqual(buildSmsFmRom(), data);
  assert.equal(ROUND52_ROMS.length, 1);
  assert.equal(ROUND52_ROMS[0][1], 'polycore-r52-sms-fm.sms');
  assert.equal(data.length, 0x8000);
  assert.equal(String.fromCharCode(...data.subarray(0x7ff0, 0x7ff8)), 'TMR SEGA');
  assert.equal(data[0x7fff] >> 4, 4, 'export SMS region');
  assert.equal(data[0x7fff] & 0x0f, 0x0c, '32 KiB size code');
  let sum = 0;
  for (let i = 0; i < 0x7ff0; i++) sum = (sum + data[i]) & 0xffff;
  assert.equal(data[0x7ffa] | (data[0x7ffb] << 8), sum, 'Sega checksum');
  const cart = createSmsSystem(data).cartridge;
  assert.equal(cart.header.productCode, 5201);
  assert.equal(cart.model, 'sms');

  const catalog = checkRomCatalog({
    includeDebug: true, includeRound47Debug: true, includeRound48Audio: true,
    includeRound49: true, includeRound50: true, includeRound51: true, includeRound52: true,
  });
  assert.equal(catalog.ok, true, JSON.stringify({ missing: catalog.missing, extra: catalog.extra }));
  assert.equal(catalog.files.length, 342);
  assert.equal(catalog.listed.length, 342);
  assert.deepEqual(catalog.counts, { nes: 116, gb: 83, sms: 31, psx: 112 });
  assert.ok(catalog.files.includes('sms/polycore-r52-sms-fm.sms'));
  // Default/frontend-compatible view still hides the Round-52 ROM.
  const base = checkRomCatalog();
  assert.equal(base.files.length, 315);
  assert.equal(base.files.includes('sms/polycore-r52-sms-fm.sms'), false);
  const only52 = checkRomCatalog({ includeRound52: true });
  assert.equal(only52.ok, true);
  assert.equal(only52.files.length, 316);
  assert.deepEqual(only52.counts, { nes: 113, gb: 83, sms: 24, psx: 96 });
});

test('Round 52 FM: YM2413 instrument ROM table, names and model metadata', () => {
  assert.equal(YM2413_PATCH_ROM.length, 19);
  assert.equal(YM2413_INSTRUMENT_NAMES.length, 19);
  assert.deepEqual(Array.from(YM2413_PATCH_ROM[1]), [0x71, 0x61, 0x1e, 0x17, 0xd0, 0x78, 0x00, 0x17]);
  assert.deepEqual(Array.from(YM2413_PATCH_ROM[15]), [0x41, 0x41, 0x89, 0x03, 0xf1, 0xe4, 0xc0, 0x13]);
  assert.deepEqual(Array.from(YM2413_PATCH_ROM[16]), [0x01, 0x01, 0x18, 0x0f, 0xdf, 0xf8, 0x6a, 0x6d]);
  assert.equal(YM2413_PATCH_ROM[0].every((v) => v === 0), true, 'index 0 is the user patch');
  assert.deepEqual(Array.from(YM2413_MULTIPLIER_TABLE), [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15]);
  const violin = decodeYm2413Patch(YM2413_PATCH_ROM[1]);
  assert.equal(violin.modulator.multiplier, 1);
  assert.equal(violin.carrier.multiplier, 1);
  assert.equal(violin.modulator.attackRate, 13);
  assert.equal(violin.carrier.attackRate, 7);
  assert.equal(violin.modulator.feedback, 7);
  assert.equal(YM2413_MODEL.patchRom.kind, 'source');
  assert.equal(YM2413_MODEL.registerInterface.kind, 'source');
  assert.equal(YM2413_MODEL.rhythm.kind, 'source');
  assert.equal(YM2413_MODEL.synthesis.kind, 'source');
  assert.equal(YM2413_MODEL.output.kind, 'model');
  assert.equal(YM2413_MODEL.analog.kind, 'model');
  assert.match(YM2413_MODEL.source, /SMS Power/);
  for (const key of ['registerInterface', 'patchRom', 'rhythm', 'synthesis', 'output', 'analog']) {
    assert.ok(YM2413_MODEL[key].note.length > 15, `${key} has a reason`);
  }
});

test('Round 52 FM: nine FM channels, ports and instrument selection', () => {
  const fm = new Ym2413();
  assert.equal(fm.chOut.length, 14);
  assert.equal(fm.slots.length, 18);
  assert.equal(fm.rhythmMode, 0);
  // Port 0 = address, port 1 = data (OPLL_writeIO convention).
  fm.writeIo(0, 0x30);
  fm.writeIo(1, 0x30); // channel 0: instrument 3, volume 0
  fm.writeIo(0, 0x10);
  fm.writeIo(1, 0x40);
  fm.writeIo(0, 0x20);
  fm.writeIo(1, 0x18);
  assert.equal(fm.patchNumber[0], 3);
  assert.equal(fm.reg[0x30], 0x30);
  for (let i = 0; i < 6000; i++) fm.step(72);
  assert.notEqual(fm.mixOut, 0);
  assert.ok(Math.abs(fm.lastSample) <= 1);

  // Key on all nine melodic channels: 18 operator key flags.
  const all = new Ym2413();
  for (let ch = 0; ch < 9; ch++) {
    setReg(all, 0x30 + ch, ((ch % 15) + 1) << 4); // instruments 1..9, volume 0
    setReg(all, 0x10 + ch, 0x20 + ch * 7);
    setReg(all, 0x20 + ch, 0x10 | ((ch & 7) << 1)); // key on, block 0..7
  }
  assert.equal(all.slotKeyStatus, (1 << 18) - 1, 'all 18 operators keyed on');
  for (let i = 0; i < 4000; i++) all.step(72);
  assert.ok(Array.from(all.chOut).some((v) => v !== 0), 'nine FM channels produce output');

  // Register mirrors $19-$1F, $29-$2F, $39-$3F fold to base registers.
  const mirrored = new Ym2413();
  setReg(mirrored, 0x19, 0x55);
  setReg(mirrored, 0x29, 0x25);
  setReg(mirrored, 0x39, 0x42);
  assert.equal(mirrored.reg[0x10], 0x55);
  assert.equal(mirrored.reg[0x20], 0x25);
  assert.equal(mirrored.reg[0x30], 0x42);
  assert.equal(mirrored.patchNumber[0], 4);
});

test('Round 52 FM: rhythm mode uses fixed patches 16-18 and five rhythm outputs', () => {
  const fm = new Ym2413();
  // Recommended YM2413 application-manual frequency settings for channels 7-9.
  setReg(fm, 0x16, 0x20); setReg(fm, 0x26, 0x05);
  setReg(fm, 0x17, 0x50); setReg(fm, 0x27, 0x05);
  setReg(fm, 0x18, 0xc0); setReg(fm, 0x28, 0x01);
  setReg(fm, 0x36, 0x30); setReg(fm, 0x37, 0x00); setReg(fm, 0x38, 0x00);
  // One melodic channel before the mode switch; channels 7-9 key bits are 0.
  setReg(fm, 0x30, 0x30); setReg(fm, 0x10, 0x40); setReg(fm, 0x20, 0x18);
  setReg(fm, 0x0e, 0x20); // rhythm mode, no percussion keyed yet
  assert.equal(fm.rhythmMode, 1);
  assert.deepEqual(Array.from(fm.patchNumber), [3, 0, 0, 0, 0, 0, 16, 17, 18]);
  assert.equal(fm.slots[14].type, 3);
  assert.equal(fm.slots[15].type, 3);
  assert.equal(fm.slots[16].type, 3);
  assert.equal(fm.slots[17].type, 3);
  assert.equal(fm.slots[14].pgKeep, 1);
  assert.equal(fm.slots[17].pgKeep, 1);
  assert.equal(fm.reg[0x36] & 0xf0, 0x30, 'channel 7 register keeps BD volume');
  // Key all five percussion voices: BD bit4, SD bit3, TOM bit2, CYM bit1, HH bit0.
  setReg(fm, 0x0e, 0x3f);
  for (let i = 0; i < 6000; i++) fm.step(72);
  for (const index of [9, 10, 11, 12, 13]) {
    assert.ok(Number.isInteger(fm.chOut[index]), `rhythm output ${index}`);
  }
  assert.ok(Array.from(fm.chOut.slice(9)).some((v) => v !== 0), 'rhythm outputs are active');
  // High nibbles of $37/$38 are the HH/TOM volumes in rhythm mode.
  setReg(fm, 0x37, 0x70);
  setReg(fm, 0x38, 0x90);
  assert.equal(fm.slots[14].volume, 7 << 2);
  assert.equal(fm.slots[16].volume, 9 << 2);
  // Leaving rhythm mode restores melodic patches from the upper nibbles of
  // $36-$38 (here 3, 7, 9 for channels 7, 8, 9).
  setReg(fm, 0x0e, 0x00);
  assert.equal(fm.rhythmMode, 0);
  assert.deepEqual(Array.from(fm.patchNumber), [3, 0, 0, 0, 0, 0, 3, 7, 9]);
});

test('Round 52 FM: save state round-trips exactly, Sms switch is off by default', () => {
  const data = new Uint8Array(readFileSync(ROM_PATH));

  // Default: no FM module, no new save-state field, ports like an SMS without FM.
  const off = createSmsSystem(data);
  assert.equal(off.fm, null);
  assert.equal(off.fmEnabled, false);
  assert.equal(off.ioRead(0xf2), 0xff);
  off.ioWrite(0xf2, 0x03);
  off.ioWrite(0xf0, 0x30);
  off.ioWrite(0xf1, 0x10);
  assert.equal(off.fmAudioControl, 0);
  assert.equal(Object.hasOwn(off.saveState(), 'fm'), false);
  for (let i = 0; i < 12; i++) off.runFrame();
  assert.equal(off.read8(0xc000), 0x52, 'ROM still runs without FM');
  assert.equal(peakOf(off.drainSamples()), 0, 'ROM is silent without FM');

  // Present: ports work, ROM enables FM+PSG, rhythm+six melodic channels sound.
  const on = createSmsSystem(data, { fmEnabled: true });
  assert.equal(on.fm instanceof Ym2413, true);
  assert.equal(on.fmAudioControl, 0);
  for (let i = 0; i < 20; i++) on.runFrame();
  assert.equal(on.read8(0xc000), 0x52);
  assert.equal(on.fmAudioControl, 0x03);
  assert.equal(on.ioRead(0xf2), 0x03);
  assert.equal(on.fm.rhythmMode, 1);
  assert.deepEqual(Array.from(on.fm.patchNumber), [3, 4, 5, 6, 7, 8, 16, 17, 18]);
  assert.deepEqual(Array.from(on.fm.reg.slice(0x30, 0x39)).map((v) => v.toString(16)),
    ['30', '42', '54', '65', '76', '87', '0', '0', '0']);
  assert.equal(on.psg.stereo, 0xff);
  on.drainSamples();
  on.runFrame();
  const samples = on.drainSamples();
  assert.ok(peakOf(samples) > 0.05, 'FM ROM produces audible output with fmEnabled');
  const state = JSON.parse(JSON.stringify(on.saveState()));
  assert.ok(state.fm && state.fm.chip && state.fm.audioControl === 3);
  const restored = createSmsSystem(data, { fmEnabled: true });
  restored.loadState(state);
  assert.deepEqual(restored.fm.saveState(), on.fm.saveState());
  on.drainSamples();
  restored.drainSamples();
  on.runFrame();
  restored.runFrame();
  assert.deepEqual(Array.from(restored.drainSamples()), Array.from(on.drainSamples()),
    'FM system continues identically after loadState');
});
