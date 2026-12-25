import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SaveStateStore,
  SaveStateError,
  SLOT_COUNT,
  SAVE_PREFIX,
  SAVE_STATE_VERSIONS,
  saveStateVersionLabel,
  saveStateSlotVersion,
  saveStateMapperBlocks,
  saveStateCpuBlock,
  saveStateApuBlock,
  saveStateSms35Block,
  isLegacyNesState,
  MMC5_STATE_BLOCK_VERSION,
  CPU_STATE_BLOCK_VERSION,
  APU_STATE_BLOCK_VERSION,
  mapperBlockLegacy,
  mapperBlockUnsupported,
} from '../src/save-states.js';
import { createMemoryStorage } from '../src/storage.js';

const sampleState = () => ({ format: 'test-state', version: 1, system: 'nes', regs: { A: 1 }, ram: 'AAAA' });

test('round 29: SMS35 v1 blocks are read for SMS/GG; old v3 states stay compatible', () => {
  const envelope = (model, stateBlocks) => ({
    format: 'polycore-sms-state', version: 1, model,
    core: { version: 3, model, ...(stateBlocks === undefined ? {} : { stateBlocks }) },
  });
  const block = {
    format: 'SMS35',
    version: 1,
    vdp: { lineIrqCountdown: 123, ggCramLatch: 0x5a },
    psg: { noisePhase: 1, ggVolume: 7 },
    io: {
      consoleRegion: 'jp', biosPresent: false, biosBanks: [3, 1, 2],
      biosWriteDetected: true, biosWrites: 4, biosSlotWrites: 5, biosMapperWrites: 6,
    },
  };
  const expected = {
    format: 'SMS35',
    version: 1,
    vdp: { lineIrqCountdown: 123, ggCramLatch: 0x5a },
    psg: { noisePhase: 1, ggVolume: 7 },
    io: {
      consoleRegion: 'jp', biosPresent: false, biosBanks: [3, 1, 2],
      biosWriteDetected: true, biosWrites: 4, biosSlotWrites: 5, biosMapperWrites: 6,
    },
  };
  assert.deepEqual(saveStateSms35Block('sms', envelope('sms', block)), expected);
  assert.deepEqual(saveStateSms35Block('gg', envelope('gg', block)), expected);
  // A raw core save state (without the JSON envelope) works too.
  assert.deepEqual(saveStateSms35Block('sms', { version: 3, stateBlocks: block }), expected);

  // Old v3 states without a block, wrong format/version and other systems
  // return null so the slot keeps its plain v3 display and loads unchanged.
  assert.equal(saveStateSms35Block('sms', envelope('sms')), null);
  assert.equal(saveStateSms35Block('gg', { core: { version: 3 } }), null);
  assert.equal(saveStateSms35Block('sms', envelope('sms', { ...block, format: 'SMS34' })), null);
  assert.equal(saveStateSms35Block('sms', envelope('sms', { ...block, version: 2 })), null);
  assert.equal(saveStateSms35Block('sms', envelope('sms', { version: 1 })), null);
  assert.equal(saveStateSms35Block('nes', envelope('sms', block)), null);
  assert.equal(saveStateSms35Block('sms', null), null);
  assert.equal(saveStateSms35Block('sms', { core: [] }), null);

  // A valid block with missing fields keeps the block but reports null fields.
  const sparse = saveStateSms35Block('sms', envelope('sms', { format: 'SMS35', version: 1, vdp: { lineIrqCountdown: 9 }, io: { biosBanks: [1, 'x'] } }));
  assert.deepEqual(sparse, {
    format: 'SMS35', version: 1,
    vdp: { lineIrqCountdown: 9, ggCramLatch: null },
    psg: { noisePhase: null, ggVolume: null },
    io: {
      consoleRegion: null, biosPresent: null, biosBanks: [1, null],
      biosWriteDetected: null, biosWrites: null, biosSlotWrites: null, biosMapperWrites: null,
    },
  });
});

test('constants match the UI contract', () => {
  assert.equal(SLOT_COUNT, 4);
  assert.equal(SAVE_PREFIX, 'polycore.v1.state');
});

test('save-state version labels distinguish NES v2, GB v5, SMS/GG v3 and PS1 v5', () => {
  assert.deepEqual(SAVE_STATE_VERSIONS, { nes: 2, gb: 5, gbc: 5, sms: 3, gg: 3, ps1: 5 });
  assert.equal(saveStateVersionLabel('nes'), 'Save states v2');
  assert.equal(saveStateVersionLabel('gb'), 'Save states v5');
  assert.equal(saveStateVersionLabel('gbc'), 'Save states v5');
  assert.equal(saveStateVersionLabel('sms'), 'Save states v3');
  assert.equal(saveStateVersionLabel('gg'), 'Save states v3');
  assert.equal(saveStateVersionLabel('ps1'), 'Save states v5');
  assert.deepEqual(saveStateSlotVersion('ps1', { system: 'PSX', version: 5 }), { version: 5, latest: 5, legacy: false });
  assert.deepEqual(saveStateSlotVersion('ps1', { system: 'PSX', version: 4 }), { version: 4, latest: 5, legacy: true });
  assert.deepEqual(saveStateSlotVersion('ps1', { system: 'PSX', version: 3 }), { version: 3, latest: 5, legacy: true });
  assert.equal(saveStateVersionLabel(null), '');
  assert.equal(saveStateVersionLabel('mock'), '');
});

test('round 25: slot version helper shows the stored state version per slot', () => {
  assert.deepEqual(saveStateSlotVersion('nes', { version: 2, block: { tag: 'NES2' } }), { version: 2, latest: 2, legacy: false });
  assert.deepEqual(saveStateSlotVersion('nes', { version: 1 }), { version: 1, latest: 2, legacy: true });
  assert.deepEqual(saveStateSlotVersion('gb', { version: 5 }), { version: 5, latest: 5, legacy: false });
  assert.deepEqual(saveStateSlotVersion('gbc', { version: 4 }), { version: 4, latest: 5, legacy: true });
  // SMS/GG slots wrap the core blob: the envelope is v1, the core blob v3.
  assert.deepEqual(
    saveStateSlotVersion('sms', { format: 'polycore-sms-state', version: 1, core: { version: 3 } }),
    { version: 3, latest: 3, legacy: false },
  );
  assert.deepEqual(saveStateSlotVersion('gg', { core: { version: 3 } }), { version: 3, latest: 3, legacy: false });
  assert.equal(saveStateSlotVersion('nes', null), null);
  assert.equal(saveStateSlotVersion('nes', []), null);
  assert.equal(saveStateSlotVersion('nes', { version: 'x' }), null);
  assert.equal(saveStateSlotVersion('nes', { version: 0 }), null);
  assert.equal(saveStateSlotVersion('gb', {}), null);
  assert.equal(saveStateSlotVersion('sms', { version: 1 }), null);
  assert.equal(saveStateSlotVersion('mock', { version: 7 }).latest, null);
  assert.equal(saveStateSlotVersion('mock', { version: 7 }).legacy, false);

  assert.equal(isLegacyNesState('nes', { version: 1 }), true);
  assert.equal(isLegacyNesState('nes', { version: 1, system: 'nes' }), true);
  assert.equal(isLegacyNesState('nes', { version: 2, block: { tag: 'NES2' } }), false);
  assert.equal(isLegacyNesState('nes', {}), false);
  assert.equal(isLegacyNesState('nes', null), false);
  assert.equal(isLegacyNesState('gb', { version: 1 }), false);
});

test('round 27: mapper sub-blocks in a state are read with their version', () => {
  const nes2 = (mapper) => ({
    version: 2,
    block: { tag: 'NES2', version: 1, length: 1, payload: { cpu: {}, ppu: {}, apu: {}, ...(mapper === undefined ? {} : { mapper }) } },
  });
  const mmc5 = nes2({ name: 'MMC5', version: 1, state: { prgMode: 0, exram: [] } });
  assert.deepEqual(saveStateMapperBlocks('nes', mmc5), [{ name: 'MMC5', version: 1 }]);
  assert.deepEqual(saveStateMapperBlocks('nes', nes2(undefined)), [], 'NROM state has no mapper block');
  assert.deepEqual(saveStateMapperBlocks('nes', { version: 1 }), [], 'legacy v1 state has no NES2 block');
  assert.deepEqual(saveStateMapperBlocks('nes', { version: 2 }), [], 'missing block');
  assert.deepEqual(saveStateMapperBlocks('nes', { version: 2, block: { tag: 'OTHER', payload: { mapper: { name: 'MMC5', version: 1 } } } }), []);
  assert.deepEqual(saveStateMapperBlocks('nes', { version: 2, block: { tag: 'NES2', payload: { mapper: [] } } }), []);
  assert.deepEqual(saveStateMapperBlocks('nes', { version: 2, block: { tag: 'NES2', payload: { mapper: null } } }), []);
  assert.deepEqual(saveStateMapperBlocks('gb', mmc5), [], 'only NES carries the NES2 mapper block');
  assert.deepEqual(saveStateMapperBlocks('nes', null), []);
  // Missing version or name stays honest instead of inventing one.
  assert.deepEqual(saveStateMapperBlocks('nes', nes2({ version: 1 })), [{ name: 'Mapper', version: 1 }]);
  assert.deepEqual(saveStateMapperBlocks('nes', nes2({ name: 'MMC3' })), [{ name: 'MMC3', version: null }]);
});

test('round 28: MMC5 v2 blocks expose ExRAM arbitration, pending writes, last conflict and PPU totalDots', () => {
  const nes2 = (mapper, ppu = {}) => ({
    version: 2,
    block: { tag: 'NES2', version: 1, length: 1, payload: { cpu: {}, apu: {}, ppu, mapper } },
  });
  const v2 = nes2({
    name: 'MMC5',
    version: 2,
    state: {
      exramArbitration: { cpuWins: 5, ppuWins: 3 },
      exramPendingWrites: [{ dot: 260, address: 0x3c0, value: 0x55, previous: 0x00, mode: 2 }],
      exramLastConflict: { dot: 260, address: 0x3c0, mode: 2, winner: 'ppu' },
    },
  }, { totalDots: 5678 });
  assert.deepEqual(saveStateMapperBlocks('nes', v2), [{
    name: 'MMC5',
    version: 2,
    mmc5: {
      exramArbitration: { cpuWins: 5, ppuWins: 3 },
      exramPendingWrites: [{ dot: 260, address: 0x3c0, value: 0x55, previous: 0, mode: 2 }],
      exramLastConflict: { dot: 260, address: 0x3c0, mode: 2, winner: 'ppu' },
      ppuTotalDots: 5678,
    },
  }]);

  // Old MMC5 v1 blocks still read without errors and keep the plain shape.
  const v1 = nes2({ name: 'MMC5', version: 1, state: { prgMode: 0, exram: [] } }, { totalDots: 99 });
  assert.deepEqual(saveStateMapperBlocks('nes', v1), [{ name: 'MMC5', version: 1 }]);

  // A valid "no conflict yet" v2 block uses zero counts, an empty list and null.
  const clear = nes2({
    name: 'MMC5',
    version: 2,
    state: {
      exramArbitration: { cpuWins: 0, ppuWins: 0 },
      exramPendingWrites: [],
      exramLastConflict: null,
    },
  }, { totalDots: 0 });
  assert.deepEqual(saveStateMapperBlocks('nes', clear), [{
    name: 'MMC5',
    version: 2,
    mmc5: {
      exramArbitration: { cpuWins: 0, ppuWins: 0 },
      exramPendingWrites: [],
      exramLastConflict: null,
      ppuTotalDots: 0,
    },
  }]);

  // Missing or partial v2 fields stay null instead of inventing zeros.
  const sparse = nes2({ name: 'MMC5', version: 2, state: {} }, {});
  const sparseBlock = saveStateMapperBlocks('nes', sparse)[0];
  assert.deepEqual(sparseBlock.mmc5, {
    exramArbitration: null,
    exramPendingWrites: null,
    ppuTotalDots: null,
  });
  assert.equal('exramLastConflict' in sparseBlock.mmc5, false, 'missing conflict field is not turned into a null conflict');
  const partial = nes2({
    name: 'MMC5',
    version: 2,
    state: {
      exramArbitration: { cpuWins: 4 },
      exramPendingWrites: [{ dot: 12 }],
      exramLastConflict: { dot: 12, winner: 'cpu' },
    },
  }, { totalDots: 42.5 });
  assert.deepEqual(saveStateMapperBlocks('nes', partial)[0].mmc5, {
    exramArbitration: { cpuWins: 4, ppuWins: null },
    exramPendingWrites: [{ dot: 12, address: null, value: null, previous: null, mode: null }],
    exramLastConflict: { dot: 12, address: null, mode: null, winner: 'cpu' },
    ppuTotalDots: null,
  });
});

test('round 30: MMC5 v3 blocks expose live MMC5A/timer fields; v1/v2 are old, v4 is rejected', () => {
  assert.equal(MMC5_STATE_BLOCK_VERSION, 3);
  const nes2 = (mapper, ppu = { totalDots: 5678 }) => ({
    version: 2,
    block: { tag: 'NES2', version: 1, length: 1, payload: { cpu: {}, apu: {}, ppu, mapper } },
  });
  const v3State = {
    name: 'MMC5',
    version: 3,
    state: {
      exramArbitration: { cpuWins: 5, ppuWins: 3 },
      exramPendingWrites: [],
      exramLastConflict: null,
      mmc5aPortControl: 0xc0,
      mmc5aPortData: 0x00,
      mmc5aPinInputCl3: 1,
      mmc5aPinInputSl3: 0,
      mmc5aCl3Strobes: 2,
      mmc5aSl3Strobes: 1,
      mmc5aLastStrobe: { pin: 'CL3', kind: 'read', address: 0x5800, cycle: 12, dot: 38 },
      mmc5aTimerValue: 0x1234,
      mmc5aTimerRunning: true,
      mmc5aTimerIrqFlag: false,
    },
  };
  const v3 = nes2(v3State);
  const blocks = saveStateMapperBlocks('nes', v3);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].name, 'MMC5');
  assert.equal(blocks[0].version, 3);
  assert.equal(blocks[0].unsupported, undefined, 'v3 is supported');
  assert.equal(mapperBlockLegacy(blocks[0]), false);
  assert.equal(mapperBlockUnsupported(blocks[0]), false);
  assert.deepEqual(blocks[0].mmc5, {
    exramArbitration: { cpuWins: 5, ppuWins: 3 },
    exramPendingWrites: [],
    exramLastConflict: null,
    ppuTotalDots: 5678,
    mmc5a: {
      portControl: 0xc0,
      portData: 0,
      pinInputCl3: 1,
      pinInputSl3: 0,
      cl3Strobes: 2,
      sl3Strobes: 1,
      lastStrobe: { pin: 'CL3', kind: 'read', address: 0x5800, cycle: 12, dot: 38 },
      timerValue: 0x1234,
      timerRunning: true,
      timerIrqFlag: false,
    },
  });
  // Mutating the parsed copy never touches the stored state.
  blocks[0].mmc5.mmc5a.lastStrobe.pin = 'SL3';
  assert.equal(v3.block.payload.mapper.state.mmc5aLastStrobe.pin, 'CL3');

  // A v3 block with missing fields keeps every missing value null instead of
  // inventing pins, strobes or timer values; an explicit null strobe is "none".
  const sparse = saveStateMapperBlocks('nes', nes2({ name: 'MMC5', version: 3, state: { mmc5aLastStrobe: null } }))[0];
  assert.deepEqual(sparse.mmc5.mmc5a, {
    portControl: null, portData: null,
    pinInputCl3: null, pinInputSl3: null,
    cl3Strobes: null, sl3Strobes: null,
    lastStrobe: null,
    timerValue: null, timerRunning: null, timerIrqFlag: null,
  });
  assert.equal('lastStrobe' in saveStateMapperBlocks('nes', nes2({ name: 'MMC5', version: 3, state: {} }))[0].mmc5.mmc5a, false, 'missing last strobe stays missing');
  const partial = saveStateMapperBlocks('nes', nes2({
    name: 'MMC5', version: 3,
    state: { mmc5aPinInputSl3: 1, mmc5aCl3Strobes: 7, mmc5aTimerValue: 0xffff, mmc5aTimerRunning: true },
  }, {}))[0];
  assert.deepEqual(partial.mmc5.mmc5a, {
    portControl: null, portData: null,
    pinInputCl3: null, pinInputSl3: 1,
    cl3Strobes: 7, sl3Strobes: null,
    timerValue: 0xffff, timerRunning: true, timerIrqFlag: null,
  });

  // Old v2 and v1 blocks keep loading/reading and are flagged as older.
  const v2State = {
    name: 'MMC5', version: 2,
    state: {
      exramArbitration: { cpuWins: 1, ppuWins: 1 },
      exramPendingWrites: [],
      exramLastConflict: null,
      mmc5aPortControl: 0xc0, mmc5aPortData: 0, mmc5aTimerValue: 0, mmc5aTimerRunning: false, mmc5aTimerIrqFlag: false,
    },
  };
  const v2 = saveStateMapperBlocks('nes', nes2(v2State))[0];
  assert.equal(v2.version, 2);
  assert.equal(mapperBlockLegacy(v2), true);
  assert.equal(mapperBlockUnsupported(v2), false);
  assert.deepEqual(v2.mmc5.mmc5a, {
    portControl: 0xc0, portData: 0,
    pinInputCl3: null, pinInputSl3: null,
    cl3Strobes: null, sl3Strobes: null,
    timerValue: 0, timerRunning: false, timerIrqFlag: false,
  });
  const v1 = saveStateMapperBlocks('nes', nes2({ name: 'MMC5', version: 1, state: { prgMode: 0 } }))[0];
  assert.deepEqual(v1, { name: 'MMC5', version: 1 });
  assert.equal(mapperBlockLegacy(v1), true);
  assert.equal(mapperBlockUnsupported(v1), false);
  assert.equal(mapperBlockLegacy({ name: 'MMC3', version: 1 }), false, 'only MMC5 has a v3 format');

  // A v4 mapper block is explicitly rejected up front (the core throws too).
  const v4 = saveStateMapperBlocks('nes', nes2({ name: 'MMC5', version: 4, state: {} }))[0];
  assert.deepEqual(v4, { name: 'MMC5', version: 4, unsupported: true, latestVersion: 3 });
  assert.equal(mapperBlockUnsupported(v4), true);
  assert.equal(mapperBlockLegacy(v4), false);
  assert.equal('mmc5' in v4, false, 'unsupported v4 block is not parsed as v3 details');
});

test('round 31: NES2 CPU/APU sub-block versions are read; old CPU blocks are legacy, CPU v3 is rejected', () => {
  assert.equal(CPU_STATE_BLOCK_VERSION, 2);
  assert.equal(APU_STATE_BLOCK_VERSION, 2);
  const nes2 = (cpu, apu = { version: 2 }) => ({
    version: 2,
    block: { tag: 'NES2', version: 1, length: 1, payload: { cpu, apu, ppu: {}, mapper: { name: 'MMC5', version: 3, state: {} } } },
  });
  assert.deepEqual(saveStateCpuBlock('nes', nes2({ version: 2, cycleBase: 7 })), { version: 2, latest: 2, legacy: false });
  assert.deepEqual(saveStateApuBlock('nes', nes2({ version: 2, cycleBase: 7 })), { version: 2, latest: 2, legacy: false });
  // CPU v1 and unversioned old payloads still load with cycleBase default 0.
  assert.deepEqual(saveStateCpuBlock('nes', nes2({ version: 1 })), { version: 1, latest: 2, legacy: true });
  assert.deepEqual(saveStateCpuBlock('nes', nes2({})), { version: null, latest: 2, legacy: true });
  assert.deepEqual(saveStateApuBlock('nes', nes2({ version: 2 }, { version: 1 })), { version: 1, latest: 2, legacy: true });
  assert.deepEqual(saveStateApuBlock('nes', nes2({ version: 2 }, {})), { version: null, latest: 2, legacy: true });
  // CPU v3 is rejected like mapper v4.
  assert.deepEqual(saveStateCpuBlock('nes', nes2({ version: 3, cycleBase: 7 })), {
    version: 3, latest: 2, legacy: false, unsupported: true, latestVersion: 2,
  });
  // No NES2 block (legacy NES v1), other systems and missing payloads return null.
  assert.equal(saveStateCpuBlock('nes', { version: 1, cpu: { version: 2 } }), null);
  assert.equal(saveStateApuBlock('nes', { version: 1, apu: { version: 2 } }), null);
  assert.equal(saveStateCpuBlock('nes', { version: 2, block: { tag: 'OTHER', payload: { cpu: {} } } }), null);
  assert.equal(saveStateApuBlock('nes', nes2({ version: 2 }, null)), null);
  assert.equal(saveStateCpuBlock('sms', nes2({ version: 2 })), null);
  assert.equal(saveStateApuBlock('sms', nes2({ version: 2 })), null);
});

test('save, load, inspect, list, count and delete work per system', () => {
  const storage = createMemoryStorage();
  let clock = 1_700_000_000_000;
  const store = new SaveStateStore(storage, { now: () => (clock += 1000) });
  assert.equal(store.key('nes', 0), 'polycore.v1.state.nes.0');

  assert.deepEqual(store.list('nes').map((s) => s.slot), [0, 1, 2, 3]);
  assert.equal(store.list('nes').every((s) => s.entry === null && s.corrupt === false), true);
  assert.equal(store.load('nes', 0), null);
  assert.equal(store.count('nes'), 0);

  const first = store.save('nes', 1, {
    romName: 'polycore-demo.rom',
    romHash: 'A1B2C3D4',
    thumbnail: 'data:image/jpeg;base64,AAAA',
    state: sampleState(),
  });
  assert.equal(first.overwritten, false);
  assert.equal(first.entry.version, 1);
  assert.equal(first.entry.systemId, 'nes');
  assert.equal(first.entry.slot, 1);
  assert.equal(first.entry.romName, 'polycore-demo.rom');
  assert.equal(first.entry.romHash, 'A1B2C3D4');
  assert.equal(first.entry.thumbnail, 'data:image/jpeg;base64,AAAA');
  assert.equal(first.entry.createdAt, 1_700_000_001_000);
  assert.deepEqual(first.entry.state, sampleState());

  // Stored under its own key and round-trips through JSON.
  const raw = storage.getItem('polycore.v1.state.nes.1');
  assert.equal(typeof raw, 'string');
  assert.deepEqual(JSON.parse(raw), first.entry);
  assert.deepEqual(store.load('nes', 1), first.entry);
  assert.equal(store.count('nes'), 1);

  const inspected = store.inspect('nes', 1);
  assert.equal(inspected.corrupt, false);
  assert.equal(inspected.entry.romName, 'polycore-demo.rom');

  // Overwriting reports overwritten: true and keeps the new payload.
  const second = store.save('nes', 1, { romName: 'other.nes', state: { ...sampleState(), ram: 'BBBB' } });
  assert.equal(second.overwritten, true);
  assert.equal(second.entry.romName, 'other.nes');
  assert.equal(second.entry.romHash, '');
  assert.equal(second.entry.thumbnail, '');
  assert.equal(second.entry.state.ram, 'BBBB');
  assert.equal(second.entry.createdAt, 1_700_000_002_000);
  assert.equal(store.count('nes'), 1);

  // Defaults for missing metadata.
  store.save('nes', 3, { state: sampleState() });
  assert.equal(store.load('nes', 3).romName, 'Unknown ROM');
  assert.equal(store.load('nes', 3).romHash, '');

  // Other systems are isolated.
  assert.equal(store.load('gb', 1), null);
  store.save('gb', 1, { romName: 'game.gb', state: { ...sampleState(), system: 'gb' } });
  assert.equal(store.load('nes', 1).romName, 'other.nes');
  assert.equal(store.load('gb', 1).romName, 'game.gb');
  assert.equal(store.count('nes'), 2);
  assert.equal(store.count('gb'), 1);
  assert.equal(store.list('nes').filter((s) => s.entry).length, 2);

  // Delete only touches the requested slot.
  assert.equal(store.delete('nes', 1), true);
  assert.equal(store.load('nes', 1), null);
  assert.equal(store.count('nes'), 1);
  assert.notEqual(store.load('gb', 1), null);
  assert.equal(store.delete('nes', 1), true); // deleting an empty slot is harmless
});

test('save validates slot index and payload', () => {
  const store = new SaveStateStore(createMemoryStorage());
  for (const slot of [-1, 4, 1.5, NaN, '0', null]) {
    assert.throws(() => store.save('nes', slot, { state: sampleState() }), (error) => {
      return error instanceof SaveStateError && error.code === 'slot';
    });
  }
  for (const payload of [null, undefined, {}, { state: null }, 'x']) {
    assert.throws(() => store.save('nes', 0, payload), (error) => {
      return error instanceof SaveStateError && error.code === 'payload';
    });
  }
  assert.equal(store.count('nes'), 0);
});

test('save maps quota errors to SaveStateError with code "quota"', () => {
  const storage = createMemoryStorage();
  const store = new SaveStateStore(storage);
  const originalSet = storage.setItem.bind(storage);
  storage.setItem = (key, value) => {
    const error = new Error('quota');
    error.name = 'QuotaExceededError';
    throw error;
  };
  assert.throws(() => store.save('nes', 0, { state: sampleState() }), (error) => {
    return error instanceof SaveStateError && error.code === 'quota' && /storage is full/i.test(error.message);
  });
  storage.setItem = (key, value) => {
    throw new Error('SecurityError');
  };
  assert.throws(() => store.save('nes', 0, { state: sampleState() }), (error) => {
    return error instanceof SaveStateError && error.code === 'storage';
  });
  storage.setItem = originalSet;
  assert.equal(store.save('nes', 0, { state: sampleState() }).overwritten, false);
});

test('corrupt entries are reported but never thrown on read', () => {
  const storage = createMemoryStorage();
  const store = new SaveStateStore(storage);
  storage.setItem('polycore.v1.state.nes.0', '{not json');
  storage.setItem('polycore.v1.state.nes.2', JSON.stringify({ version: 1, systemId: 'nes', slot: 2 })); // missing state
  storage.setItem('polycore.v1.state.nes.3', 'null');

  const list = store.list('nes');
  assert.equal(list[0].corrupt, true);
  assert.equal(list[0].entry, null);
  assert.equal(list[1].corrupt, false);
  assert.equal(list[1].entry, null);
  assert.equal(list[2].corrupt, true);
  assert.equal(list[3].corrupt, true);
  assert.equal(store.load('nes', 0), null);
  assert.equal(store.load('nes', 2), null);
  assert.equal(store.count('nes'), 0);

  // Saving over a corrupt slot works.
  const saved = store.save('nes', 0, { state: sampleState() });
  assert.equal(saved.overwritten, true);
  assert.equal(store.inspect('nes', 0).corrupt, false);
  assert.equal(store.load('nes', 0).state.format, 'test-state');
});

test('storage failures on read or remove degrade gracefully', () => {
  const broken = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    },
  };
  const store = new SaveStateStore(broken);
  assert.equal(store.load('nes', 0), null);
  assert.deepEqual(store.inspect('nes', 0), { slot: 0, entry: null, corrupt: false });
  assert.equal(store.list('nes').length, 4);
  assert.equal(store.count('nes'), 0);
  assert.equal(store.delete('nes', 0), false);
  assert.throws(() => store.save('nes', 0, { state: sampleState() }), (error) => error instanceof SaveStateError && error.code === 'storage');
});

test('custom slot counts are honoured', () => {
  const store = new SaveStateStore(createMemoryStorage(), { prefix: 'custom', slotCount: 2 });
  assert.equal(store.list('nes').length, 2);
  assert.equal(store.key('nes', 1), 'custom.nes.1');
  store.save('nes', 1, { state: sampleState() });
  assert.throws(() => store.save('nes', 2, { state: sampleState() }), /Invalid slot/);
});
