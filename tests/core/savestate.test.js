import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAVE_STATE_VERSION,
  SaveStateSlots,
  checksum32,
  deserializeState,
  serializeState,
} from '../../core/SaveState.js';

test('serializeState/deserializeState round-trips nested state', () => {
  const state = {
    system: 'nes',
    cpu: { a: 1, x: 2, y: 3, pc: 0x8123, p: 0x24, sp: 0xfd },
    ram: [0, 1, 2, 255],
    flags: [true, false],
    text: 'PolyCore ✓',
    nothing: null,
  };
  const bytes = serializeState(state);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual(deserializeState(bytes), state);
  // Envelope layout: magic (8), version (4), length (4), checksum (4), payload.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(8, true), SAVE_STATE_VERSION);
  assert.equal(bytes[0], 0x50); // 'P'
  assert.equal(bytes[5], 0x56); // 'V'
  const payload = bytes.subarray(20);
  assert.equal(view.getUint32(12, true), payload.length);
  assert.equal(view.getUint32(16, true), checksum32(payload));
});

test('deserializeState rejects corrupt and foreign data', () => {
  const bytes = serializeState({ system: 'nes', value: 42 });
  const corrupted = bytes.slice();
  corrupted[corrupted.length - 2] ^= 0x01;
  assert.throws(() => deserializeState(corrupted), /checksum/);

  const foreign = new Uint8Array(32);
  assert.throws(() => deserializeState(foreign), /Not a PolyCore save state/);
  assert.throws(() => deserializeState(new Uint8Array(4)), /truncated/);

  const shortPayload = bytes.slice(0, 20 + 3);
  const view = new DataView(shortPayload.buffer, shortPayload.byteOffset, shortPayload.byteLength);
  view.setUint32(12, 3, true);
  const payload = shortPayload.subarray(20);
  view.setUint32(16, checksum32(payload), true);
  assert.throws(() => deserializeState(shortPayload), /invalid JSON/);

  const wrongVersion = bytes.slice();
  new DataView(wrongVersion.buffer).setUint32(8, 99, true);
  assert.throws(() => deserializeState(wrongVersion), /version/);
});

test('checksum32 is stable and detects single-bit changes', () => {
  const data = new TextEncoder().encode('polycore');
  const hash = checksum32(data);
  assert.equal(checksum32(new TextEncoder().encode('polycore')), hash);
  assert.notEqual(checksum32(new TextEncoder().encode('polycord')), hash);
  assert.equal(checksum32(new Uint8Array(0)), 0x811c9dc5);
});

test('SaveStateSlots stores, loads and lists named slots', () => {
  const slots = new SaveStateSlots(['auto', 'slot1']);
  assert.deepEqual(slots.list(), [
    { name: 'auto', used: false, size: 0 },
    { name: 'slot1', used: false, size: 0 },
  ]);
  slots.save('slot1', { hp: 3, level: 2 });
  assert.equal(slots.has('slot1'), true);
  assert.deepEqual(slots.load('slot1'), { hp: 3, level: 2 });
  assert.equal(slots.list()[1].used, true);
  assert.ok(slots.list()[1].size > 20);

  slots.save('extra', { x: 1 });
  assert.deepEqual(slots.names, ['auto', 'slot1', 'extra']);

  const bytes = slots.getBytes('slot1');
  slots.setBytes('auto', bytes);
  assert.deepEqual(slots.load('auto'), { hp: 3, level: 2 });
  assert.throws(() => slots.setBytes('auto', new Uint8Array(30)), /Not a PolyCore save state/);
  assert.throws(() => slots.load('empty'), /empty/);

  slots.remove('slot1');
  assert.equal(slots.has('slot1'), false);
  assert.equal(slots.getBytes('slot1'), null);
  slots.clear();
  assert.equal(slots.has('auto'), false);
});
