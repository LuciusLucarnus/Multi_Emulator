import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PSX_NOT_AVAILABLE,
  PSX_GPR_NAMES,
  PSX_EXCEPTION_NAMES,
  psxRegisterCells,
  psxCycleCounters,
  psxStateRows,
  psxCop0Rows,
  psxMemoryRows,
  psxSystemRows,
} from '../src/psx-graphics.js';

const NA = PSX_NOT_AVAILABLE;

function makeGfx(overrides = {}) {
  const registers = {};
  for (let i = 0; i < 32; i++) registers[PSX_GPR_NAMES[i]] = 0;
  registers.zero = 0;
  registers.at = 0x80010000;
  registers.t0 = 0xffffffff;
  registers.ra = 0x800100b8;
  registers.PC = 0x800100b4;
  registers.HI = 0x00000001;
  registers.LO = 0x12345678;
  return {
    kind: 'psx',
    arch: 'mips',
    registers,
    frames: 1,
    ticks: 45,
    instructions: 45,
    absoluteCycles: null,
    cop0: { sr: 0x00000001, cause: 0x00000020, epc: 0x8000014c, badvaddr: 0x00000000 },
    execution: {
      halted: true,
      endLoop: true,
      inDelaySlot: false,
      pendingBranch: null,
      loadDelay: null,
      loadDelayNext: null,
      lastException: { code: 8, epc: 0x8000014c, bd: false, bt: false, vector: 0x80000080, badVaddr: null, instruction: 0x0000000c },
      cycles: 45,
      instructions: 45,
      frames: 1,
    },
    program: {
      format: 'PolyCore PSX hex',
      origin: 0x80010000,
      entry: 0x80010000,
      physical: 0x00010000,
      wordCount: 47,
      size: 188,
      romSize: 469,
      romHash: 'ABCD1234',
    },
    memory: {
      ramSize: 2 * 1024 * 1024,
      physicalMask: 0x1fffffff,
      tlb: false,
      regions: [
        { name: 'KUSEG', start: 0x00000000, end: 0x7fffffff, cached: true, mapped: true, physicalBase: 0, mirrorSize: 2 * 1024 * 1024, physicalMask: 0x1fffffff },
        { name: 'KSEG0', start: 0x80000000, end: 0x9fffffff, cached: true, mapped: true, physicalBase: 0, mirrorSize: 2 * 1024 * 1024, physicalMask: 0x1fffffff },
        { name: 'KSEG1', start: 0xa0000000, end: 0xbfffffff, cached: false, mapped: true, physicalBase: 0, mirrorSize: 2 * 1024 * 1024, physicalMask: 0x1fffffff },
        { name: 'KSEG2', start: 0xc0000000, end: 0xffffffff, cached: true, mapped: false, physicalBase: null, mirrorSize: 0, physicalMask: 0x1fffffff },
      ],
    },
    ...overrides,
  };
}

test('round 32 PSX graphics: register cells list the 32 GPRs plus PC, HI and LO', () => {
  const cells = psxRegisterCells(makeGfx());
  assert.equal(cells.length, 35);
  assert.deepEqual(cells.slice(0, 4).map((c) => c.name), ['$zero', '$at', '$v0', '$v1']);
  assert.deepEqual(cells.slice(32).map((c) => c.name), ['PC', 'HI', 'LO']);
  assert.equal(cells[0].value, 0);
  assert.equal(cells[1].value, 0x80010000);
  assert.equal(cells[8].value, 0xffffffff);
  const pc = cells.find((c) => c.name === 'PC');
  assert.equal(pc.value, 0x800100b4);
  assert.equal(pc.wide, true);
  assert.equal(pc.pc, true);
  assert.equal(cells.find((c) => c.name === 'HI').value, 1);
  assert.equal(cells.find((c) => c.name === 'LO').value, 0x12345678);
  assert.equal(cells.every((c) => c.value === null || Number.isInteger(c.value)), true);

  // Missing register values are null (shown as "not available"), never invented.
  const missing = psxRegisterCells({ registers: { PC: 0x80010000 } });
  assert.equal(missing.length, 35);
  assert.equal(missing.find((c) => c.name === 'PC').value, 0x80010000);
  assert.equal(missing.find((c) => c.name === '$t0').value, null);
  assert.equal(missing.find((c) => c.name === 'HI').value, null);
  assert.equal(psxRegisterCells(null).every((c) => c.value === null), true);
  assert.equal(psxRegisterCells({ registers: { t0: -1 } }).find((c) => c.name === '$t0').value, null);
  assert.equal(psxRegisterCells({ registers: { t0: 0xffffffff } }).find((c) => c.name === '$t0').value, 0xffffffff);
});

test('round 32 PSX graphics: counters show Ticks/Instr and "not available" for the absolute timeline', () => {
  const counters = psxCycleCounters(makeGfx());
  assert.deepEqual(counters.map((c) => c.id), ['ticks', 'instructions', 'absolute']);
  assert.equal(counters[0].value, 45);
  assert.equal(counters[1].value, 45);
  assert.equal(counters[2].value, null, 'no cycleBase in the PSX core');
  assert.match(counters[2].title, /cycleBase/);
  const provided = psxCycleCounters(makeGfx({ absoluteCycles: 100 }));
  assert.equal(provided[2].value, 100);
  const missing = psxCycleCounters({});
  assert.deepEqual(missing.map((c) => c.value), [null, null, null]);
  assert.deepEqual(psxCycleCounters(null).map((c) => c.value), [null, null, null]);
});

test('round 32 PSX graphics: execution state rows describe halt, delay slot, load delay and last exception', () => {
  const rows = psxStateRows(makeGfx());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(rows.length, 7);
  assert.equal(byName('Execution state')[1], 'halted · end loop');
  assert.match(byName('Execution state')[2], /_halt/);
  assert.equal(byName('Delay slot')[1], 'no');
  assert.equal(byName('Load delay')[1], 'none');
  assert.equal(byName('Last exception')[1], 'Syscall (8) · EPC 0x8000014C');
  assert.match(byName('Last exception')[2], /BD no · BT no · vector 0x80000080/);
  assert.match(byName('Last exception')[2], /BadVAddr not available/);
  assert.match(byName('Last exception')[2], /instruction 0x0000000C/);
  assert.equal(byName('Cycles')[1], '45');
  assert.equal(byName('Instructions')[1], '45');
  assert.equal(byName('Frames')[1], '1');

  const running = psxStateRows(makeGfx({
    execution: {
      halted: false,
      endLoop: false,
      inDelaySlot: true,
      pendingBranch: { taken: true, target: 0x80010020 },
      loadDelay: { reg: 8, name: 't0', value: 0x1234 },
      loadDelayNext: { reg: 9, name: 't1', value: 0x5678 },
      lastException: null,
      cycles: 10,
      instructions: 10,
      frames: 0,
    },
  }));
  const run = (name) => running.find((row) => row[0] === name);
  assert.equal(run('Execution state')[1], 'running');
  assert.match(run('Delay slot')[1], /^yes · branch taken → 0x80010020$/);
  assert.match(run('Load delay')[1], /\$t0 ← 0x00001234/);
  assert.match(run('Load delay')[2], /scheduled next: \$t1 ← 0x00005678/);
  assert.equal(run('Last exception')[1], 'none');

  const notTaken = psxStateRows(makeGfx({
    execution: { halted: true, endLoop: false, inDelaySlot: true, pendingBranch: { taken: false, target: 0x80010020 }, lastException: null },
  }));
  assert.match(notTaken.find((row) => row[0] === 'Delay slot')[1], /branch not taken/);
  assert.equal(notTaken.find((row) => row[0] === 'Execution state')[1], 'halted');
  // Unknown fields are "not available".
  const unknown = psxStateRows(makeGfx({ execution: {} }));
  assert.equal(unknown.find((row) => row[0] === 'Execution state')[1], NA);
  assert.equal(unknown.find((row) => row[0] === 'Delay slot')[1], NA);
  assert.equal(unknown.find((row) => row[0] === 'Load delay')[1], NA);
  assert.equal(unknown.find((row) => row[0] === 'Last exception')[1], NA);
  assert.equal(unknown.find((row) => row[0] === 'Cycles')[1], NA);

  const missing = psxStateRows(null);
  assert.equal(missing.length, 5);
  assert.ok(missing.every((row) => row[1] === NA));
  assert.equal(PSX_EXCEPTION_NAMES[10], 'Reserved instruction');
});

test('round 32 PSX graphics: COP0 rows decode Status, Cause, EPC and BadVAddr', () => {
  const rows = psxCop0Rows(makeGfx());
  assert.deepEqual(rows.map((row) => row[0]), ['SR (Status)', 'Cause', 'EPC', 'BadVAddr']);
  assert.equal(rows[0][1], '0x00000001');
  assert.match(rows[0][2], /IEc/);
  assert.match(rows[0][2], /BEV clear/);
  assert.equal(rows[1][1], '0x00000020');
  assert.match(rows[1][2], /Syscall \(8\)/);
  assert.match(rows[1][2], /BD clear · BT clear/);
  assert.equal(rows[2][1], '0x8000014C');
  assert.equal(rows[3][1], '0x00000000');

  const flags = psxCop0Rows(makeGfx({
    cop0: { sr: 0x1040ff07, cause: 0xc0000014, epc: 0x80000080, badvaddr: 0x00000004 },
  }));
  assert.match(flags[0][2], /IEc, KUc, IEp · IM 0xFF · BEV set · CU0 set/);
  assert.match(flags[1][2], /Exception 5|Address error on store \(AdES\) \(5\)/);
  assert.match(flags[1][2], /IP 0x00 · BD set · BT set/);
  assert.equal(flags[3][1], '0x00000004');

  const missing = psxCop0Rows(null);
  assert.ok(missing.every((row) => row[1] === NA));
  assert.equal(missing[0][2], NA);
  assert.equal(missing[1][2], NA);
  assert.equal(missing[0][0], 'SR (Status)');
});

test('round 32 PSX graphics: memory rows show KUSEG, KSEG0, KSEG1 and the unmapped KSEG2 note', () => {
  const rows = psxMemoryRows(makeGfx());
  assert.deepEqual(rows.map((row) => row[0]), ['KUSEG', 'KSEG0', 'KSEG1', 'KSEG2']);
  assert.equal(rows[0][1], '0x00000000–0x7FFFFFFF');
  assert.match(rows[0][2], /^cached · direct-mapped/);
  assert.match(rows[0][2], /2 MiB main RAM/);
  assert.equal(rows[1][1], '0x80000000–0x9FFFFFFF');
  assert.match(rows[1][2], /^cached · cached kernel window/);
  assert.equal(rows[2][1], '0xA0000000–0xBFFFFFFF');
  assert.match(rows[2][2], /^uncached · uncached kernel window/);
  assert.equal(rows[3][1], 'not mapped');
  assert.match(rows[3][2], /no MMU\/TLB/);

  const missing = psxMemoryRows(null);
  assert.deepEqual(missing.map((row) => row[0]), ['KUSEG', 'KSEG0', 'KSEG1', 'KSEG2']);
  assert.equal(missing[0][1], NA);
  assert.match(missing[0][2], /does not provide the KUSEG region/);
  assert.equal(missing[3][1], NA);

  const partial = psxMemoryRows({ memory: { ramSize: 0x200000, regions: [{ name: 'KSEG1', start: 0xa0000000, end: 0xbfffffff, cached: false, mapped: true }] } });
  assert.equal(partial.find((row) => row[0] === 'KUSEG')[1], NA);
  assert.equal(partial.find((row) => row[0] === 'KSEG1')[1], '0xA0000000–0xBFFFFFFF');
  assert.equal(psxMemoryRows({ memory: {} }).find((row) => row[0] === 'KUSEG')[2], 'The snapshot does not provide the KUSEG region.');
});

test('round 32 PSX graphics: system rows show program, ℹ model limits (GPU, CD, SPU, timer, DMA, INTC) and no ⚠', () => {
  const rows = psxSystemRows(makeGfx());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Core')[1], 'R3000A · CPU only');
  assert.match(byName('Program')[1], /^@0x80010000 · 47 words · 188 B · ROM 469 B · #ABCD1234$/);
  assert.match(byName('Program')[2], /PolyCore PSX hex/);
  assert.match(byName('Model limits')[1], /GPU, CD, SPU, timer, DMA, INTC missing/);
  for (const term of ['GPU', 'CD-ROM', 'SPU', 'timers', 'DMA', 'interrupt controller (INTC)']) {
    assert.ok(byName('Model limits')[2].includes(term), `desc names ${term}`);
  }
  assert.match(byName('Model limits')[1], /^ℹ /);
  assert.match(byName('BIOS / CD / EXE')[1], /^ℹ /);
  assert.match(byName('BIOS / CD / EXE')[2], /^ℹ /);
  assert.match(byName('BIOS / CD / EXE')[2], /PS-X EXE or ELF/);
  assert.equal(byName('Save state / input')[1], NA);
  const joined = rows.flat().join(' ');
  assert.doesNotMatch(joined, /⚠/);

  const missing = psxSystemRows(null);
  assert.equal(missing.find((row) => row[0] === 'Program')[1], NA);
  assert.match(missing.find((row) => row[0] === 'Program')[2], /Plain-text test program \(not available\)/);
  assert.match(missing.find((row) => row[0] === 'Model limits')[1], /GPU, CD, SPU, timer, DMA, INTC missing/);
});
