import test from 'node:test';
import assert from 'node:assert/strict';
import { Sms, CPU_CLOCK_NTSC } from '../../systems/sms/Sms.js';

function ggRom() {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);
  rom[0] = 0x18; rom[1] = 0xfe; // JR $
  return rom;
}

function linkedGg(portValue = 0x30) {
  const a = new Sms(ggRom(), { model: 'gg' });
  const b = new Sms(ggRom(), { model: 'gg' });
  a.connectLink(b);
  a.ioWrite(0x05, portValue);
  b.ioWrite(0x05, portValue);
  return { a, b };
}

function frameBits(byte) {
  const bits = [0];
  for (let i = 0; i < 8; i++) bits.push((byte >> i) & 1);
  bits.push(1);
  return bits;
}

function queuedFrame(byte, start = 0, bitTime = 100, overrides = {}) {
  const bits = frameBits(byte).slice();
  if (overrides.startBad) bits[0] = 1;
  if (overrides.stopBad) bits[9] = 0;
  return {
    bits,
    sampleTimes: bits.map((_, i) => start + (0.5 + i) * bitTime),
    byte, shift: 0, next: 0, bitsSeen: [],
    startOk: undefined, stopOk: undefined
  };
}

test('GG link: 8N1 start/data/stop bit sequence and centre sampling', () => {
  const { a, b } = linkedGg();
  a.cpu.cycles = 1000;
  b.cpu.cycles = 1000;
  const bitTime = CPU_CLOCK_NTSC / 4800;

  a.ioWrite(0x03, 0xa5);
  assert.equal(a.linkCable.txCount, 1);
  assert.equal(b.linkCable.rxQueue.length, 1);
  const frame = b.linkCable.rxQueue[0];
  assert.deepEqual(frame.bits, [0, 1, 0, 1, 0, 0, 1, 0, 1, 1]); // start, 0xA5 LSB first, stop
  assert.equal(frame.bits.length, 10);
  const firstSample = frame.sampleTimes[0] - 1000;
  assert.ok(firstSample > 0.49 * bitTime && firstSample < 0.51 * bitTime);
  for (let i = 1; i < 10; i++) {
    assert.ok(Math.abs((frame.sampleTimes[i] - frame.sampleTimes[i - 1]) - bitTime) < 1e-6);
  }

  // Before the stop-bit sample only start + 8 data bits have been seen.
  b.advanceSerial(frame.sampleTimes[8] + 1);
  assert.equal(b.linkCable.rxFull, false);
  assert.equal(b.linkCable.lastRxFrame, null);
  assert.deepEqual(b.linkCable.rxQueue[0].bitsSeen, [0, 1, 0, 1, 0, 0, 1, 0, 1]);
  assert.equal(b.ioRead(0x05) & 0x02, 0);

  // At the stop-bit sample the complete frame is delivered.
  b.advanceSerial(frame.sampleTimes[9]);
  assert.equal(b.linkCable.rxFull, true);
  assert.equal(b.linkCable.rxByte, 0xa5);
  assert.equal(b.linkCable.rxCount, 1);
  assert.deepEqual(b.linkCable.lastRxFrame, {
    byte: 0xa5, bits: [0, 1, 0, 1, 0, 0, 1, 0, 1, 1],
    startBit: 0, stopBit: 1, startOk: true, stopOk: true, error: false
  });
  assert.equal(b.ioRead(0x05) & 0x02, 0x02);
  assert.equal(b.ioRead(0x04), 0xa5);
  assert.equal(b.ioRead(0x04), 0xff); // empty read falls back to register $04
  assert.equal(b.linkCable.rxFull, false);

  // TXFL is high for exactly the 10-bit frame time, then clears.
  assert.equal(a.ioRead(0x05) & 0x01, 0x01);
  assert.equal(a.linkCable.txEnd, 1000 + Math.ceil(bitTime * 10));
  a.cpu.cycles = a.linkCable.txEnd - 1;
  assert.equal(a.ioRead(0x05) & 0x01, 0x01);
  a.cpu.cycles = a.linkCable.txEnd;
  assert.equal(a.ioRead(0x05) & 0x01, 0);
  // A second write while busy is ignored; after completion it is accepted.
  b.linkCable.rxQueue = [];
  a.cpu.cycles = a.linkCable.txEnd; // finish first frame
  a.ioWrite(0x03, 0x11);
  a.ioWrite(0x03, 0x22); // ignored while TXFL is set
  assert.equal(a.linkCable.txCount, 2);
  assert.equal(b.linkCable.rxQueue.length, 1);
  assert.equal(b.linkCable.rxQueue[0].byte, 0x11);
  a.cpu.cycles = a.linkCable.txEnd;
  a.ioWrite(0x03, 0x22);
  assert.equal(a.linkCable.txCount, 3);
  assert.equal(b.linkCable.rxQueue.length, 2);
  assert.equal(b.linkCable.rxQueue[1].byte, 0x22);

  // Serial disabled: OUT $03 does not start a frame.
  a.ioWrite(0x05, 0x00);
  assert.equal(a.serialEnabled(), false);
  a.cpu.cycles = a.linkCable.txEnd + 1000;
  const txBefore = a.linkCable.txCount;
  a.ioWrite(0x03, 0x33);
  assert.equal(a.linkCable.txCount, txBefore);
});

test('GG link: bidirectional exchange and baud rates from port $05', () => {
  // A sends 0xA5, B answers 0x3C on its own clock.
  const { a, b } = linkedGg();
  a.cpu.cycles = 0; b.cpu.cycles = 0;
  a.ioWrite(0x03, 0xa5);
  b.cpu.cycles = 9000;
  b.advanceSerial(9000);
  assert.equal(b.ioRead(0x04), 0xa5);
  b.ioWrite(0x03, 0x3c);
  a.cpu.cycles = 18000;
  a.advanceSerial(18000);
  assert.equal(a.ioRead(0x04), 0x3c);
  assert.deepEqual(a.linkCable.lastRxFrame.bits, [0, 0, 0, 1, 1, 1, 1, 0, 0, 1]);
  assert.equal(a.linkCable.lastRxFrame.byte, 0x3c);
  assert.equal(a.linkCable.lastRxFrame.error, false);
  assert.equal(b.linkCable.lastRxFrame.byte, 0xa5);
  assert.equal(a.linkCable.rxCount, 1);
  assert.equal(b.linkCable.rxCount, 1);

  // Baud rates: port $05 bits 7-6 select 4800/2400/1200/300.
  const rates = new Sms(ggRom(), { model: 'gg' });
  const expected = [[0x30, 4800], [0x70, 2400], [0xb0, 1200], [0xf0, 300]];
  for (const [reg, baud] of expected) {
    rates.ioWrite(0x05, reg);
    assert.equal(rates.serialEnabled(), true);
    assert.equal(rates.serialBaud(), baud);
  }
  function frameDuration(reg) {
    const s = new Sms(ggRom(), { model: 'gg' });
    s.setLinkCable(true, true);
    s.ioWrite(0x05, reg);
    s.cpu.cycles = 1000;
    s.ioWrite(0x03, 0x55);
    return s.linkCable.txEnd - 1000;
  }
  const d4800 = frameDuration(0x30);
  const d2400 = frameDuration(0x70);
  const d1200 = frameDuration(0xb0);
  const d300 = frameDuration(0xf0);
  assert.equal(d4800, Math.ceil((CPU_CLOCK_NTSC / 4800) * 10));
  assert.equal(d2400, Math.ceil((CPU_CLOCK_NTSC / 2400) * 10));
  assert.equal(d1200, Math.ceil((CPU_CLOCK_NTSC / 1200) * 10));
  assert.equal(d300, Math.ceil((CPU_CLOCK_NTSC / 300) * 10));
  assert.ok(d2400 > d4800 * 1.99 && d2400 < d4800 * 2.01);
  assert.ok(d300 > d1200 * 3.99 && d300 < d1200 * 4.01);
});

test('GG link: two Game Gear cores run a real request/response protocol', () => {
  // Core A: enable serial, send 0xA5, poll RXRD, read reply, store at $C000, HALT.
  const romA = new Uint8Array(0x8000);
  romA.set([
    0x3e, 0x30,       // LD A,$30
    0xd3, 0x05,       // OUT ($05),A   ; enable serial, 4800 baud
    0x3e, 0xa5,       // LD A,$A5
    0xd3, 0x03,       // OUT ($03),A   ; start TX
    0xdb, 0x05,       // loop: IN A,($05)
    0xe6, 0x02,       // AND $02        ; RXRD?
    0x28, 0xfa,       // JR Z, loop     ; back to $0008
    0xdb, 0x04,       // IN A,($04)     ; read received byte
    0x32, 0x00, 0xc0, // LD ($C000),A
    0x76              // HALT
  ]);

  // Core B: enable serial, wait for A's byte, store it, answer 0x3C, HALT.
  const romB = new Uint8Array(0x8000);
  romB.set([
    0x3e, 0x30,       // LD A,$30
    0xd3, 0x05,       // OUT ($05),A
    0xdb, 0x05,       // loop: IN A,($05)  ; $0004
    0xe6, 0x02,       // AND $02
    0x28, 0xfa,       // JR Z, loop        ; back to $0004
    0xdb, 0x04,       // IN A,($04)
    0x32, 0x00, 0xc0, // LD ($C000),A
    0x3e, 0x3c,       // LD A,$3C
    0xd3, 0x03,       // OUT ($03),A    ; reply
    0x76              // HALT
  ]);

  const a = new Sms(romA, { model: 'gg' });
  const b = new Sms(romB, { model: 'gg' });
  Sms.link(a, b);
  let steps = 0;
  while (!(a.cpu.halted && b.cpu.halted) && steps < 60000) {
    a.step();
    b.step();
    steps++;
  }
  assert.ok(steps < 60000, 'both cores must finish the exchange');
  assert.equal(a.cpu.halted, true);
  assert.equal(b.cpu.halted, true);
  assert.equal(b.read8(0xc000), 0xa5); // B received A's request
  assert.equal(a.read8(0xc000), 0x3c); // A received B's reply
  assert.deepEqual(b.linkCable.lastRxFrame.bits, [0, 1, 0, 1, 0, 0, 1, 0, 1, 1]);
  assert.equal(b.linkCable.lastRxFrame.byte, 0xa5);
  assert.deepEqual(a.linkCable.lastRxFrame.bits, [0, 0, 0, 1, 1, 1, 1, 0, 0, 1]);
  assert.equal(a.linkCable.lastRxFrame.byte, 0x3c);
  assert.equal(a.linkCable.lastRxFrame.error, false);
  assert.equal(b.linkCable.lastRxFrame.error, false);
  assert.equal(a.linkCable.txCount, 1);
  assert.equal(b.linkCable.txCount, 1);
  assert.equal(a.linkCable.rxCount, 1);
  assert.equal(b.linkCable.rxCount, 1);
  assert.equal(a.linkCable.framingErrors, 0);
  assert.equal(b.linkCable.framingErrors, 0);
  assert.equal(a.linkCable.overrunErrors, 0);
  assert.equal(b.linkCable.overrunErrors, 0);
});

test('GG link: framing errors, overrun, NMI and disconnect handling', () => {
  const { a, b } = linkedGg(0x38); // 4800 baud, serial enabled + RX NMI

  // Bad start bit: rejected, FRER set, status read clears it.
  b.cpu.cycles = 0;
  b.linkCable.rxQueue.push(queuedFrame(0x55, 0, 100, { startBad: true }));
  b.advanceSerial(2000);
  assert.equal(b.linkCable.rxFull, false);
  assert.equal(b.linkCable.lastRxFrame.byte, 0x55);
  assert.equal(b.linkCable.lastRxFrame.startOk, false);
  assert.equal(b.linkCable.lastRxFrame.stopOk, true);
  assert.equal(b.linkCable.lastRxFrame.error, true);
  assert.equal(b.linkCable.framingErrors, 1);
  assert.equal(b.linkCable.frer, true);
  let status = b.ioRead(0x05);
  assert.equal(status & 0x04, 0x04);
  assert.equal(status & 0x02, 0);
  assert.equal(b.ioRead(0x05) & 0x04, 0); // sticky FRER cleared by status read

  // Bad stop bit: rejected as framing error.
  b.linkCable.rxQueue.push(queuedFrame(0xaa, 3000, 100, { stopBad: true }));
  b.advanceSerial(6000);
  assert.equal(b.linkCable.rxFull, false);
  assert.equal(b.linkCable.lastRxFrame.stopBit, 0);
  assert.equal(b.linkCable.lastRxFrame.stopOk, false);
  assert.equal(b.linkCable.lastRxFrame.error, true);
  assert.equal(b.linkCable.framingErrors, 2);
  assert.equal(b.ioRead(0x05) & 0x04, 0x04);

  // Good frame with NMI enabled raises a CPU NMI edge.
  b.linkCable.rxQueue.push(queuedFrame(0x5a, 5000, 100));
  const pcBefore = b.cpu.pc;
  b.advanceSerial(7000);
  assert.equal(b.linkCable.rxFull, true);
  assert.equal(b.linkCable.framingErrors, 2);
  assert.equal(b.cpu.nmiPending, true);
  b.step();
  assert.equal(b.cpu.pc, 0x0066);
  assert.notEqual(b.cpu.pc, pcBefore);
  assert.equal(b.cpu.nmiPending, false);
  assert.equal(b.ioRead(0x04), 0x5a); // consume the good frame
  assert.equal(b.linkCable.rxFull, false);

  // Overrun: second valid frame while RXRD is still set is dropped.
  b.linkCable.rxQueue.push(queuedFrame(0x11, 8000, 100));
  b.linkCable.rxQueue.push(queuedFrame(0x22, 9000, 100));
  b.advanceSerial(11000);
  assert.equal(b.linkCable.rxFull, true);
  assert.equal(b.linkCable.rxByte, 0x11); // first byte kept
  assert.equal(b.linkCable.rxCount, 2); // previous good frame + 0x11
  assert.equal(b.linkCable.overrunErrors, 1);
  assert.equal(b.ioRead(0x05) & 0x04, 0x04); // FRER set on overrun
  assert.equal(b.ioRead(0x04), 0x11);
  assert.equal(b.linkCable.rxFull, false);

  // NMI disabled (bit 3 clear) receives without setting nmiPending.
  const { a: a2, b: b2 } = linkedGg(0x30);
  b2.cpu.nmiPending = false;
  b2.linkCable.rxQueue.push(queuedFrame(0x33, 0, 100));
  b2.advanceSerial(2000);
  assert.equal(b2.linkCable.rxByte, 0x33);
  assert.equal(b2.cpu.nmiPending, false);

  // setLinkCable(false) drops queued and buffered data, status reports error.
  a2.cpu.cycles = 0;
  a2.ioWrite(0x03, 0x44);
  assert.equal(b2.linkCable.rxQueue.length, 1);
  b2.setLinkCable(false);
  assert.equal(b2.linkCable.rxQueue.length, 0);
  assert.equal(b2.linkCable.rxFull, false);
  b2.advanceSerial(1e9);
  assert.equal(b2.linkCable.rxCount, 1); // unchanged
  assert.equal(b2.ioRead(0x05) & 0x04, 0x04); // disconnected error bit
  assert.equal(b2.ioRead(0x04), 0xff);

  // disconnectLink clears both peers.
  a2.disconnectLink();
  assert.equal(a2.linkPeer, null);
  assert.equal(b2.linkPeer, null);
  assert.equal(a2.linkCable.connected, false);
  assert.equal(b2.linkCable.connected, false);

  // A live link still works.
  assert.equal(a.linkPeer, b);
  assert.equal(b.linkPeer, a);
});

test('GG link: save/load deep-clones the serial queue and receive state', () => {
  const { a, b } = linkedGg();
  // Mid-flight frame queued on B, plus a delivered-but-unread byte first.
  b.cpu.cycles = 0;
  b.linkCable.rxQueue.push(queuedFrame(0x77, 0, 100));
  b.advanceSerial(2000);
  assert.equal(b.linkCable.rxFull, true);
  b.linkCable.rxByte = 0x77;
  // Now A sends a second frame that has not been sampled yet.
  a.cpu.cycles = 5000;
  b.cpu.cycles = 5000;
  a.ioWrite(0x03, 0xee);
  assert.equal(b.linkCable.rxQueue.length, 1);
  assert.equal(b.linkCable.rxQueue[0].byte, 0xee);

  const snap = JSON.parse(JSON.stringify(b.saveState()));
  assert.equal(snap.linkCable.rxQueue.length, 1);
  assert.deepEqual(snap.linkCable.rxQueue[0].bits, frameBits(0xee));
  assert.equal(snap.linkCable.lastRxFrame.byte, 0x77);
  assert.deepEqual(snap.linkCable.lastRxFrame.bits, frameBits(0x77));

  const b2 = new Sms(ggRom(), { model: 'gg' });
  b2.loadState(snap);
  assert.equal(b2.linkPeer, null); // link peer is detached when loading a state
  assert.equal(b2.linkCable.connected, true);
  assert.equal(b2.linkCable.rxFull, true);
  assert.equal(b2.ioRead(0x04), 0x77); // buffered byte survives
  assert.equal(b2.linkCable.rxQueue.length, 1);
  assert.equal(b2.linkCable.rxQueue[0].byte, 0xee);
  // Finish the queued frame on the restored core.
  b2.advanceSerial(1e9);
  assert.equal(b2.linkCable.rxFull, true);
  assert.equal(b2.linkCable.rxByte, 0xee);
  assert.equal(b2.linkCable.lastRxFrame.byte, 0xee);
  assert.equal(b2.linkCable.rxCount, 2);
  assert.equal(b2.ioRead(0x04), 0xee);

  // The original core's queue is independent from the restored clone.
  assert.equal(b.linkCable.rxQueue.length, 1);
  assert.equal(b.linkCable.rxQueue[0].byte, 0xee);
  assert.equal(b.ioRead(0x04), 0x77); // consume buffered byte, then advance
  b.advanceSerial(1e9);
  assert.equal(b.linkCable.rxByte, 0xee);

  // Save state from the sender also carries port $05 and link flags.
  const aSnap = JSON.parse(JSON.stringify(a.saveState()));
  assert.equal(aSnap.version, 3);
  assert.deepEqual(aSnap.ggRegs, Array.from(a.ggRegs));
  assert.equal(aSnap.linkCable.txCount, 1);
  assert.ok(aSnap.linkCable.txEnd > 0);
});
