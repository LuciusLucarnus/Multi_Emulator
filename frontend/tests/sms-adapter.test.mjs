import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SmsAdapter, toSmsButtons, detectForeignRom, SMS_ADAPTER_MEMORY_SIZE, dacCurve } from '../src/sms-adapter.js';
import { disassembleZ80, disassembleAroundZ80 } from '../src/sms-disasm.js';
import { createCore, coreIdForSystem, hasRealCore, CORE_FACTORIES } from '../src/core-registry.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';

const SMS_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-sms-demo.sms', import.meta.url)));
const GG_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-gg-demo.gg', import.meta.url)));
const SMS_FM_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-r52-sms-fm.sms', import.meta.url)));
const NTSC_CYCLES_PER_FRAME = 59736; // 228 cycles/line × 262 lines

function runFrames(adapter, n, mask = 0) {
  for (let i = 0; i < n; i++) adapter.runFrame(mask);
}

function makeAdapter(id, rom = null, options = {}) {
  return new SmsAdapter({ system: findSystem(id), rom: rom || (id === 'gg' ? GG_ROM : SMS_ROM), audio: false, ...options });
}

function colorSet(fb) {
  const set = new Set();
  for (let i = 0; i < fb.length; i += 4) set.add((fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2]);
  return set;
}

function lineAt(bytes, addr = 0x100) {
  const mem = new Uint8Array(0x10000);
  mem.set(bytes, addr);
  return disassembleZ80((a) => mem[a & 0xffff], addr);
}

test('SMS and GG demos load on the real adapter with model, header and screen sizes', () => {
  assert.equal(SmsAdapter.coreInfo.id, 'sms');
  assert.equal(SmsAdapter.coreInfo.name, 'Sega Master System / Game Gear');
  assert.equal(SmsAdapter.coreInfo.mock, false);
  assert.equal(SmsAdapter.coreInfo.capabilities.debugger, true);
  assert.equal(SmsAdapter.coreInfo.capabilities.graphics, true);

  const sms = makeAdapter('sms');
  assert.equal(sms.coreInfo, SmsAdapter.coreInfo);
  assert.equal(sms.model, 'sms');
  assert.equal(sms.system.id, 'sms');
  assert.equal(sms.getScreenSize().width, 256);
  assert.equal(sms.getScreenSize().height, 192);
  assert.equal(sms.getFramebuffer().length, 256 * 192 * 4);
  assert.equal(sms.romBytes.length, 0x8000);
  assert.match(sms.romHash, /^[0-9A-F]{8}$/);
  assert.equal(sms.header.signature, 'TMR SEGA');
  assert.equal(sms.header.productCode, 1234);
  assert.equal(sms.header.model, 'sms');
  assert.ok(Math.abs(sms.fps - 59.9228) < 0.001);
  assert.equal(sms.getAudioSampleRate(), 44100);
  assert.equal(sms.getMemorySize(), SMS_ADAPTER_MEMORY_SIZE);

  const gg = makeAdapter('gg');
  assert.equal(gg.model, 'gg');
  assert.equal(gg.header.model, 'gg');
  assert.equal(gg.getScreenSize().width, 160);
  assert.equal(gg.getScreenSize().height, 144);
  assert.equal(gg.getFramebuffer().length, 160 * 144 * 4);

  // Explicit model option overrides the header and descriptor.
  const smsAsGg = new SmsAdapter({ system: findSystem('sms'), rom: SMS_ROM, model: 'gg', audio: false });
  assert.equal(smsAsGg.model, 'gg');
  assert.deepEqual(smsAsGg.getScreenSize(), { width: 160, height: 144 });
  const ggAsSms = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, model: 'sms', audio: false });
  assert.equal(ggAsSms.model, 'sms');
  assert.deepEqual(ggAsSms.getScreenSize(), { width: 256, height: 192 });

  // Headerless ROMs fall back to the system descriptor.
  const headerless = new Uint8Array(0x8000);
  headerless[0] = 0x18; headerless[1] = 0xfe; // JR -2
  assert.equal(new SmsAdapter({ system: findSystem('gg'), rom: headerless, audio: false }).model, 'gg');
  assert.equal(new SmsAdapter({ system: findSystem('sms'), rom: headerless, audio: false }).model, 'sms');

  // A headerless GG ROM opened as SMS follows the explicit model option.
  assert.equal(new SmsAdapter({ system: findSystem('sms'), rom: headerless, model: 'gg', audio: false }).model, 'gg');

  // Memory view returns side-effect-free copies from the mapper.
  const head = sms.readMemory(0, 4);
  assert.deepEqual([...head], [0xc3, sms.readMemory(1, 1)[0], sms.readMemory(2, 1)[0], sms.readMemory(3, 1)[0]]);
  head[0] = 0;
  assert.equal(sms.readMemory(0, 1)[0], 0xc3, 'readMemory must return a copy');
  assert.equal(sms.readMemory(0xfffc, 8).length, 4, 'readMemory clamps at 64 KiB');
});

test('foreign and invalid ROMs are rejected with clear errors', () => {
  const system = findSystem('sms');
  assert.throws(() => new SmsAdapter({ system }), /needs a Sega Master System or Game Gear ROM image/);
  assert.throws(() => new SmsAdapter({ system, rom: new Uint8Array(0) }), /ROM file is empty/);
  assert.throws(() => new SmsAdapter({ system, rom: new Uint8Array(16) }), /too small for a Master System \/ Game Gear ROM/);
  assert.throws(() => new SmsAdapter({ system, rom: 'x' }), /ROM must be a Uint8Array/);
  assert.throws(() => new SmsAdapter({ system, rom: SMS_ROM, model: 'md' }), /model must be "sms" or "gg"/);

  const nes = new Uint8Array(0x400);
  nes.set([0x4e, 0x45, 0x53, 0x1a], 0);
  assert.throws(() => new SmsAdapter({ system, rom: nes }), /Unsupported ROM format: looks like a NES ROM \(\.nes\), not a Master System \/ Game Gear ROM/);

  const gb = new Uint8Array(0x400);
  gb.set([0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d], 0x104);
  assert.throws(() => new SmsAdapter({ system, rom: gb }), /Unsupported ROM format: looks like a Game Boy ROM \(\.gb\/\.gbc\)/);

  const md = new Uint8Array(0x400);
  md.set(new TextEncoder().encode('SEGA'), 0x100);
  assert.throws(() => new SmsAdapter({ system, rom: md }), /Unsupported ROM format: looks like a Mega Drive \/ Genesis ROM/);

  assert.equal(detectForeignRom(SMS_ROM), null);
  assert.equal(detectForeignRom(GG_ROM), null);
  const empty = new Uint8Array(0x400);
  assert.equal(detectForeignRom(empty), null);
  assert.equal(detectForeignRom(new Uint8Array(0)), null);
});

test('runFrame advances frames and ticks, renders a picture and mixes audio', () => {
  for (const id of ['sms', 'gg']) {
    const core = new SmsAdapter({ system: findSystem(id), rom: id === 'gg' ? GG_ROM : SMS_ROM, audio: true });
    let totalCycles = 0;
    for (let i = 0; i < 7; i++) {
      const r = core.runFrame(0);
      assert.equal(r.stopped, 'frame');
      assert.equal(r.breakpoint, null);
      assert.equal(r.brk, null);
      // The frame ends when the VDP crosses the frame boundary (one edge can
      // fall just before 59736 cycles); the Z80 instruction that crosses it
      // finishes, so cycles land within one instruction of 59736.
      assert.ok(Math.abs(r.cycles - NTSC_CYCLES_PER_FRAME) < 32, `frame cycles ${r.cycles}`);
      totalCycles += r.cycles;
      assert.ok(r.instructions > 5000);
      assert.equal(r.frames, i + 1);
      assert.equal(r.ticks, totalCycles);
    }
    const snap = core.getDebugSnapshot();
    assert.equal(snap.arch, 'z80');
    assert.equal(snap.core, 'sms');
    assert.equal(snap.system, id);
    assert.equal(snap.model, id);
    assert.equal(snap.region, 'ntsc');
    assert.equal(snap.frames, 7);
    assert.equal(snap.ticks, totalCycles);
    assert.ok(Math.abs(totalCycles - 7 * NTSC_CYCLES_PER_FRAME) < 7 * 32);
    assert.equal(snap.halted, false);
    assert.equal(snap.haltReason, null);
    assert.equal(snap.z80Halted, true, 'demo waits in HALT for VBlank');
    assert.equal(snap.interrupt.im, 1);
    assert.equal(snap.interrupt.iff1, true);
    assert.equal(snap.interrupt.halted, true);
    assert.equal(snap.mapper.name, 'Sega Mapper');
    assert.equal(snap.header.productCode, 1234);
    assert.equal(snap.psg.volume.join(','), '0,2,15,15');
    assert.equal(snap.psg.tone[1], 0x1a3);
    assert.equal(snap.vdp.scrollX, snap.vdp.regs[8]);
    assert.equal(snap.vdp.scrollYLatch, 0);

    const fb = core.getFramebuffer();
    const colors = colorSet(fb);
    assert.ok(colors.size >= 3, `${id}: picture should contain background and sprites`);
    assert.ok(!colors.has(0) || colors.size > 1);
    for (let i = 0; i < fb.length; i += 4) assert.equal(fb[i + 3], 255, 'alpha is opaque');

    const before = fb.slice();
    const scrollBefore = snap.vdp.scrollX;
    core.runFrame(0);
    assert.equal(core.getDebugSnapshot().vdp.scrollX, (scrollBefore + 1) & 0xff);
    let changed = false;
    for (let i = 0; i < fb.length; i++) if (fb[i] !== before[i]) { changed = true; break; }
    assert.equal(changed, true, `${id}: scrolling changes the picture`);

    if (id === 'sms') {
      const samples = core.drainAudio();
      assert.ok(samples instanceof Float32Array);
      // Eight frames were rendered before this drain (~736 mono samples each).
      assert.ok(samples.length > 5800 && samples.length < 6000, `${id}: mono samples for 8 frames (${samples.length})`);
      let peak = 0;
      for (const v of samples) {
        assert.ok(Number.isFinite(v));
        peak = Math.max(peak, Math.abs(v));
      }
      assert.ok(peak > 0.1, `${id}: audio peak ${peak}`);
      assert.equal(core.drainAudio().length, 0, 'drainAudio empties the queue');
      const stereo = core.drainAudioStereo();
      assert.equal(stereo.left.length, 0, 'drainAudioStereo shares the same queue');
    } else {
      // Game Gear keeps left and right separate; no mono averaging.
      const stereo = core.drainAudioStereo();
      assert.equal(stereo.mono, false);
      assert.ok(stereo.left instanceof Float32Array && stereo.right instanceof Float32Array);
      assert.ok(stereo.left.length > 5800 && stereo.left.length < 6000, `${id}: stereo frames (${stereo.left.length})`);
      assert.equal(stereo.right.length, stereo.left.length);
      let peakL = 0, peakR = 0, differs = false;
      for (let i = 0; i < stereo.left.length; i++) {
        const l = stereo.left[i], r = stereo.right[i];
        assert.ok(Number.isFinite(l) && Number.isFinite(r));
        peakL = Math.max(peakL, Math.abs(l));
        peakR = Math.max(peakR, Math.abs(r));
        if (l !== r) differs = true;
      }
      assert.ok(peakL > 0.1 && peakR > 0.1, `${id}: stereo peaks ${peakL}/${peakR}`);
      assert.equal(differs, true, 'left and right channels differ on the stereo demo');
      assert.equal(core.drainAudioStereo().left.length, 0, 'drainAudioStereo empties the queue');
    }
  }
});

test('input maps to Sega joystick bits: d-pad moves the sprite, Pause/Start fire the NMI on press edges', () => {
  assert.equal(toSmsButtons(0), 0);
  assert.equal(
    toSmsButtons(INPUT_BITS.UP | INPUT_BITS.RIGHT | INPUT_BITS.A | INPUT_BITS.B),
    0x01 | 0x08 | 0x10 | 0x20,
  );
  assert.equal(toSmsButtons(INPUT_BITS.START | INPUT_BITS.SELECT | INPUT_BITS.X | INPUT_BITS.Y | INPUT_BITS.L | INPUT_BITS.R), 0x40);
  assert.equal(toSmsButtons(0xfff), 0x7f);

  for (const id of ['sms', 'gg']) {
    const core = makeAdapter(id);
    runFrames(core, 7);
    const px0 = core.readMemory(0xc000, 1)[0];
    const py0 = core.readMemory(0xc001, 1)[0];
    const gfx0 = core.getGraphicsSnapshot();
    const satX0 = gfx0.vram[0x3f80];
    const satY0 = gfx0.vram[0x3f00];

    // Right + Down for two frames: player coordinates advance and the picture updates.
    runFrames(core, 2, INPUT_BITS.RIGHT | INPUT_BITS.DOWN);
    assert.equal(core.readMemory(0xc000, 1)[0], (px0 + 2) & 0xff);
    assert.equal(core.readMemory(0xc001, 1)[0], (py0 + 2) & 0xff);
    // Release: IRQ handler copies the new coordinates into the SAT.
    runFrames(core, 2, 0);
    const gfx1 = core.getGraphicsSnapshot();
    assert.equal(gfx1.vram[0x3f80], (satX0 + 2) & 0xff);
    assert.equal(gfx1.vram[0x3f00], (satY0 + 2) & 0xff);
    assert.equal(core.getDebugSnapshot().inputMask, 0);

    // Pause (SMS) / Start (GG): one NMI per press edge, not per held frame.
    const count0 = core.readMemory(0xc004, 1)[0];
    assert.equal(core.runFrame(INPUT_BITS.START).stopped, 'frame');
    assert.equal(core.readMemory(0xc004, 1)[0], (count0 + 1) & 0xff);
    core.runFrame(INPUT_BITS.START);
    assert.equal(core.readMemory(0xc004, 1)[0], (count0 + 1) & 0xff, 'holding the button must not repeat the NMI');
    core.runFrame(0);
    core.runFrame(INPUT_BITS.START);
    assert.equal(core.readMemory(0xc004, 1)[0], (count0 + 2) & 0xff);
    core.runFrame(0);
  }
});

test('save states round-trip through JSON, restore the picture and reject foreign state', () => {
  for (const id of ['sms', 'gg']) {
    const rom = id === 'gg' ? GG_ROM : SMS_ROM;
    const a = makeAdapter(id);
    const b = makeAdapter(id);
    runFrames(a, 7);
    const state = a.saveState();
    assert.equal(state.format, 'polycore-sms-state');
    assert.equal(state.version, 1);
    assert.equal(state.system, id);
    assert.equal(state.model, id);
    assert.equal(state.region, 'ntsc');
    assert.equal(state.romSize, rom.length);
    assert.match(state.romHash, /^[0-9A-F]{8}$/);
    assert.equal(state.core.model, id);
    assert.equal(state.core.vdp.vram.length, 16384);
    assert.equal(state.core.vdp.cram.length, 64);
    assert.equal(state.core.vdp.regs.length, 16);
    assert.equal(state.core.mapper.ram.length, 0x2000);
    assert.equal(state.core.mapper.cartRam.length, 0x4000);

    const savedFb = a.getFramebuffer().slice();
    const savedSnap = a.getDebugSnapshot();
    // Advance a away from the saved point, then restore it from a JSON copy.
    runFrames(a, 3, INPUT_BITS.RIGHT);
    assert.notEqual(a.getDebugSnapshot().ticks, savedSnap.ticks);
    const jsonState = JSON.parse(JSON.stringify(state));
    b.loadState(jsonState);
    assert.deepEqual(b.getFramebuffer(), savedFb, `${id}: picture is right immediately after loadState`);
    const bSnap = b.getDebugSnapshot();
    assert.equal(bSnap.frames, savedSnap.frames);
    assert.equal(bSnap.ticks, savedSnap.ticks);
    assert.equal(bSnap.registers.PC, savedSnap.registers.PC);
    assert.equal(bSnap.registers.SP, savedSnap.registers.SP);
    assert.equal(bSnap.vdp.scrollX, savedSnap.vdp.scrollX);
    assert.equal(bSnap.vdp.scrollYLatch, savedSnap.vdp.scrollYLatch);
    assert.equal(bSnap.z80Halted, savedSnap.z80Halted);
    assert.equal(bSnap.psg.volume.join(','), savedSnap.psg.volume.join(','));
    assert.equal(bSnap.interrupt.im, savedSnap.interrupt.im);

    // Both adapters continue identically from the restored state.
    a.loadState(JSON.parse(JSON.stringify(state)));
    for (const core of [a, b]) {
      core.runFrame(INPUT_BITS.DOWN | INPUT_BITS.A);
      core.runFrame(0);
    }
    assert.deepEqual(a.getFramebuffer(), b.getFramebuffer());
    assert.deepEqual(a.saveState(), b.saveState(), `${id}: future state matches after loadState`);

    // Failed loads are rejected before the core changes.
    const before = b.saveState();
    const beforeFb = b.getFramebuffer().slice();
    assert.throws(() => b.loadState(null), /Not a Master System \/ Game Gear save state/);
    assert.throws(() => b.loadState({ format: 'other' }), /Not a Master System \/ Game Gear save state/);
    assert.throws(() => b.loadState({ ...jsonState, version: 99 }), /Unsupported Master System \/ Game Gear save state version: 99/);
    const otherModel = id === 'sms' ? makeAdapter('gg').saveState() : makeAdapter('sms').saveState();
    assert.throws(() => b.loadState(otherModel), /Save state is for (Game Gear|Master System), not (Master System|Game Gear)/);
    assert.throws(() => b.loadState({ ...jsonState, core: { ...jsonState.core, vdp: null } }), /incomplete: VDP/);
    assert.throws(() => b.loadState({ ...jsonState, core: { ...jsonState.core, vdp: { ...jsonState.core.vdp, vram: [] } } }), /incomplete: VRAM/);
    assert.throws(() => b.loadState({ ...jsonState, core: { ...jsonState.core, vdp: { ...jsonState.core.vdp, framebuffer: [] } } }), /incomplete: framebuffer/);
    assert.throws(() => b.loadState({ ...jsonState, core: { ...jsonState.core, psg: { ...jsonState.core.psg, volume: [0] } } }), /incomplete: PSG/);
    assert.throws(() => b.loadState({ ...jsonState, core: { ...jsonState.core, mapper: { ...jsonState.core.mapper, ram: [] } } }), /incomplete: mapper RAM/);
    assert.throws(() => b.loadState({ ...jsonState, core: { ...jsonState.core, sampleBuffer: null } }), /incomplete: audio\/GG registers/);
    assert.deepEqual(b.saveState(), before, `${id}: rejected loads leave the core untouched`);
    assert.deepEqual(b.getFramebuffer(), beforeFb);
  }
});

test('graphics and debug snapshots are side-effect-free copies of VDP, PSG and Z80 state', () => {
  for (const id of ['sms', 'gg']) {
    const rom = id === 'gg' ? GG_ROM : SMS_ROM;
    const a = makeAdapter(id);
    const control = makeAdapter(id);
    runFrames(a, 7);
    runFrames(control, 7);

    const g = a.getGraphicsSnapshot();
    assert.equal(g.kind, 'sms');
    assert.equal(g.model, id);
    assert.equal(g.region, 'ntsc');
    assert.equal(g.width, id === 'gg' ? 160 : 256);
    assert.equal(g.height, id === 'gg' ? 144 : 192);
    assert.equal(g.vram.length, 16384);
    assert.equal(g.cram.length, 64);
    assert.equal(g.registers.length, 16);
    assert.equal(g.mode, 4);
    assert.equal(g.mode4, true);
    assert.equal(g.displayOn, true);
    assert.equal(g.satBase, 0x3f00);
    assert.equal(g.vram[0x3f00], 99);
    assert.equal(g.vram[0x3f02], 0xd0);
    assert.deepEqual(g.scroll, {
      x: g.registers[8], y: g.registers[9], yLatch: 0,
      hScrollLock: false, vScrollLock: false, nameBase: 0x3800,
    });
    assert.equal(g.lineIrq.enabled, false);
    assert.equal(g.lineIrq.reload, 0xff);
    assert.equal(g.lineIrq.vblankEnabled, true);
    assert.equal(g.lineIrq.irqLine, false);
    assert.equal(g.vdpState.linesPerFrame, 262);
    assert.equal(g.vdpState.dotsPerLine, 342);
    assert.equal(g.vdpState.frame, 7);
    assert.equal(g.psg.volume.join(','), '0,2,15,15');
    assert.equal(g.psg.tone[0] & 0x3f0, 0x1f0);
    assert.equal(g.psg.tone[1], 0x1a3);
    assert.equal(g.psg.stereo, id === 'gg' ? 0x21 : 0xff);
    assert.equal(g.psg.noise, 0);
    assert.ok(Array.isArray(g.psg.toneOutput));
    assert.equal(g.psg.toneOutput.length, 3);
    assert.equal(g.mapper.fffe, 1);
    assert.equal(g.mapper.ffff, 2);
    assert.equal(g.rom.model, id);
    assert.equal(g.rom.size, rom.length);
    assert.match(g.rom.hash, /^[0-9A-F]{8}$/);
    assert.equal(g.rom.header.productCode, 1234);
    assert.equal(g.z80.interrupt.im, 1);
    assert.equal(g.z80.interrupt.iff1, true);
    assert.equal(g.z80.interrupt.iff2, true);
    assert.equal(g.z80.interrupt.halted, true);
    assert.equal(g.z80.interrupt.eiDelay, false);
    assert.equal(g.z80.interrupt.irqLine, false);
    assert.equal(g.z80.interrupt.nmiPending, false);
    assert.equal(g.z80.registers.PC, a.getDebugSnapshot().registers.PC);
    assert.equal(g.z80.pairs.BC, (g.z80.registers.B << 8) | g.z80.registers.C);
    assert.equal(g.z80.pairs["AF'"], (g.z80.alt.A << 8) | g.z80.alt.F);
    // Snapshots are JSON-serialisable plain objects.
    const clone = JSON.parse(JSON.stringify(g));
    assert.deepEqual(clone.psg.volume, g.psg.volume);

    // Copies: mutating the snapshot never touches the live core.
    const pc = g.z80.registers.PC;
    g.vram[0] = 0xaa;
    g.cram[0] = 0xaa;
    g.registers[1] = 0;
    g.z80.registers.A = 0x55;
    g.psg.volume[0] = 15;
    const g2 = a.getGraphicsSnapshot();
    assert.notEqual(g2.vram[0], 0xaa);
    assert.equal(g2.registers[1] & 0x40, 0x40);
    assert.notEqual(g2.z80.registers.A, 0x55);
    assert.equal(g2.z80.registers.PC, pc);

    // Calling the snapshots has no effect on emulation.
    runFrames(a, 2, INPUT_BITS.RIGHT);
    runFrames(control, 2, INPUT_BITS.RIGHT);
    assert.deepEqual(a.getFramebuffer(), control.getFramebuffer());
    assert.deepEqual(a.saveState(), control.saveState());
    assert.deepEqual(a.getDebugSnapshot(), control.getDebugSnapshot());
  }
});

test('breakpoints, single-instruction stepping and disassembly work on the Z80 path', () => {
  const core = makeAdapter('sms');
  core.setBreakpoints([0]);
  assert.deepEqual(core.getBreakpoints(), [0]);
  assert.equal(core.isHalted(), false);

  // Breakpoint at the reset vector stops before the first instruction.
  const stopped = core.runFrame(0);
  assert.equal(stopped.stopped, 'breakpoint');
  assert.equal(stopped.breakpoint, 0);
  assert.equal(stopped.cycles, 0);
  assert.equal(stopped.instructions, 0);
  assert.equal(stopped.frames, 0);
  assert.equal(stopped.ticks, 0);
  assert.equal(core.getDebugSnapshot().registers.PC, 0);

  // Resuming skips the breakpoint once and completes a frame.
  core.runFrame(0);
  core.setBreakpoints([0, 0xffff, -1, 1.5, 0x10000]);
  assert.deepEqual(core.getBreakpoints(), [0, 0xffff]);

  // Stepping: reset vector is JP $0180 (C3 80 01 in the demo).
  core.reset();
  core.setBreakpoints([]);
  const mem = core.readMemory(0, 4);
  assert.equal(mem[0], 0xc3);
  const target = mem[1] | (mem[2] << 8);
  const step = core.stepInstruction();
  assert.equal(step.executed, true);
  assert.equal(step.halted, false);
  assert.equal(step.brk, false);
  assert.equal(step.pc, target);
  assert.equal(step.cycles, 10);
  assert.equal(step.ticks, 10);
  assert.equal(typeof step.text, 'string');
  assert.ok(step.text.length > 0);
  assert.equal(core.getDebugSnapshot().registers.PC, target);

  // Disassembly at the reset vector and around a later PC.
  const lines = core.disassemble(0, 3);
  assert.equal(lines.length, 3);
  assert.equal(lines[0].address, 0);
  assert.equal(lines[0].length, 3);
  assert.deepEqual(lines[0].bytes, [...mem.subarray(0, 3)]);
  assert.equal(lines[0].text, `JP $${target.toString(16).toUpperCase().padStart(4, '0')}`);
  assert.equal(lines[1].address, 3);
  assert.equal(lines[2].address, 3 + lines[1].length);
  assert.equal(core.disassemble(0, 0).length, 1);
  assert.equal(core.disassemble(0, 999).length, 256);
  const around = core.disassembleAround(target, 2, 3);
  assert.ok(around.some((l) => l.address === target), 'window contains the instruction at PC');
  assert.ok(around.length >= 4 && around.length <= 6);

  // Run into the main loop's HALT and step through one idle step.
  runFrames(core, 7);
  const halted = core.getDebugSnapshot();
  assert.equal(halted.z80Halted, true);
  assert.equal(halted.halted, false);
  assert.equal(core.isHalted(), false);
  const idle = core.stepInstruction();
  assert.equal(idle.executed, true);
  assert.equal(idle.halted, false);
  assert.equal(idle.cycles, 4);
  assert.equal(idle.pc, halted.registers.PC, 'Z80 HALT has already advanced PC past the opcode');
  assert.equal(idle.text, core.disassemble(halted.registers.PC, 1)[0].text);

  // Breakpoints survive loadState and reset; reset restarts ticks/frames at 0.
  core.setBreakpoints([0x1234, 0x5678]);
  const state = core.saveState();
  core.runFrame(0);
  core.loadState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(core.getBreakpoints(), [0x1234, 0x5678]);
  core.reset();
  assert.deepEqual(core.getBreakpoints(), [0x1234, 0x5678]);
  assert.equal(core.getDebugSnapshot().frames, 0);
  assert.equal(core.getDebugSnapshot().ticks, 0);

  // Stepping while paused discards generated audio samples.
  const withAudio = new SmsAdapter({ system: findSystem('sms'), rom: SMS_ROM, audio: true });
  runFrames(withAudio, 7);
  withAudio.drainAudio();
  withAudio.stepInstruction();
  assert.equal(withAudio.drainAudio().length, 0);

  // Flag bits mirror the F register and alternate registers are exposed.
  const snap = withAudio.getDebugSnapshot();
  const f = snap.registers.F;
  assert.equal(snap.flags.s, (f & 0x80) !== 0);
  assert.equal(snap.flags.z, (f & 0x40) !== 0);
  assert.equal(snap.flags.h, (f & 0x10) !== 0);
  assert.equal(snap.flags.pv, (f & 0x04) !== 0);
  assert.equal(snap.flags.n, (f & 0x02) !== 0);
  assert.equal(snap.flags.c, (f & 0x01) !== 0);
  assert.equal(snap.pairs.BC, ((snap.registers.B << 8) | snap.registers.C) & 0xffff);
  assert.equal(snap.pairs.DE, ((snap.registers.D << 8) | snap.registers.E) & 0xffff);
  assert.equal(snap.pairs.HL, ((snap.registers.H << 8) | snap.registers.L) & 0xffff);
  assert.equal(snap.pairs.IX, snap.registers.IX);
  assert.equal(snap.pairs.IY, snap.registers.IY);
  assert.equal(snap.pairs["AF'"], ((snap.alt.A << 8) | snap.alt.F) & 0xffff);
  assert.equal(snap.alt.B, ((snap.pairs["BC'"] >> 8) & 0xff));
});

test('round 29: SMS35 values arrive from the core in snapshots and save states', () => {
  for (const id of ['sms', 'gg']) {
    const a = makeAdapter(id);
    runFrames(a, 7);
    const sys = a.sms;
    const g = a.getGraphicsSnapshot();
    const d = a.getDebugSnapshot();
    assert.equal(g.vdpState.lineIrqCountdown, sys.vdp.lineIrqCountdown);
    assert.equal(g.vdpState.lineIrqDelayDots, 316);
    assert.equal(g.lineIrq.countdown, sys.vdp.lineIrqCountdown);
    assert.equal(g.lineIrq.delayDots, 316);
    assert.equal(g.vdpState.overflowFlag, sys.vdp.overflowFlag);
    assert.equal(g.vdpState.collisionFlag, sys.vdp.collisionFlag);
    assert.equal(g.vdpState.lastOverflowLine, sys.vdp.lastOverflowLine);
    assert.equal(g.vdpState.ggCramLatch, sys.vdp.ggCramLatch);
    assert.equal(g.vdpState.readBuffer, sys.vdp.readBuffer);
    assert.equal(g.vdpState.address, sys.vdp.address);
    assert.equal(g.vdpState.code, sys.vdp.code);
    assert.equal(g.vdpState.toggle, sys.vdp.toggle);
    assert.equal(g.scroll.hScrollLock, (sys.vdp.regs[0] & 0x40) !== 0);
    assert.equal(g.scroll.vScrollLock, (sys.vdp.regs[0] & 0x80) !== 0);
    assert.equal(g.psg.noisePhase, sys.psg.noisePhase);
    assert.equal(g.psg.ggVolume, sys.psg.ggVolume);
    assert.equal(g.psg.stereo, sys.psg.stereo & 0xff);
    assert.deepEqual(g.psg.tone, sys.psg.tone);
    assert.deepEqual(g.psg.volume, sys.psg.volume);
    assert.deepEqual(g.io, {
      consoleRegion: sys.consoleRegion, biosPresent: false, biosBanks: [0, 0, 1],
      biosWriteDetected: false, biosWrites: 0, biosSlotWrites: 0, biosMapperWrites: 0,
    });
    assert.deepEqual(g.sms35, { format: 'SMS35', version: 1 });
    assert.deepEqual(g.saveState, { format: 'polycore-sms-state', envelopeVersion: 1, coreVersion: 3 });
    // Debug snapshot carries the same round-35 values.
    assert.equal(d.vdp.lineIrqCountdown, sys.vdp.lineIrqCountdown);
    assert.equal(d.vdp.lineIrqDelayDots, 316);
    assert.equal(d.vdp.overflowFlag, sys.vdp.overflowFlag);
    assert.equal(d.vdp.collisionFlag, sys.vdp.collisionFlag);
    assert.equal(d.vdp.readBuffer, sys.vdp.readBuffer);
    assert.equal(d.vdp.ggCramLatch, sys.vdp.ggCramLatch);
    assert.equal(d.psg.noisePhase, sys.psg.noisePhase);
    assert.equal(d.psg.ggVolume, sys.psg.ggVolume);
    assert.deepEqual(d.io, g.io);

    const saved = a.saveState();
    assert.equal(saved.core.version, 3);
    assert.equal(saved.core.stateBlocks.format, 'SMS35');
    assert.equal(saved.core.stateBlocks.version, 1);
    assert.equal(saved.core.stateBlocks.vdp.lineIrqCountdown, sys.vdp.lineIrqCountdown);
    assert.equal(saved.core.stateBlocks.vdp.ggCramLatch, sys.vdp.ggCramLatch);
    assert.equal(saved.core.stateBlocks.psg.noisePhase, sys.psg.noisePhase);
    assert.equal(saved.core.stateBlocks.psg.ggVolume, sys.psg.ggVolume);
    assert.equal(saved.core.stateBlocks.io.consoleRegion, sys.consoleRegion);
    assert.equal(saved.core.stateBlocks.io.biosPresent, false);
    assert.deepEqual(saved.core.stateBlocks.io.biosBanks, [0, 0, 1]);
    assert.equal(saved.core.stateBlocks.io.biosWriteDetected, false);
    assert.equal(saved.core.stateBlocks.io.biosWrites, 0);
    assert.equal(saved.core.stateBlocks.io.biosSlotWrites, 0);
    assert.equal(saved.core.stateBlocks.io.biosMapperWrites, 0);

    // Old v3 states without the block still load without touching the new defaults.
    const old = JSON.parse(JSON.stringify(saved));
    delete old.core.stateBlocks;
    delete old.core.vdp.lineIrqCountdown;
    delete old.core.vdp.ggCramLatch;
    delete old.core.psg.noisePhase;
    delete old.core.psg.ggVolume;
    const b = makeAdapter(id);
    b.loadState(old);
    assert.equal(b.getGraphicsSnapshot().vdpState.lineIrqCountdown, 0);
    assert.equal(b.getGraphicsSnapshot().psg.ggVolume, 0);
    assert.equal(b.saveState().core.stateBlocks.format, 'SMS35');
  }
});

test('round 4/5 core options and peripheral APIs pass through the adapter', () => {
  const sms = new SmsAdapter({
    system: findSystem('sms'), rom: SMS_ROM, audio: false, region: 'pal', sms1Quirks: true,
    lcdGhosting: true, ghostStrength: 0.4, threeDGlasses: true,
    psgLowPassHz: 0, psgNonlinearDac: false,
  });
  assert.equal(sms.region, 'pal');
  let g = sms.getGraphicsSnapshot();
  assert.equal(g.region, 'pal');
  assert.equal(g.vdpState.pal, 'pal');
  assert.equal(g.vdpState.linesPerFrame, 313);
  assert.equal(g.vdpState.sms1Quirks, true);
  assert.equal(g.vdpState.lcdGhosting, true);
  assert.equal(g.vdpState.ghostStrength, 0.4);
  assert.equal(g.psg.lowPassHz, 0);
  assert.equal(g.psg.nonlinearDac, false);
  assert.equal(g.glasses3d.connected, true);
  assert.equal(g.lightgun, null);
  let snap = sms.getDebugSnapshot();
  assert.equal(snap.region, 'pal');
  assert.equal(snap.vdp.pal, 'pal');
  assert.equal(snap.vdp.sms1Quirks, true);
  assert.equal(snap.vdp.ghostStrength, 0.4);
  assert.equal(snap.glasses3d.connected, true);
  assert.equal(snap.psg.nonlinearDac, false);
  assert.ok(Math.abs(snap.psg.channelLevels[0]) <= 1);

  sms.setLightgun(120, 80, 2);
  g = sms.getGraphicsSnapshot();
  assert.deepEqual(g.lightgun, { x: 120, y: 80, player: 2, enabled: true });
  assert.equal(g.vdpState.sms1Quirks, true);
  assert.equal(sms.sms.vdp.lightgun.player, 2);
  sms.clearLightgun();
  assert.equal(sms.getGraphicsSnapshot().lightgun, null);

  sms.set3DGlasses(false);
  assert.equal(sms.getGraphicsSnapshot().glasses3d.connected, false);
  sms.set3DGlasses(true);
  assert.equal(sms.getGraphicsSnapshot().glasses3d.connected, true);
  assert.equal(sms.glasses3dInfo().connected, true);

  // PAL alias and numeric lcdGhosting/strength also work.
  const gg = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, audio: false, pal: true, lcdGhosting: 0.3 });
  assert.equal(gg.getGraphicsSnapshot().region, 'pal');
  assert.equal(gg.getGraphicsSnapshot().vdpState.ghostStrength, 0.3);
  const ggStrength = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, audio: false, ghostStrength: 0.6 });
  assert.equal(ggStrength.getGraphicsSnapshot().vdpState.lcdGhosting, true);
  assert.ok(Math.abs(ggStrength.getGraphicsSnapshot().vdpState.ghostStrength - 0.6) < 1e-9);

  // dacCurve is re-exported and the nonlinear DAC option toggles it.
  assert.equal(typeof dacCurve, 'function');
  assert.equal(dacCurve(0), 0);
  assert.equal(dacCurve(1), 1);
  assert.equal(dacCurve(-1), -1);
  assert.ok(Math.abs(dacCurve(0.5) - 0.5 * (1.5 - 0.5 * 0.25)) < 1e-12);
  assert.ok(Math.abs(dacCurve(0.5) - 0.6875) < 1e-12);
  assert.equal(ggStrength.getGraphicsSnapshot().psg.nonlinearDac, true);
});

test('round 12 live options switch PAL/quirks/ghosting/3D/lightgun without reloading the ROM', () => {
  const sms = makeAdapter('sms');
  const sys = sms.sms;
  const hash = sms.romHash;
  sms.runFrame(0);
  const frames = sms.frames;
  const ntscFps = sms.fps;
  assert.equal(sms.region, 'ntsc');

  // PAL live: same core object, no ROM reload or frame reset.
  sms.setPal(true);
  assert.equal(sms.sms, sys);
  assert.equal(sms.romHash, hash);
  assert.equal(sms.frames, frames);
  let g = sms.getGraphicsSnapshot();
  assert.equal(g.region, 'pal');
  assert.equal(g.vdpState.pal, 'pal');
  assert.equal(g.vdpState.linesPerFrame, 313);
  assert.equal(sms.getDebugSnapshot().region, 'pal');
  assert.ok(sms.fps < ntscFps, `PAL fps ${sms.fps} < NTSC fps ${ntscFps}`);
  sms.setRegion('ntsc');
  assert.equal(sms.getGraphicsSnapshot().vdpState.linesPerFrame, 262);
  sms.applyOptions({ region: 'pal' });
  assert.equal(sms.getGraphicsSnapshot().vdpState.linesPerFrame, 313);

  // SMS1 quirks live: a 224-line VDP mode snaps back to 192 lines.
  const setReg = (reg, val) => { sms.sms.ioWrite(0xbf, val); sms.sms.ioWrite(0xbf, 0x80 | reg); };
  setReg(0, 0x06);
  setReg(1, 0x50);
  assert.equal(sms.getGraphicsSnapshot().vdpState.activeLines, 224);
  sms.setSms1Quirks(true);
  assert.equal(sms.sms, sys);
  g = sms.getGraphicsSnapshot();
  assert.equal(g.vdpState.sms1Quirks, true);
  assert.equal(g.vdpState.activeLines, 192);
  assert.deepEqual(sms.getScreenSize(), { width: 256, height: 192 });
  sms.setSms1Quirks(false);
  assert.equal(sms.getGraphicsSnapshot().vdpState.activeLines, 224);

  // GG LCD ghosting live and strength 0 frees the buffer.
  sms.setLcdGhosting(true, 0.5);
  g = sms.getGraphicsSnapshot();
  assert.equal(g.vdpState.lcdGhosting, true);
  assert.equal(g.vdpState.ghostStrength, 0.5);
  assert.ok(sms.sms.vdp.ghostBuffer instanceof Uint8ClampedArray);
  sms.setLcdGhosting(false);
  g = sms.getGraphicsSnapshot();
  assert.equal(g.vdpState.lcdGhosting, false);
  assert.equal(g.vdpState.ghostStrength, 0);
  assert.equal(sms.sms.vdp.ghostBuffer, null);

  // Option bundle incl. 3D glasses and lightgun, plus save-state metadata.
  sms.applyOptions({
    region: 'pal', sms1Quirks: true, lcdGhosting: true, ghostStrength: 0.4,
    threeDGlasses: true, lightgun: { x: 13, y: 42, player: 2 },
  });
  g = sms.getGraphicsSnapshot();
  assert.equal(g.region, 'pal');
  assert.equal(g.vdpState.sms1Quirks, true);
  assert.equal(g.vdpState.lcdGhosting, true);
  assert.equal(g.vdpState.ghostStrength, 0.4);
  assert.equal(g.glasses3d.connected, true);
  assert.deepEqual(g.lightgun, { x: 13, y: 42, player: 2, enabled: true });
  assert.deepEqual(g.saveState, { format: 'polycore-sms-state', envelopeVersion: 1, coreVersion: 3 });
  assert.equal(sms.saveState().version, 1);

  // Lightgun survives reset(); the rest of the core state starts fresh.
  sms.reset();
  assert.deepEqual(sms.getGraphicsSnapshot().lightgun, { x: 13, y: 42, player: 2, enabled: true });
  sms.destroy();
});

test('224/240-line VDP modes resize the adapter framebuffer; SMS1 quirks keep 192 lines', () => {
  const core = makeAdapter('sms');
  const setReg = (reg, val) => { core.sms.ioWrite(0xbf, val); core.sms.ioWrite(0xbf, 0x80 | reg); };
  setReg(0, 0x06);
  setReg(1, 0x50); // 224 lines
  let size = core.getScreenSize();
  let g = core.getGraphicsSnapshot();
  assert.deepEqual(size, { width: 256, height: 224 });
  assert.equal(g.vdpState.activeLines, 224);
  assert.equal(g.height, 224);
  assert.equal(core.getFramebuffer().length, 256 * 224 * 4);
  assert.equal(g.vdpState.sms1Quirks, false);
  setReg(1, 0x48); // 240 lines
  size = core.getScreenSize();
  g = core.getGraphicsSnapshot();
  assert.deepEqual(size, { width: 256, height: 240 });
  assert.equal(g.vdpState.activeLines, 240);
  assert.equal(core.getFramebuffer().length, 256 * 240 * 4);

  const quirks = makeAdapter('sms', null, { sms1Quirks: true });
  const setQ = (reg, val) => { quirks.sms.ioWrite(0xbf, val); quirks.sms.ioWrite(0xbf, 0x80 | reg); };
  setQ(0, 0x06);
  setQ(1, 0x50);
  assert.equal(quirks.getGraphicsSnapshot().vdpState.activeLines, 192);
  assert.deepEqual(quirks.getScreenSize(), { width: 256, height: 192 });
});

test('GG drainAudio keeps interleaved stereo identical to drainAudioStereo', () => {
  const a = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, audio: true });
  const b = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, audio: true });
  runFrames(a, 8);
  runFrames(b, 8);
  const raw = a.drainAudio();
  const stereo = b.drainAudioStereo();
  assert.ok(raw instanceof Float32Array);
  assert.equal(raw.length, stereo.left.length * 2, 'interleaved L/R stereo, not a mono downmix');
  for (let i = 0; i < stereo.left.length; i++) {
    assert.equal(raw[i * 2], stereo.left[i]);
    assert.equal(raw[i * 2 + 1], stereo.right[i]);
  }
  assert.notDeepEqual([...stereo.left], [...stereo.right]);
});

test('Z80 disassembler decodes main, CB, ED, DD/FD and DDCB/FDCB forms', () => {
  const cases = [
    [[0x00], 'NOP', 1],
    [[0x3e, 0x12], 'LD A,$12', 2],
    [[0x01, 0x34, 0x12], 'LD BC,$1234', 3],
    [[0x21, 0x34, 0x12], 'LD HL,$1234', 3],
    [[0x36, 0x12], 'LD (HL),$12', 2],
    [[0x7e], 'LD A,(HL)', 1],
    [[0x80], 'ADD A,B', 1],
    [[0x76], 'HALT', 1],
    [[0xf3], 'DI', 1],
    [[0xfb], 'EI', 1],
    [[0xd3, 0x3f], 'OUT ($3F),A', 2],
    [[0xdb, 0x7e], 'IN A,($7E)', 2],
    [[0xc3, 0x00, 0x20], 'JP $2000', 3],
    [[0xcd, 0x23, 0x01], 'CALL $0123', 3],
    [[0x20, 0x02], 'JR NZ,$0104', 2],
    [[0x18, 0xfe], 'JR $0100', 2],
    [[0x10, 0xfc], 'DJNZ $00FE', 2],
    [[0xc5], 'PUSH BC', 1],
    [[0xc1], 'POP BC', 1],
    [[0xc9], 'RET', 1],
    [[0xc8], 'RET Z', 1],
    [[0xf9], 'LD SP,HL', 1],
    [[0xeb], 'EX DE,HL', 1],
    [[0xcb, 0x7f], 'BIT 7,A', 2],
    [[0xcb, 0x47], 'BIT 0,A', 2],
    [[0xcb, 0x06], 'RLC (HL)', 2],
    [[0xcb, 0xc0], 'SET 0,B', 2],
    [[0xcb, 0x80], 'RES 0,B', 2],
    [[0xed, 0xb0], 'LDIR', 2],
    [[0xed, 0x56], 'IM 1', 2],
    [[0xed, 0x46], 'IM 0', 2],
    [[0xed, 0x5e], 'IM 2', 2],
    [[0xed, 0x4d], 'RETI', 2],
    [[0xed, 0x45], 'RETN', 2],
    [[0xed, 0x43, 0x00, 0x20], 'LD ($2000),BC', 4],
    [[0xed, 0x4b, 0x34, 0x12], 'LD BC,($1234)', 4],
    [[0xed, 0x72], 'SBC HL,SP', 2],
    [[0xed, 0x7a], 'ADC HL,SP', 2],
    [[0xed, 0x44], 'NEG', 2],
    [[0xed, 0x47], 'LD I,A', 2],
    [[0xed, 0x57], 'LD A,I', 2],
    [[0xed, 0x5f], 'LD A,R', 2],
    [[0xdd, 0x21, 0x34, 0x12], 'LD IX,$1234', 4],
    [[0xdd, 0x22, 0x00, 0x3f], 'LD ($3F00),IX', 4],
    [[0xdd, 0x23], 'INC IX', 2],
    [[0xdd, 0xe5], 'PUSH IX', 2],
    [[0xdd, 0x7e, 0x05], 'LD A,(IX+$05)', 3],
    [[0xdd, 0x7e, 0xfb], 'LD A,(IX-$05)', 3],
    [[0xdd, 0x36, 0x02, 0x77], 'LD (IX+$02),$77', 4],
    [[0xdd, 0x34, 0x01], 'INC (IX+$01)', 3],
    [[0xdd, 0x86, 0x00], 'ADD A,(IX+$00)', 3],
    [[0xdd, 0x44], 'LD B,IXH', 2],
    [[0xdd, 0x6e, 0x01], 'LD L,(IX+$01)', 3],
    [[0xfd, 0x21, 0x78, 0x56], 'LD IY,$5678', 4],
    [[0xfd, 0x7e, 0xfe], 'LD A,(IY-$02)', 3],
    [[0xdd, 0xcb, 0x01, 0x7e], 'BIT 7,(IX+$01)', 4],
    [[0xdd, 0xcb, 0x01, 0xc6], 'SET 0,(IX+$01)', 4],
    [[0xfd, 0xcb, 0x02, 0x3e], 'SRL (IY+$02)', 4],
    [[0xed, 0x99], 'DB $ED $99', 2],
  ];
  for (const [bytes, text, length] of cases) {
    const line = lineAt(bytes);
    assert.equal(line.text, text, `bytes ${bytes.map((b) => b.toString(16)).join(' ')}`);
    assert.equal(line.length, length);
    assert.deepEqual(line.bytes, bytes);
    assert.equal(line.address, 0x100);
  }

  // Around-PC window finds an instruction boundary before the target.
  const mem = new Uint8Array(0x10000);
  const prog = [0x00, 0x3e, 0x12, 0x01, 0x34, 0x12, 0xc3, 0x00, 0x02]; // NOP; LD A,$12; LD BC,$1234; JP $0200
  mem.set(prog, 0x200);
  const around = disassembleAroundZ80((a) => mem[a & 0xffff], 0x203, 2, 2);
  assert.equal(around[0].address, 0x200);
  assert.deepEqual(around.map((l) => l.text), ['NOP', 'LD A,$12', 'LD BC,$1234', 'JP $0200', 'NOP']);
  assert.equal(around[2].address, 0x203);
});

test('core registry exposes SMS and GG as real cores with the demo ROMs', async () => {
  assert.equal(coreIdForSystem('sms'), 'sms');
  assert.equal(coreIdForSystem('gg'), 'gg');
  assert.equal(hasRealCore('sms'), true);
  assert.equal(hasRealCore('gg'), true);
  assert.equal(coreIdForSystem('snes'), 'mock');
  assert.equal(typeof CORE_FACTORIES.sms, 'function');
  assert.equal(typeof CORE_FACTORIES.gg, 'function');
  assert.equal(findSystem('sms').extensions.join(','), '.sms');
  assert.equal(findSystem('gg').extensions.join(','), '.gg');

  const sms = await createCore({ system: findSystem('sms'), rom: SMS_ROM, options: { audio: false } });
  assert.equal(sms.coreInfo.mock, false);
  assert.equal(sms.model, 'sms');
  assert.deepEqual(sms.getScreenSize(), { width: 256, height: 192 });
  assert.equal(sms.system.id, 'sms');
  assert.equal(sms.runFrame(0).stopped, 'frame');
  assert.equal(sms.getDebugSnapshot().arch, 'z80');
  assert.equal(sms.saveState().system, 'sms');

  const gg = await createCore({ system: findSystem('gg'), rom: GG_ROM, options: { audio: false } });
  assert.equal(gg.coreInfo.mock, false);
  assert.equal(gg.model, 'gg');
  assert.deepEqual(gg.getScreenSize(), { width: 160, height: 144 });
  assert.equal(gg.system.id, 'gg');
  assert.equal(gg.runFrame(0).stopped, 'frame');
  assert.equal(gg.saveState().system, 'gg');

  // Invalid ROMs are rejected by the real core instead of running on Mock-8.
  await assert.rejects(() => createCore({ system: findSystem('sms'), rom: new Uint8Array([0]) }), /too small|ROM/);
  await assert.rejects(() => createCore({ system: findSystem('sms') }), /needs a Sega Master System or Game Gear ROM image/);

  // Explicit Mock-8 fallback still works on SMS/GG.
  const mock = await createCore({ system: findSystem('gg'), rom: new Uint8Array([0x00]), coreId: 'mock', options: { audio: false } });
  assert.equal(mock.coreInfo.mock, true);
  assert.deepEqual(mock.getScreenSize(), { width: 160, height: 144 });
  assert.equal(mock.system.id, 'gg');
});

test('round 45: R51 SMS/GG ROMs run on the real adapter and expose mode, R1.6 blanking and PSG analog model values', () => {
  const roms = [
    ['polycore-r51-sms-graphics1.sms', 'sms', 0],
    ['polycore-r51-sms-text.sms', 'sms', 1],
    ['polycore-r51-sms-graphics2.sms', 'sms', 2],
    ['polycore-r51-sms-multicolor.sms', 'sms', 3],
    ['polycore-r51-sms-tms-sprites.sms', 'sms', 0],
    ['polycore-r51-sms-scroll-blank.sms', 'sms', 4],
    ['polycore-r51-gg-graphics2.gg', 'gg', 2],
  ];
  for (const [file, systemId, expectedMode] of roms) {
    const rom = new Uint8Array(readFileSync(new URL(`../../tests/roms/sms/${file}`, import.meta.url)));
    const adapter = new SmsAdapter({ system: findSystem(systemId), rom, audio: false });
    for (let i = 0; i < 5; i++) assert.equal(adapter.runFrame(0).stopped, 'frame', `${file} frame ${i + 1}`);
    const gfx = adapter.getGraphicsSnapshot();
    assert.equal(gfx.mode, expectedMode, `${file} active video mode`);
    assert.equal(gfx.model, systemId, `${file} model`);
    assert.equal(gfx.registers.length, 16);
    assert.equal(typeof gfx.displayOn, 'boolean');
    assert.equal(typeof gfx.vdpState.overflowFlag, 'boolean');
    assert.equal(gfx.psg.analog.mixing.kind, 'model');
    assert.equal(gfx.psg.analog.mixing.divisor, 4);
    assert.equal(gfx.psg.analog.nonlinearDac.enabled, true);
    assert.equal(gfx.psg.analog.nonlinearDac.curve, 'v*(1.5-0.5*v^3)');
    assert.equal(gfx.psg.analog.lowPass.kind, 'model');
    assert.equal(gfx.psg.analog.lowPass.hz, 8000);
    assert.ok(gfx.psg.analog.lowPass.alpha > 0 && gfx.psg.analog.lowPass.alpha < 1, `${file} filter alpha`);
    assert.equal(gfx.psg.analog.ggVolume.value, 0);
    assert.match(gfx.psg.analog.source, /SMS Power/);
  }
});

test('round 45: debug and graphics snapshots carry the PSG analog note with live filter alpha and options', () => {
  const sms = makeAdapter('sms');
  runFrames(sms, 1);
  for (const snap of [sms.getDebugSnapshot(), sms.getGraphicsSnapshot()]) {
    assert.equal(snap.psg.lowPassHz, 8000);
    assert.equal(snap.psg.nonlinearDac, true);
    assert.equal(snap.psg.ggVolume, 0);
    assert.equal(snap.psg.analog.mixing.divisor, 4);
    assert.match(snap.psg.analog.mixing.note, /sum of four channel outputs divided by 4/);
    assert.equal(snap.psg.analog.nonlinearDac.enabled, true);
    assert.match(snap.psg.analog.nonlinearDac.note, /v\*\(1\.5-0\.5\*v\^3\)/);
    assert.equal(snap.psg.analog.lowPass.hz, 8000);
    assert.ok(Math.abs(snap.psg.analog.lowPass.alpha - (1 - Math.exp(-2 * Math.PI * 8000 / 44100))) < 1e-12);
    assert.match(snap.psg.analog.lowPass.note, /default 8000 Hz/);
    assert.equal(snap.psg.analog.ggVolume.value, 0);
    assert.match(snap.psg.analog.ggVolume.note, /0\.\.15/);
    assert.equal(snap.psg.analog.attenuation.kind, 'source');
    assert.equal(snap.psg.analog.stereo.kind, 'source');
    assert.equal(snap.psg.analog.stereo.note.length > 10, true);
  }
  const gg = new SmsAdapter({
    system: findSystem('gg'), rom: GG_ROM, audio: false, sampleRate: 22050,
    psgLowPassHz: 4000, psgNonlinearDac: false,
  });
  const gfx = gg.getGraphicsSnapshot();
  assert.equal(gfx.psg.analog.lowPass.hz, 4000);
  assert.ok(Math.abs(gfx.psg.analog.lowPass.alpha - (1 - Math.exp(-2 * Math.PI * 4000 / 22050))) < 1e-12);
  assert.equal(gfx.psg.analog.nonlinearDac.enabled, false);
  const off = new SmsAdapter({ system: findSystem('sms'), rom: SMS_ROM, audio: false, psgLowPassHz: 0 });
  const offAnalog = off.getDebugSnapshot().psg.analog;
  assert.equal(offAnalog.lowPass.hz, 0);
  assert.equal(offAnalog.lowPass.alpha, null);
});


test('round 46: PSG snapshots carry per-channel stereo pairs (GG routed via $06, SMS both sides equal)', () => {
  const gg = makeAdapter('gg');
  runFrames(gg, 3);
  for (const snap of [gg.getDebugSnapshot(), gg.getGraphicsSnapshot()]) {
    assert.equal(snap.psg.channelStereoLevels.length, 4);
    assert.equal(snap.psg.channelStereoGains.length, 4);
    for (let ch = 0; ch < 4; ch++) {
      const levels = snap.psg.channelStereoLevels[ch];
      const gains = snap.psg.channelStereoGains[ch];
      assert.equal(typeof levels.left, 'number');
      assert.equal(typeof levels.right, 'number');
      assert.equal(typeof gains.left, 'number');
      assert.equal(typeof gains.right, 'number');
    }
    // polycore-gg-demo.gg: $06 = $21 -> CH1 right only, CH2 left only, CH3/4 off.
    assert.deepEqual(snap.psg.channelStereo[0], { left: false, right: true });
    assert.deepEqual(snap.psg.channelStereo[1], { left: true, right: false });
    assert.equal(snap.psg.channelStereoLevels[0].left, 0);
    assert.equal(snap.psg.channelStereoLevels[1].right, 0);
    assert.ok(snap.psg.channelStereoGains[0].right > 0, 'GG CH1 right side carries gain');
    assert.ok(snap.psg.channelStereoGains[1].left > 0, 'GG CH2 left side carries gain');
  }
  const sms = makeAdapter('sms');
  runFrames(sms, 3);
  for (const snap of [sms.getDebugSnapshot(), sms.getGraphicsSnapshot()]) {
    for (let ch = 0; ch < 4; ch++) {
      assert.deepEqual(snap.psg.channelStereo[ch], { left: true, right: true });
      assert.deepEqual(snap.psg.channelStereoLevels[ch].left, snap.psg.channelStereoLevels[ch].right);
      assert.deepEqual(snap.psg.channelStereoGains[ch].left, snap.psg.channelStereoGains[ch].right);
    }
  }
});

test('round 46: SMS FM add-on is off by default, loads with fmEnabled, toggles live and keeps its save state', () => {
  const off = new SmsAdapter({ system: findSystem('sms'), rom: SMS_FM_ROM, audio: false });
  runFrames(off, 3);
  assert.equal(off.getFmEnabled(), false);
  for (const snap of [off.getDebugSnapshot(), off.getGraphicsSnapshot()]) {
    assert.equal(snap.fm.enabled, false);
    assert.equal(snap.fm.present, false);
    assert.equal(snap.fm.audioControl, null);
    assert.equal(snap.fm.fmOn, false);
    assert.equal(snap.fm.model.tStatesPerUpdate, 72);
    assert.equal(snap.fm.model.outputDivider, 72);
    assert.equal(snap.fm.model.channels, 9);
    assert.equal(snap.fm.model.mixGain, 1);
    assert.equal(snap.fm.model.analogKind, 'model');
    assert.match(snap.fm.model.analog, /no analog DAC/);
    assert.match(snap.fm.model.output, /72 CPU T-states/);
  }

  const on = new SmsAdapter({ system: findSystem('sms'), rom: SMS_FM_ROM, audio: false, fmEnabled: true });
  runFrames(on, 20);
  assert.equal(on.getFmEnabled(), true);
  const gfx = on.getGraphicsSnapshot();
  assert.equal(gfx.fm.enabled, true);
  assert.equal(gfx.fm.present, true);
  assert.equal(gfx.fm.fmOn, true);
  assert.equal(gfx.fm.rhythmMode, true);
  assert.equal(gfx.fm.channels.length, 14);
  assert.ok(gfx.fm.channels.slice(0, 9).some((v) => v !== 0), 'FM channels produce output');
  assert.equal(gfx.fm.model.kind, 'model');
  assert.equal(gfx.fm.model.source.length > 10, true);

  const saved = on.saveState();
  assert.ok(saved.core.fm && saved.core.fm.chip, 'save state stores the FM chip when enabled');
  const restored = new SmsAdapter({ system: findSystem('sms'), rom: SMS_FM_ROM, audio: false, fmEnabled: true });
  restored.loadState(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored.getFmEnabled(), true);
  assert.equal(restored.getGraphicsSnapshot().fm.fmOn, true);
  assert.equal(off.saveState().core.fm, undefined, 'save state omits FM while disabled');

  // Live toggle from off to on and back to off.
  off.setFmEnabled(true);
  runFrames(off, 20);
  const live = off.getDebugSnapshot();
  assert.equal(live.fm.enabled, true);
  assert.equal(live.fm.present, true);
  assert.equal(live.fm.fmOn, true);
  assert.ok(live.fm.channels.some((v) => v !== 0));
  off.setFmEnabled(false);
  const liveOff = off.getGraphicsSnapshot();
  assert.equal(liveOff.fm.enabled, false);
  assert.equal(liveOff.fm.present, false);

  // Game Gear ignores the SMS FM add-on switch.
  const gg = makeAdapter('gg');
  gg.setFmEnabled(true);
  assert.equal(gg.getFmEnabled(), false);
  assert.equal(gg.getGraphicsSnapshot().fm.enabled, false);
});
