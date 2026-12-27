import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import {
  PsxCdrom,
  CDROM_COMMAND,
  CDROM_IRQ,
  CDROM_STATUS,
  CDROM_MODE,
  CDROM_COMMAND_DELAY_CYCLES,
  CDROM_SECOND_RESPONSE_DELAY_CYCLES,
  CDROM_SEEK_DELAY_CYCLES,
  CDROM_SEEK_DISTANCE_CYCLES,
  CDROM_SEEK_MAX_DISTANCE_CYCLES,
  CDROM_SPINUP_CYCLES,
  CDROM_SHELL_CLOSE_CYCLES,
  CDROM_SECTOR_PERIOD_CYCLES,
} from '../../systems/psx/Cdrom.js';
import { PsxCdImage } from '../../systems/psx/CdImage.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import { GPU_FRAMEBUFFER_WIDTH } from '../../systems/psx/Gpu.js';
import { ROUND50_MARKER_VALUE } from '../../systems/psx/tools/psx-round50-test-bins.js';
import { ROUND49_IMAGE_PATH, ROUND49_IMAGE_TRACKS } from '../../systems/psx/tools/psx-r49-cd-images.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG = 0x8001f000;
const imageBytes = readFileSync(ROUND49_IMAGE_PATH);
const IMAGE_OPTIONS = { tracks: ROUND49_IMAGE_TRACKS, region: 'SCEE', discType: 'mode2' };

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function log32(sys, offset) {
  return sys.bus.read32(LOG + offset) >>> 0;
}

function setBank(cd, bank) {
  cd.write8(0, bank);
}

function setMask(cd, mask = 0x1f) {
  setBank(cd, 1);
  cd.write8(2, mask);
}

function issue(cd, cmd, params = [], ticks = CDROM_COMMAND_DELAY_CYCLES) {
  setBank(cd, 0);
  for (const param of params) cd.write8(2, param);
  cd.write8(1, cmd);
  if (ticks > 0) cd.tick(ticks);
}

function ack(cd) {
  setBank(cd, 1);
  cd.write8(3, 0x07);
}

function waitEvent(cd, { type, stage, maxTicks = 20000 } = {}) {
  for (let ticks = 0; ticks <= maxTicks; ticks++) {
    if (cd.irqType !== 0
      && (type === undefined || cd.irqType === type)
      && (stage === undefined || cd.lastEvent?.stage === stage)) {
      return { event: cd.lastEvent, ticks };
    }
    cd.tick(1);
  }
  throw new Error(`CD-ROM event not seen (irqType=${cd.irqType}, last=${JSON.stringify(cd.lastEvent)})`);
}

function makeDrive() {
  const cd = new PsxCdrom({ image: new PsxCdImage(imageBytes, IMAGE_OPTIONS) });
  setMask(cd);
  issue(cd, CDROM_COMMAND.INIT);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.deepEqual(cd.lastEvent.bytes, [0x02]);
  ack(cd);
  const complete = waitEvent(cd, { type: CDROM_IRQ.COMPLETE, stage: 'second' });
  ack(cd);
  assert.ok(complete.ticks >= CDROM_SECOND_RESPONSE_DELAY_CYCLES - 1);
  return cd;
}

function setLoc(cd, m, s, f) {
  issue(cd, CDROM_COMMAND.SETLOC, [m, s, f]);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
}

function runProgram(file, { withImage = false, maxSteps = 900000 } = {}) {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, file), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
  if (withImage) sys.cdrom.loadImage(imageBytes, IMAGE_OPTIONS);
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps++;
  }
  assert.ok(sys.isSelfJump(), `${file} reaches halt loop (steps=${steps})`);
  const exc = sys.cpu.lastException;
  assert.ok(exc === null || exc.code === 0, `${file} no non-interrupt CPU exception`);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  return { sys, steps, framebuffer };
}

test('Round 50 CD shell/door: open/close latch, INT5 door errors, spin-up timing and Getstat bits', () => {
  assert.equal(CDROM_SPINUP_CYCLES, 1200);
  assert.equal(CDROM_SHELL_CLOSE_CYCLES, 1200);
  const cd = makeDrive();
  assert.equal(cd.shellStatus(), 4, 'motor on after Init');
  assert.equal(cd.motorOn, true);

  // Open shell: INT5 status|01h, 80h; shellStatus bit0; a second open is ignored.
  assert.equal(cd.openShell(), true);
  assert.equal(cd.shellStatus(), 3, 'open bit 0 and latch bit 1');
  assert.equal(cd.motorOn, false);
  assert.equal(cd.irqType, CDROM_IRQ.ERROR);
  assert.deepEqual(cd.lastEvent.bytes, [0x11, 0x80]);
  assert.equal(cd.lastEvent.kind, 'shellOpen');
  assert.equal(cd.counters.shellOpens, 1);
  ack(cd);
  assert.equal(cd.openShell(), false);
  assert.equal(cd.counters.shellOpens, 1);
  assert.equal(cd.irqType, 0);

  // Getstat while open returns shell bit 10h and keeps it set.
  issue(cd, CDROM_COMMAND.GETSTAT);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.equal(cd.lastEvent.bytes[0], CDROM_STATUS.SHELL_OPEN);
  ack(cd);
  issue(cd, CDROM_COMMAND.GETSTAT);
  assert.equal(cd.lastEvent.bytes[0], CDROM_STATUS.SHELL_OPEN);
  ack(cd);

  // Any other command while open: INT5 status|01h, 80h.
  issue(cd, CDROM_COMMAND.SETMODE, [0x00]);
  assert.equal(cd.irqType, CDROM_IRQ.ERROR);
  assert.deepEqual(cd.lastEvent.bytes, [0x11, 0x80]);
  assert.equal(cd.lastEvent.kind, 'shellOpen');
  ack(cd);

  // Close: latch bit 10h stays until Getstat; motor returns after 1200 cycles.
  assert.equal(cd.closeShell(), true);
  assert.equal(cd.shellStatus(), 2);
  assert.equal(cd.motorOn, false);
  assert.equal(cd.counters.shellCloses, 1);
  issue(cd, CDROM_COMMAND.GETSTAT);
  assert.equal(cd.lastEvent.bytes[0], CDROM_STATUS.SHELL_OPEN);
  ack(cd);
  cd.tick(CDROM_SHELL_CLOSE_CYCLES - CDROM_COMMAND_DELAY_CYCLES - 1);
  assert.equal(cd.motorOn, false, 'no motor before spin-up completes');
  cd.tick(1);
  assert.equal(cd.motorOn, true, 'motor on exactly after CDROM_SPINUP_CYCLES');
  issue(cd, CDROM_COMMAND.GETSTAT);
  assert.equal(cd.lastEvent.bytes[0], CDROM_STATUS.MOTOR_ON, 'latch cleared after Getstat, motor bit set');
  ack(cd);
});

test('Round 50 CD seek timing: explicit seek delay scales with distance (300 + 32*d, capped at 4800) and Pause/Standby IRQs', () => {
  const cd = makeDrive();
  assert.equal(CDROM_SEEK_DELAY_CYCLES, 300);
  assert.equal(CDROM_SEEK_DISTANCE_CYCLES, 32);
  assert.equal(CDROM_SEEK_MAX_DISTANCE_CYCLES, 4800);

  // Setloc LBA 10 and SeekL from position LBA 0: delay = 300 + 320 = 620.
  setLoc(cd, 0x00, 0x02, 0x10);
  issue(cd, CDROM_COMMAND.SEEKL);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.deepEqual(cd.lastEvent.bytes, [0x02]);
  ack(cd);
  const expected10 = CDROM_SEEK_DELAY_CYCLES + 10 * CDROM_SEEK_DISTANCE_CYCLES;
  cd.tick(expected10 - 1);
  assert.equal(cd.irqType, 0, 'seek complete not before distance-dependent delay');
  cd.tick(1);
  assert.equal(cd.irqType, CDROM_IRQ.COMPLETE);
  const seekDone = cd.lastEvent;
  assert.equal(seekDone.kind, 'seekResult');
  assert.equal(cd.lastSeekDistance, 10);
  assert.deepEqual(seekDone.bytes, [0x02]);
  assert.equal(cd.seeking, null);
  ack(cd);
  assert.equal(cd.counters.seekCommands, 1);
  assert.equal(cd.counters.seekDistanceTotal, 10);

  // Far seek beyond the image: distance 140 -> 300 + min(4800, 4480) = 4780, second error 06h,10h.
  setLoc(cd, 0x00, 0x04, 0x00); // LBA 150
  issue(cd, CDROM_COMMAND.SEEKL);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
  const farDelay = CDROM_SEEK_DELAY_CYCLES + 140 * CDROM_SEEK_DISTANCE_CYCLES;
  assert.equal(farDelay, 4780);
  cd.tick(farDelay - 1);
  assert.equal(cd.irqType, 0);
  cd.tick(1);
  assert.equal(cd.irqType, CDROM_IRQ.ERROR);
  assert.deepEqual(cd.lastEvent.bytes, [0x06, 0x10]);
  assert.equal(cd.lastSeekDistance, 140);
  ack(cd);

  // Very far seek caps the distance term at 4800 cycles -> 5100 total.
  setLoc(cd, 0x20, 0x00, 0x00); // 20 minutes
  issue(cd, CDROM_COMMAND.SEEKL);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
  const cappedDelay = CDROM_SEEK_DELAY_CYCLES + CDROM_SEEK_MAX_DISTANCE_CYCLES;
  assert.equal(cappedDelay, 5100);
  cd.tick(cappedDelay - 1);
  assert.equal(cd.irqType, 0);
  cd.tick(1);
  assert.equal(cd.irqType, CDROM_IRQ.ERROR);
  assert.ok(cd.lastSeekDistance > 140);
  ack(cd);

  // Pause ACK (old status) then Complete after second-response delay; Standby from motor off.
  setLoc(cd, 0x00, 0x02, 0x00);
  issue(cd, CDROM_COMMAND.READN);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
  // First DataReady after implicit seek delay; clear it before Pause.
  const ready = waitEvent(cd, { type: CDROM_IRQ.DATA_READY });
  assert.equal(ready.event.bytes[0], 0x22);
  ack(cd);
  issue(cd, CDROM_COMMAND.PAUSE);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.deepEqual(cd.lastEvent.bytes, [0x22], 'Pause ACK carries status with Reading bit');
  ack(cd);
  cd.tick(CDROM_SECOND_RESPONSE_DELAY_CYCLES - 1);
  assert.equal(cd.irqType, 0);
  cd.tick(1);
  assert.equal(cd.irqType, CDROM_IRQ.COMPLETE);
  assert.deepEqual(cd.lastEvent.bytes, [0x02], 'Pause Complete status: motor only');
  assert.equal(cd.counters.pauseCommands, 1);
  assert.equal(cd.reading, false);
  assert.equal(cd.paused, true);
  ack(cd);

  // MotorOn while motor on -> INT5 03h,20h.
  issue(cd, CDROM_COMMAND.STANDBY);
  assert.equal(cd.irqType, CDROM_IRQ.ERROR);
  assert.deepEqual(cd.lastEvent.bytes, [0x03, 0x20], 'MotorOn while already on is error 20h');
  ack(cd);

  // Stop: ACK 02h then Complete 00h (motor off).
  issue(cd, CDROM_COMMAND.STOP);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.deepEqual(cd.lastEvent.bytes, [0x02]);
  ack(cd);
  cd.tick(CDROM_SECOND_RESPONSE_DELAY_CYCLES);
  assert.equal(cd.irqType, CDROM_IRQ.COMPLETE);
  assert.deepEqual(cd.lastEvent.bytes, [0x00]);
  assert.equal(cd.motorOn, false);
  ack(cd);

  // Standby from motor off: ACK 00h then Complete 02h after CDROM_SPINUP_CYCLES.
  issue(cd, CDROM_COMMAND.STANDBY);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  assert.deepEqual(cd.lastEvent.bytes, [0x00]);
  ack(cd);
  cd.tick(CDROM_SPINUP_CYCLES - 1);
  assert.equal(cd.irqType, 0);
  assert.equal(cd.motorOn, false);
  cd.tick(1);
  assert.equal(cd.irqType, CDROM_IRQ.COMPLETE);
  assert.deepEqual(cd.lastEvent.bytes, [0x02]);
  assert.equal(cd.motorOn, true);
  assert.equal(cd.counters.standbyCommands, 1);
  ack(cd);
});

test('Round 50 CD 1x/2x mode switch pacing and doubleSpeedSwitches counter', () => {
  assert.equal(CDROM_SECTOR_PERIOD_CYCLES, 600);
  const cd = makeDrive();
  assert.equal(cd._sectorPeriod(), 600);
  issue(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.SECTOR_SIZE | CDROM_MODE.DOUBLE_SPEED]);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
  assert.equal(cd._sectorPeriod(), 300, '2x halves the sector period');
  assert.equal(cd.counters.doubleSpeedSwitches, 1);
  issue(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.SECTOR_SIZE]);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
  assert.equal(cd._sectorPeriod(), 600);
  assert.equal(cd.counters.doubleSpeedSwitches, 2);
  issue(cd, CDROM_COMMAND.SETMODE, [CDROM_MODE.SECTOR_SIZE]);
  assert.equal(cd.irqType, CDROM_IRQ.ACKNOWLEDGE);
  ack(cd);
  assert.equal(cd.counters.doubleSpeedSwitches, 2, 'no switch when speed bit is unchanged');
});

test('Round 50 cd-shell-door.hex: self-check pass, logged IRQ sequence, counters and framebuffer golden', () => {
  const { sys, framebuffer } = runProgram('cd-shell-door.hex', { withImage: true });
  // Expected log words from the program (offsets +08 .. +8c).
  const expected = {
    0x08: 3, 0x0c: 2, 0x10: 2, 0x14: 2,
    0x18: 5, 0x1c: 0x8011,
    0x20: 3, 0x24: 0x10, 0x28: 3, 0x2c: 0x10,
    0x30: 5, 0x34: 0x8011,
    0x38: 3, 0x3c: 0x10,
    0x40: 3, 0x44: 2,
    0x48: 3, 0x4c: 0x22, 0x50: 2, 0x54: 2,
    0x58: 5, 0x5c: 0x2003,
    0x60: 3, 0x64: 2, 0x68: 2, 0x6c: 0,
    0x70: 3, 0x74: 0, 0x78: 2, 0x7c: 2,
    0x80: 3, 0x84: 2, 0x88: 2, 0x8c: 2,
  };
  assert.equal(log32(sys, 0x00), 1, 'cd-shell-door pass word');
  assert.equal(log32(sys, 0x04), ROUND50_MARKER_VALUE);
  for (const [offset, value] of Object.entries(expected)) {
    assert.equal(log32(sys, Number(offset)), value, `log +${Number(offset).toString(16)}`);
  }
  const counters = sys.cdrom.counters;
  assert.equal(counters.shellOpens, 1);
  assert.equal(counters.shellCloses, 1);
  assert.equal(counters.pauseCommands, 1);
  assert.equal(counters.standbyCommands, 1);
  assert.equal(counters.seekCommands, 1);
  assert.equal(counters.seekDistanceTotal, 10);
  assert.equal(counters.doubleSpeedSwitches, 0);
  assert.equal(sha256(framebuffer), 'c4e54ccfc092fb00bc898829a3428476bd64f4beebb9c7f071b79785a0d08072');
  const i = (100 * GPU_FRAMEBUFFER_WIDTH + 100) * 3;
  assert.equal(((framebuffer[i] << 16) | (framebuffer[i + 1] << 8) | framebuffer[i + 2]).toString(16).padStart(6, '0'), '635242');
});
