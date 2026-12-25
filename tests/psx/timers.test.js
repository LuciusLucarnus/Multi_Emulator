import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PsxTimers,
  PSX_TIMERS_BASE,
  PSX_TIMERS_END,
  PSX_TIMER_COUNT,
  TIMER_IRQ_SOURCE,
  TIMER_REGISTER,
  TIMER_MODE,
  TIMER_CLOCK,
  TIMER_RESET_MODE,
  TIMER_PULSE_TICKS,
  TIMER_RESET_DWELL,
  DOT_CLOCK_VIDEO_NUMERATOR,
  DOT_CLOCK_VIDEO_DENOMINATOR,
  DOT_CLOCK_DIVIDER_BY_WIDTH,
  DOT_CLOCK_DEFAULT_WIDTH,
  DOT_CLOCK_DIVIDER,
  HBLANK_PERIOD_CPU_CYCLES,
  TIMER_PULSE_MODEL_NOTE,
  TIMER_NOT_MODELLED,
} from '../../systems/psx/Timers.js';

const off = (index, reg) => index * 0x10 + reg;

function makeTimers(options = {}) {
  const calls = [];
  const timers = new PsxTimers({ onIrq: (index, source) => calls.push([index, source]), ...options });
  return { timers, calls };
}

test('Round 40 timers: address map, three 16-bit channels, reset state 0400h and access widths', () => {
  const { timers } = makeTimers();
  assert.equal(PSX_TIMERS_BASE, 0x1f801100);
  assert.equal(PSX_TIMERS_END, 0x1f80112f);
  assert.equal(PSX_TIMER_COUNT, 3);
  assert.deepEqual(TIMER_IRQ_SOURCE, [4, 5, 6]);
  assert.equal(TIMER_RESET_MODE, 0x0400);
  assert.equal(timers.timers.length, 3);
  for (let i = 0; i < 3; i++) {
    assert.equal(timers.read32(off(i, TIMER_REGISTER.CURRENT)), 0);
    assert.equal(timers.read32(off(i, TIMER_REGISTER.TARGET)), 0);
    assert.equal(timers.read32(off(i, TIMER_REGISTER.MODE)), 0x0400, `timer ${i} reset MODE reads 0400h (INTF=1)`);
  }
  timers.write32(off(1, TIMER_REGISTER.TARGET), 0x12345678);
  assert.equal(timers.read32(off(1, TIMER_REGISTER.TARGET)), 0x5678, 'TARGET keeps only low 16 bits');
  timers.write16(off(1, TIMER_REGISTER.TARGET), 0xabcd);
  assert.equal(timers.read32(off(1, TIMER_REGISTER.TARGET)), 0xabcd, '16-bit write updates low 16 bits (model)');
  // Negative: out-of-range timer and 8-bit timer write must not alias.
  assert.equal(timers.read32(0x30), 0);
  timers.write8(off(1, TIMER_REGISTER.TARGET), 0x11);
  assert.equal(timers.read32(off(1, TIMER_REGISTER.TARGET)), 0xabcd, '8-bit timer write ignored');
  assert.equal(timers.ignored8BitWrites, 1);
  assert.match(timers.lastMessage, /8-bit timer write/);
  assert.ok(TIMER_NOT_MODELLED.some((text) => /8-bit\/16-bit compare mode does not exist/i.test(text)));
});

test('Round 40 timers: compare flag is set at TARGET before reset/reload; ZRET resets to 0, not TARGET+1', () => {
  const { timers, calls } = makeTimers();
  timers.write32(off(2, TIMER_REGISTER.TARGET), 1);
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP | TIMER_MODE.REPT); // 0x58, sysclk, pulse
  const seq = [];
  timers.tick(1); seq.push(timers.read32(off(2, TIMER_REGISTER.CURRENT)));
  timers.tick(1); seq.push(timers.read32(off(2, TIMER_REGISTER.CURRENT)));
  timers.tick(1); seq.push(timers.read32(off(2, TIMER_REGISTER.CURRENT)));
  assert.equal(seq.join(','), '0,0,1', 'MODE write holds 0 for two sysclk cycles, then counts to TARGET=1');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [2, 6], 'Timer2 reports INTC source 6');
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 1, 'counter still shows TARGET when EQUF is set (flag before reload)');
  const modeAtTarget = timers.read32(off(2, TIMER_REGISTER.MODE));
  assert.ok(modeAtTarget & TIMER_MODE.EQUF, 'EQUF is set while the counter still reads TARGET');
  assert.equal(modeAtTarget & TIMER_MODE.INTF, 0, 'pulse mode pulls INTF low on the IRQ event');
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 0, 'reading MODE clears EQUF');
  timers.tick(1);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0, 'following tick reloads counter to 0 (ZRET), not TARGET+1');
  timers.tick(1);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0, '0 stays visible for the second sysclk cycle');
  timers.tick(1);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 1);
  assert.equal(calls.length, 2);
  // Negative: sequence is not ..., 1, 2 (no compare+1 reload) and flag was not delayed until after reload.
  assert.notEqual(seq[2], 2);
  // Same sequence for TARGET=3: 0,0,1,2,3,0,0, period TARGET+2 = 5.
  timers.write32(off(0, TIMER_REGISTER.TARGET), 3);
  timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP | TIMER_MODE.REPT);
  const seq3 = [];
  for (let i = 0; i < 9; i++) {
    timers.tick(1);
    seq3.push(timers.read32(off(0, TIMER_REGISTER.CURRENT)));
  }
  assert.equal(seq3.join(','), '0,0,1,2,3,0,0,1,2');
  assert.equal(TIMER_RESET_DWELL, 2);
});

test('Round 40 timers: without ZRET the counter runs past TARGET; EQUF stays until MODE read (also upper byte)', () => {
  const { timers, calls } = makeTimers();
  timers.write32(off(0, TIMER_REGISTER.TARGET), 2);
  timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.CMP); // 0x10, ZRET=0, one-shot pulse
  const seq = [];
  for (let i = 0; i < 5; i++) {
    timers.tick(1);
    seq.push(timers.read32(off(0, TIMER_REGISTER.CURRENT)));
  }
  assert.equal(seq.join(','), '0,0,1,2,3', 'counter continues to TARGET+1 instead of resetting');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [0, 4]);
  // Reading COUNTER or TARGET must not clear EQUF.
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 3);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.TARGET)), 2);
  const mode = timers.read32(off(0, TIMER_REGISTER.MODE));
  assert.ok(mode & TIMER_MODE.EQUF, 'EQUF persisted through COUNTER/TARGET reads');
  assert.equal(timers.read32(off(0, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 0);
  // Upper-byte read of MODE (offset +2) also clears the flags (psx.wiki timers2).
  timers.write32(off(1, TIMER_REGISTER.TARGET), 2);
  timers.write32(off(1, TIMER_REGISTER.MODE), TIMER_MODE.CMP);
  timers.tick(4);
  assert.ok(timers.read32(off(1, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF);
  timers.write32(off(1, TIMER_REGISTER.MODE), TIMER_MODE.CMP);
  timers.tick(4);
  assert.equal(timers.read8(off(1, TIMER_REGISTER.MODE) + 2), 0, 'upper MODE byte reads 0');
  assert.equal(timers.read32(off(1, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 0, 'upper-byte MODE read cleared EQUF');
  // Negative: EQUF was not cleared by reading COUNTER and not set again by a counter past TARGET.
  timers.write32(off(2, TIMER_REGISTER.TARGET), 2);
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.CMP);
  timers.write32(off(2, TIMER_REGISTER.CURRENT), 0);
  timers.tick(1); // hold
  timers.tick(1); // counter 1
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 0);
  timers.tick(1); // counter 2 -> EQUF
  assert.ok(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF);
});

test('Round 40 timers: 16-bit overflow sets OVFF at FFFF, wraps to 0 for one cycle, and OVFL requests IRQ', () => {
  const { timers, calls } = makeTimers();
  timers.write32(off(0, TIMER_REGISTER.TARGET), 0x1234);
  timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.OVFL | TIMER_MODE.REPT); // 0x60
  timers.write32(off(0, TIMER_REGISTER.CURRENT), 0xfffe);
  timers.tick(1);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0xfffe, 'counter write holds one tick');
  timers.tick(1);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0xffff);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [0, 4]);
  const mode = timers.read32(off(0, TIMER_REGISTER.MODE));
  assert.ok(mode & TIMER_MODE.OVFF, 'OVFF set when counter reaches FFFF');
  assert.equal(mode & TIMER_MODE.EQUF, 0, 'no compare event at target 1234');
  timers.tick(1);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0, 'FFFF -> 0 wraps the 16-bit counter');
  timers.tick(1);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 1);
  assert.equal(calls.length, 1, 'no second overflow IRQ after wrapping; next FFFF is 65535 ticks away');
  // Negative: without wrapping past 16 bits the counter would read 0x10000; it is 0 then 1.
  // TARGET=FFFF with ZRET+CMP+OVFL+REPT: both flags and ONE IRQ on the same tick.
  const second = makeTimers();
  second.timers.write32(off(1, TIMER_REGISTER.TARGET), 0xffff);
  second.timers.write32(off(1, TIMER_REGISTER.MODE), 0x78);
  second.timers.write32(off(1, TIMER_REGISTER.CURRENT), 0xfffd);
  second.timers.tick(1); // hold
  second.timers.tick(1); // FFFE
  second.timers.tick(1); // FFFF
  assert.equal(second.calls.length, 1, 'target and overflow on the same tick request one IRQ');
  const both = second.timers.read32(off(1, TIMER_REGISTER.MODE));
  assert.ok((both & TIMER_MODE.EQUF) && (both & TIMER_MODE.OVFF));
  second.timers.tick(1);
  assert.equal(second.timers.read32(off(1, TIMER_REGISTER.CURRENT)), 0);
  second.timers.tick(1);
  assert.equal(second.timers.read32(off(1, TIMER_REGISTER.CURRENT)), 0, 'ZRET target reset keeps its second zero cycle');
  second.timers.tick(1);
  assert.equal(second.timers.read32(off(1, TIMER_REGISTER.CURRENT)), 1);
});

test('Round 40 timers: Repeat=0 (one-shot) fires once; MODE write and COUNTER write re-arm it', () => {
  const { timers, calls } = makeTimers();
  timers.write32(off(2, TIMER_REGISTER.TARGET), 5);
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP); // 0x18, REPT=0
  timers.tick(7); // 2 hold + 5 counts
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 5);
  assert.equal(calls.length, 1);
  timers.tick(60); // ~10 periods; events keep setting EQUF but must not IRQ
  assert.equal(calls.length, 1, 'one-shot must not request further IRQs');
  assert.ok(timers.timers[2].targetEvents > 1, 'counter still reaches target and sets flags');
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP); // re-arm by MODE write
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0);
  timers.tick(7);
  assert.equal(calls.length, 2, 'MODE write re-arms one-shot');
  timers.tick(60);
  assert.equal(calls.length, 2);
  timers.write32(off(2, TIMER_REGISTER.CURRENT), 4); // re-arm by COUNTER write (documented assumption)
  timers.tick(1); // hold
  timers.tick(1); // counter 5 event
  assert.equal(calls.length, 3, 'COUNTER write re-arms one-shot (assumption)');
  timers.tick(40);
  assert.equal(calls.length, 3);
  // Toggle one-shot: first event leaves INTF=0 and stays 0; no further toggles.
  timers.write32(off(2, TIMER_REGISTER.TARGET), 3);
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP | TIMER_MODE.LEVL); // 0x98
  timers.tick(5);
  assert.equal(calls.length, 4);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, 0);
  timers.tick(30);
  assert.equal(calls.length, 4, 'one-shot toggle stays silent and INTF stays 0');
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, 0);
  // Negative: pulse one-shot reads bit10=1 after its 2-tick pulse; toggle one-shot reads 0.
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP);
  timers.tick(5);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, 0);
  timers.tick(TIMER_PULSE_TICKS);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, TIMER_MODE.INTF);
});

test('Round 40 timers: Repeat toggle IRQ on every 2nd event (INTF 1->0); pulse repeat IRQs every event', () => {
  const { timers, calls } = makeTimers();
  timers.write32(off(2, TIMER_REGISTER.TARGET), 4);
  timers.write32(off(2, TIMER_REGISTER.MODE), 0xd8); // ZRET|CMP|REPT|LEVL, period 6
  for (let event = 1; event <= 4; event++) {
    timers.tick(6);
    const mode = timers.read32(off(2, TIMER_REGISTER.MODE));
    assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 4);
    assert.equal(mode & TIMER_MODE.INTF, event % 2 === 1 ? 0 : TIMER_MODE.INTF, `toggle INTF after event ${event}`);
    assert.ok(mode & TIMER_MODE.EQUF);
    assert.equal(calls.length, Math.ceil(event / 2), 'toggle IRQ only on 1->0 transitions');
  }
  assert.deepEqual(calls.filter(([, source]) => source === 6).length, 2);
  // Negative: repeat toggle does not IRQ on every event (would be 4 calls, not 2).
  const pulse = makeTimers();
  pulse.timers.write32(off(2, TIMER_REGISTER.TARGET), 4);
  pulse.timers.write32(off(2, TIMER_REGISTER.MODE), 0x58); // ZRET|CMP|REPT, pulse, period 6
  pulse.timers.tick(6);
  assert.equal(pulse.calls.length, 1);
  assert.equal(pulse.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 4);
  assert.equal(pulse.timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, 0, 'pulse pulls INTF low');
  pulse.timers.tick(1);
  assert.equal(pulse.timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, 0, 'pulse low for 2 timer ticks');
  pulse.timers.tick(1);
  assert.equal(pulse.timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.INTF, TIMER_MODE.INTF);
  pulse.timers.tick(4);
  assert.equal(pulse.calls.length, 2, 'repeat pulse requests IRQ on every event');
  assert.equal(pulse.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 4);
});

test('Round 40 timers: TARGET=0 with ZRET stays at 0, keeps EQUF set and requests no IRQ', () => {
  const { timers, calls } = makeTimers();
  timers.write32(off(2, TIMER_REGISTER.TARGET), 0);
  timers.write32(off(2, TIMER_REGISTER.MODE), 0x58); // ZRET|CMP|REPT
  timers.tick(50);
  assert.equal(calls.length, 0, 'target 0 with reset does not request an IRQ (psx.wiki timers2)');
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0);
  assert.ok(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF);
  timers.tick(1); // next timer clock at target 0 sets EQUF again
  assert.ok(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 'EQUF stays set at target 0');
  // Negative: counter never advances to 1, and CMP does not generate an IRQ for target 0.
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0);
  assert.equal(calls.length, 0);
});

test('Round 40 timers: COUNTER writes set EQUF only on TARGET or FFFF (not TARGET+1); stopped timer holds value', () => {
  const { timers } = makeTimers();
  timers.write32(off(2, TIMER_REGISTER.TARGET), 0x8000);
  timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.SYNC_ENABLE); // T2 GATF=1 GATM=0 -> stopped
  timers.write32(off(2, TIMER_REGISTER.CURRENT), 0x8000);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0x8000, 'written value visible immediately');
  assert.ok(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 'writing TARGET sets EQUF');
  timers.write32(off(2, TIMER_REGISTER.CURRENT), 0x8001);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 0, 'TARGET+1 does not set EQUF');
  timers.write32(off(2, TIMER_REGISTER.CURRENT), 0xffff);
  const mode = timers.read32(off(2, TIMER_REGISTER.MODE));
  assert.ok(mode & TIMER_MODE.EQUF, 'writing FFFF sets EQUF (psx.wiki timers2)');
  assert.equal(mode & TIMER_MODE.OVFF, 0, 'counter write FFFF does not set OVFF in this model');
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0xffff);
  timers.tick(50);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0xffff, 'stopped T2 counter does not tick');
  // Negative: one past target must not set EQUF and stopped timer must not wrap.
  timers.write32(off(2, TIMER_REGISTER.CURRENT), 0x7fff);
  assert.equal(timers.read32(off(2, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF, 0);
});

test('Round 40 timers: MODE write resets counter/flags, stores bits 0-9, clears 13-15; read clears flags', () => {
  const { timers } = makeTimers();
  timers.write32(off(0, TIMER_REGISTER.TARGET), 0x1234);
  timers.write32(off(0, TIMER_REGISTER.MODE), 0xffff);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.MODE)), 0x07ff, 'bits 0-9 stored + INTF=1, bits 11-15 clear');
  timers.write32(off(0, TIMER_REGISTER.MODE), 0x0000);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.MODE)), 0x0400, 'MODE write 0000 reads 0400h (psx.wiki timers2)');
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0);
  timers.write32(off(0, TIMER_REGISTER.TARGET), 1);
  timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP);
  timers.tick(3);
  assert.ok(timers.read32(off(0, TIMER_REGISTER.MODE)) & TIMER_MODE.EQUF);
  timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.ZRET | TIMER_MODE.CMP);
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0);
  const mode = timers.read32(off(0, TIMER_REGISTER.MODE));
  assert.equal(mode & TIMER_MODE.EQUF, 0, 'MODE write clears EQUF');
  assert.equal(mode & TIMER_MODE.OVFF, 0, 'MODE write clears OVFF');
  assert.equal(mode & TIMER_MODE.INTF, TIMER_MODE.INTF, 'MODE write sets INTF=1');
  assert.equal(timers.read8(off(0, TIMER_REGISTER.MODE) + 3), 0, 'bits 24-31 of MODE read 0');
  // Negative: a MODE write must not preserve old counter or flags.
  assert.equal(timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0);
});

test('Round 40/41 timers: clock sources system, corrected dotclock dividers, hblank 2154 model, sysclk/8 and T2 sync stop', () => {
  // Round 41 correction: dotclock = nominal NTSC video/CPU ratio 715909/451584
  // divided by GPU horizontal width N; NOT the old Round 40 11/7 ratio.
  assert.equal(DOT_CLOCK_VIDEO_NUMERATOR, 715909);
  assert.equal(DOT_CLOCK_VIDEO_DENOMINATOR, 451584);
  assert.equal(DOT_CLOCK_DEFAULT_WIDTH, 320);
  assert.equal(DOT_CLOCK_DIVIDER, 8);
  assert.deepEqual({ ...DOT_CLOCK_DIVIDER_BY_WIDTH }, { 256: 10, 320: 8, 368: 7, 512: 5, 640: 4 });
  for (const [widthText, divider] of Object.entries(DOT_CLOCK_DIVIDER_BY_WIDTH)) {
    const width = Number(widthText);
    const d = makeTimers({ dotClockWidth: width });
    d.timers.write32(off(0, TIMER_REGISTER.TARGET), 0x8000);
    d.timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.EXTC);
    assert.equal(d.timers.dotClockWidth, width);
    assert.equal(d.timers.dotClockDivider, divider);
    d.timers.tick(100000);
    assert.equal(
      d.timers.read32(off(0, TIMER_REGISTER.CURRENT)),
      Math.floor((100000 * DOT_CLOCK_VIDEO_NUMERATOR) / (DOT_CLOCK_VIDEO_DENOMINATOR * divider)),
      `${width}px width (N=${divider}) dot ticks in 100000 CPU cycles`,
    );
  }
  // Default 320px: about 5.05 CPU cycles per dot; 7 cycles give 1 dot, not 11.
  const dot = makeTimers();
  dot.timers.write32(off(0, TIMER_REGISTER.TARGET), 0x8000);
  dot.timers.write32(off(0, TIMER_REGISTER.MODE), TIMER_MODE.EXTC);
  dot.timers.tick(7);
  const after7 = dot.timers.read32(off(0, TIMER_REGISTER.CURRENT));
  assert.equal(after7, 1);
  assert.notEqual(after7, 11, 'old Round 40 11/7 dotclock ratio must not be used');
  dot.timers.tick(7);
  assert.equal(dot.timers.read32(off(0, TIMER_REGISTER.CURRENT)), 2);
  assert.throws(() => dot.timers.setDotClockWidth(400), RangeError);
  assert.equal(dot.timers.setDotClockWidth(640), 4);
  assert.equal(dot.timers.dotClockWidth, 640);
  assert.ok(TIMER_NOT_MODELLED.some((text) => /dotclock is a model.*715909\/451584.*256:10/i.test(text)));
  assert.ok(TIMER_NOT_MODELLED.some((text) => /hblank period 2154.*model value/i.test(text)));
  assert.match(TIMER_PULSE_MODEL_NOTE, /model value/i);
  // Timer1 hblank: EXTC selects one tick per 2154 CPU cycles (model value).
  const hb = makeTimers();
  hb.timers.write32(off(1, TIMER_REGISTER.TARGET), 0x8000);
  hb.timers.write32(off(1, TIMER_REGISTER.MODE), TIMER_MODE.EXTC);
  assert.equal(HBLANK_PERIOD_CPU_CYCLES, 2154, 'HBlank 2154 is the kept model value (measured upper bound)');
  hb.timers.tick(2153);
  assert.equal(hb.timers.read32(off(1, TIMER_REGISTER.CURRENT)), 0);
  hb.timers.tick(1);
  assert.equal(hb.timers.read32(off(1, TIMER_REGISTER.CURRENT)), 1);
  hb.timers.tick(2154);
  assert.equal(hb.timers.read32(off(1, TIMER_REGISTER.CURRENT)), 2);
  // Timer2 sysclk/8: PSCL bit9; counts every 8 CPU cycles, no 2-cycle sysclk dwell.
  const div = makeTimers();
  div.timers.write32(off(2, TIMER_REGISTER.TARGET), 0x8000);
  div.timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.PSCL);
  div.timers.tick(7);
  assert.equal(div.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0, 'sysclk/8 does not count every CPU cycle');
  div.timers.tick(1);
  assert.equal(div.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 1);
  div.timers.tick(8);
  assert.equal(div.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 2);
  // Timer2 stop/free-run: GATF=1 GATM=0 stops; GATF=1 GATM=1 free-runs.
  const stop = makeTimers();
  stop.timers.write32(off(2, TIMER_REGISTER.TARGET), 0x8000);
  stop.timers.write32(off(2, TIMER_REGISTER.MODE), TIMER_MODE.SYNC_ENABLE); // 0x0001
  stop.timers.tick(20);
  assert.equal(stop.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 0);
  assert.equal(stop.timers._clockKind(2), TIMER_CLOCK.STOPPED);
  stop.timers.write32(off(2, TIMER_REGISTER.MODE), 0x0003); // GATF=1, GATM=1 free-run
  stop.timers.tick(1);
  stop.timers.tick(1);
  stop.timers.tick(1);
  assert.equal(stop.timers.read32(off(2, TIMER_REGISTER.CURRENT)), 1);
  // System clock default for all channels.
  const sys = makeTimers();
  sys.timers.write32(off(0, TIMER_REGISTER.TARGET), 0x8000);
  sys.timers.write32(off(0, TIMER_REGISTER.MODE), 0);
  sys.timers.tick(1);
  assert.equal(sys.timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0);
  sys.timers.tick(1);
  assert.equal(sys.timers.read32(off(0, TIMER_REGISTER.CURRENT)), 0);
  sys.timers.tick(1);
  assert.equal(sys.timers.read32(off(0, TIMER_REGISTER.CURRENT)), 1);
});
