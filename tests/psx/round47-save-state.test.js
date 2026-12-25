import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem, PSX_SAVE_STATE_BLOCKS, PSX_SAVE_STATE_V5_BLOCKS } from '../../systems/psx/System.js';
import { PsxTimers, TIMER_SAVE_STATE_BLOCK, TIMER_SAVE_STATE_VERSION, TIMER_RESET_MODE } from '../../systems/psx/Timers.js';
import { PsxIntc, INTC_SAVE_STATE_BLOCK, INTC_SAVE_STATE_VERSION, INTC_SOURCE } from '../../systems/psx/Interrupt.js';
import { Pads, DigitalPad, PAD_BUTTON, PAD_READ_COMMAND, PAD_SAVE_STATE_BLOCK, PAD_SAVE_STATE_VERSION } from '../../systems/psx/Pads.js';
import {
  PsxSio,
  SIO_REGISTER,
  SIO_SAVE_STATE_BLOCK,
  SIO_SAVE_STATE_VERSION,
  SIO_ACK_DELAY_CYCLES,
} from '../../systems/psx/Sio.js';
import {
  PsxCdrom,
  CDROM_COMMAND,
  CDROM_IRQ,
  CDROM_SAVE_STATE_BLOCK,
  CDROM_SAVE_STATE_VERSION,
} from '../../systems/psx/Cdrom.js';
import { assembleMips, parseHex } from '../../systems/psx/tools/asm-mips.js';
import { ROUND41_IMAGE_PATH, ROUND41_IMAGE_TRACKS } from '../../systems/psx/tools/psx-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const IMAGE_OPTIONS = { tracks: ROUND41_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2' };
const MODE1_LBA0_HASH = '5f46085c110c39d1812c86f74cf77c15c131ac5e0afade5d9fbe74b0764e7dad';

const CUBE_FRAME_HASHES = [
  '78bb02953cfea6666bdee5f70f0ecf9cd0ec05500b9f2f68fadfbacdc3215eae',
  '02f94ef80052f4b4bdd677d1b161f7a41db1a26a5ad676cbca9ed5138d65e242',
  'aa26d9ad0fe07e129b65ee6bc095bd22f50b164c1ebe08682404260255a4382a',
  '490f5d6b3d10e4986ab64149b974dfce1d77f3285093952b535078677f29107e',
  '002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71',
];

const CUBE_FRAME_COUNTERS = [
  { polygonsDrawn: 4, trianglesDrawn: 4, backfacesRejected: 8, clippedPrimitives: 0, pixelsDrawn: 8160, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8326, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8874, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8879, dmaBlocks: 0 },
  { polygonsDrawn: 6, trianglesDrawn: 6, backfacesRejected: 6, clippedPrimitives: 0, pixelsDrawn: 8318, dmaBlocks: 0 },
];

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function loadProgram(file) {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, file), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  return sys;
}

function loadCubeWithImage() {
  const sys = loadProgram('3d-cube.hex');
  sys.cdrom.loadImage(readFileSync(ROUND41_IMAGE_PATH), IMAGE_OPTIONS);
  return sys;
}

function cdIssue(cd, command, params = [], ticks = 120) {
  cd.write8(0, 0);
  for (const param of params) cd.write8(2, param);
  cd.write8(1, command);
  cd.tick(ticks);
}

function cdClearIrq(cd) {
  cd.write8(0, 1);
  cd.write8(3, 0x07);
}

function startActiveCdRead(sys) {
  const cd = sys.cdrom;
  cd.write8(0, 1);
  cd.write8(2, 0x1f); // enable CD IRQ2 source
  cdIssue(cd, CDROM_COMMAND.SETLOC, [0x00, 0x02, 0x00]);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  cdClearIrq(cd);
  cdIssue(cd, CDROM_COMMAND.READN, []);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.equal(cd.reading, true);
  cdClearIrq(cd);
  cd.tick(400);
  assert.equal(cd.irqType, CDROM_IRQ.DATA_READY);
  assert.equal(cd.lastEvent.kind, 'sector');
  assert.equal(cd.lastEvent.sectorLba, 0);
  assert.equal(cd.reading, true);
  assert.ok(cd.pendingDataSector, 'sector data is waiting for BFRD');
  return cd;
}

function readSectorBytes(cd, count = 2048) {
  cd.write8(0, 0);
  cd.write8(3, 0x80); // BFRD
  const bytes = Buffer.alloc(count);
  for (let i = 0; i < count; i++) bytes[i] = cd.read8(2);
  return bytes;
}

function startPendingPadExchange(sys, ticksAfterCommand = 40) {
  const pad = sys.pads.get(0);
  pad.setButton(PAD_BUTTON.CROSS, true); // buttons = BFFFh
  sys.sio.write16(SIO_REGISTER.CR, 0x1003); // TXEN | SELECT | DSRIEN
  sys.sio.write8(SIO_REGISTER.DR, 0x01); // address byte, completes after 100 cycles
  sys.sio.tick(SIO_ACK_DELAY_CYCLES);
  sys.sio.write8(SIO_REGISTER.DR, 0x42); // command byte, pending at snapshot
  sys.sio.tick(ticksAfterCommand);
  assert.equal(pad.state, 1);
  assert.equal(pad.sessions, 1);
  assert.equal(sys.sio.pending.remaining, SIO_ACK_DELAY_CYCLES - ticksAfterCommand);
  assert.deepEqual(sys.sio.rxFifo, [0xff]);
}

function configureRunningTimers(sys) {
  sys.timers.write32(8, 50000);
  sys.timers.write32(4, 0x0158); // T0 dotclock, ZRET|CMP|REPT
  sys.timers.write32(0x18, 50000);
  sys.timers.write32(0x14, 0x0058); // T1 sysclk, ZRET|CMP|REPT
  sys.timers.write32(0x28, 50000);
  sys.timers.write32(0x24, 0x0258); // T2 sysclk/8, ZRET|CMP|REPT
}

test('Round 47 save-state v5: all 15 blocks carry active timer, INTC, pad, SIO and CD-ROM state and round-trip', () => {
  assert.equal(PSX_SAVE_STATE_BLOCKS.length, 15);
  assert.deepEqual(PSX_SAVE_STATE_V5_BLOCKS, ['timers', 'intc', 'pads', 'sio', 'cdrom']);

  const sys = new PsxSystem({ rewind: false });
  sys.cdrom.loadImage(readFileSync(ROUND41_IMAGE_PATH), IMAGE_OPTIONS);
  sys.cpu.pc = 0x80000000;
  sys.gpu.writeGp1(0x08000001); // 320x240
  sys.gpu.writeVram(7, 9, 0x7c1f);
  sys.gpu.tick(2154 * 3 + 17);

  sys.timers.write32(8, 50);
  sys.timers.write32(4, 0x0158);
  sys.timers.write32(0x18, 50);
  sys.timers.write32(0x14, 0x0158);
  sys.timers.write32(0x28, 50);
  sys.timers.write32(0x24, 0x0258);
  sys.timers.tick(200, { dotTicks: 12, hblankTicks: 3, vblankPulses: 0 });
  assert.equal(sys.timers.timers[0].counter, 12);
  assert.equal(sys.timers.timers[1].counter, 3);
  assert.equal(sys.timers.timers[2].counter, 25);

  sys.intc.write32(4, 0x73);
  sys.intc.setLine(INTC_SOURCE.GPU, true);
  sys.intc.pulse(INTC_SOURCE.TIMER0);

  sys.pads.get(0).setButton(PAD_BUTTON.CROSS, true);
  sys.pads.get(0).setButton(PAD_BUTTON.START, true);
  sys.pads.attach(1, new DigitalPad({ buttons: 0xbfff }));

  startPendingPadExchange(sys);
  startActiveCdRead(sys);
  assert.equal((sys.intc.iStat & (1 << INTC_SOURCE.CDROM)) !== 0, true, 'CD-ROM IRQ2 edge is pending');
  assert.equal((sys.intc.iStat & (1 << INTC_SOURCE.PAD)) !== 0, true, 'SIO pad IRQ7 edge is pending');

  const saved = sys.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5);
  assert.deepEqual(Object.keys(saved.blocks), [...PSX_SAVE_STATE_BLOCKS]);
  assert.deepEqual(Object.keys(saved.blocks).sort(), [...PSX_SAVE_STATE_BLOCKS].sort());
  assert.deepEqual(Object.keys(saved.blocks.cpu).sort(), [
    'cache', 'cop0', 'cycles', 'halted', 'hi', 'instructions', 'lo', 'loadDelay', 'loadDelayNext',
    'pc', 'pendingBranch', 'regs', 'tlb',
  ]);
  for (const name of PSX_SAVE_STATE_BLOCKS) {
    if (name === 'cpu') continue; // legacy raw CPU block stays unversioned
    assert.equal(saved.blocks[name].system, 'PSX');
    assert.equal(saved.blocks[name].block, name);
    assert.equal(saved.blocks[name].version, 1);
  }

  const timers = saved.blocks.timers;
  assert.equal(timers.block, TIMER_SAVE_STATE_BLOCK);
  assert.equal(timers.version, TIMER_SAVE_STATE_VERSION);
  assert.equal(timers.state.timers.length, 3);
  assert.deepEqual(timers.state.timers.map((t) => t.counter), [12, 3, 25]);
  assert.deepEqual(timers.state.timers.map((t) => t.target), [50, 50, 50]);
  assert.equal(timers.state.dotAccumulator, 0);
  assert.equal(timers.state.hblankAccumulator, 0);

  const intc = saved.blocks.intc;
  assert.equal(intc.block, INTC_SAVE_STATE_BLOCK);
  assert.equal(intc.version, INTC_SAVE_STATE_VERSION);
  assert.equal(intc.state.iMask, 0x73);
  assert.equal(intc.state.iStat, sys.intc.iStat);
  assert.equal(intc.state.lineStates.length, 11);
  assert.equal(intc.state.lineStates[INTC_SOURCE.GPU], 1);
  assert.equal(intc.state.irqLine, sys.intc.irqLine);
  assert.equal(intc.state.irqEdges, sys.intc.irqEdges);

  const pads = saved.blocks.pads;
  assert.equal(pads.block, PAD_SAVE_STATE_BLOCK);
  assert.equal(pads.version, PAD_SAVE_STATE_VERSION);
  assert.deepEqual(pads.state.ports[0], {
    buttons: sys.pads.get(0).buttons,
    address: 1,
    state: 1,
    sessions: 1,
  });
  assert.equal(pads.state.ports[1].buttons, 0xbfff);
  assert.equal(pads.state.ports[1].sessions, 0);

  const sio = saved.blocks.sio;
  assert.equal(sio.block, SIO_SAVE_STATE_BLOCK);
  assert.equal(sio.version, SIO_SAVE_STATE_VERSION);
  assert.equal(sio.state.mode, 0);
  assert.equal(sio.state.ctrl, 0x1003);
  assert.deepEqual(sio.state.rxFifo, [0xff]);
  assert.deepEqual(sio.state.pending, { byte: 0x42, remaining: 60, port: 0 });
  assert.equal(sio.state.irqFlag, true);
  assert.equal(sio.state.acks, 1);
  assert.equal(sio.state.transfers, 1);

  const cd = saved.blocks.cdrom;
  assert.equal(cd.block, CDROM_SAVE_STATE_BLOCK);
  assert.equal(cd.version, CDROM_SAVE_STATE_VERSION);
  assert.equal(cd.state.reading, true);
  assert.equal(cd.state.readingAudio, false);
  assert.equal(cd.state.irqMask, 0x1f);
  assert.equal(cd.state.irqType, CDROM_IRQ.DATA_READY);
  assert.equal(cd.state.lastEvent.sectorLba, 0);
  assert.equal(cd.state.lastEvent.kind, 'sector');
  assert.ok(cd.state.pendingDataSector && typeof cd.state.pendingDataSector === 'object');
  assert.equal(cd.state.pendingDataSector.bytes.$u8.length > 2000, true, 'pending sector bytes are base64 encoded');
  assert.equal(Object.hasOwn(cd.state, 'image'), false, 'the CD image itself stays external');

  // JSON round-trip plus dirty target restores all 15 blocks byte-for-byte.
  const parsed = JSON.parse(JSON.stringify(saved));
  assert.equal(JSON.stringify(parsed).includes('polycore-r41-cd'), false);
  const restored = new PsxSystem({ rewind: false });
  restored.cdrom.loadImage(readFileSync(ROUND41_IMAGE_PATH), IMAGE_OPTIONS);
  restored.gpu.writeVram(1, 2, 0x1234);
  restored.timers.write32(4, 0x7ff);
  restored.pads.get(0).setButton(PAD_BUTTON.SELECT, true);
  restored.sio.write8(SIO_REGISTER.DR, 0x99);
  assert.equal(restored.loadState(parsed), true);
  assert.deepEqual(restored.saveState(), saved);
  assert.equal(restored.cdrom.image !== null, true, 'restored controller keeps the externally loaded image');
  assert.deepEqual(restored.timers.timers.map((t) => t.counter), [12, 3, 25]);
  assert.equal(restored.pads.get(0).buttons, sys.pads.get(0).buttons);
  assert.equal(restored.pads.get(0).state, 1);
  assert.equal(restored.pads.get(0).sessions, 1);
  assert.deepEqual(restored.sio.pending, { byte: 0x42, remaining: 60, port: 0 });
  assert.deepEqual(restored.sio.rxFifo, [0xff]);
  assert.equal(restored.cdrom.reading, true);
  assert.equal(restored.cdrom.irqType, CDROM_IRQ.DATA_READY);
});

test('Round 47 v5 module blocks: aliases work and unsupported block names/versions fail clearly', () => {
  const timers = new PsxTimers();
  timers.write32(8, 12);
  timers.write32(4, 0x0158);
  timers.tick(50, { dotTicks: 4, hblankTicks: 1, vblankPulses: 0 });
  const timerBlock = timers.saveState();
  const restoredTimers = new PsxTimers();
  assert.equal(restoredTimers.loadState({ ...timerBlock, block: 'timer' }), true, 'legacy alias timer is accepted');
  assert.deepEqual(restoredTimers.saveState(), timerBlock);
  assert.throws(() => restoredTimers.loadState({ block: 'intc', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restoredTimers.loadState({ block: 'timers', version: 2, state: {} }), /Unsupported timers save-state version 2 \(max 1\)/);

  const intc = new PsxIntc();
  intc.write32(4, 0x7ff);
  intc.setLine(3, true);
  const intcBlock = intc.saveState();
  const restoredIntc = new PsxIntc();
  assert.equal(restoredIntc.loadState(intcBlock), true);
  assert.deepEqual(restoredIntc.saveState(), intcBlock);
  assert.throws(() => restoredIntc.loadState({ block: 'pads', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restoredIntc.loadState({ block: 'intc', version: 2, state: {} }), /Unsupported INTC save-state version 2 \(max 1\)/);

  const pads = new Pads();
  pads.get(0).setButton(PAD_BUTTON.START, true);
  pads.beginSession(0);
  const padBlock = pads.saveState();
  assert.equal(PAD_READ_COMMAND, 0x42);
  const restoredPads = new Pads();
  const heldPad = restoredPads.get(0);
  assert.equal(restoredPads.loadState({ ...padBlock, block: 'pad' }), true, 'legacy alias pad is accepted');
  assert.equal(restoredPads.get(0), heldPad, 'load mutates the existing pad object');
  assert.equal(heldPad.buttons, 0xfff7);
  assert.equal(heldPad.sessions, 1);
  assert.deepEqual(restoredPads.saveState(), padBlock);
  assert.throws(() => restoredPads.loadState({ block: 'sio', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restoredPads.loadState({ block: 'pads', version: 2, state: {} }), /Unsupported pads save-state version 2 \(max 1\)/);

  const sio = new PsxSio({ pads: new Pads() });
  sio.write16(SIO_REGISTER.CR, 0x1003);
  sio.write8(SIO_REGISTER.DR, 0x42);
  sio.tick(40);
  const sioBlock = sio.saveState();
  const restoredSio = new PsxSio({ pads: new Pads() });
  assert.equal(restoredSio.loadState(sioBlock), true);
  assert.deepEqual(restoredSio.saveState(), sioBlock);
  assert.throws(() => restoredSio.loadState({ block: 'cdrom', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restoredSio.loadState({ block: 'sio', version: 2, state: {} }), /Unsupported SIO save-state version 2 \(max 1\)/);

  const cd = new PsxCdrom();
  cd.write8(0, 1);
  cd.write8(2, 0x1f);
  cd.write8(0, 0);
  cd.write8(1, CDROM_COMMAND.INIT);
  cd.tick(60);
  const cdBlock = cd.saveState();
  const restoredCd = new PsxCdrom();
  assert.equal(restoredCd.loadState(cdBlock), true);
  assert.deepEqual(restoredCd.saveState(), cdBlock);
  assert.throws(() => restoredCd.loadState({ block: 'timers', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restoredCd.loadState({ block: 'cdrom', version: 2, state: {} }), /Unsupported CD-ROM save-state version 2 \(max 1\)/);
});

test('Round 47 migration: v1, v2, v3 and v4 load; missing v5 blocks reset to power-on and next saveState is v5', () => {
  const source = new PsxSystem({ rewind: false });
  const program = assembleMips(`.org 0x80000000
  addiu $t0, $zero, 0x1234
  nop
`, { origin: 0x80000000 });
  source.bus.loadWords(program.origin, program.words);
  source.cpu.pc = program.origin;
  source.step();
  source.gte.writeDataRegister(12, 0x12345678);
  source.spu.writeRam16(0x2000, 0xbeef);
  source.tlb.writeEntry(2, {
    entryHi: 0x00012005,
    entryLo0: 0x00123407,
    entryLo1: 0x00123506,
    pageMask: 0x00006000,
  });
  source.tlb.random = 33;
  source.cache.writeControl(0x00000804);
  source.gpu.writeGp1(0x08000001);
  source.gpu.writeVram(5, 5, 0x7c00);
  source.gpu.tick(2154 * 3 + 17);
  source.bus.writeRam32(0x1000, 0xdeadbeef);
  source.timers.write32(8, 50);
  source.timers.write32(4, 0x0158);
  source.timers.tick(200, { dotTicks: 12, hblankTicks: 3, vblankPulses: 0 });
  source.intc.write32(4, 0x73);
  source.intc.setLine(INTC_SOURCE.GPU, true);
  source.pads.get(0).setButton(PAD_BUTTON.CROSS, true);
  source.pads.beginSession(0);
  source.sio.write16(SIO_REGISTER.CR, 0x1003);
  source.sio.write8(SIO_REGISTER.DR, 0x01);
  source.sio.tick(40);
  source.cdrom.write8(0, 1);
  source.cdrom.write8(2, 0x1f);
  source.cdrom.write8(0, 0);
  source.cdrom.write8(1, CDROM_COMMAND.INIT);
  source.cdrom.tick(60);

  const current = source.saveState();
  assert.equal(current.version, 5);
  const oldCpu = { ...current.blocks.cpu };
  delete oldCpu.tlb;
  delete oldCpu.cache;
  const oldGpu = {
    ...current.blocks.gpu,
    state: { ...current.blocks.gpu.state },
  };
  for (const key of ['scanline', 'lineCycle', 'dotAccumulator', 'timingWidth', 'vblankCount', 'frameCount', 'interlaceField']) {
    delete oldGpu.state[key];
  }
  const states = {
    v1: { system: 'PSX', version: 1, blocks: { cpu: oldCpu, spu: current.blocks.spu } },
    v2: { system: 'PSX', version: 2, blocks: { cpu: oldCpu, gte: current.blocks.gte, spu: current.blocks.spu } },
    v3: {
      system: 'PSX',
      version: 3,
      blocks: {
        cpu: oldCpu,
        tlb: current.blocks.tlb,
        cache: current.blocks.cache,
        gte: current.blocks.gte,
        spu: current.blocks.spu,
      },
    },
    v4: {
      system: 'PSX',
      version: 4,
      blocks: {
        cpu: oldCpu,
        tlb: current.blocks.tlb,
        cache: current.blocks.cache,
        gte: current.blocks.gte,
        spu: current.blocks.spu,
        gpu: oldGpu,
        dma: current.blocks.dma,
        ot: current.blocks.ot,
        memory: current.blocks.memory,
        debug: current.blocks.debug,
      },
    },
  };

  for (const [label, oldState] of Object.entries(states)) {
    const target = new PsxSystem({ rewind: false });
    if (label === 'v4') target.cdrom.loadImage(readFileSync(ROUND41_IMAGE_PATH), IMAGE_OPTIONS);
    // Dirty state in the five R47 blocks (plus GPU/RAM) that migration must reset/restore.
    target.timers.write32(8, 77);
    target.timers.write32(4, 0x0158);
    target.timers.tick(150, { dotTicks: 9, hblankTicks: 2, vblankPulses: 0 });
    target.intc.write32(4, 0x7ff);
    target.intc.setLine(0, true);
    target.intc.pulse(INTC_SOURCE.TIMER0);
    target.pads.get(0).setButton(PAD_BUTTON.START, true);
    target.pads.beginSession(0);
    target.sio.write16(SIO_REGISTER.CR, 0x1003);
    target.sio.write8(SIO_REGISTER.DR, 0x01);
    target.sio.tick(40);
    target.cdrom.write8(0, 1);
    target.cdrom.write8(2, 0x1f);
    target.cdrom.write8(0, 0);
    target.cdrom.write8(1, CDROM_COMMAND.NOP);
    target.cdrom.tick(20);
    target.gpu.writeVram(1, 1, 0x1234);
    target.bus.writeRam32(0x1000, 0x11111111);

    assert.equal(target.loadState(oldState), true, `${label} state loads`);
    assert.equal(target.cpu.regs[8] >>> 0, 0x1234, `${label} restores CPU registers`);
    assert.equal(target.cpu.pc, source.cpu.pc, `${label} restores CPU PC`);
    assert.equal(target.spu.readRam16(0x2000), 0xbeef, `${label} restores SPU block`);

    const expectsGte = label !== 'v1';
    assert.equal(target.gte.readDataRegister(12) >>> 0, expectsGte ? 0x12345678 : 0, `${label} GTE migration`);
    const expectsTlb = label === 'v3' || label === 'v4';
    if (expectsTlb) {
      assert.deepEqual(target.tlb.readEntry(2), source.tlb.readEntry(2), `${label} restores TLB`);
      assert.equal(target.tlb.random, 33, `${label} restores TLB random`);
      assert.equal(target.cache.readControl(), 0x00000804, `${label} restores cache control`);
    } else {
      assert.equal(target.tlb.readEntry(2).entryHi, 0, `${label} resets TLB`);
      assert.equal(target.tlb.random, 63, `${label} resets TLB random`);
      assert.equal(target.cache.readControl(), 0x0001e988, `${label} resets cache control`);
    }

    if (label === 'v4') {
      assert.equal(target.gpu.readVram(5, 5), 0x7c00, 'v4 restores VRAM');
      assert.equal(target.bus.readRam32(0x1000), 0xdeadbeef, 'v4 restores RAM');
      assert.equal(target.gpu.getTiming().scanline, 0, 'old v4 GPU block without timing fields resets timing');
      assert.equal(target.gpu.getTiming().lineCycle, 0);
      assert.equal(target.cdrom.image !== null, true, 'v4 migration keeps the externally loaded CD image');
    } else {
      assert.equal(target.gpu.readVram(5, 5), 0, `${label} resets VRAM`);
      assert.equal(target.bus.readRam32(0x1000), 0, `${label} resets RAM`);
    }

    // The five R47 blocks are absent in v1-v4: power-on defaults.
    assert.deepEqual(target.timers.saveState().state.timers.map((t) => t.counter), [0, 0, 0], `${label} resets timer counters`);
    assert.deepEqual(target.timers.saveState().state.timers.map((t) => t.modeBits), [0, 0, 0], `${label} resets timer mode bits`);
    for (const offset of [0, 0x10, 0x20]) {
      assert.equal((target.timers.read32(offset + 4) & 0x3ff) >>> 0, 0, `${label} resets timer ${offset / 0x10} mode register`);
      assert.equal((target.timers.read32(offset + 4) & TIMER_RESET_MODE) >>> 0, TIMER_RESET_MODE, `${label} restores timer ${offset / 0x10} reset INTF bit`);
    }
    assert.equal(target.intc.iStat, 0, `${label} resets I_STAT`);
    assert.equal(target.intc.iMask, 0, `${label} resets I_MASK`);
    assert.deepEqual(Array.from(target.intc.lineStates), new Array(11).fill(0), `${label} resets line levels`);
    assert.equal(target.pads.get(0).buttons, 0xffff, `${label} resets pad buttons`);
    assert.equal(target.pads.get(0).state, 0, `${label} resets pad protocol state`);
    assert.equal(target.pads.get(0).sessions, 0, `${label} resets pad sessions`);
    assert.equal(target.sio.read16(SIO_REGISTER.CR), 0, `${label} resets SIO control`);
    assert.equal(target.sio.pending, null, `${label} resets SIO pending transfer`);
    assert.equal(target.sio.rxFifo.length, 0, `${label} resets SIO RX FIFO`);
    assert.equal(target.sio.irqFlag, false, `${label} resets SIO IRQ flag`);
    assert.equal(target.cdrom.reading, false, `${label} resets CD reading`);
    assert.equal(target.cdrom.irqMask, 0, `${label} resets CD IRQ mask`);
    assert.equal(target.cdrom.irqType, 0, `${label} resets CD IRQ type`);
    assert.equal(target.cdrom.busy, false, `${label} resets CD busy flag`);

    const migrated = target.saveState();
    assert.equal(migrated.version, 5, `${label} migrates to version 5 on save`);
    assert.deepEqual(Object.keys(migrated.blocks), [...PSX_SAVE_STATE_BLOCKS]);
    for (const name of PSX_SAVE_STATE_V5_BLOCKS) {
      assert.equal(migrated.blocks[name].block, name);
      assert.equal(migrated.blocks[name].version, 1);
    }
    const reloaded = new PsxSystem({ rewind: false });
    assert.equal(reloaded.loadState(JSON.parse(JSON.stringify(migrated))), true);
    assert.deepEqual(reloaded.saveState(), migrated, `${label} migrated v5 state round-trips`);
  }

  // Raw legacy CPU snapshot also resets all R47 hardware blocks and saves v5.
  const raw = new PsxSystem({ rewind: false });
  raw.timers.write32(4, 0x0158);
  raw.pads.get(0).setButton(PAD_BUTTON.START, true);
  raw.sio.write16(SIO_REGISTER.CR, 0x1003);
  raw.intc.write32(4, 0x7ff);
  raw.cdrom.write8(0, 0);
  raw.cdrom.write8(1, CDROM_COMMAND.NOP);
  assert.equal(raw.loadState(oldCpu), true);
  assert.equal(raw.cpu.regs[8] >>> 0, 0x1234);
  assert.equal(raw.timers.saveState().state.timers[0].modeBits, 0);
  assert.equal((raw.timers.read32(4) & 0x3ff) >>> 0, 0);
  assert.equal((raw.timers.read32(4) & TIMER_RESET_MODE) >>> 0, TIMER_RESET_MODE);
  assert.equal(raw.pads.get(0).buttons, 0xffff);
  assert.equal(raw.sio.read16(SIO_REGISTER.CR), 0);
  assert.equal(raw.intc.iMask, 0);
  assert.equal(raw.cdrom.busy, false);
  assert.equal(raw.saveState().version, 5);

  // Legacy block alias 'timer' loads in a full v5 state and migrates to 'timers'.
  const aliased = JSON.parse(JSON.stringify(current));
  aliased.blocks.timer = aliased.blocks.timers;
  delete aliased.blocks.timers;
  const aliasTarget = new PsxSystem({ rewind: false });
  assert.equal(aliasTarget.loadState(aliased), true);
  assert.deepEqual(
    aliasTarget.timers.saveState().state.timers.map((t) => t.counter),
    current.blocks.timers.state.timers.map((t) => t.counter),
  );
  assert.equal(aliasTarget.saveState().version, 5);
  assert.equal(Object.hasOwn(aliasTarget.saveState().blocks, 'timers'), true);
  assert.equal(Object.hasOwn(aliasTarget.saveState().blocks, 'timer'), false);
});

test('Round 47 mid-scene snapshot: running timers, pending pad transfer and active CD read continue with identical frame hashes', () => {
  const original = loadCubeWithImage();
  configureRunningTimers(original);
  startActiveCdRead(original);

  const earlyFrames = [];
  let lastMarker = 0;
  let steps = 0;
  while (lastMarker < 2 && !original.isSelfJump() && steps < 100000) {
    original.step();
    steps += 1;
    const marker = original.bus.read32(0x8001f100) >>> 0;
    if (marker !== lastMarker && marker !== 0) {
      lastMarker = marker;
      earlyFrames.push(original.endFrame());
    }
  }
  assert.equal(lastMarker, 2);
  assert.deepEqual(earlyFrames.map((frame) => frame.frameHash), CUBE_FRAME_HASHES.slice(0, 2));

  // Move 300 instructions into frame 3: middle of the cube scene with all
  // three R47 subsystems active.
  for (let i = 0; i < 300; i++) {
    original.step();
    steps += 1;
  }
  startPendingPadExchange(original);

  const saved = original.saveState();
  assert.equal(saved.version, 5);
  assert.ok(saved.blocks.timers.state.timers[0].counter > 0, 'Timer0 is running');
  assert.ok(saved.blocks.timers.state.timers[1].counter > 0, 'Timer1 is running');
  assert.ok(saved.blocks.timers.state.timers[2].counter > 0, 'Timer2 is running');
  assert.equal(saved.blocks.pads.state.ports[0].buttons, 0xbfff, 'Cross is held on pad 1');
  assert.equal(saved.blocks.pads.state.ports[0].sessions, 1);
  assert.deepEqual(saved.blocks.sio.state.pending, { byte: 0x42, remaining: 60, port: 0 });
  assert.equal(saved.blocks.sio.state.irqFlag, true);
  assert.equal(saved.blocks.cdrom.state.reading, true, 'CD read is active');
  assert.equal(saved.blocks.cdrom.state.irqType, CDROM_IRQ.DATA_READY);
  assert.equal(saved.blocks.cdrom.state.lastEvent.sectorLba, 0);
  assert.ok(saved.blocks.cdrom.state.pendingDataSector, 'CD sector 0 data is still waiting in the controller');
  assert.equal(saved.blocks.intc.state.iStat & (1 << INTC_SOURCE.CDROM), 1 << INTC_SOURCE.CDROM);
  assert.equal(saved.blocks.intc.state.iStat & (1 << INTC_SOURCE.PAD), 1 << INTC_SOURCE.PAD);
  const snapshotTimers = saved.blocks.timers.state.timers.map((t) => t.counter);

  const restored = loadCubeWithImage();
  // Dirty the target subsystem states before loading.
  restored.bus.ram.fill(0xaa);
  restored.gpu.writeVram(3, 4, 0x7c1f);
  restored.timers.write32(4, 0x0158);
  restored.pads.get(0).setButton(PAD_BUTTON.START, true);
  restored.sio.write8(SIO_REGISTER.DR, 0x77);
  restored.cdrom.write8(0, 0);
  restored.cdrom.write8(1, CDROM_COMMAND.NOP);
  restored.intc.write32(4, 0x7ff);
  assert.equal(restored.loadState(saved), true);

  assert.deepEqual(restored.saveState(), saved, 'mid-scene v5 load is identical before continuation');
  assert.equal(restored.cpu.pc, original.cpu.pc);
  assert.equal(restored.getFrameHash(), original.getFrameHash());
  assert.deepEqual(restored.gpu.getTiming(), original.gpu.getTiming());
  assert.deepEqual(restored.pads.saveState(), original.pads.saveState());
  assert.deepEqual(restored.sio.saveState(), original.sio.saveState());
  assert.deepEqual(restored.timers.saveState(), original.timers.saveState());
  assert.deepEqual(restored.cdrom.saveState(), original.cdrom.saveState());
  assert.equal(restored.cdrom.image !== null, true, 'restored system has the external CD image attached');

  // Finish sector 0 on both systems: the restored controller returns the same bytes as the original.
  const originalSector0 = readSectorBytes(original.cdrom);
  const restoredSector0 = readSectorBytes(restored.cdrom);
  assert.ok(originalSector0.equals(restoredSector0));
  assert.equal(sha256(restoredSector0), MODE1_LBA0_HASH, 'sector 0 is the Mode 1 LBA 0 test-image sector');
  cdClearIrq(original.cdrom);
  cdClearIrq(restored.cdrom);
  assert.equal(original.cdrom.reading, true);
  assert.equal(restored.cdrom.reading, true);
  assert.equal(restored.cdrom.irqType, 0);

  const continuedFrames = [];
  let padDone = false;
  let nextSectorSeen = false;
  let nextSectorHash = null;
  let guard = 0;
  while (!original.isSelfJump() && guard < 10000) {
    original.step();
    restored.step();
    guard += 1;
    assert.equal(restored.cpu.pc, original.cpu.pc, `PC lockstep at step ${guard}`);
    assert.deepEqual(restored.timers.timers.map((t) => t.counter), original.timers.timers.map((t) => t.counter));
    assert.equal(restored.sio.pending?.remaining ?? null, original.sio.pending?.remaining ?? null);
    assert.equal(restored.cdrom.irqType, original.cdrom.irqType);
    assert.equal(restored.cdrom.cycles, original.cdrom.cycles);

    if (!padDone && original.sio.pending === null) {
      padDone = true;
      assert.equal(restored.sio.pending, null, 'pending SIO byte completed identically after restore');
      assert.equal(original.pads.get(0).state, 2);
      assert.equal(restored.pads.get(0).state, 2);
      assert.deepEqual(original.sio.rxFifo, [0xff, 0x41]);
      assert.deepEqual(restored.sio.rxFifo, [0xff, 0x41]);
      // Continue the pad read against the restored session: ID high (5Ah),
      // buttons low (FFh) and buttons high (BFh, Cross held) on both systems.
      for (const byte of [0x00, 0x00, 0x00]) {
        for (const sys of [original, restored]) {
          sys.sio.write8(SIO_REGISTER.DR, byte);
          sys.sio.tick(SIO_ACK_DELAY_CYCLES);
        }
        assert.deepEqual(restored.sio.saveState(), original.sio.saveState());
      }
      assert.deepEqual(original.sio.rxFifo, [0xff, 0x41, 0x5a, 0xff, 0xbf]);
      assert.deepEqual(restored.sio.rxFifo, [0xff, 0x41, 0x5a, 0xff, 0xbf]);
      assert.equal(restored.pads.get(0).pressedMask, PAD_BUTTON.CROSS);
      assert.equal(original.pads.get(0).sessions, 1);
      assert.equal(restored.pads.get(0).sessions, 1);
    }

    if (!nextSectorSeen && original.cdrom.irqType === CDROM_IRQ.DATA_READY
      && original.cdrom.lastEvent?.sectorLba === 1) {
      nextSectorSeen = true;
      assert.equal(restored.cdrom.irqType, CDROM_IRQ.DATA_READY);
      assert.equal(restored.cdrom.lastEvent?.sectorLba, 1, 'next CD sector is delivered after restore');
      assert.equal(restored.cdrom.readSectorLba, original.cdrom.readSectorLba);
      assert.equal(restored.cdrom.counters.sectorsDelivered, original.cdrom.counters.sectorsDelivered);
      const sector1 = readSectorBytes(original.cdrom);
      const sector1Restored = readSectorBytes(restored.cdrom);
      assert.ok(sector1.equals(sector1Restored));
      assert.notEqual(sha256(sector1), MODE1_LBA0_HASH);
      nextSectorHash = sha256(restoredSector0.length ? sector1Restored : sector1);
    }

    const marker = original.bus.read32(0x8001f100) >>> 0;
    if (marker !== lastMarker && marker !== 0) {
      lastMarker = marker;
      const originalFrame = original.endFrame();
      const restoredFrame = restored.endFrame();
      assert.deepEqual(restoredFrame, originalFrame, `frame ${marker} continues identically`);
      assert.equal(restoredFrame.frameHash, CUBE_FRAME_HASHES[marker - 1]);
      assert.deepEqual(restoredFrame.counters, CUBE_FRAME_COUNTERS[marker - 1]);
      continuedFrames.push(restoredFrame);
    }
  }
  assert.ok(original.isSelfJump(), 'original cube halts');
  assert.ok(restored.isSelfJump(), 'restored cube halts');
  assert.equal(padDone, true, 'pending pad byte was completed');
  assert.equal(nextSectorSeen, true, 'the next CD sector arrived after restore');
  assert.ok(nextSectorHash);
  assert.deepEqual(continuedFrames.map((frame) => frame.frame), [3, 4, 5]);
  assert.deepEqual(continuedFrames.map((frame) => frame.frameHash), CUBE_FRAME_HASHES.slice(2));
  assert.deepEqual(continuedFrames.map((frame) => frame.counters), CUBE_FRAME_COUNTERS.slice(2));

  const finalTimers = restored.timers.timers.map((t) => t.counter);
  assert.ok(finalTimers[0] > snapshotTimers[0], 'Timer0 continued counting after restore');
  assert.ok(finalTimers[1] > snapshotTimers[1], 'Timer1 continued counting after restore');
  assert.ok(finalTimers[2] > snapshotTimers[2], 'Timer2 continued counting after restore');
  assert.equal(restored.getFrameHash(), CUBE_FRAME_HASHES[4]);
  assert.equal(original.getFrameHash(), CUBE_FRAME_HASHES[4]);
  assert.deepEqual(restored.saveState(), original.saveState(), 'full v5 state identical after scene continuation');
  assert.deepEqual(restored.getDebugSnapshot(), original.getDebugSnapshot());
});
