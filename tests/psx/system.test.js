import test from 'node:test';
import assert from 'node:assert/strict';
import { PsxSystem } from '../../systems/psx/System.js';
import { PSX_INTC_BASE, PSX_I_MASK, PSX_I_STAT } from '../../systems/psx/Interrupt.js';
import { PsxIntc } from '../../systems/psx/Interrupt.js';
import { R3000A_COP0, R3000A_CAUSE, R3000A_STATUS } from '../../systems/psx/R3000A.js';
import { TIMER_MODE, TIMER_REGISTER } from '../../systems/psx/Timers.js';
import { SIO_REGISTER, SIO_STATUS } from '../../systems/psx/Sio.js';
import { PSX_CDROM_BASE, PSX_CDROM_END } from '../../systems/psx/Cdrom.js';

function systemWithNops() {
  const sys = new PsxSystem();
  sys.bus.loadWords(0x80000000, [0, 0, 0, 0, 0, 0, 0, 0]); // nops at main
  sys.cpu.pc = 0x80000000;
  return sys;
}

test('Round 40/41/42 system: bus maps GPU, DMA, INTC, SIO, timers, SPU and CD-ROM at the documented physical ranges', () => {
  const sys = new PsxSystem();
  const names = sys.bus.regions.map((region) => region.name).sort();
  assert.deepEqual(names, ['cdrom', 'dma', 'gpu', 'intc', 'mdec', 'modelhooks', 'sio', 'spu', 'timers']);
  assert.equal(PSX_CDROM_BASE, 0x1f801800);
  assert.equal(PSX_CDROM_END, 0x1f801803);
  assert.equal(sys.bus.findRegion(0x1f801800, 1)?.name, 'cdrom');
  assert.equal(sys.bus.findRegion(0x1f801803, 1)?.name, 'cdrom');
  assert.equal(PSX_I_STAT, 0x1f801070);
  assert.equal(PSX_I_MASK, 0x1f801074);
  const find = (address) => sys.bus.findRegion(address, 1)?.name;
  assert.equal(find(0x1f801810), 'gpu');
  assert.equal(find(0x1f801080), 'dma');
  assert.equal(find(PSX_I_STAT), 'intc');
  assert.equal(find(0x1f801040), 'sio');
  assert.equal(find(0x1f801100), 'timers');
  assert.equal(find(0x1f80112c), 'timers');
  assert.equal(find(0x1f80105c), 'sio');
  assert.equal(find(0x1f801c00), 'spu');
  assert.equal(find(0x1f801dff), 'spu');
  // Register access through the bus reaches each device.
  sys.bus.write32(0x1f801128, 0x1234);
  assert.equal(sys.timers.read32(TIMER_REGISTER.TARGET + 0x20), 0x1234);
  sys.bus.write32(0x1f801074, 0x40);
  assert.equal(sys.intc.read32(4), 0x40);
  sys.bus.write16(0x1f80104a, 0x1003);
  assert.equal(sys.sio.read16(SIO_REGISTER.CR), 0x1003);
  sys.bus.write16(0x1f801d80, 0x3fff);
  assert.equal(sys.spu.read16(0x180), 0x3fff, 'SPU main volume L through the bus');
  sys.bus.write32(0x1f801040, 0x01);
  sys.timers.tick(0);
  assert.equal(sys.sio.pending?.byte, 1);
  assert.equal(sys.intc.constructor, PsxIntc);
  // CD-ROM register access through the bus reaches the CD-ROM controller.
  sys.bus.write8(0x1f801800, 0); // index 0
  sys.bus.write8(0x1f801802, 0x20); // Test 19h parameter
  sys.bus.write8(0x1f801801, 0x19); // Test command
  sys.cdrom.tick(120);
  assert.equal(sys.cdrom.irqType, 3);
  assert.deepEqual(sys.cdrom.lastEvent.bytes, [0x99, 0x02, 0x01, 0xc3]);
  assert.equal(sys.bus.read8(0x1f801801), 0x99, 'RESULT FIFO at 1F801801h through bus');
});

test('Round 40 system: timer line reaches INTC and CPU exception vector; masked or IEc=0 stays silent', () => {
  const sys = systemWithNops();
  sys.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400; // IEc+IM2
  sys.bus.write32(0x1f801074, 0x40); // I_MASK Timer2
  sys.bus.write32(0x1f801128, 5); // T2 target 5
  sys.bus.write32(0x1f801124, TIMER_MODE.ZRET | TIMER_MODE.CMP | TIMER_MODE.REPT); // 0x58
  let steps = 0;
  while (steps < 20 && sys.cpu.lastException === null) {
    sys.step();
    steps++;
  }
  assert.ok(steps < 20, 'timer IRQ reached the CPU handler path');
  assert.equal(sys.cpu.lastException.code, 0, 'interrupt exception code 0');
  assert.equal(sys.cpu.lastException.vector, 0x80000080);
  assert.equal(sys.cpu.pc, 0x80000080);
  assert.equal(sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0x0400, 'IP2 set while STAT&MASK!=0');
  assert.ok(sys.intc.iStat & 0x40);
  // Negative 1: I_MASK clear -> I_STAT still sets, but Cause.IP2 and CPU exception stay off.
  const masked = systemWithNops();
  masked.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400;
  masked.bus.write32(0x1f801074, 0);
  masked.bus.write32(0x1f801128, 5);
  masked.bus.write32(0x1f801124, 0x58);
  for (let i = 0; i < 20; i++) masked.step();
  assert.ok(masked.intc.iStat & 0x40, 'timer source set I_STAT even when masked');
  assert.equal(masked.intc.irqLine, false);
  assert.equal(masked.cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0);
  assert.equal(masked.cpu.lastException, null, 'masked timer must not enter handler');
  // Negative 2: IEc=0 with mask enabled -> IP2 set, but no exception.
  const disabled = systemWithNops();
  disabled.cpu.cop0[R3000A_COP0.STATUS] = 0x0400; // IM2 set, IEc clear
  disabled.bus.write32(0x1f801074, 0x40);
  disabled.bus.write32(0x1f801128, 5);
  disabled.bus.write32(0x1f801124, 0x58);
  for (let i = 0; i < 20; i++) disabled.step();
  assert.equal(disabled.cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0x0400);
  assert.equal(disabled.cpu.lastException, null, 'IEc=0 must not enter handler');
});

test('Round 40 system: DMA IRQ3 level is wired into I_STAT bit3 and edges are edge-detected', () => {
  const sys = systemWithNops();
  sys.bus.write32(0x1f801070, 0);
  sys.bus.write32(0x1f801074, 0x08); // mask DMA bit3
  sys.dma.irqLine = true;
  sys.step();
  assert.equal(sys.intc.read32(0) & 0x08, 0x08, 'DMA irqLine drives INTC source 3');
  assert.equal(sys.intc.irqLine, true);
  sys.dma.irqLine = false;
  sys.step();
  sys.bus.write32(0x1f801070, 0x7f7); // clear bit3, all other valid bits 1
  assert.equal(sys.intc.read32(0) & 0x08, 0);
  sys.dma.irqLine = true;
  sys.step();
  assert.equal(sys.intc.read32(0) & 0x08, 0x08, 'new DMA IRQ3 edge sets the bit again');
  // Negative: with bit3 masked there is no CPU IRQ line even though I_STAT.3 is set.
  const masked = systemWithNops();
  masked.bus.write32(0x1f801074, 0x40);
  masked.dma.irqLine = true;
  masked.step();
  assert.equal(masked.intc.read32(0) & 0x08, 0x08);
  assert.equal(masked.intc.irqLine, false);
});

test('Round 41 system: CD-ROM IRQ2 reaches I_STAT.2 and CPU vector; HINTMSK gates the line; dotclock follows GPU width', () => {
  const sys = systemWithNops();
  sys.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400; // IEc + IM2
  sys.bus.write32(0x1f801074, 0x04); // I_MASK bit2 = CD-ROM
  // Enable HINTMSK bits 0-4 (bank 1 offset 2).
  sys.bus.write8(0x1f801800, 1);
  sys.bus.write8(0x1f801802, 0x1f);
  // Issue Test(19h),20h (bank 0 parameter then command).
  sys.bus.write8(0x1f801800, 0);
  sys.bus.write8(0x1f801802, 0x20);
  sys.bus.write8(0x1f801801, 0x19);
  for (let i = 0; i < 119; i++) sys.step();
  assert.equal(sys.cdrom.irqType, 0, 'command not executed before 120 CPU cycles');
  assert.equal(sys.intc.read32(0) & 0x04, 0);
  let steps = 119;
  while (steps < 160 && sys.cpu.lastException === null) {
    sys.step();
    steps++;
  }
  assert.ok(steps >= 120 && steps < 160, `CD-ROM IRQ2 reached CPU after command delay (steps=${steps})`);
  assert.equal(sys.cdrom.irqType, 3);
  assert.equal(sys.intc.read32(0) & 0x04, 0x04, 'CD-ROM source is I_STAT bit2');
  assert.equal(sys.cpu.lastException.code, 0);
  assert.equal(sys.cpu.lastException.vector, 0x80000080);
  assert.equal(sys.cpu.pc, 0x80000080);
  assert.equal(sys.cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0x0400);
  // Negative: HINTMSK clear -> response exists (HINTSTS type3) but IRQ2 line stays low and I_STAT.2 stays 0.
  const gated = systemWithNops();
  gated.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400;
  gated.bus.write32(0x1f801074, 0x04);
  gated.bus.write8(0x1f801800, 0);
  gated.bus.write8(0x1f801802, 0x20);
  gated.bus.write8(0x1f801801, 0x19);
  for (let i = 0; i < 130; i++) gated.step();
  assert.equal(gated.cdrom.irqType, 3);
  assert.equal(gated.cdrom.irqLine, false, 'HINTMSK=0 keeps the CD-ROM IRQ line inactive');
  assert.equal(gated.intc.read32(0) & 0x04, 0);
  assert.equal(gated.cpu.lastException, null);
  // A non-matching HINTMSK bit also keeps the line low for type3 (mask bit2 only).
  gated.bus.write8(0x1f801800, 1);
  gated.bus.write8(0x1f801802, 0x04);
  gated.step();
  assert.equal(gated.cdrom.irqLine, false);
  gated.bus.write8(0x1f801802, 0x01); // now type3 matches bit0
  gated.step();
  assert.equal(gated.cdrom.irqLine, true);
  assert.equal(gated.intc.read32(0) & 0x04, 0x04);
  // Timer0 dotclock divider follows GPU horizontal display width via System.step().
  const clock = new PsxSystem();
  clock.gpu.writeGp1(0x08000001); // 320px -> N=8
  clock.step();
  assert.equal(clock.timers.dotClockWidth, 320);
  assert.equal(clock.timers.dotClockDivider, 8);
  clock.gpu.writeGp1(0x08000000); // 256px -> N=10
  clock.step();
  assert.equal(clock.timers.dotClockWidth, 256);
  assert.equal(clock.timers.dotClockDivider, 10);
  clock.gpu.writeGp1(0x08000040); // 368px HDS2 -> N=7
  clock.step();
  assert.equal(clock.timers.dotClockWidth, 368);
  assert.equal(clock.timers.dotClockDivider, 7);
});

test('Round 40 system: pad IRQ7 reaches CPU and SIO1 access via bus stays a clear stub', () => {
  const sys = systemWithNops();
  sys.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400;
  sys.bus.write32(0x1f801074, 0x80); // I_MASK bit7
  sys.bus.write16(0x1f80104a, 0x1003); // TXEN|SELECT|DSRIEN
  sys.bus.write8(0x1f801040, 0x01);
  let steps = 0;
  while (steps < 200 && sys.cpu.lastException === null) {
    sys.step();
    steps++;
  }
  assert.ok(steps >= 100, 'ACK delay is respected before IRQ7');
  assert.equal(sys.cpu.lastException.code, 0);
  assert.equal(sys.cpu.pc, 0x80000080);
  assert.ok(sys.intc.iStat & 0x80);
  assert.ok(sys.sio.read16(SIO_REGISTER.SR) & SIO_STATUS.IRQ);
  sys.bus.write32(0x1f801050, 0x55);
  assert.equal(sys.bus.read32(0x1f801050), 0);
  assert.match(sys.sio.lastMessage, /SIO1 .*stub/i);
  // Negative: an absent second port does not produce a pad IRQ.
  const absent = systemWithNops();
  absent.cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400;
  absent.bus.write32(0x1f801074, 0x80);
  absent.pads.detach(0);
  absent.bus.write16(0x1f80104a, 0x1003);
  absent.bus.write8(0x1f801040, 0x01);
  for (let i = 0; i < 150; i++) absent.step();
  assert.equal(absent.intc.iStat & 0x80, 0, 'empty port gives no ACK and no I_STAT.7');
  assert.equal(absent.cpu.lastException, null);
});
