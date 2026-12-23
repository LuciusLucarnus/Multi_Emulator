import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GbAdapter } from '../src/gb-adapter.js';
import { SmsAdapter } from '../src/sms-adapter.js';
import { LinkCable, createEmptyLinkStats, LINK_SLICE_CYCLES, isCgbDoubleSpeedWithDmgPartner } from '../src/link-cable.js';
import { findSystem } from '../src/systems.js';

const GB = findSystem('gb');
const GBC = findSystem('gbc');
const romUrl = (name) => new URL(`../../tests/roms/gb/${name}`, import.meta.url);
const MASTER = new Uint8Array(readFileSync(romUrl('serial_link_master.gb')));
const SLAVE = new Uint8Array(readFileSync(romUrl('serial_link_slave.gb')));
const CGB_MASTER = new Uint8Array(readFileSync(romUrl('link_echo_cgb_master.gb')));
const CGB_SLAVE = new Uint8Array(readFileSync(romUrl('link_echo_cgb_slave.gb')));
const DMG_ROM = new Uint8Array(readFileSync(romUrl('dmg_basic.gb')));
const GG_ROM = new Uint8Array(readFileSync(new URL('../../tests/roms/sms/polycore-gg-demo.gg', import.meta.url)));

test('LinkCable couples master and slave cores and exchanges both test bytes', () => {
  let link;
  let changes = 0;
  link = new LinkCable({ onChange: () => { changes += 1; } });
  const main = new GbAdapter({
    system: GB,
    rom: MASTER,
    audio: true,
    onSerialByte: (sent, received) => link.notifyMain(sent, received),
  });
  const partner = new GbAdapter({
    system: GB,
    rom: SLAVE,
    audio: true,
    onSerialByte: (sent, received) => link.notifyPartner(sent, received),
  });
  link.setMain(main, { name: 'serial_link_master.gb', label: 'GB' });
  link.setPartner(partner, { name: 'serial_link_slave.gb', label: 'GB' });
  assert.equal(LINK_SLICE_CYCLES, 256);
  assert.equal(link.canLink(), true);
  assert.equal(link.connected, false);
  assert.equal(link.toggle(), true);
  assert.equal(link.connected, true);
  assert.equal(main.serialLinked, true);
  assert.equal(partner.serialLinked, true);
  assert.equal(main.getGraphicsSnapshot().serial.linked, true);
  assert.equal(partner.getGraphicsSnapshot().serial.linked, true);

  // Connected frames run in lock-step slices: both processors get CPU time
  // between the master's two transfers, so both bytes arrive correctly.
  for (let i = 0; i < 10; i++) {
    const result = link.runFramePair(0, () => main.runFrame(0));
    assert.equal(result.stopped, 'frame');
    assert.equal(result.frames, i + 1);
  }
  assert.equal(main.readMemory(0xc010, 1)[0], 0x5a, 'master marker LINKOK');
  assert.equal(partner.readMemory(0xc010, 1)[0], 0x5a, 'slave marker');
  assert.deepEqual([...main.readMemory(0xc000, 2)], [0xa1, 0xa2]);
  assert.deepEqual([...partner.readMemory(0xc000, 2)], [0x31, 0x32]);
  assert.equal(main.frames, 10);
  assert.equal(partner.frames, 10);
  assert.ok(main.ticks > 0 && partner.ticks > 0, 'both cores advance their tick counter');
  assert.ok(Math.abs(main.ticks - partner.ticks) < 4096, `ticks ${main.ticks}/${partner.ticks}`);

  // Two linked bytes each way, plus the master's "LINKOK" serial status text
  // (6 internal-clock bytes with no partner clocking them).
  assert.equal(link.stats.mainSent, 8);
  assert.equal(link.stats.mainReceived, 8);
  assert.equal(link.stats.partnerSent, 2);
  assert.equal(link.stats.partnerReceived, 2);
  assert.equal(link.stats.lastFromPartner.sent, 0xa2);
  assert.equal(link.stats.lastFromPartner.received, 0x32);
  assert.equal(typeof link.stats.lastFromMain.sent, 'number');

  // The finished ROM leaves the serial port idle; the link stays reported as coupled.
  const gfx = main.getGraphicsSnapshot();
  assert.equal(gfx.serial.transferring, false);
  assert.equal(gfx.serial.bitsLeft, 0);
  assert.equal(gfx.serial.linked, true);
  assert.ok(changes > 0);

  // Toggling disconnects both sides and clears the snapshot flag.
  assert.equal(link.toggle(), false);
  assert.equal(link.connected, false);
  assert.equal(main.serialLinked, false);
  assert.equal(partner.serialLinked, false);
  assert.equal(main.getGraphicsSnapshot().serial.linked, false);
  assert.equal(partner.getGraphicsSnapshot().serial.linked, false);
  main.destroy();
  partner.destroy();
});

test('LinkCable edge cases: missing parts, standalone partner, input mask, replacement and teardown', () => {
  assert.deepEqual(createEmptyLinkStats(), {
    mainSent: 0,
    mainReceived: 0,
    partnerSent: 0,
    partnerReceived: 0,
    lastFromMain: null,
    lastFromPartner: null,
  });
  const link = new LinkCable();
  assert.equal(link.canLink(), false);
  assert.equal(link.connect(), false);
  assert.equal(link.toggle(), false);
  assert.throws(() => link.setPartner({}), /GB\/GBC core/);

  const main = new GbAdapter({ system: GB, rom: MASTER, audio: false });
  link.setMain(main, { name: 'master.gb' });
  assert.equal(link.canLink(), true);
  assert.equal(link.connect(), false, 'no partner yet');
  assert.equal(link.setMain(main, { name: 'master.gb' }), false, 'same main core is kept');

  const slave = new GbAdapter({ system: GB, rom: SLAVE, audio: true });
  link.setPartner(slave, { name: 'slave.gb' });
  assert.equal(link.connected, false);
  assert.equal(link.stats.mainSent, 0);

  // Standalone partner: runFramePair runs the partner first, then the main
  // core through the callback. Partner input bits reach its joypad mask.
  link.pressPartnerBit(0x10, true);
  link.pressPartnerBit(0x20, true);
  link.pressPartnerBit(0x10, false);
  assert.equal(link.partnerMask, 0x20);
  let mainCalls = 0;
  const result = link.runFramePair(0, () => {
    mainCalls += 1;
    return main.runFrame(0);
  });
  assert.equal(result.stopped, 'frame');
  assert.equal(mainCalls, 1);
  assert.equal(main.frames, 1);
  assert.equal(slave.frames, 1);
  assert.equal(slave.getDebugSnapshot().inputMask, 0x20);
  assert.equal(link.connected, false);

  // runFrameLockstep rejects a missing partner adapter.
  assert.throws(() => main.runFrameLockstep(null), /another GbAdapter/);

  // Connecting, then replacing the partner destroys the old partner core.
  assert.equal(link.connect(), true);
  assert.equal(slave.serialLinked, true);
  const oldSlave = slave;
  const slave2 = new GbAdapter({ system: GB, rom: SLAVE, audio: false });
  link.setPartner(slave2, { name: 'slave2.gb' });
  assert.equal(link.connected, false);
  assert.equal(oldSlave.core, 0);
  assert.equal(main.serialLinked, false);
  assert.equal(link.partner, slave2);
  assert.equal(link.stats.mainSent, 0);

  // Replacing the main core disconnects the pair; the partner stays usable.
  assert.equal(link.connect(), true);
  const main2 = new GbAdapter({ system: GB, rom: MASTER, audio: false });
  link.setMain(main2, { name: 'master2.gb' });
  assert.equal(link.connected, false);
  assert.equal(slave2.serialLinked, false);
  assert.equal(link.partner, slave2);

  // Breakpoints on the main core disable lock-step (the debugger keeps control).
  assert.equal(link.connect(), true);
  main2.setBreakpoints([0x0150]);
  let ranMain = false;
  link.runFramePair(0, () => {
    ranMain = true;
    return null;
  });
  assert.equal(ranMain, true);
  assert.equal(link.connected, true);

  link.clearPartner();
  assert.equal(link.partner, null);
  assert.equal(link.connected, false);
  assert.equal(slave2.core, 0);
  main.destroy();
  main2.destroy();
});

test('LinkCable couples two Game Gear adapters and reports send/receive counters', () => {
  const link = new LinkCable();
  const main = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, audio: false });
  const partner = new SmsAdapter({ system: findSystem('gg'), rom: GG_ROM, audio: false });
  assert.equal(main.serialLinked, false);
  link.setMain(main, { name: 'polycore-gg-demo.gg', label: 'GG' });
  link.setPartner(partner, { name: 'polycore-gg-demo.gg', label: 'GG' });
  assert.equal(link.canLink(), true);
  assert.equal(link.connect(), true);
  assert.equal(link.connected, true);
  assert.equal(main.serialLinked, true);
  assert.equal(partner.serialLinked, true);
  assert.equal(main.linkPeer, partner);
  assert.equal(partner.linkPeer, main);
  const state = main.getSerialState();
  assert.equal(state.connected, true);
  assert.equal(state.linked, true);
  assert.equal(state.model, 'gg');
  assert.equal(main.getGraphicsSnapshot().link.connected, true);
  assert.equal(main.getDebugSnapshot().link.linked, true);

  // Enable the GG UART and send one byte from the main console.
  main.sms.ioWrite(0x05, 0x30);
  partner.sms.ioWrite(0x05, 0x30);
  main.sms.ioWrite(0x03, 0xa5);
  assert.equal(main.getSerialState().txCount, 1);
  for (let i = 0; i < 3; i++) {
    const result = link.runFramePair(0, () => main.runFrame(0));
    assert.equal(result.stopped, 'frame');
  }
  assert.equal(partner.getSerialState().rxCount, 1);
  assert.equal(partner.getSerialState().lastRxByte, 0xa5);
  assert.equal(link.stats.mainSent, 1);
  assert.equal(link.stats.mainReceived, 0);
  assert.equal(link.stats.partnerSent, 0);
  assert.equal(link.stats.partnerReceived, 1);
  assert.equal(link.stats.lastFromMain.sent, 0xa5);
  assert.equal(link.stats.lastFromPartner.received, 0xa5);

  // A response byte from the partner shows up in the partner receive counter.
  partner.sms.ioWrite(0x03, 0x3c);
  for (let i = 0; i < 3; i++) link.runFramePair(0, () => main.runFrame(0));
  assert.equal(main.getSerialState().rxCount, 1);
  assert.equal(main.getSerialState().lastRxByte, 0x3c);
  assert.equal(link.stats.partnerSent, 1);
  assert.equal(link.stats.mainReceived, 1);
  assert.equal(link.stats.lastFromMain.received, 0x3c);
  assert.equal(link.stats.lastFromPartner.sent, 0x3c);

  // Round 12: reset stats re-bases the absolute adapter counters, so no old
  // transfer is counted again and the next transfer counts from 1.
  link.resetStats();
  assert.deepEqual(link.stats, createEmptyLinkStats());
  for (let i = 0; i < 2; i++) link.runFramePair(0, () => main.runFrame(0));
  assert.deepEqual(link.stats, createEmptyLinkStats());
  assert.equal(partner.sms.ioRead(0x04), 0xa5, 'consume the old RX byte before the new transfer');
  main.sms.ioWrite(0x03, 0x5a);
  for (let i = 0; i < 3; i++) link.runFramePair(0, () => main.runFrame(0));
  assert.equal(main.getSerialState().txCount, 2);
  assert.equal(partner.getSerialState().rxCount, 2);
  assert.equal(partner.getSerialState().lastRxByte, 0x5a);
  assert.equal(link.stats.mainSent, 1);
  assert.equal(link.stats.partnerReceived, 1);
  assert.equal(link.stats.mainReceived, 0);
  assert.equal(link.stats.partnerSent, 0);
  assert.equal(link.stats.lastFromMain.sent, 0x5a);

  // Toggling disconnects both adapters and the snapshot reflects it.
  assert.equal(link.toggle(), false);
  assert.equal(link.connected, false);
  assert.equal(main.serialLinked, false);
  assert.equal(partner.serialLinked, false);
  assert.equal(main.linkPeer, null);
  assert.equal(main.getGraphicsSnapshot().link.connected, false);

  // setLinkCable delegates directly and a manual peer works without LinkCable.
  main.setLinkCable(true, false);
  assert.equal(main.getSerialState().connected, true);
  assert.equal(main.getSerialState().peerPowered, false);
  main.setLinkCable(false);
  assert.equal(main.getSerialState().connected, false);
  main.connectSerial(partner);
  assert.equal(main.serialLinked, true);
  assert.equal(partner.serialLinked, true);
  assert.throws(() => main.connectSerial(main), /itself/);
  assert.throws(() => main.connectSerial(null), /another SmsAdapter/);
  main.disconnectSerial();
  assert.equal(partner.serialLinked, false);
  main.destroy();
  partner.destroy();
});

// ------------------------------------------------------------------ round 13
test('round 13/14: cable delay runs natively in WASM and per-pair statistics count both directions', () => {
  let link;
  link = new LinkCable();
  const main = new GbAdapter({
    system: GB, rom: MASTER, audio: false, cableDelay: 64,
    onSerialByte: (sent, received) => link.notifyMain(sent, received),
  });
  const partner = new GbAdapter({
    system: GB, rom: SLAVE, audio: false, cableDelay: 64,
    onSerialByte: (sent, received) => link.notifyPartner(sent, received),
  });
  assert.equal(main.serialCableDelay, 64);
  assert.equal(main.setSerialCableDelay(512), 512);
  assert.equal(main.setSerialCableDelay(64), 64);
  link.setMain(main, { name: 'master.gb' });
  link.setPartner(partner, { name: 'slave.gb' });
  assert.equal(link.connect(), true);
  assert.equal(main.serialBridge, undefined, 'the JS serial bridge is gone');
  assert.equal(main.serialRing, null, 'a pair link does not use the ring array');
  assert.equal(typeof main.w._gb_serial_connect_ring, 'function');
  assert.equal(typeof main.w._gb_set_serial_cable_delay, 'function');
  assert.equal(main.serialLinked, true);
  assert.equal(partner.serialLinked, true);
  for (let i = 0; i < 10; i++) link.runFramePair(0, () => main.runFrame(0));
  assert.equal(main.readMemory(0xc010, 1)[0], 0x5a, 'master marker LINKOK with cable delay');
  assert.equal(partner.readMemory(0xc010, 1)[0], 0x5a, 'slave marker LINKOK with cable delay');
  assert.deepEqual([...main.readMemory(0xc000, 2)], [0xa1, 0xa2]);
  assert.deepEqual([...partner.readMemory(0xc000, 2)], [0x31, 0x32]);
  assert.equal(main.getGraphicsSnapshot().serial.linked, true);
  assert.equal(partner.getGraphicsSnapshot().serial.linked, true);
  assert.equal(link.pairStats.length, 1);
  assert.equal(link.pairStats[0].aToB, 8, 'master sends 2 data bytes and 6 LINKOK bytes');
  assert.equal(link.pairStats[0].bToA, 2, 'slave answers the two data bytes');
  assert.equal(link.pairStats[0].transfers, 10);
  assert.ok(Number.isInteger(link.pairStats[0].lastA) && link.pairStats[0].lastA >= 0 && link.pairStats[0].lastA <= 0xff);
  assert.ok(Number.isInteger(link.pairStats[0].lastB) && link.pairStats[0].lastB >= 0 && link.pairStats[0].lastB <= 0xff);
  // Live delay change on an active native link keeps the link usable.
  assert.equal(main.setSerialCableDelay(256), 256);
  for (let i = 0; i < 2; i++) link.runFramePair(0, () => main.runFrame(0));
  assert.equal(main.serialLinked, true);
  link.resetStats();
  assert.equal(link.pairStats[0].transfers, 0);
  link.disconnect();
  assert.equal(main.serialLinked, false);
  assert.equal(partner.serialLinked, false);
  main.destroy();
  partner.destroy();
});

test('round 13: 3- and 4-core link rings exchange bytes and keep per-pair statistics', () => {
  for (const count of [3, 4]) {
    let link;
    link = new LinkCable();
    const cores = [
      new GbAdapter({ system: GB, rom: MASTER, audio: false, onSerialByte: (s, r) => link.notifyMember(0, s, r) }),
    ];
    for (let i = 1; i < count; i++) {
      cores.push(new GbAdapter({
        system: GB, rom: SLAVE, audio: false,
        onSerialByte: (s, r) => {
          const index = link.getPartnerSlots().findIndex((entry) => entry.core === cores[i]);
          link.notifyMember(index + 1, s, r);
        },
      }));
    }
    link.setMain(cores[0], { name: 'master.gb' });
    for (let i = 1; i < count; i++) link.addPartner(cores[i], { name: `slave${i}.gb` });
    assert.equal(link.ringTarget, count);
    assert.equal(link.ringSize, count);
    assert.equal(link.canRing(), true);
    assert.equal(link.isReady(), true);
    assert.equal(link.connect(), true);
    assert.equal(cores[0].serialRing.length, count);
    for (let i = 0; i < count; i++) assert.equal(cores[i].serialLinked, true);
    assert.equal(link.memberStats.length, count);
    assert.equal(link.pairStats.length, count);
    for (let f = 0; f < 10; f++) link.runFramePair(0, () => cores[0].runFrame(0));
    // Master and first slave complete the ROM handshake; later ring members
    // receive the predecessor's byte on each transfer.
    assert.equal(cores[0].readMemory(0xc010, 1)[0], 0x5a);
    assert.equal(cores[1].readMemory(0xc010, 1)[0], 0x5a);
    for (let i = 2; i < count; i++) assert.equal(cores[i].readMemory(0xc010, 1)[0], 0xee);
    assert.deepEqual([...cores[0].readMemory(0xc000, 2)], [0xa1, 0xa2]);
    assert.deepEqual([...cores[1].readMemory(0xc000, 2)], [0x31, 0x32]);
    for (let i = 2; i < count; i++) assert.deepEqual([...cores[i].readMemory(0xc000, 2)], [0xa1, 0xa2]);
    // Native ring routing: the master sends 8 bytes to port 1 (2 data bytes
    // plus 6 LINKOK status bytes); the first slave answers 2 bytes which then
    // travel around the rest of the ring (edges 1->2 ... n-1->0).
    const firstPair = link.pairStats.find((p) => p.a === 0 && p.b === 1);
    assert.equal(firstPair.aToB, 8);
    assert.equal(firstPair.bToA, 0);
    assert.equal(firstPair.lastA, 0x4b, 'last master byte is the final LINKOK character K');
    for (let i = 1; i < count - 1; i++) {
      const pair = link.pairStats.find((p) => p.a === i && p.b === i + 1);
      assert.equal(pair.transfers, 2, `pair ${i}-${i + 1} count`);
      assert.equal(pair.aToB, 2, `pair ${i}-${i + 1} direction`);
      assert.equal(pair.lastA, 0xa2);
    }
    const wrapPair = link.pairStats.find((p) => p.a === 0 && p.b === count - 1);
    assert.equal(wrapPair.transfers, 2, 'wrap edge count');
    assert.equal(wrapPair.bToA, 2, 'wrap edge n-1 -> 0 runs bToA');
    assert.equal(wrapPair.lastB, 0xa2);
    link.resetStats();
    for (const pair of link.pairStats) assert.equal(pair.transfers, 0);
    assert.equal(link.disconnect(), true);
    for (const core of cores) {
      assert.equal(core.serialLinked, false);
      core.destroy();
    }
  }
});

test('round 13: ring-size selection, partner slots, teardown and limits', () => {
  const link = new LinkCable();
  const main = new GbAdapter({ system: GB, rom: MASTER, audio: false });
  const p1 = new GbAdapter({ system: GB, rom: SLAVE, audio: false });
  const p2 = new GbAdapter({ system: GB, rom: SLAVE, audio: false });
  const p3 = new GbAdapter({ system: GB, rom: SLAVE, audio: false });
  link.setMain(main, { name: 'main' });
  assert.equal(link.canRing(), true);
  assert.equal(link.setRingSize(4), 4);
  assert.equal(link.ringTarget, 4);
  assert.equal(link.isReady(), false, '4-core ring needs three partners');
  assert.equal(link.connect(), false);
  assert.equal(link.addPartner(p1, { name: 'p1' }), true);
  assert.equal(link.isReady(), false);
  link.addPartner(p2, { name: 'p2' });
  assert.equal(link.isReady(), false, 'still one partner short for the 4-core target');
  assert.equal(link.setRingSize(3), 3);
  assert.equal(link.isReady(), true);
  assert.equal(link.connect(), true);
  assert.equal(main.serialRing.length, 3);
  assert.equal(link.setRingSize(2), 2);
  assert.equal(link.connected, false, 'changing the ring size disconnects');
  assert.equal(link.partnerCount, 2, 'partners remain loaded');
  assert.equal(link.isReady(), true);
  assert.equal(link.connect(), true);
  assert.equal(main.serialRing, null, '2-core link uses the direct C++ pair link');
  link.disconnect();
  link.addPartner(p3, { name: 'p3' });
  assert.equal(link.partnerCount, 3);
  assert.equal(link.ringTarget, 4, 'loading the third partner raises the ring target');
  assert.equal(link.isReady(), true);
  assert.throws(() => link.addPartner(new GbAdapter({ system: GB, rom: SLAVE, audio: false })), /at most 4 cores/);
  assert.throws(() => link.setPartnerAt(0, p3), /already part/);
  assert.equal(link.removePartner(1), true);
  assert.equal(link.partnerCount, 2);
  assert.equal(link.ringTarget, 3);
  assert.equal(link.getPartnerSlot(1).core, p3, 'slots compact after removal');
  link.clearPartner();
  assert.equal(link.partnerCount, 0);
  assert.equal(link.partner, null);
  assert.equal(link.ringSize, 1);
  assert.equal(link.clearPartner(), false);
  assert.equal(p1.core, 0);
  assert.equal(p2.core, 0);
  assert.equal(p3.core, 0);
  main.destroy();
});

test('round 13: CGB double-speed echo ROMs run over the link and the double-speed DMG hint triggers only for CGB<->DMG', () => {
  const link = new LinkCable();
  const main = new GbAdapter({ system: GBC, rom: CGB_MASTER, audio: false });
  const partner = new GbAdapter({ system: GBC, rom: CGB_SLAVE, audio: false });
  link.setMain(main, { name: 'link_echo_cgb_master.gb' });
  link.setPartner(partner, { name: 'link_echo_cgb_slave.gb' });
  assert.equal(link.connect(), true);
  for (let i = 0; i < 12; i++) link.runFramePair(0, () => main.runFrame(0));
  const mainSnap = main.getDebugSnapshot();
  const partnerSnap = partner.getDebugSnapshot();
  assert.equal(mainSnap.cgb, true);
  assert.equal(mainSnap.doubleSpeed, true);
  assert.equal(partnerSnap.doubleSpeed, true);
  assert.equal(main.readMemory(0xc010, 1)[0], 0x5a);
  assert.equal(partner.readMemory(0xc010, 1)[0], 0x5a);
  assert.equal(main.readMemory(0xc011, 1)[0], 0x5a);
  assert.equal(partner.readMemory(0xc011, 1)[0], 0x5a);
  assert.equal(main.readMemory(0xc000, 1)[0], 8);
  assert.equal(partner.readMemory(0xc000, 1)[0], 8);
  assert.equal(main.readMemory(0xc003, 1)[0], 0xb7);
  assert.equal(partner.readMemory(0xc003, 1)[0], 0xb7);
  const mainGfx = main.getGraphicsSnapshot();
  const partnerGfx = partner.getGraphicsSnapshot();
  assert.equal(isCgbDoubleSpeedWithDmgPartner(mainGfx, [partnerGfx]), false, 'CGB double-speed + CGB partner has no hint');
  const dmg = new GbAdapter({ system: GB, rom: DMG_ROM, audio: false });
  const dmgGfx = dmg.getGraphicsSnapshot();
  assert.equal(isCgbDoubleSpeedWithDmgPartner(mainGfx, [dmgGfx]), true, 'CGB double-speed + DMG partner triggers the hint');
  assert.equal(isCgbDoubleSpeedWithDmgPartner({ ...mainGfx, doubleSpeed: false, key1: { ...mainGfx.key1, currentSpeed: false } }, [dmgGfx]), false);
  assert.equal(isCgbDoubleSpeedWithDmgPartner({ ...mainGfx, cgb: false, key1: { ...mainGfx.key1, cgb: false } }, [dmgGfx]), false);
  assert.equal(isCgbDoubleSpeedWithDmgPartner(mainGfx, []), false);
  link.disconnect();
  main.destroy();
  partner.destroy();
  dmg.destroy();
});
