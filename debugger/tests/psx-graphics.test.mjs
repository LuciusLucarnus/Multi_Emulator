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
  psxGpuStatusRows,
  psxGpuCommandRows,
  psxDmaRows,
  psxVramReadout,
  isPsxVram,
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

test('round 33 PSX graphics: system rows show GPU/DMA as present and only CD, SPU, timer, INTC, controller, BIOS as ℹ missing', () => {
  const rows = psxSystemRows(makeGfx());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Core')[1], 'R3000A · GPU · DMA');
  assert.match(byName('Core')[2], /GPU \(1 MiB VRAM/);
  assert.match(byName('Core')[2], /DMA controller \(channels 2 GPU and 6 OTC\)/);
  assert.match(byName('Program')[1], /^@0x80010000 · 47 words · 188 B · ROM 469 B · #ABCD1234$/);
  assert.match(byName('Program')[2], /PolyCore PSX hex/);
  assert.equal(byName('Model limits')[1], 'ℹ CD, SPU, timer, INTC, controller, BIOS missing');
  for (const term of ['CD-ROM', 'SPU', 'timers', 'interrupt controller (INTC)', 'controllers', 'BIOS']) {
    assert.ok(byName('Model limits')[2].includes(term), `desc names ${term}`);
  }
  assert.doesNotMatch(byName('Model limits')[1], /GPU|DMA/, 'GPU and DMA no longer listed as missing');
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
  assert.match(missing.find((row) => row[0] === 'Model limits')[1], /CD, SPU, timer, INTC, controller, BIOS missing/);
});

test('round 33 PSX graphics: GPU status rows decode GPUSTAT ready bits, DMA request, field, interlace, direction and display area', () => {
  const gpu = {
    status: 0x14802000,
    displayX1: 0x200,
    displayX2: 0xc00,
    displayY1: 0x10,
    displayY2: 0x100,
    displayStartX: 5,
    displayStartY: 6,
    displayMode: 0x01,
    displayDisabled: false,
    interlaceField: true,
  };
  const rows = psxGpuStatusRows(gpu);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.deepEqual(rows.map((row) => row[0]), [
    'GPUSTAT', 'Ready (IDLE · WFEP · RFFL)', 'DMA request', 'Field', 'Interlaced', 'DMA direction', 'Display area',
  ]);
  assert.equal(byName('GPUSTAT')[1], '0x14802000');
  assert.equal(byName('Ready (IDLE · WFEP · RFFL)')[1], 'IDLE yes · WFEP yes · RFFL no');
  assert.equal(byName('DMA request')[1], 'no');
  assert.equal(byName('Field')[1], '1 · long');
  assert.equal(byName('Interlaced')[1], 'no');
  assert.equal(byName('DMA direction')[1], '0 · off');
  assert.equal(byName('Display area')[1], 'X 512–3072 · Y 16–256 · start 5,6');
  assert.match(byName('Display area')[2], /320 px horizontal, progressive, 15-bit colour, display on/);
  assert.match(byName('Display area')[2], /fixed 320×240 RGB888/);

  const active = psxGpuStatusRows({
    ...gpu,
    status: 0x14802000 | 0x02000000 | 0x08000000 | 0x00400000 | (2 << 29),
    displayMode: 0x20 | 0x10 | 0x40,
    displayDisabled: true,
    interlaceField: false,
  });
  const a = (name) => active.find((row) => row[0] === name)[1];
  assert.equal(a('Ready (IDLE · WFEP · RFFL)'), 'IDLE yes · WFEP yes · RFFL yes');
  assert.equal(a('DMA request'), 'yes');
  assert.equal(a('Interlaced'), 'yes');
  assert.equal(a('DMA direction'), '2 · FIFO write (WFEP)');
  assert.match(active.find((row) => row[0] === 'Display area')[2], /368 px horizontal, interlaced, 24-bit colour, display off/);

  const na = psxGpuStatusRows(null);
  assert.equal(na.length, 7);
  for (const row of na) assert.equal(row[1], NA);
  assert.match(na[0][2], /does not provide the PSX GPU status register/);
  assert.equal(psxGpuStatusRows({ ...gpu, displayX2: null }).find((row) => row[0] === 'Display area')[1], NA);
});

test('round 33 PSX graphics: GPU command rows list address, name and word from the core log', () => {
  const gpu = {
    commandLog: {
      gp0: [
        { port: 'GP0', address: 0x1f801810, word: 0x02ff0000, name: 'Fill Rectangle' },
        { port: 'GP0', address: 0x1f801810, word: 0x60000000, name: 'Rectangle (variable size)' },
      ],
      gp1: [{ port: 'GP1', address: 0x1f801814, word: 0x03000000, name: 'Display Enable' }],
    },
  };
  const gp0 = psxGpuCommandRows(gpu, 'gp0');
  assert.deepEqual(gp0, [
    { address: '0x1F801810', name: 'Fill Rectangle', word: '0x02FF0000' },
    { address: '0x1F801810', name: 'Rectangle (variable size)', word: '0x60000000' },
  ]);
  assert.deepEqual(psxGpuCommandRows(gpu, 'gp1'), [
    { address: '0x1F801814', name: 'Display Enable', word: '0x03000000' },
  ]);
  assert.deepEqual(psxGpuCommandRows({ commandLog: { gp0: [], gp1: [] } }, 'gp1'), []);
  assert.equal(psxGpuCommandRows(null, 'gp0'), null);
  assert.deepEqual(psxGpuCommandRows({ commandLog: { gp0: [{}] } }, 'gp0'), [{ address: NA, name: NA, word: NA }]);
});

test('round 33 PSX graphics: DMA rows decode DPCR, DICR flags/masks and channels 0-6 with direction and remaining size', () => {
  const channel = (index, name, extra = {}) => ({
    index,
    name,
    madr: 0,
    bcr: 0,
    chcr: 0,
    dpcrEnabled: false,
    start: false,
    direction: 'to-ram',
    directionBit: 0,
    sync: 0,
    syncName: 'burst',
    remainingWords: 0,
    remainingBytes: 0,
    dicrMask: false,
    dicrFlag: false,
    ...extra,
  });
  const channels = ['MDECin', 'MDECout', 'GPU', 'CDROM', 'SPU', 'PIO', 'OTC']
    .map((name, index) => channel(index, name));
  channels[2] = channel(2, 'GPU', {
    madr: 0x12018,
    bcr: 6,
    chcr: 0x01000201,
    dpcrEnabled: true,
    direction: 'from-ram',
    directionBit: 1,
    sync: 1,
    syncName: 'block',
    dicrMask: true,
    dicrFlag: true,
  });
  channels[6] = channel(6, 'OTC', { dpcrEnabled: true, madr: 0xffffff });
  const dma = { dpcr: 0x0f654b21, dicr: 0x84840000, irqLine: true, channels };
  const rows = psxDmaRows(dma);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('DPCR')[1], '0x0F654B21');
  assert.match(byName('DPCR')[2], /channels enabled in DPCR: ch2 \(GPU\), ch6 \(OTC\)/);
  assert.equal(byName('DICR')[1], '0x84840000');
  assert.match(byName('DICR')[2], /timing 0 · master enable set · master flag set · bus error clear/);
  assert.equal(byName('DICR flags')[1], 'channels: ch2 (GPU) · masks: ch2 (GPU)');
  assert.match(byName('DICR flags')[2], /bits 24-30, write 1 to clear/);
  assert.equal(byName('IRQ line')[1], 'asserted');
  assert.equal(rows.length, 4 + 7);
  const gpuRow = byName('DMA2 · GPU');
  assert.equal(gpuRow[1], 'RAM→device · block · 0 words (0 B) · flag yes');
  assert.match(gpuRow[2], /MADR 0x00012018 · BCR 0x00000006 · CHCR 0x01000201 · yes in DPCR · start no · DICR mask yes/);
  const otcRow = byName('DMA6 · OTC');
  assert.equal(otcRow[1], 'device→RAM · burst · 0 words (0 B) · flag no');
  const linkedChannels = channels.map((ch, index) => (index === 2 ? channel(2, 'GPU', { sync: 2, syncName: 'linked list', remainingWords: null, remainingBytes: null, direction: 'from-ram', dicrFlag: true }) : ch));
  const linked = psxDmaRows({ ...dma, dicr: 0xc4c40000, channels: linkedChannels });
  assert.equal(linked.find((row) => row[0] === 'DMA2 · GPU')[1], 'RAM→device · linked list · n/a (linked list) · flag yes');
  assert.equal(linked.find((row) => row[0] === 'DICR flags')[1], 'channels: ch2 (GPU), ch6 (OTC) · masks: ch2 (GPU), ch6 (OTC)');

  const missing = psxDmaRows(null);
  assert.equal(missing.length, 5);
  for (const row of missing) assert.equal(row[1], NA);
  assert.equal(psxDmaRows({ dpcr: 0, dicr: 0, irqLine: false, channels: [] }).find((row) => row[0] === 'DMA channels')[1], NA);
});

test('round 33 PSX graphics: VRAM readout gives halfword address, raw value, RGB555 and mask bit', () => {
  assert.equal(psxVramReadout(0, 0, 0x001f), 'Halfword 0x00000 · x=0, y=0 · raw 0x001F · RGB555 0x001F (R31 G0 B0) · mask bit 0');
  const value = 0x8000 | (1 << 10) | (2 << 5) | 3;
  assert.equal(psxVramReadout(5, 3, value), 'Halfword 0x00C05 · x=5, y=3 · raw 0x8443 · RGB555 0x0443 (R3 G2 B1) · mask bit 1');
  assert.equal(psxVramReadout(null, 0, 0), NA);
  assert.ok(isPsxVram(new Uint16Array(1024 * 512)));
  assert.equal(isPsxVram(new Uint16Array(1024 * 512 - 1)), false);
  assert.equal(isPsxVram(null), false);
});
