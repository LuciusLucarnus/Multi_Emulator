import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  STATE_FILE_FORMAT,
  STATE_FILE_VERSION,
  buildStateFile,
  stateFileCoreForSystem,
  stateFileDownloadName,
  stateFileErrorText,
  stateFileLabel,
  parseStateFile,
  validateStateFile,
} from '../src/state-file.js';
import { NesAdapter } from '../src/nes-adapter.js';
import { SmsAdapter } from '../src/sms-adapter.js';
import { findSystem } from '../src/systems.js';
import { describeSaveStateError } from '../src/recording.js';

const NES_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-dmc.nes', import.meta.url)));
const SMS_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-sms-demo.sms', import.meta.url)));
const GG_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-gg-demo.gg', import.meta.url)));

function makeNes() {
  return new NesAdapter({ system: findSystem('nes'), rom: NES_ROM, audio: true });
}

function makeSms(id = 'sms') {
  const rom = id === 'gg' ? GG_ROM : SMS_ROM;
  return new SmsAdapter({ system: findSystem(id), rom, audio: false });
}

function run(adapter, frames) {
  for (let i = 0; i < frames; i++) adapter.runFrame(0);
}

test('round 49: buildStateFile writes format, version, core name, ROM name and state version', () => {
  const nes = makeNes();
  run(nes, 5);
  const nesState = nes.saveState();
  const createdAt = Date.UTC(2026, 11, 28, 12, 0, 0);
  const file = buildStateFile({
    systemId: 'nes', romName: 'polycore-dmc.nes', romHash: nes.romHash, state: nesState, createdAt,
  });
  assert.equal(file.format, STATE_FILE_FORMAT);
  assert.equal(file.version, STATE_FILE_VERSION);
  assert.equal(file.core, 'nes');
  assert.equal(file.coreName, 'NES');
  assert.equal(file.system, 'nes');
  assert.equal(file.coreVersion, 2);
  assert.equal(file.romName, 'polycore-dmc.nes');
  assert.equal(file.romHash, nes.romHash);
  assert.equal(file.createdAt, createdAt);
  assert.deepEqual(file.state, nesState);

  const sms = makeSms('sms');
  run(sms, 4);
  const smsFile = buildStateFile({
    systemId: 'sms', romName: 'polycore-sms-demo.sms', romHash: sms.romHash, state: sms.saveState(), createdAt,
  });
  assert.equal(smsFile.core, 'sms');
  assert.equal(smsFile.coreName, 'SMS/GG');
  assert.equal(smsFile.system, 'sms');
  assert.equal(smsFile.coreVersion, 3, 'SMS core blob version 3 inside the v1 envelope');

  const ggFile = buildStateFile({ systemId: 'gg', romName: 'polycore-gg-demo.gg', state: makeSms('gg').saveState(), createdAt });
  assert.equal(ggFile.core, 'sms');
  assert.equal(ggFile.system, 'gg');
  assert.equal(ggFile.coreVersion, 3);

  assert.deepEqual(stateFileCoreForSystem('nes'), { core: 'nes', coreName: 'NES' });
  assert.deepEqual(stateFileCoreForSystem('gbc'), { core: 'gb', coreName: 'Game Boy' });
  assert.deepEqual(stateFileCoreForSystem('unknown'), { core: 'mock', coreName: 'Mock-8' });
  assert.equal(stateFileLabel(file), 'polycore-dmc.nes · NES · v2');
  assert.equal(stateFileLabel({ romName: 'x', coreName: 'SMS/GG', coreVersion: null }), 'x · SMS/GG · v—');
});

test('round 49: stateFileDownloadName builds a safe JSON file name', () => {
  const createdAt = Date.UTC(2026, 11, 28, 12, 0, 0);
  assert.equal(
    stateFileDownloadName({ systemId: 'nes', romName: 'polycore-dmc.nes', createdAt }),
    'polycore-state-nes-polycore-dmc-2026-12-28.json',
  );
  assert.equal(
    stateFileDownloadName({ systemId: 'sms', romName: 'My ROM (EU)!.sms', createdAt }),
    'polycore-state-sms-My-ROM-EU-2026-12-28.json',
  );
  assert.equal(
    stateFileDownloadName({ systemId: 'gg', romName: '', createdAt: Number.NaN }),
    'polycore-state-gg-rom-state.json',
  );
});

test('round 49: parseStateFile round-trips NES and SMS files and rejects foreign or damaged envelopes', () => {
  const createdAt = Date.UTC(2026, 11, 28, 12, 0, 0);
  const nes = makeNes();
  run(nes, 3);
  const nesFile = buildStateFile({ systemId: 'nes', romName: 'polycore-dmc.nes', state: nes.saveState(), createdAt });
  const text = JSON.stringify(nesFile);
  const parsedNes = parseStateFile(text, { systemId: 'nes' });
  assert.equal(parsedNes.ok, true);
  assert.deepEqual(parsedNes.file, nesFile);

  const sms = makeSms('sms');
  const smsFile = buildStateFile({ systemId: 'sms', romName: 'polycore-sms-demo.sms', state: sms.saveState(), createdAt });
  const parsedSms = parseStateFile(JSON.stringify(smsFile), { systemId: 'sms' });
  assert.equal(parsedSms.ok, true);
  assert.equal(parsedSms.file.coreName, 'SMS/GG');
  assert.equal(parsedSms.file.coreVersion, 3);

  // Foreign core: an NES file on the SMS core and the reverse.
  const foreign = parseStateFile(text, { systemId: 'sms' });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.code, 'core');
  assert.match(stateFileErrorText(foreign, 'de'), /NES-Kern.*SMS\/GG-Kern/);
  assert.match(stateFileErrorText(foreign, 'en'), /NES core.*SMS\/GG core/);
  const reverse = validateStateFile(smsFile, { systemId: 'nes' });
  assert.equal(reverse.code, 'core');

  // GG and SMS share the core id but not the model.
  const ggFile = buildStateFile({ systemId: 'gg', romName: 'polycore-gg-demo.gg', state: makeSms('gg').saveState(), createdAt });
  const wrongModel = parseStateFile(JSON.stringify(ggFile), { systemId: 'sms' });
  assert.equal(wrongModel.ok, false);
  assert.equal(wrongModel.code, 'model');
  assert.match(stateFileErrorText(wrongModel, 'de'), /Game Gear.*Master System/);
  assert.match(stateFileErrorText(wrongModel, 'en'), /Game Gear.*Master System/);
  assert.equal(parseStateFile(JSON.stringify(ggFile), { systemId: 'gg' }).ok, true);

  // Damaged or unknown files.
  assert.equal(parseStateFile('', { systemId: 'nes' }).code, 'empty');
  assert.equal(parseStateFile('{not json', { systemId: 'nes' }).code, 'json');
  assert.match(stateFileErrorText(parseStateFile('{not json'), 'de'), /kein gültiges JSON/);
  assert.equal(validateStateFile(null, { systemId: 'nes' }).code, 'format');
  assert.equal(validateStateFile({ ...nesFile, format: 'other' }, { systemId: 'nes' }).code, 'format');
  assert.match(stateFileErrorText(validateStateFile({ ...nesFile, format: 'other' }), 'de'), /keine PolyCore-Spielstand-Datei/);
  const newer = validateStateFile({ ...nesFile, version: 9 }, { systemId: 'nes' });
  assert.equal(newer.code, 'version');
  assert.match(stateFileErrorText(newer, 'en'), /Unsupported file version 9 \(expected 1\)/);
  assert.equal(validateStateFile({ ...nesFile, state: {} }, { systemId: 'nes' }).code, 'state');
  assert.equal(validateStateFile({ ...nesFile, state: null }, { systemId: 'nes' }).code, 'state');
  assert.equal(stateFileErrorText({ ok: true }, 'de'), '');
  assert.equal(stateFileErrorText({ ok: false, code: 'unknown-code' }, 'de'), 'Das ist keine PolyCore-Spielstand-Datei (Format fehlt oder ist falsch).');
});

test('round 49: NES save-state file loads into a fresh adapter and continues identically', () => {
  const source = makeNes();
  run(source, 40);
  const text = JSON.stringify(buildStateFile({
    systemId: 'nes', romName: 'polycore-dmc.nes', romHash: source.romHash, state: source.saveState(),
  }));
  const parsed = parseStateFile(text, { systemId: 'nes' });
  assert.equal(parsed.ok, true);

  const target = makeNes();
  run(target, 7);
  const before = target.getDebugSnapshot();
  assert.notEqual(before.frames, source.getDebugSnapshot().frames);
  target.loadState(parsed.file.state);
  const restored = target.getDebugSnapshot();
  assert.equal(restored.frames, source.getDebugSnapshot().frames);
  assert.equal(restored.romHash, source.romHash);

  // Both machines continue deterministically from the loaded state.
  run(source, 6);
  run(target, 6);
  assert.deepEqual(Array.from(target.getFramebuffer()), Array.from(source.getFramebuffer()));
  assert.equal(target.getDebugSnapshot().frames, source.getDebugSnapshot().frames);

  // The core still rejects a state whose envelope matches but whose blob is wrong.
  const tampered = JSON.parse(text);
  tampered.state = { ...tampered.state, system: 'gb' };
  const tamperedParsed = parseStateFile(JSON.stringify(tampered), { systemId: 'nes' });
  assert.equal(tamperedParsed.ok, true, 'envelope is still valid');
  assert.throws(() => target.loadState(tamperedParsed.file.state), /Not an NES save state/);
  const diag = describeSaveStateError('Not an NES save state', 'de');
  assert.match(diag.reason, /kein Zustand/);
});

test('round 49: SMS save-state file loads into a fresh adapter and continues identically', () => {
  const source = makeSms('sms');
  run(source, 25);
  const text = JSON.stringify(buildStateFile({
    systemId: 'sms', romName: 'polycore-sms-demo.sms', romHash: source.romHash, state: source.saveState(),
  }));
  const parsed = parseStateFile(text, { systemId: 'sms' });
  assert.equal(parsed.ok, true);

  const target = makeSms('sms');
  run(target, 6);
  assert.notEqual(target.getGraphicsSnapshot().vdpState.frame, source.getGraphicsSnapshot().vdpState.frame);
  target.loadState(parsed.file.state);
  assert.equal(target.getGraphicsSnapshot().vdpState.frame, source.getGraphicsSnapshot().vdpState.frame);
  run(source, 5);
  run(target, 5);
  assert.deepEqual(Array.from(target.getFramebuffer()), Array.from(source.getFramebuffer()));

  // A corrupted SMS blob passes the envelope check but the core rejects it clearly.
  const broken = JSON.parse(text);
  delete broken.state.core.vdp.vram;
  const brokenParsed = parseStateFile(JSON.stringify(broken), { systemId: 'sms' });
  assert.equal(brokenParsed.ok, true);
  assert.throws(() => target.loadState(brokenParsed.file.state), /incomplete: VRAM/);
  const diag = describeSaveStateError('SMS/GG save state is incomplete: VRAM', 'de');
  assert.match(diag.reason, /unvollständig/i);

  // A Game Gear state is rejected on a Master System adapter.
  const gg = makeSms('gg');
  run(gg, 4);
  assert.throws(() => target.loadState(gg.saveState()), /Game Gear, not Master System/);
});
