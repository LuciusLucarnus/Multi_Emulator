import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import createGbCore from '../../systems/gb/wasm/gb_core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms', 'gb');

function rgb555ToRgb(color) {
  const r = color & 0x1f;
  const g = (color >> 5) & 0x1f;
  const b = (color >> 10) & 0x1f;
  const r8 = (r << 3) | (r >> 2);
  const g8 = (g << 3) | (g >> 2);
  const b8 = (b << 3) | (b >> 2);
  return (0xff000000 | (r8 << 16) | (g8 << 8) | b8) >>> 0;
}

async function withCore(romName, fn) {
  const wasm = await createGbCore();
  const bytes = readFileSync(join(ROM_DIR, romName));
  const core = wasm._gb_create();
  assert.ok(core, 'core created');
  let buffer = 0;
  try {
    buffer = wasm._malloc(bytes.length);
    assert.ok(buffer);
    wasm.HEAPU8.set(bytes, buffer);
    assert.equal(wasm._gb_load_rom(core, buffer, bytes.length), 1, romName);
    return await fn({ wasm, core, bytes });
  } finally {
    if (buffer) wasm._free(buffer);
    wasm._gb_destroy(core);
  }
}

function readPixel(wasm, core, x, y) {
  const fb = wasm._gb_framebuffer(core);
  return wasm.HEAPU32[(fb >> 2) + y * 160 + x] >>> 0;
}

function fnv1a(bytes, length) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

test('GB round 19 WASM: CGB attribute, palette and priority test ROMs render fixed pictures', async () => {
  const white = rgb555ToRgb(0x7fff);
  const red = rgb555ToRgb(0x001f);
  const green = rgb555ToRgb(0x03e0);
  const blue = rgb555ToRgb(0x7c00);
  const yellow = rgb555ToRgb(0x03ff);
  const cyan = rgb555ToRgb(0x7fe0);
  const magenta = rgb555ToRgb(0x7c1f);

  await withCore('cgb_attr_test.gb', ({ wasm, core }) => {
    assert.equal(wasm._gb_is_cgb(core), 1);
    for (let i = 0; i < 8; i++) wasm._gb_run_frame_raw(core);
    assert.equal(wasm._gb_bus_read(core, 0xc010), 0x5a);
    assert.equal(readPixel(wasm, core, 0, 0), red);
    assert.equal(readPixel(wasm, core, 8, 0), yellow);    // palette 1
    assert.equal(readPixel(wasm, core, 16, 3), blue);     // X flip
    assert.equal(readPixel(wasm, core, 23, 3), green);
    assert.equal(readPixel(wasm, core, 24, 0), green);    // Y flip
    assert.equal(readPixel(wasm, core, 32, 0), cyan);     // bank 1 + palette 1
    assert.equal(readPixel(wasm, core, 40, 3), green);    // BG priority hides OBJ
    assert.equal(readPixel(wasm, core, 48, 0), white);    // OBJ wins
    assert.equal(readPixel(wasm, core, 56, 0), rgb555ToRgb(0x0000));
  });

  await withCore('cgb_palette_test.gb', ({ wasm, core }) => {
    assert.equal(wasm._gb_is_cgb(core), 1);
    for (let i = 0; i < 8; i++) wasm._gb_run_frame_raw(core);
    assert.equal(wasm._gb_bus_read(core, 0xc010), 0x5a);
    assert.equal(readPixel(wasm, core, 3, 1), rgb555ToRgb(0x0000));  // BG p0 c0
    assert.equal(readPixel(wasm, core, 11, 3), rgb555ToRgb(0x7fe0)); // BG p1 c1
    assert.equal(readPixel(wasm, core, 59, 7), rgb555ToRgb(0x57e0)); // BG p7 c3
    assert.equal(readPixel(wasm, core, 0, 80), red);                 // OBJ p0 c1
    assert.equal(readPixel(wasm, core, 0, 84), blue);
    assert.equal(readPixel(wasm, core, 48, 82), rgb555ToRgb(0x0200)); // OBJ p3 c2
    assert.equal(readPixel(wasm, core, 112, 84), rgb555ToRgb(0x2000)); // OBJ p7 c3
    assert.equal(readPixel(wasm, core, 120, 84), rgb555ToRgb(0x0000));
  });

  await withCore('cgb_priority_test.gb', ({ wasm, core }) => {
    for (let i = 0; i < 8; i++) wasm._gb_run_frame_raw(core);
    assert.equal(wasm._gb_bus_read(core, 0xc010), 0x5a);
    assert.equal(readPixel(wasm, core, 0, 3), white);
    assert.equal(readPixel(wasm, core, 8, 3), red);    // BG prio 1 wins
    assert.equal(readPixel(wasm, core, 16, 3), red);   // OBJ prio 1 loses
    assert.equal(readPixel(wasm, core, 32, 3), white); // BG colour 0 never wins
    assert.equal(readPixel(wasm, core, 44, 3), yellow);
    assert.equal(readPixel(wasm, core, 48, 3), white); // OAM 5 masks OAM 6
    assert.equal(readPixel(wasm, core, 56, 3), red);
    assert.equal(readPixel(wasm, core, 50, 19), yellow);
    assert.equal(readPixel(wasm, core, 56, 19), white); // OAM 7 masks OAM 8
  });

  await withCore('cgb_priority_lcdc0_test.gb', ({ wasm, core }) => {
    for (let i = 0; i < 8; i++) wasm._gb_run_frame_raw(core);
    assert.equal(wasm._gb_bus_read(core, 0xc010), 0x5a);
    assert.equal(readPixel(wasm, core, 8, 3), white);  // LCDC.0=0: OBJ over BG
    assert.equal(readPixel(wasm, core, 16, 3), white);
    assert.equal(readPixel(wasm, core, 48, 3), white);
    assert.equal(readPixel(wasm, core, 56, 3), red);   // BG still rendered
    assert.equal(readPixel(wasm, core, 63, 19), white);
    assert.equal(readPixel(wasm, core, 0, 19), red);
  });
});

test('GB round 19 WASM: rumble event counter, callback-free polling, save-state roundtrip and legacy v5', async () => {
  await withCore('rumble_test.gb', ({ wasm, core }) => {
    assert.equal(wasm._gb_rumble_events(core), 0);
    assert.equal(wasm._gb_rumble_active(core), 0);
    wasm._gb_bus_write(core, 0x0000, 0x0a);
    wasm._gb_bus_write(core, 0x4000, 0x0b);
    assert.equal(wasm._gb_rumble_active(core), 1);
    assert.equal(wasm._gb_rumble_events(core), 1);
    wasm._gb_bus_write(core, 0x4000, 0x0b);  // no output change
    assert.equal(wasm._gb_rumble_events(core), 1);
    wasm._gb_bus_write(core, 0x4000, 0x03);
    assert.equal(wasm._gb_rumble_active(core), 0);
    assert.equal(wasm._gb_rumble_events(core), 2);
    wasm._gb_bus_write(core, 0x4000, 0x0b);
    assert.equal(wasm._gb_rumble_events(core), 3);

    const size = wasm._gb_save_state(core, 0, 0);
    assert.ok(size > 0);
    const stateBuf = wasm._malloc(size);
    assert.ok(stateBuf);
    try {
      assert.equal(wasm._gb_save_state(core, stateBuf, size), size);
      const stateBytes = Buffer.from(wasm.HEAPU8.subarray(stateBuf, stateBuf + size));
      // Save-state version stays 5; the new field extends the body by 4 bytes.
      assert.equal(stateBytes.readUInt32LE(4), 5);
      wasm._gb_bus_write(core, 0x4000, 0x03);
      assert.equal(wasm._gb_rumble_events(core), 4);
      assert.equal(wasm._gb_load_state(core, stateBuf, size), 1);
      assert.equal(wasm._gb_rumble_active(core), 1);
      assert.equal(wasm._gb_rumble_events(core), 4);  // restored 3 + real off->on
      // Restoring the same state again while the output already matches
      // restores the stored counter (3) unchanged.
      assert.equal(wasm._gb_load_state(core, stateBuf, size), 1);
      assert.equal(wasm._gb_rumble_events(core), 3);

      // Build the pre-round-19 v5 blob: drop the 4-byte counter and the
      // round-22/23/27 GB22/GB23/GB27 extension block before the 12-byte ROM trailer,
      // then reseal the state hash.
      const trailerStart = size - 12;
      let extStart = -1;
      for (let i = trailerStart - 13; i >= 16; --i) {
        const tag = stateBytes.toString('ascii', i, i + 4);
        if (tag === 'GB22' || tag === 'GB23' || tag === 'GB27') {
          const extLen = stateBytes.readUInt32LE(i + 8);
          if (i + 12 + extLen === trailerStart) {
            extStart = i;
            break;
          }
        }
      }
      assert.ok(extStart > 16, 'GB22/GB23/GB27 block ends right before the ROM trailer');
      const legacy = Buffer.alloc(extStart + 8);  // pre-counter body + 8-byte trailer
      stateBytes.copy(legacy, 0, 0, extStart - 4);
      stateBytes.copy(legacy, extStart - 4, trailerStart, size - 4);
      legacy.writeUInt32LE(fnv1a(legacy, legacy.length - 4), legacy.length - 4);
      const legacyBuf = wasm._malloc(legacy.length);
      assert.ok(legacyBuf);
      try {
        wasm.HEAPU8.set(legacy, legacyBuf);
        const fresh = wasm._gb_create();
        try {
          const rom = readFileSync(join(ROM_DIR, 'rumble_test.gb'));
          const romBuf = wasm._malloc(rom.length);
          try {
            wasm.HEAPU8.set(rom, romBuf);
            assert.equal(wasm._gb_load_rom(fresh, romBuf, rom.length), 1);
            assert.equal(wasm._gb_load_state(fresh, legacyBuf, legacy.length), 1);
            assert.equal(wasm._gb_rumble_active(fresh), 1);
            // Legacy blob has no counter: starts at 0, real off->on restore = 1.
            assert.equal(wasm._gb_rumble_events(fresh), 1);
          } finally {
            wasm._free(romBuf);
          }
        } finally {
          wasm._gb_destroy(fresh);
        }
      } finally {
        wasm._free(legacyBuf);
      }
    } finally {
      wasm._free(stateBuf);
    }
  });
});
