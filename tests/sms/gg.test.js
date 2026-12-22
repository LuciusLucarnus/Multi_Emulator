import test from 'node:test';
import assert from 'node:assert/strict';
import { Vdp } from '../../systems/sms/Vdp.js';
import { Sms } from '../../systems/sms/Sms.js';

function ggRom() {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);
  rom[0] = 0x18; rom[1] = 0xfe; // JR $
  return rom;
}

function pixel(fb, width, x, y) {
  const i = (y * width + x) * 4;
  return [fb[i], fb[i + 1], fb[i + 2], fb[i + 3]];
}

test('Game Gear VDP: LCD ghosting option blends with the previous frame', () => {
  const vdp = new Vdp({ model: 'gg', lcdGhosting: true });
  assert.equal(vdp.ghostStrength, 0.25);
  assert.ok(vdp.ghostBuffer instanceof Uint8ClampedArray);
  vdp.regs[0] = 0x04;
  vdp.regs[1] = 0x40;
  vdp.regs[7] = 0;
  vdp.syncMode();
  // GG CRAM entry 16 (backdrop): even byte GGGGRRRR = 0x0f (pure red), odd 0.
  vdp.cram[32] = 0x0f;
  vdp.cram[33] = 0x00;
  vdp.renderLine(24);
  assert.deepEqual(pixel(vdp.framebuffer, vdp.width, 0, 0), [191, 0, 0, 255]);
  // Next frame pure blue: output = current*0.75 + previous*0.25.
  vdp.cram[32] = 0x00;
  vdp.cram[33] = 0x0f;
  vdp.renderLine(24);
  assert.deepEqual(pixel(vdp.framebuffer, vdp.width, 0, 0), [48, 0, 191, 255]);

  // Custom strength and off by default.
  const half = new Vdp({ model: 'gg', lcdGhosting: 0.5 });
  assert.equal(half.ghostStrength, 0.5);
  const off = new Vdp({ model: 'gg' });
  assert.equal(off.ghostStrength, 0);
  assert.equal(off.ghostBuffer, null);
  off.regs[0] = 0x04; off.regs[1] = 0x40; off.regs[7] = 0; off.syncMode();
  off.cram[32] = 0x0f;
  off.renderLine(24);
  assert.deepEqual(pixel(off.framebuffer, off.width, 0, 0), [255, 0, 0, 255]);
  off.cram[32] = 0x00; off.cram[33] = 0x0f;
  off.renderLine(24);
  assert.deepEqual(pixel(off.framebuffer, off.width, 0, 0), [0, 0, 255, 255]);

  // Ghosting also works on the last viewport row (source y=167 -> row 143).
  vdp.cram[32] = 0x0f; vdp.cram[33] = 0x00;
  vdp.renderLine(167);
  assert.deepEqual(pixel(vdp.framebuffer, vdp.width, 0, 143), [191, 0, 0, 255]);
  vdp.cram[32] = 0x00; vdp.cram[33] = 0x0f;
  vdp.renderLine(167);
  assert.deepEqual(pixel(vdp.framebuffer, vdp.width, 0, 143), [48, 0, 191, 255]);
  // Outside the GG viewport (source y < 24) nothing is rendered.
  vdp.renderLine(0);
  assert.deepEqual(pixel(vdp.framebuffer, vdp.width, 0, 0), [48, 0, 191, 255]);
  assert.equal(vdp.framebuffer.length, 160 * 144 * 4);

  // Save state keeps ghost buffer and strength.
  const snap = JSON.parse(JSON.stringify(vdp.saveState()));
  const restored = new Vdp({ model: 'gg' });
  restored.loadState(snap);
  assert.equal(restored.ghostStrength, 0.25);
  assert.deepEqual(Array.from(restored.ghostBuffer), Array.from(vdp.ghostBuffer));
  assert.deepEqual(Array.from(restored.framebuffer), Array.from(vdp.framebuffer));
});

test('Game Gear: option lcdGhosting/ghostStrength wired through Sms', () => {
  const sys = new Sms(ggRom(), { model: 'gg', lcdGhosting: true, ghostStrength: 0.4 });
  assert.equal(sys.vdp.ghostStrength, 0.4);
  assert.ok(sys.vdp.ghostBuffer);
  const sys2 = new Sms(ggRom(), { model: 'gg', lcdGhosting: 0.6 });
  assert.equal(sys2.vdp.ghostStrength, 0.6);
  const sys3 = new Sms(ggRom(), { model: 'gg' });
  assert.equal(sys3.vdp.ghostStrength, 0);
});

test('Game Gear: link cable detection and serial status with two linked cores', () => {
  const a = new Sms(ggRom(), { model: 'gg' });
  const b = new Sms(ggRom(), { model: 'gg' });
  // No cable: status bit 2 (error/peer not powered) is set.
  assert.equal(a.ioRead(0x05) & 0x04, 0x04);
  a.setLinkCable(true, false);
  assert.equal(a.ioRead(0x05) & 0x04, 0x04);
  a.setLinkCable(true, true);
  assert.equal(a.ioRead(0x05) & 0x04, 0);
  assert.equal(a.ioRead(0x05) & 0x01, 0); // TX buffer ready
  assert.equal(a.ioRead(0x05) & 0x02, 0); // no RX byte yet

  // Gear-to-Gear serial enabled (bits 4 and 5): real 8N1 frame to the peer.
  a.connectLink(b);
  a.ioWrite(0x05, 0x30);
  b.ioWrite(0x05, 0x30);
  assert.equal(a.ioRead(0x05), 0x30);
  a.ioWrite(0x03, 0x42);
  assert.equal(a.ioRead(0x05) & 0x01, 0x01); // TXFL busy during the frame
  b.step();
  assert.equal(b.ioRead(0x05) & 0x02, 0); // not delivered before the stop bit
  for (let i = 0; i < 900 && b.cpu.cycles < 9000; i++) { a.step(); b.step(); }
  assert.equal(b.ioRead(0x05) & 0x02, 0x02); // RXRD set after stop bit
  assert.equal(a.ioRead(0x05) & 0x01, 0); // TXFL cleared after 10 bits
  assert.equal(b.ioRead(0x04), 0x42);
  assert.equal(b.ioRead(0x04), 0xff); // buffer empty: register value
  assert.equal(b.ioRead(0x05) & 0x02, 0);

  // Disconnected: no receive, error bit returns.
  a.disconnectLink();
  a.ioWrite(0x03, 0x99);
  assert.equal(a.ioRead(0x05) & 0x04, 0x04);
  assert.equal(a.ioRead(0x05) & 0x02, 0);
});

test('Game Gear: TV tuner detection on port $DD bit 5 and CPU halt', () => {
  const sys = new Sms(ggRom(), { model: 'gg' });
  assert.equal(sys.ioRead(0xdd) & 0x20, 0x20);
  sys.step();
  sys.step();
  const cyclesBefore = sys.cpu.cycles;
  const pcBefore = sys.cpu.pc;
  sys.setTvTuner(true);
  assert.equal(sys.ioRead(0xdd) & 0x20, 0);
  assert.equal(sys.tvTuner, true);
  const frameBefore = sys.vdp.frame;
  sys.runFrame();
  assert.equal(sys.vdp.frame, frameBefore + 1);
  assert.equal(sys.cpu.cycles, cyclesBefore); // Z80 halted by /TV
  assert.equal(sys.cpu.pc, pcBefore);
  sys.setTvTuner(false);
  assert.equal(sys.ioRead(0xdd) & 0x20, 0x20);
  sys.step();
  assert.ok(sys.cpu.cycles > cyclesBefore);
  const viaOption = new Sms(ggRom(), { model: 'gg', tvTuner: true });
  assert.equal(viaOption.tvTuner, true);
  assert.equal(viaOption.ioRead(0xdd) & 0x20, 0);
});

test('Game Gear: save state round-trips link, tuner and registers', () => {
  const sys = new Sms(ggRom(), { model: 'gg' });
  sys.ioWrite(0x06, 0x5a);
  sys.ioWrite(0x05, 0x30);
  sys.ioWrite(0x03, 0x77);
  sys.setLinkCable(true, true);
  sys.setTvTuner(true);
  sys.ioWrite(0x3e, 0xab | 0x10);
  const snap = JSON.parse(JSON.stringify(sys.saveState()));
  const sys2 = new Sms(ggRom(), { model: 'gg' });
  sys2.loadState(snap);
  assert.equal(sys2.psg.stereo, 0x5a);
  assert.deepEqual(Array.from(sys2.ggRegs), Array.from(sys.ggRegs));
  assert.deepEqual(sys2.linkCable, sys.linkCable);
  assert.equal(sys2.tvTuner, true);
  assert.equal(sys2.memoryControl, 0xab | 0x10);
  assert.equal(sys2.ioRead(0xdd) & 0x20, 0);
});
