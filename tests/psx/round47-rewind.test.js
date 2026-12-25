import test from 'node:test';
import assert from 'node:assert/strict';
import { PsxSystem } from '../../systems/psx/System.js';
import {
  PsxRewindBuffer,
  PSX_REWIND_DEFAULT_FRAMES,
  PSX_REWIND_MAX_FRAMES,
  PSX_REWIND_MIN_FRAMES,
  PSX_REWIND_FPS,
  normalizePsxRewindOptions,
} from '../../systems/psx/Rewind.js';

function setupStaticScene() {
  const sys = new PsxSystem({ rewind: false });
  sys.gpu.writeGp1(0x03000000); // display enable
  sys.gpu.writeGp1(0x08000001); // 320x240
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 640; x++) {
      sys.gpu.writeVram(x, y, (x * 31 + y * 17 + ((x >> 3) ^ (y >> 3)) * 257) & 0x7fff);
    }
  }
  return sys;
}

function setSceneDisplayStart(sys, frameNumber) {
  const x = (frameNumber * 13) % 160;
  const y = (frameNumber * 7) % 100;
  // Changing GP1(05h) changes the frame hash without touching VRAM, so the
  // ring can share the VRAM/SPU base64 strings between snapshots.
  sys.gpu.writeGp1(0x05000000 | ((y & 0x1ff) << 10) | (x & 0x3ff));
}

function runSceneFrame(sys) {
  const next = sys.frameNumber + 1;
  setSceneDisplayStart(sys, next);
  const record = sys.endFrame();
  assert.equal(record.frame, next);
  return record;
}

test('Round 47 rewind options: default 300 frames, max 1800, frames > capacity > seconds precedence and clamps', () => {
  assert.equal(PSX_REWIND_DEFAULT_FRAMES, 300);
  assert.equal(PSX_REWIND_MAX_FRAMES, 1800);
  assert.equal(PSX_REWIND_MIN_FRAMES, 1);
  assert.equal(PSX_REWIND_FPS, 60);

  assert.deepEqual(normalizePsxRewindOptions(), { capacity: 300, fixedFrames: 300 });
  assert.deepEqual(normalizePsxRewindOptions({}), { capacity: 300, fixedFrames: 300 });
  assert.deepEqual(normalizePsxRewindOptions({ frames: 450 }), { capacity: 450, fixedFrames: 450 });
  assert.deepEqual(normalizePsxRewindOptions({ frames: 1800 }), { capacity: 1800, fixedFrames: 1800 });
  assert.deepEqual(normalizePsxRewindOptions({ frames: 5000 }), { capacity: 1800, fixedFrames: 1800 });
  assert.deepEqual(normalizePsxRewindOptions({ frames: 0 }), { capacity: 1, fixedFrames: 1 });
  assert.deepEqual(normalizePsxRewindOptions({ frames: -5 }), { capacity: 1, fixedFrames: 1 });
  assert.deepEqual(normalizePsxRewindOptions({ capacity: 500 }), { capacity: 500, fixedFrames: null });
  assert.deepEqual(normalizePsxRewindOptions({ capacity: 9999 }), { capacity: 1800, fixedFrames: null });
  assert.deepEqual(normalizePsxRewindOptions({ seconds: 2.5 }), { capacity: 150, fixedFrames: null });
  assert.deepEqual(normalizePsxRewindOptions({ seconds: 100 }), { capacity: 1800, fixedFrames: null });
  assert.deepEqual(
    normalizePsxRewindOptions({ frames: 7, capacity: 9, seconds: 1 }),
    { capacity: 7, fixedFrames: 7 },
    'frames wins over capacity and seconds',
  );
  assert.deepEqual(
    normalizePsxRewindOptions({ capacity: 9, seconds: 1 }),
    { capacity: 9, fixedFrames: null },
    'capacity wins over seconds',
  );

  const sys = new PsxSystem({ rewind: false });
  assert.equal(sys.rewind, null);
  assert.deepEqual(sys.getRewindInfo(), {
    enabled: false,
    capacity: 0,
    frames: 0,
    canRewind: false,
    seconds: 0,
    fixedFrames: null,
  });
  assert.equal(sys.getRewindMemoryBytes(), 0);
  assert.equal(sys.canRewind, false);
  assert.equal(sys.captureRewindState(), false);
  assert.equal(sys.rewindFrames(5), 0);
  sys.disableRewind(); // idempotent when already off

  // Disabled rewind must not call saveState() or do snapshot/base64 work.
  let saveCalls = 0;
  sys.saveState = () => {
    saveCalls += 1;
    throw new Error('saveState must not run while rewind is disabled');
  };
  sys.gpu.writeVram(0, 0, 0x1234);
  sys.beginFrame();
  sys.endFrame();
  sys.endFrame();
  assert.equal(saveCalls, 0, 'no snapshot state is built with rewind off');
  assert.equal(sys.getRewindMemoryBytes(), 0);

  // Default constructor creates an enabled, empty ring that seeds lazily on
  // the first step/beginFrame/endFrame.
  const lazy = new PsxSystem();
  assert.ok(lazy.rewind instanceof PsxRewindBuffer);
  assert.deepEqual(lazy.getRewindInfo(), {
    enabled: true,
    capacity: 300,
    frames: 0,
    canRewind: false,
    seconds: 0,
    fixedFrames: 300,
  });
  lazy.beginFrame();
  assert.equal(lazy.getRewindInfo().frames, 1, 'beginFrame seeds the initial snapshot');

  const maxed = new PsxSystem({ rewind: { frames: 9999 } });
  assert.equal(maxed.getRewindInfo().capacity, 1800);
  assert.equal(maxed.getRewindInfo().fixedFrames, 1800);
  assert.equal(maxed.setRewindOptions({ frames: 4000 }), false, 'same clamped capacity reports no change');
  assert.equal(maxed.getRewindInfo().capacity, 1800);
  maxed.setRewindOptions(false);
  assert.equal(maxed.rewind, null);
  assert.equal(maxed.getRewindInfo().enabled, false);
  assert.equal(maxed.setRewindOptions({ frames: 12 }), true, 'setRewindOptions re-enables and seeds immediately');
  assert.equal(maxed.getRewindInfo().enabled, true);
  assert.equal(maxed.getRewindInfo().capacity, 12);
  assert.equal(maxed.getRewindInfo().frames, 1);
  assert.equal(maxed.getRewindInfo().fixedFrames, 12);

  // enableRewind() seeds immediately; disableRewind() drops the ring.
  const enabled = new PsxSystem({ rewind: false });
  enabled.enableRewind({ seconds: 1 });
  assert.equal(enabled.getRewindInfo().capacity, 60);
  assert.equal(enabled.getRewindInfo().frames, 1);
  enabled.disableRewind();
  assert.equal(enabled.rewind, null);
  assert.equal(enabled.getRewindMemoryBytes(), 0);
});

test('Round 47 rewind 300 back then 300 forward: frame hashes and final v5 state are identical', () => {
  const sys = setupStaticScene();
  sys.enableRewind({ frames: 300 });
  const initialHash = sys.getFrameHash();
  const memoryAtStart = sys.getRewindMemoryBytes();
  assert.ok(memoryAtStart > 1_000_000, 'initial snapshot holds shared VRAM/SPU RAM state');

  const firstHashes = [];
  const start = Date.now();
  for (let i = 0; i < 300; i++) firstHashes.push(runSceneFrame(sys).frameHash);
  const forwardMs = Date.now() - start;
  assert.equal(firstHashes.length, 300);
  assert.equal(new Set(firstHashes).size, 300, 'each frame has a distinct hash');
  assert.equal(sys.frameNumber, 300);
  assert.equal(sys.getRewindInfo().frames, 301, 'capacity+1 snapshots: current + 300 rewindable');
  assert.equal(sys.getRewindInfo().seconds, 5);
  assert.equal(sys.getRewindInfo().enabled, true);
  assert.equal(sys.getRewindInfo().canRewind, true);
  assert.equal(sys.canRewind, true);
  assert.ok(forwardMs < 30000, `300 captured frames stayed fast (${forwardMs} ms)`);
  const memoryAt300 = sys.getRewindMemoryBytes();
  assert.ok(memoryAt300 < 80_000_000, `shared VRAM/SPU strings keep static ring bounded (${memoryAt300} bytes)`);
  const firstEntry = sys.rewind.entries[0];
  assert.ok(sys.rewind.entries.every((entry) => entry.vramText === firstEntry.vramText), 'unchanged VRAM string is shared');
  assert.ok(sys.rewind.entries.every((entry) => entry.spuRamText === firstEntry.spuRamText), 'unchanged SPU RAM string is shared');
  const savedAt300 = sys.saveState();
  assert.equal(savedAt300.blocks.debug.state.frameNumber, 300);

  const rewound = sys.rewindFrames(300);
  assert.equal(rewound, 300);
  assert.equal(sys.frameNumber, 0);
  assert.equal(sys.getFrameHash(), initialHash);
  assert.equal(sys.canRewind, false);
  assert.equal(sys.rewindFrames(1), 0, 'nothing left to rewind at the oldest snapshot');
  assert.equal(sys.getRewindInfo().frames, 301, 'history entries stay in the ring after restore');

  const replayHashes = [];
  const replayStart = Date.now();
  for (let i = 0; i < 300; i++) replayHashes.push(runSceneFrame(sys).frameHash);
  const replayMs = Date.now() - replayStart;
  assert.ok(replayMs < 30000, `300 forward frames stayed fast (${replayMs} ms)`);
  assert.deepEqual(replayHashes, firstHashes, 'all 300 frame hashes match after rewind');
  assert.equal(sys.frameNumber, 300);
  assert.equal(sys.canRewind, true);
  assert.equal(sys.getRewindInfo().frames, 301);
  assert.deepEqual(sys.saveState(), savedAt300, 'v5 state at frame 300 is identical after the replay');
  assert.equal(sys.getFrameHash(), savedAt300.blocks.debug.state.lastFrame.frameHash);
  assert.equal(sys.getRewindMemoryBytes(), memoryAt300, 'replay reuses the same bounded ring storage');
});

test('Round 47 rewind overflow and live resize: ring keeps capacity+1 newest states and discards old ones cleanly', () => {
  const sys = setupStaticScene();
  sys.enableRewind({ capacity: 5 });
  const hashes = [];
  for (let frame = 1; frame <= 20; frame++) {
    hashes.push(runSceneFrame(sys).frameHash);
    assert.equal(sys.rewind.entries.length <= 6, true);
  }
  assert.equal(sys.getRewindInfo().frames, 6);
  assert.equal(sys.rewind.entries.length, 6);
  assert.deepEqual(
    sys.rewind.entries.map((entry) => entry.state.blocks.debug.state.frameNumber),
    [15, 16, 17, 18, 19, 20],
    'overflow keeps the newest capacity+1 states (frames 15-20)',
  );
  assert.equal(sys.rewindFrames(999), 5, 'rewind is clamped to the stored history, not the requested count');
  assert.equal(sys.frameNumber, 15);
  assert.equal(sys.getFrameHash(), hashes[14]);
  assert.equal(sys.canRewind, false);
  assert.equal(sys.rewindFrames(1), 0);

  // Advancing after rewind truncates the abandoned future.
  const forwardHashes = [];
  for (let i = 0; i < 3; i++) forwardHashes.push(runSceneFrame(sys).frameHash);
  assert.deepEqual(forwardHashes, hashes.slice(15, 18), 'frames 16-18 replay identically');
  assert.equal(sys.frameNumber, 18);
  assert.equal(sys.getRewindInfo().frames, 4, 'older history before frame 15 stays, abandoned frames 19-20 are gone');
  assert.deepEqual(
    sys.rewind.entries.map((entry) => entry.state.blocks.debug.state.frameNumber),
    [15, 16, 17, 18],
  );

  // Shrinking the live ring trims oldest entries and keeps the newest states.
  assert.equal(sys.setRewindOptions({ capacity: 2 }), true);
  assert.equal(sys.getRewindInfo().frames, 3);
  assert.deepEqual(
    sys.rewind.entries.map((entry) => entry.state.blocks.debug.state.frameNumber),
    [16, 17, 18],
  );
  assert.equal(sys.rewindFrames(2), 2);
  assert.equal(sys.frameNumber, 16);
  assert.equal(sys.getFrameHash(), hashes[15]);
  assert.equal(sys.getRewindInfo().capacity, 2);
  assert.equal(sys.getRewindInfo().fixedFrames, null);

  // Growing again works and afterwards keeps capturing normally.
  sys.setRewindOptions({ frames: 4 });
  assert.equal(sys.getRewindInfo().capacity, 4);
  assert.equal(sys.getRewindInfo().fixedFrames, 4);
  assert.equal(runSceneFrame(sys).frame, 17);
  assert.equal(sys.frameNumber, 17);
  assert.equal(sys.getRewindInfo().frames, 2);
});

test('Round 47 rewind memory estimate and external loadState: shared strings counted once, load resets ring', () => {
  const sys = setupStaticScene();
  sys.enableRewind({ frames: 10 });
  for (let i = 0; i < 4; i++) runSceneFrame(sys);
  const sharedBytes = sys.getRewindMemoryBytes();
  const vramTextLength = sys.rewind.entries[0].vramText.length;
  const spuTextLength = sys.rewind.entries[0].spuRamText.length;
  assert.equal(vramTextLength, 1_398_104, '1024x512x16 VRAM base64 length');
  assert.equal(spuTextLength, 699_052, '512 KiB SPU RAM base64 length');
  assert.ok(sharedBytes >= vramTextLength + spuTextLength);
  assert.ok(sharedBytes < 5_000_000, `4 extra snapshots with unchanged VRAM/SPU RAM stay small (${sharedBytes} bytes)`);

  // Changing VRAM in a new frame forces a fresh 1.4 MB VRAM string in the estimate.
  sys.gpu.writeVram(10, 10, 0x001f);
  sys.endFrame();
  const afterVramChange = sys.getRewindMemoryBytes();
  assert.ok(afterVramChange - sharedBytes >= vramTextLength, 'new VRAM base64 string is counted once');

  // Changing SPU RAM in a new frame forces a fresh ~0.7 MB SPU RAM string.
  sys.spu.writeRam16(0x2000, 0x1234);
  sys.endFrame();
  const afterSpuChange = sys.getRewindMemoryBytes();
  assert.ok(afterSpuChange - afterVramChange >= spuTextLength, 'new SPU RAM base64 string is counted once');

  const saved = sys.saveState();
  sys.rewindFrames(5);
  assert.ok(sys.getRewindInfo().frames > 1);
  assert.equal(sys.loadState(saved), true);
  assert.deepEqual(sys.getRewindInfo(), {
    enabled: true,
    capacity: 10,
    frames: 1,
    canRewind: false,
    seconds: 0,
    fixedFrames: 10,
  }, 'external loadState clears history and seeds only the loaded state');
  assert.equal(sys.rewindFrames(1), 0);
  assert.equal(sys.getRewindMemoryBytes() < 3_000_000, true);
});
