import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PsxIntc,
  PSX_INTC_BASE,
  PSX_I_STAT,
  PSX_I_MASK,
  PSX_INTC_END,
  INTC_VALID_MASK,
  INTC_SOURCE,
  INTC_IRQ_LINE,
} from '../../systems/psx/Interrupt.js';
import { PsxBus } from '../../systems/psx/Memory.js';
import { R3000A, R3000A_COP0, R3000A_CAUSE, R3000A_STATUS, R3000A_EXCEPTION } from '../../systems/psx/R3000A.js';

function makeCpu() {
  return {
    calls: [],
    setInterruptLines(mask) { this.calls.push(mask & 0xff); },
  };
}

test('Round 40 INTC: register addresses, valid mask, reset and 8-bit/16-bit access model', () => {
  const intc = new PsxIntc();
  assert.equal(PSX_INTC_BASE, 0x1f801070);
  assert.equal(PSX_I_STAT, 0x1f801070);
  assert.equal(PSX_I_MASK, 0x1f801074);
  assert.equal(PSX_INTC_END, 0x1f801077);
  assert.equal(INTC_VALID_MASK, 0x7ff);
  assert.equal(INTC_IRQ_LINE, 0x04);
  assert.equal(INTC_SOURCE.TIMER2, 6);
  assert.equal(INTC_SOURCE.PAD, 7);
  assert.equal(intc.read32(0), 0);
  assert.equal(intc.read32(4), 0);
  assert.equal(intc.irqLine, false);
  intc.write32(4, 0xffffffff);
  assert.equal(intc.read32(4), 0x7ff, 'I_MASK bits 11-15 always read 0');
  intc.write32(4, 0x40);
  intc.write16(4, 0x80);
  assert.equal(intc.read32(4), 0x80, '16-bit write modelled as low-16 write');
  intc.write8(4, 0x01);
  assert.equal(intc.read32(4), 0x80, '8-bit write ignored');
  assert.equal(intc.ignored8BitWrites, 1);
  assert.match(intc.lastMessage, /8-bit IRQCTRL write/);
  // Negative: bits 11-15 cannot be set through I_STAT or I_MASK writes.
  assert.equal(intc.read8(4), 0x80);
  assert.equal(intc.read16(4), 0x80);
  assert.equal(intc.read16(2), 0);
});

test('Round 40 INTC: I_STAT write 1 = no change / not set, write 0 = clear; I_MASK write 1 = enable', () => {
  const intc = new PsxIntc();
  intc.setLine(6, true);
  assert.equal(intc.read32(0), 0x40, 'source edge sets I_STAT bit6');
  // Writing 1 to I_STAT must NOT clear (and must not set).
  intc.write32(0, 0xffffffff);
  assert.equal(intc.read32(0), 0x40, 'I_STAT write 1 = no change');
  intc.write32(0, 0x40);
  assert.equal(intc.read32(0), 0x40, 'I_STAT write 1 at set bit leaves it set');
  // Writing 0 to the bit clears it; other bits written 1 stay unchanged.
  intc.write32(0, 0x7bf);
  assert.equal(intc.read32(0), 0, 'I_STAT write 0 at bit6 clears it');
  // Writing 1 to a cleared I_STAT bit must NOT set it.
  intc.write32(0, 0x40);
  assert.equal(intc.read32(0), 0, 'I_STAT write 1 does not set a cleared bit');
  intc.write32(0, 0xffffffff);
  assert.equal(intc.read32(0), 0, 'I_STAT write all ones does not set any bit');
  // Multiple bits: write 0 mask clears only the selected ones; 1 leaves others.
  intc.pulse(4);
  intc.pulse(5);
  intc.pulse(7);
  assert.equal(intc.read32(0), 0x000000b0);
  intc.write32(0, 0x7bf); // bit6=0, all other valid bits=1
  assert.equal(intc.read32(0), 0x000000b0, 'bits written 1 are unchanged');
  intc.write32(0, 0x7ef); // bit4=0, others 1
  assert.equal(intc.read32(0), 0x000000a0, 'only bit4 cleared');
  intc.write32(0, 0);
  assert.equal(intc.read32(0), 0, 'write 0 clears all pending bits');
  // I_MASK at the same bit positions: 1 enables/sets, 0 clears.
  intc.write32(4, 0x40);
  assert.equal(intc.read32(4), 0x40);
  intc.write32(4, 0);
  assert.equal(intc.read32(4), 0, 'I_MASK write 0 clears enable');
  intc.write32(4, 0xffffffff);
  assert.equal(intc.read32(4), 0x7ff);
  intc.write32(4, 0x40);
  assert.equal(intc.read32(4), 0x40);
  // Negative: write 1 to I_STAT is neither acknowledge nor a way to raise an IRQ.
  intc.write32(0, 0x40);
  assert.equal(intc.read32(0), 0);
});

test('Round 40 INTC: I_STAT is edge-triggered; a held line does not set a cleared bit again', () => {
  const intc = new PsxIntc();
  intc.setLine(7, true);
  assert.equal(intc.read32(0), 0x80);
  intc.write32(0, 0);
  assert.equal(intc.read32(0), 0);
  intc.setLine(7, true); // already high: no 0->1 transition
  assert.equal(intc.read32(0), 0, 'held source line does not retrigger I_STAT');
  intc.setLine(7, false);
  intc.setLine(7, true);
  assert.equal(intc.read32(0), 0x80, 'new 0->1 edge sets I_STAT again');
  // pulse() is one high/low edge and can retrigger.
  intc.write32(0, 0);
  intc.pulse(4);
  assert.equal(intc.read32(0), 0x10);
  intc.write32(0, 0);
  intc.pulse(4);
  assert.equal(intc.read32(0), 0x10);
  // Negative: pulse on a source with an already set bit leaves it set (no toggle/clear).
  intc.pulse(4);
  assert.equal(intc.read32(0), 0x10);
  intc.write32(0, 0);
});

test('Round 40 INTC: CPU IRQ line is active only while (I_STAT & I_MASK) != 0', () => {
  const cpu = makeCpu();
  const intc = new PsxIntc();
  intc.attachCpu(cpu);
  assert.equal(cpu.calls.at(-1), 0);
  // I_STAT set, I_MASK clear -> no CPU IRQ.
  intc.write32(4, 0);
  intc.setLine(6, true);
  assert.equal(intc.read32(0), 0x40);
  assert.equal(intc.irqLine, false);
  assert.equal(cpu.calls.at(-1), 0, 'I_STAT set without mask must not fire');
  // I_MASK set -> IRQ becomes active and drives IP2 (0x04).
  intc.write32(4, 0x40);
  assert.equal(intc.irqLine, true);
  assert.equal(cpu.calls.at(-1), 0x04);
  // Mask set but I_STAT clear -> no IRQ.
  intc.write32(4, 0x80);
  assert.equal(intc.irqLine, false, 'I_MASK set without matching I_STAT must not fire');
  assert.equal(cpu.calls.at(-1), 0);
  intc.write32(4, 0x40);
  assert.equal(intc.irqLine, true);
  // Multiple sources: only matching masked bits count.
  intc.pulse(7);
  assert.equal(intc.read32(0), 0xc0);
  intc.write32(4, 0x80);
  assert.equal(intc.irqLine, true, 'bit7 in STAT and MASK keeps IRQ active');
  intc.write32(0, 0x7f); // clear bit7; bit6 remains
  assert.equal(intc.read32(0), 0x40);
  assert.equal(intc.irqLine, false, 'clearing the only enabled pending bit drops IRQ');
  assert.equal(cpu.calls.at(-1), 0);
  intc.write32(4, 0x40); // mask bit6 while bit6 pending
  assert.equal(intc.irqLine, true);
  intc.write32(0, 0x7bf); // ack bit6
  assert.equal(intc.irqLine, false);
  assert.equal(cpu.calls.at(-1), 0);
  // Negative: no IP2 when either side is zero.
  intc.write32(4, 0);
  intc.pulse(5);
  assert.equal(intc.irqLine, false);
  assert.equal(cpu.calls.at(-1), 0);
});

test('Round 40 INTC: R3000A Cause.IP2 path, interrupt exception and RFE status restore', () => {
  const bus = new PsxBus();
  const cpu = new R3000A(bus);
  const intc = new PsxIntc();
  intc.attachCpu(cpu);
  cpu.cop0[R3000A_COP0.STATUS] = R3000A_STATUS.IEc | 0x0400; // IEc + IM2
  cpu.pc = 0x80000400;
  bus.write32(0x80000400, 0); // nop
  bus.write32(0x80000080, 0x42000010); // rfe at general exception vector
  intc.write32(4, 0x40); // mask Timer2
  intc.write32(0, 0);
  intc.setLine(6, true);
  assert.equal(intc.irqLine, true);
  assert.equal(cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0x0400, 'Cause.IP2 set by INTC');
  assert.equal(cpu.hasPendingInterrupt(), true);
  cpu.step(); // takes the interrupt exception
  assert.equal(cpu.lastException.code, R3000A_EXCEPTION.INTERRUPT);
  assert.equal(cpu.lastException.epc, 0x80000400);
  assert.equal(cpu.pc, 0x80000080);
  assert.equal(cpu.cop0[R3000A_COP0.STATUS], 0x0404, 'IEc pushed to IEp');
  // Acknowledge at the INTC: Cause.IP2 drops, pending interrupt is gone.
  intc.write32(0, 0x7bf);
  assert.equal(intc.irqLine, false);
  assert.equal(cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0);
  assert.equal(cpu.hasPendingInterrupt(), false);
  cpu.step(); // RFE at the vector
  assert.equal(cpu.cop0[R3000A_COP0.STATUS], 0x0401, 'RFE restores IEc/IM2');
  // Negative: IRQ only with IEc and IM2 both set; Cause.IP2 still follows (I_STAT & I_MASK).
  intc.setLine(6, false); // new 0->1 edge needed after acknowledge
  intc.setLine(6, true);
  assert.equal(cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0x0400);
  cpu.cop0[R3000A_COP0.STATUS] = 0x0400; // IM2 but IEc=0
  assert.equal(cpu.hasPendingInterrupt(), false);
  cpu.cop0[R3000A_COP0.STATUS] = 0x0001; // IEc but IM2=0
  assert.equal(cpu.hasPendingInterrupt(), false);
  cpu.cop0[R3000A_COP0.STATUS] = 0x0401;
  intc.write32(4, 0x80); // bit6 pending but mask bit7 only
  assert.equal(cpu.cop0[R3000A_COP0.CAUSE] & 0x0400, 0);
  assert.equal(cpu.hasPendingInterrupt(), false);
  assert.equal(cpu.lastException.code, R3000A_EXCEPTION.INTERRUPT, 'no further exception was taken');
});
