import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DigitalPad,
  Pads,
  PAD_PORT_COUNT,
  PAD_ADDRESS,
  PAD_READ_COMMAND,
  PAD_ID_DIGITAL,
  PAD_ID_DIGITAL_LOW,
  PAD_ID_DIGITAL_HIGH,
  PAD_HIZ_BYTE,
  PAD_BUTTON,
} from '../../systems/psx/Pads.js';
import {
  PsxSio,
  PSX_SIO_BASE,
  PSX_SIO_END,
  PSX_SIO0_BASE,
  PSX_SIO1_BASE,
  SIO_ACK_DELAY_CYCLES,
  SIO_ACK_PULSE_CYCLES,
  SIO_REGISTER,
  SIO_STATUS,
  SIO_CTRL,
  SIO_MODE_MASK,
  SIO_RX_FIFO_SIZE,
  SIO_NOT_MODELLED,
  SIO1_STUB_MESSAGE,
} from '../../systems/psx/Sio.js';

function makeSio() {
  const pads = new Pads();
  pads.attach(0, new DigitalPad({ buttons: 0xfffe }));
  const lines = [];
  const sio = new PsxSio({ pads, onIrqLine: (active) => lines.push(active) });
  lines.length = 0;
  return { sio, pads, lines };
}

function sendByte(sio, byte) {
  sio.write8(SIO_REGISTER.DR, byte);
  sio.tick(SIO_ACK_DELAY_CYCLES);
}

test('Round 40 digital pad: 01/42 protocol returns FF, 41, 5A, buttons low, buttons high; /ACK on 4 bytes', () => {
  const pad = new DigitalPad();
  assert.equal(PAD_PORT_COUNT, 2);
  assert.equal(PAD_ADDRESS, 0x01);
  assert.equal(PAD_READ_COMMAND, 0x42);
  assert.equal(PAD_ID_DIGITAL, 0x5a41);
  assert.equal(PAD_ID_DIGITAL_LOW, 0x41);
  assert.equal(PAD_ID_DIGITAL_HIGH, 0x5a);
  assert.equal(PAD_HIZ_BYTE, 0xff);
  assert.equal(pad.buttons, 0xffff, 'default: no button pressed (active-low)');
  pad.setButton(PAD_BUTTON.START, true);
  assert.equal(pad.buttons, 0xfff7);
  assert.equal(pad.pressedMask, 0x0008);
  pad.setButton(PAD_BUTTON.START, false);
  assert.equal(pad.buttons, 0xffff);
  pad.setButtons(0xfffe); // Select pressed
  assert.equal(pad.pressedMask, PAD_BUTTON.SELECT);
  const sent = [0x01, 0x42, 0x00, 0x00, 0x00];
  const expected = [0xff, 0x41, 0x5a, 0xfe, 0xff];
  const expectedAck = [true, true, true, true, false];
  const got = sent.map((byte) => pad.exchange(byte));
  assert.deepEqual(got.map((r) => r.response), expected);
  assert.deepEqual(got.map((r) => r.ack), expectedAck, 'last byte gets no /ACK');
  assert.ok(got.every((r) => r.addressed));
  // After the last byte the session is done until a new /CS selection.
  const after = pad.exchange(0x00);
  assert.equal(after.response, 0xff);
  assert.equal(after.ack, false);
  pad.resetSession();
  assert.deepEqual(pad.exchange(0x01), { response: 0xff, ack: true, addressed: true });
  // Negative: wrong address 81h (memory card) or wrong command 43h must not ACK or address.
  pad.resetSession();
  assert.deepEqual(pad.exchange(0x81), { response: 0xff, ack: false, addressed: false });
  assert.deepEqual(pad.exchange(0x42), { response: 0xff, ack: false, addressed: false }, 'still waiting for address');
  assert.equal(pad.exchange(0x01).ack, true);
  assert.deepEqual(pad.exchange(0x43), { response: 0xff, ack: false, addressed: false });
  assert.deepEqual(pad.exchange(0x00), { response: 0xff, ack: false, addressed: false }, 'command abort de-selects');
});

test('Round 40 controller ports: port 1 default digital pad, port 2 attach/detach, active-low button bits', () => {
  const pads = new Pads();
  assert.ok(pads.get(0) instanceof DigitalPad);
  assert.equal(pads.get(1), null);
  assert.equal(pads.get(0).buttons, 0xffff);
  const pad2 = pads.attach(1, new DigitalPad({ buttons: 0xbfff }));
  assert.equal(pads.get(1), pad2);
  assert.equal(pads.get(1).pressedMask, PAD_BUTTON.CROSS);
  pads.beginSession(1);
  assert.equal(pad2.sessions, 1);
  assert.equal(pads.detach(1), true);
  assert.equal(pads.get(1), null);
  assert.equal(pads.get(99), null);
  assert.throws(() => pads.attach(2, new DigitalPad()), RangeError);
  pads.beginSession(0);
  assert.equal(pads.get(0).sessions, 1);
});

test('Round 40 SIO0: reset state, JOY_MODE/JOY_CTRL/JOY_BAUD readback, INTRST and write-only strobes', () => {
  const { sio, lines } = makeSio();
  assert.equal(PSX_SIO_BASE, 0x1f801040);
  assert.equal(PSX_SIO_END, 0x1f80105f);
  assert.equal(PSX_SIO0_BASE, 0x1f801040);
  assert.equal(PSX_SIO1_BASE, 0x1f801050);
  assert.equal(SIO_RX_FIFO_SIZE, 8);
  assert.equal(SIO_ACK_DELAY_CYCLES, 100);
  assert.equal(SIO_ACK_PULSE_CYCLES, 100);
  const sioLimits = SIO_NOT_MODELLED.join('\n');
  assert.match(sioLimits, /model delay SIO_ACK_DELAY_CYCLES=100 CPU cycles \(not the hardware \/ACK timing/i);
  assert.match(sioLimits, /measured \/ACK fall ~1613-1755 cycles after DR write/i);
  assert.match(sioLimits, /SIO_ACK_PULSE_CYCLES=100 .*measurements 90-152 cycles/i);
  assert.equal(sio.read8(SIO_REGISTER.SR), 0x05, 'idle: TX ready bit0 + TX empty bit2');
  assert.equal(sio.read16(SIO_REGISTER.MR), 0);
  assert.equal(sio.read16(SIO_REGISTER.CR), 0);
  assert.equal(sio.read16(SIO_REGISTER.BAUD), 0);
  sio.write16(SIO_REGISTER.BAUD, 0x1234);
  assert.equal(sio.read16(SIO_REGISTER.BAUD), 0x1234);
  sio.write16(SIO_REGISTER.MR, 0xffff);
  assert.equal(sio.read16(SIO_REGISTER.MR), SIO_MODE_MASK, 'MODE stores only bits 0-5 and 8 (013Fh)');
  assert.equal(sio.read16(SIO_REGISTER.MR), 0x013f);
  sio.write16(SIO_REGISTER.CR, 0x3f07);
  assert.equal(sio.read16(SIO_REGISTER.CR), 0x3f07, 'CTRL stores bits 0-2 and 8-13');
  // Write-only ERRRST (bit4) is not stored.
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.ERRRST);
  assert.equal(sio.read16(SIO_REGISTER.CR), 0, 'CTRL.4 is write-only and not stored');
  assert.equal(sio.read16(SIO_REGISTER.BAUD), 0x1234, 'ERRRST does not reset BAUD');
  // INTRST (bit6) resets MODE/BAUD/CTRL/FIFO/IRQ (documented reset set assumption).
  sio.write16(SIO_REGISTER.CR, 0x1003);
  sio.write8(SIO_REGISTER.DR, 0x01);
  sio.tick(100);
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.INTRST);
  assert.equal(sio.read16(SIO_REGISTER.MR), 0);
  assert.equal(sio.read16(SIO_REGISTER.BAUD), 0);
  assert.equal(sio.read16(SIO_REGISTER.CR), 0);
  assert.equal(sio.rxFifo.length, 0);
  assert.equal(sio.pending, null);
  assert.equal(sio.irqFlag, false);
  assert.equal(sio.read8(SIO_REGISTER.SR), 0x05);
  assert.equal(lines.at(-1), false, 'INTRST drops the IRQ line');
  // Negative: MODE bits 6-7 always read 0 even after writing FFFF.
  assert.equal(sio.read16(SIO_REGISTER.MR) & 0x00c0, 0);
});

test('Round 40/41 SIO0: transfer starts only with Select active and TXEN; ACK delay is an explicit model value', () => {
  const { sio, lines } = makeSio();
  const before = sio.read8(SIO_REGISTER.SR);
  assert.equal(before & SIO_STATUS.RX_READY, 0);
  // Select off -> ignored.
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.TX_ENABLE | SIO_CTRL.DSRIEN);
  sio.write8(SIO_REGISTER.DR, 0x01);
  sio.tick(200);
  assert.equal(sio.ignoredTransfers, 1);
  assert.equal(sio.transfers, 0);
  assert.equal(sio.read8(SIO_REGISTER.SR) & SIO_STATUS.RX_READY, 0, 'no response without Select');
  assert.equal(lines.length, 0, 'no pad IRQ without Select');
  // Select active but TXEN off -> ignored.
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.SELECT | SIO_CTRL.DSRIEN);
  sio.write8(SIO_REGISTER.DR, 0x01);
  sio.tick(200);
  assert.equal(sio.ignoredTransfers, 2);
  assert.equal(sio.transfers, 0);
  assert.equal(lines.length, 0);
  // Select + TXEN -> transfer starts; response only after SIO_ACK_DELAY_CYCLES.
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.TX_ENABLE | SIO_CTRL.SELECT | SIO_CTRL.DSRIEN);
  sio.write8(SIO_REGISTER.DR, 0x01);
  assert.equal(sio.pending.remaining, SIO_ACK_DELAY_CYCLES);
  sio.tick(SIO_ACK_DELAY_CYCLES - 1);
  assert.equal(sio.transfers, 0, 'no response before the ACK delay');
  assert.equal(sio.read8(SIO_REGISTER.SR) & SIO_STATUS.RX_READY, 0);
  assert.equal(lines.length, 0);
  sio.tick(1);
  assert.equal(sio.transfers, 1);
  assert.equal(sio.acks, 1);
  assert.equal(sio.lastExchange.response, 0xff, 'address byte response is Hi-Z read as FFh (assumption)');
  assert.equal(sio.lastExchange.ack, true);
  const status = sio.read8(SIO_REGISTER.SR);
  assert.ok(status & SIO_STATUS.RX_READY);
  assert.ok(status & SIO_STATUS.DSR, 'JOY_STAT.7 /ACK low in low byte');
  assert.ok(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.IRQ, 'JOY_STAT.9 sticky IRQ in high byte');
  assert.deepEqual(lines, [true], 'DSRIEN raises the IRQ7 line on 0->1');
  assert.equal(sio.read8(SIO_REGISTER.DR), 0xff);
  assert.equal(sio.read8(SIO_REGISTER.DR), 0xff, 'empty RX FIFO reads FFh (model)');
  // Negative: without DSRIEN there is no IRQ line, although /ACK (DSR) is high.
  const second = makeSio();
  second.sio.write16(SIO_REGISTER.CR, SIO_CTRL.TX_ENABLE | SIO_CTRL.SELECT);
  second.sio.write8(SIO_REGISTER.DR, 0x01);
  second.sio.tick(SIO_ACK_DELAY_CYCLES);
  assert.equal(second.sio.acks, 1);
  assert.ok(second.sio.read8(SIO_REGISTER.SR) & SIO_STATUS.DSR);
  assert.equal(second.sio.read16(SIO_REGISTER.SR) & SIO_STATUS.IRQ, 0);
  assert.equal(second.lines.length, 0, 'DSRIEN=0 suppresses IRQ7');
});

test('Round 40 SIO0: full digital pad query, fixed bytes, FIFO preview and no ACK on the last byte', () => {
  const { sio, lines } = makeSio();
  sio.write16(SIO_REGISTER.BAUD, 0x0088);
  sio.write16(SIO_REGISTER.MR, 0x000d);
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.TX_ENABLE | SIO_CTRL.SELECT | SIO_CTRL.DSRIEN); // 0x1003
  const sent = [0x01, 0x42, 0x00, 0x00, 0x00];
  for (let i = 0; i < sent.length; i++) {
    sendByte(sio, sent[i]);
    assert.equal(sio.lastExchange.ack, i < 4, `byte ${i + 1} ACK=${i < 4}`);
    if (i === 4) {
      assert.equal(sio.lastExchange.response, 0xff, 'last byte is buttons high 0xFF for 0xFFFE');
    } else {
      assert.equal(sio.lastExchange.ack, true);
    }
  }
  assert.equal(sio.transfers, 5);
  assert.equal(sio.acks, 4, 'exactly four /ACK pulses, none on the last byte');
  assert.equal(sio.rxFifo.length, 5);
  assert.deepEqual([...sio.rxFifo], [0xff, 0x41, 0x5a, 0xfe, 0xff], 'fixed response bytes for buttons 0xFFFE');
  // 16-bit read removes only ONE FIFO entry and previews the next (PSX-SPX).
  assert.equal(sio.read16(SIO_REGISTER.DR), 0x41ff);
  assert.equal(sio.rxFifo.length, 4, '16-bit DR read removes one entry');
  assert.equal(sio.read32(SIO_REGISTER.DR), 0xfffe5a41, '32-bit read removes the remaining four bytes');
  assert.equal(sio.rxFifo.length, 0);
  assert.equal(sio.read8(SIO_REGISTER.DR), 0xff);
  // A new byte after the last data byte is not ACKed (pad session done).
  sendByte(sio, 0x00);
  assert.equal(sio.lastExchange.ack, false);
  assert.equal(sio.acks, 4);
  assert.equal(sio.transfers, 6);
  // Negative: last byte never raises a new IRQ (only 4 ACKed bytes total); ID low precedes ID high.
  assert.equal(sio.lastExchange.response, 0xff);
});

test('Round 40 SIO0: ACK pulse clears DSR after 100 cycles, IRQ bit stays sticky until CTRL.4; new ACK re-edges line', () => {
  const { sio, lines } = makeSio();
  sio.write16(SIO_REGISTER.CR, 0x1003); // TXEN|SELECT|DSRIEN
  sendByte(sio, 0x01);
  assert.equal(lines.at(-1), true);
  assert.ok(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.DSR);
  sio.tick(SIO_ACK_PULSE_CYCLES - 1);
  assert.ok(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.DSR, '/ACK still low after 99 cycles');
  sio.tick(1);
  assert.equal(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.DSR, 0, '/ACK input returns high after 100 cycles');
  assert.ok(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.IRQ, 'JOY_STAT.9 is sticky beyond the /ACK pulse');
  assert.equal(lines.at(-1), true, 'IRQ line remains active until acknowledged');
  // Acknowledge at the device: CTRL.4 clears JOY_STAT.9 and drops IRQ7.
  sio.write16(SIO_REGISTER.CR, 0x1013); // select/txen/dsrien + ERRRST
  assert.equal(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.IRQ, 0);
  assert.equal(sio.read16(SIO_REGISTER.CR), 0x1003, 'ERRRST is not stored');
  assert.equal(lines.at(-1), false);
  // Next ACK produces a fresh edge on the IRQ line.
  sendByte(sio, 0x42);
  assert.equal(sio.acks, 2);
  assert.equal(sio.lastExchange.response, 0x41);
  assert.equal(lines.at(-1), true);
  assert.equal(lines.filter(Boolean).length, 2, 'IRQ line rose twice (one edge per acknowledged byte)');
  // Negative: CTRL.4 does not reset MODE/BAUD/SELECT; DSR is not sticky on its own.
  sio.write16(SIO_REGISTER.BAUD, 0x0088);
  sio.write16(SIO_REGISTER.MR, 0x000d);
  sio.write16(SIO_REGISTER.CR, 0x1013);
  assert.equal(sio.read16(SIO_REGISTER.BAUD), 0x0088);
  assert.equal(sio.read16(SIO_REGISTER.MR), 0x000d);
  assert.equal(sio.read16(SIO_REGISTER.CR) & SIO_CTRL.SELECT, SIO_CTRL.SELECT);
});

test('Round 40 SIO0: slot select bit13 uses port 2; absent port returns FF with no ACK and no IRQ', () => {
  const { sio, pads, lines } = makeSio();
  pads.attach(1, new DigitalPad({ buttons: 0xbfff })); // Cross pressed on port 2
  sio.write16(SIO_REGISTER.CR, SIO_CTRL.PORT_SELECT | SIO_CTRL.TX_ENABLE | SIO_CTRL.SELECT | SIO_CTRL.DSRIEN);
  const sent = [0x01, 0x42, 0x00, 0x00, 0x00];
  for (const byte of sent) sendByte(sio, byte);
  assert.equal(sio.acks, 4);
  assert.deepEqual([...sio.rxFifo], [0xff, 0x41, 0x5a, 0xff, 0xbf]);
  assert.equal(sio.acks, 4);
  // Acknowledge and drop port 2; next session gets FF and no ACK/IRQ.
  sio.write16(SIO_REGISTER.CR, 0x3013);
  assert.equal(lines.at(-1), false);
  pads.detach(1);
  sio.write16(SIO_REGISTER.CR, 0x3001); // select off
  sio.write16(SIO_REGISTER.CR, 0x3003); // select on (new session, port 2 empty)
  const acksBefore = sio.acks;
  sendByte(sio, 0x01);
  assert.equal(sio.transfers, 6);
  assert.equal(sio.lastExchange.response, 0xff);
  assert.equal(sio.lastExchange.ack, false);
  assert.equal(sio.lastExchange.addressed, false);
  assert.equal(sio.acks, acksBefore, 'no ACK from an empty port');
  assert.equal(sio.read16(SIO_REGISTER.SR) & SIO_STATUS.IRQ, 0, 'no IRQ7 from an empty port');
  assert.equal(lines.at(-1), false);
  // Negative: port-select bit does not leak port 2 data when port 2 is empty.
  assert.equal(sio.read8(SIO_REGISTER.DR), 0xff);
});

test('Round 40 SIO1 stub: accesses return 0, are ignored, and record a clear message without touching SIO0', () => {
  const { sio } = makeSio();
  sio.write16(SIO_REGISTER.MR, 0x000d);
  sio.write16(SIO_REGISTER.BAUD, 0x0088);
  const before = sio.stubAccesses;
  sio.write8(0x10, 0x55);
  sio.write16(0x12, 0x1234);
  sio.write32(0x14, 0xdeadbeef);
  assert.equal(sio.read8(0x10), 0);
  assert.equal(sio.read16(0x12), 0);
  assert.equal(sio.read32(0x14), 0);
  assert.equal(sio.stubAccesses, before + 6);
  assert.match(sio.lastMessage, /SIO1 \(0x1F801050-0x1F80105F\) is not implemented/);
  assert.ok(sio.stubMessages.length >= 6);
  assert.ok(sio.stubMessages.every((message) => message.includes(SIO1_STUB_MESSAGE)));
  assert.equal(sio.read16(SIO_REGISTER.MR), 0x000d, 'SIO1 stub does not alter SIO0 JOY_MODE');
  assert.equal(sio.read16(SIO_REGISTER.BAUD), 0x0088);
  // Negative: SIO1 must not silently appear as working SIO0 data.
  assert.equal(sio.pending, null);
  assert.equal(sio.rxFifo.length, 0);
});
