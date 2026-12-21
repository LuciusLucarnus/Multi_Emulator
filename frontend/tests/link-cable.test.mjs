import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GbAdapter } from '../src/gb-adapter.js';
import { LinkCable, createEmptyLinkStats, LINK_SLICE_CYCLES } from '../src/link-cable.js';
import { findSystem } from '../src/systems.js';

const GB = findSystem('gb');
const romUrl = (name) => new URL(`../../tests/roms/gb/${name}`, import.meta.url);
const MASTER = new Uint8Array(readFileSync(romUrl('serial_link_master.gb')));
const SLAVE = new Uint8Array(readFileSync(romUrl('serial_link_slave.gb')));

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
