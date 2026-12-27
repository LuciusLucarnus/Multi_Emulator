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
  psx3dRows,
  psx3dFrameTable,
  psx3dPolygonTable,
  psx3dHint,
  psxFrameHashRows,
  psx3dCounterTable,
  psx3dHashHistoryTable,
  psx3dOtRows,
  psxHashCompare,
  psxDmaRows,
  psxCdromRows,
  psxMdecRows,
  psxMdecImage,
  psxMdecHint,
  psxMemCardRows,
  psxMemCardSectorTable,
  psxCdDataPathRows,
  psxCdAudioRows,
  psxGteRows,
  psxGteRegisterTable,
  psxGteHint,
  psxTlbRows,
  psxTlbEntryTable,
  psxTlbRegisterRow,
  psxTlbHint,
  psxCacheRows,
  psxCacheTagTable,
  psxCacheHint,
  PSX_GTE_COMMAND_NAMES,
  PSX_GTE_FLAG_BITS,
  psxSpuRows,
  psxSpuVoiceRows,
  psxTimerRows,
  psxInterruptRows,
  psxRewindRows,
  psxRewindSummary,
  psxControllerRows,
  psxControllerPlanRows,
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
      tlb: true,
      regions: [
        { name: 'KUSEG', start: 0x00000000, end: 0x7fffffff, cached: true, mapped: true, physicalBase: 0, mirrorSize: 2 * 1024 * 1024, physicalMask: 0x1fffffff },
        { name: 'KSEG0', start: 0x80000000, end: 0x9fffffff, cached: true, mapped: true, physicalBase: 0, mirrorSize: 2 * 1024 * 1024, physicalMask: 0x1fffffff },
        { name: 'KSEG1', start: 0xa0000000, end: 0xbfffffff, cached: false, mapped: true, physicalBase: 0, mirrorSize: 2 * 1024 * 1024, physicalMask: 0x1fffffff },
        { name: 'KSEG2', start: 0xc0000000, end: 0xffffffff, cached: true, mapped: true, tlb: true, physicalBase: null, mirrorSize: 0, physicalMask: 0x1fffffff },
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

test('round 32/38 PSX graphics: memory rows show KUSEG via TLB model, KSEG0/KSEG1 direct and KSEG2 via TLB', () => {
  const rows = psxMemoryRows(makeGfx());
  assert.deepEqual(rows.map((row) => row[0]), ['KUSEG', 'KSEG0', 'KSEG1', 'KSEG2']);
  assert.equal(rows[0][1], '0x00000000–0x7FFFFFFF');
  assert.match(rows[0][2], /^cached · translated through the TLB model/);
  assert.match(rows[0][2], /real PS1 has no TLB/);
  assert.equal(rows[1][1], '0x80000000–0x9FFFFFFF');
  assert.match(rows[1][2], /^cached · cached kernel window/);
  assert.equal(rows[2][1], '0xA0000000–0xBFFFFFFF');
  assert.match(rows[2][2], /^uncached · uncached kernel window/);
  assert.equal(rows[3][1], '0xC0000000–0xFFFFFFFF');
  assert.match(rows[3][2], /^cached · KSEG2 translates through the TLB/);
  assert.match(rows[3][2], /Cache-Control window/);
  assert.match(rows[3][2], /real PlayStation 1 has no TLB/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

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

test('round 35/36/37/38 PSX graphics: system rows show TLB/cache models and GPU/DMA/timers/INTC/SIO/CD-ROM/SPU/GTE as present and only BIOS/HLE as ℹ missing', () => {
  const rows = psxSystemRows(makeGfx());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Core')[1], 'R3000A · TLB (model) · cache · GTE (COP2) · GPU · DMA · timers · INTC · SIO · CD-ROM · SPU · MDEC · Memory Card');
  assert.match(byName('Core')[2], /TLB model \(64 entries, 4 KiB–16 MiB/);
  assert.match(byName('Core')[2], /cache model \(256 I-cache tags/);
  assert.match(byName('Core')[2], /GTE\/COP2 \(32 data and 32 control registers, all 22 commands, UNR divide, FLAG\/saturation, cycle count per command\)/);
  assert.match(byName('Core')[2], /SPU \(24 ADPCM voices, ADSR, key on\/off, loop\/ENDX, noise LFSR, pitch modulation, reverb with 10 presets, transfer FIFO, IRQ9, 44\.1 kHz stereo output, CD input with AVOL\/AVOLR 0x0080 = 100 %\)/);
  assert.match(byName('Core')[2], /GPU \(1 MiB VRAM/);
  assert.match(byName('Core')[2], /DMA controller \(channels 2 GPU, 3 CD-ROM, 4 SPU and 6 OTC\)/);
  assert.match(byName('Core')[2], /CD-ROM controller \(HSTS\/index, result\/parameter\/data FIFOs, HINTMSK\/HINTSTS, command set with sector pipeline, 8-sector read-ahead ring, EDC\/ECC and subchannel-Q verification, XA-ADPCM\/CD-DA decoder with 4-tap Gaussian resampling, audio queue, Mute\/Demute, ATV matrix\)/);
  assert.match(byName('Core')[2], /three root counters\/timers/);
  assert.match(byName('Core')[2], /INTC \(I_STAT\/I_MASK/);
  assert.match(byName('Core')[2], /DigitalPad and SIO0/);
  assert.match(byName('Core')[2], /CD-ROM controller \(HSTS\/index/);
  assert.match(byName('Program')[1], /^@0x80010000 · 47 words · 188 B · ROM 469 B · #ABCD1234$/);
  assert.match(byName('Program')[2], /PolyCore PSX hex/);
  assert.match(byName('Program')[2], /no BIOS loaded/);
  assert.equal(byName('CD image')[1], NA);
  assert.match(byName('CD image')[2], /No CD test image is loaded in the core right now/);
  assert.match(byName('CD image')[2], /R41 90 sectors, R48\/R49 24 sectors each/);
  assert.equal(byName('Model limits')[1], 'ℹ BIOS/HLE missing');
  for (const term of ['SPU', 'GTE', 'TLB model', 'Cache model', 'BIOS/HLE']) {
    assert.ok(byName('Model limits')[2].includes(term), `desc names ${term}`);
  }
  for (const rowName of ['TLB (model)', 'Cache (model)', 'Address mapping']) {
    const row = byName(rowName);
    assert.ok(row, `${rowName} row present`);
    assert.doesNotMatch(row[1] + row[2], /⚠/);
  }
  assert.match(byName('TLB (model)')[1], /real PS1 has no TLB/);
  assert.match(byName('TLB (model)')[2], /real PlayStation 1 has no TLB/);
  assert.match(byName('Cache (model)')[1], /256 I-cache tags · BCC · IsC/);
  assert.match(byName('Address mapping')[1], /virtual → physical → region \(RAM, Scratchpad, I\/O, BIOS, Expansion\)/);
  const gteRow = byName('GTE');
  assert.ok(gteRow, 'GTE info row present');
  assert.match(gteRow[1], /present · GTE→GPU 3D chain \(3d-\*\.hex\)/);
  for (const term of ['GTE (COP2)', '32 data and 32 control registers', 'all 22 official commands', 'UNR/Newton-Raphson divide', 'FLAG/saturation', 'cycle count per command', 'GTE→GPU 3D chain since round 45', '3d-*.hex programs project with RTPT/RTPS', 'filter with NCLIP', 'draw GP0 polygons', '3D model values', 'test camera H=128, TRZ=128', 'H/SZ3 overflow rule', 'SZ3→OT slot convention 15 - min(15, SZ3>>5)', 'own 8×8 texture/CLUT pattern', 'The core supplies the frame hash, GPU counters and OT tracker since round 46', 'note, not an error', 'synchronous execution in one CPU step', 'registers 15/28/29 read 0', 'register 31 reads the last command cycles', 'LZCR via readLzcr()']) {
    assert.ok(gteRow[2].includes(term), `GTE row names ${term}`);
  }
  assert.doesNotMatch(gteRow[1] + gteRow[2], /⚠/);
  assert.ok(byName('Model limits')[2].includes('GTE: see the GTE row; the GTE→GPU 3D chain (3d-*.hex) draws through GP0 and the GPU tab shows the observed polygons and NCLIP results plus the Round 46 core values (frame hash, counters, OT tracker; note, not an error).'));
  for (const term of ['SPU model values (info, not an error)', '768 CPU cycles per 44.1 kHz stereo sample', '512-entry Gaussian interpolation table', '39-tap FIR/20-tap upsampler reverb coefficients with 10 presets', 'transfer FIFO 32 CPU cycles/halfword', 'CD-DA/XA from the CD-ROM decoder are mixed when SPUCNT bit 0 is set (AVOL/AVOLR 0x0080 = 100 %, capture buffers get the CD input before AVOL)', 'external audio (BVOLL/BVOLR) stays silent', 'DMA channel 4 (SPU) is timed (4 cycles/word, 16 cycles block overhead, 2 cycles per CPU bus conflict; model values)', 'DMA channel 3 (CD-ROM) copies the CD FIFO to RAM', 'reverb IRQs are not modelled']) {
    assert.ok(byName('Model limits')[2].includes(term), `SPU model info names ${term}`);
  }
  for (const term of ['CD-ROM model values', 'timings 120/240/300/600 CPU cycles', 'fixed Test-20h answer 99h,02h,01h,C3h', 'XA-ADPCM (18 sound groups, 4 filter pairs, mono/stereo, 37.8/18.9 kHz, 4 bit; 8 bit is a model path, 4-tap Gaussian resampling with the SPU 512-entry table instead of the 25-point zigzag, emphasis is detected but not filtered)', 'CDDA (588 stereo frames per sector, 44.1 kHz) are decoded and mixed', 'Mute/Demute and the ATV matrix (80h = 100 %) work', 'EDC (CRC-32 0xD8018001) and ECC (Reed-Solomon GF 0x11D, P/Q) are checked for Mode 1 and Form 1 (Form 2 only 4-byte EDC)', 'subchannel Q is synthesised from track/LBA (no raw P-W subchannel)', '8-sector ring prefetches with overrun/flush counters and BFRD reloads the data view', 'DMA channel 3 (CD-ROM) copies the CD FIFO to RAM', 'the frontend loads the R41/R48/R49 test images from tests/psx/images/ and runs the twelve CD programs']) {
    assert.ok(byName('Model limits')[2].includes(term), `CD-ROM model info names ${term}`);
  }
  for (const term of ['video clock divided by N', '10/8/7/5/4 for 256/320/368/512/640 px', '2154 CPU cycles', 'pulse width 2 timer ticks', '100 CPU cycles']) {
    assert.ok(byName('Model limits')[2].includes(term), `timer assumptions name ${term}`);
  }
  assert.doesNotMatch(byName('Model limits')[1], /GTE|SPU|CD-ROM|GPU|DMA|timer|INTC|controller|SIO|TLB|cache/i, 'GTE, SPU, CD-ROM, GPU, DMA, timer, INTC, controller, SIO, TLB and cache are no longer listed as missing');
  assert.match(byName('Model limits')[1], /^ℹ /);
  assert.match(byName('Model limits')[2], /not errors/);
  assert.match(byName('Model limits')[2], /info, not an error/);
  assert.equal(byName('BIOS/HLE / EXE')[1], 'ℹ BIOS/HLE and EXE not supported');
  assert.match(byName('BIOS/HLE / EXE')[2], /^ℹ No BIOS\/HLE, no PS-X EXE or ELF/);
  assert.match(byName('BIOS/HLE / EXE')[2], /raw 2352-byte CD test images from tests\/psx\/images\/ \(R41 90 sectors, R48\/R49 24 sectors\)/);
  assert.match(byName('BIOS/HLE / EXE')[2], /R41, R48 and R49 CD programs run in the frontend with these images/);
  assert.match(byName('BIOS/HLE / EXE')[2], /image stays external to the save state/);
  assert.equal(byName('Save state')[1], NA);
  assert.match(byName('Input')[1], /keyboard · Gamepad API · DigitalPad 5A41/);
  assert.match(byName('Input')[2], /Select/);
  const joined = rows.flat().join(' ');
  assert.doesNotMatch(joined, /⚠/);

  const missing = psxSystemRows(null);
  assert.equal(missing.find((row) => row[0] === 'Program')[1], NA);
  assert.match(missing.find((row) => row[0] === 'Program')[2], /Plain-text test program \(not available\)/);
  assert.equal(missing.find((row) => row[0] === 'CD image')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Save state')[1], NA);
  assert.match(missing.find((row) => row[0] === 'Model limits')[1], /^ℹ BIOS\/HLE missing$/);
  assert.equal(missing.find((row) => row[0] === 'GTE')[1], 'present · GTE→GPU 3D chain (3d-*.hex)');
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

test('round 34 PSX graphics: timer rows show counter, target, mode bits, flags, clock source and IRQ state for all three timers', () => {
  const timers = {
    channels: [
      { index: 0, counter: 0x1234, target: 0x2000, mode: 0x0c58, modeBits: 0x0058, intf: true, equf: true, ovff: false, clock: 'system', irqRequest: false, irqActive: true, irqEnabled: true },
      { index: 1, counter: 0x0001, target: 0x0010, mode: 0x0918, modeBits: 0x0118, intf: false, equf: false, ovff: true, irqRequest: true, irqActive: false, irqEnabled: false },
      { index: 2, counter: 0x0015, target: 0x003c, mode: 0x0c58, modeBits: 0x0240, intf: true, equf: true, ovff: false, irqRequest: false, irqActive: false, irqEnabled: false },
    ],
    irqLine: false,
    ignored8BitWrites: 0,
  };
  const rows = psxTimerRows(timers);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.deepEqual(rows.map((row) => row[0]), ['Timer 0', 'Timer 1', 'Timer 2']);
  assert.equal(byName('Timer 0')[1], 'counter 0x1234 · target 0x2000 · IRQ active yes');
  for (const part of ['MODE 0x0C58', 'Sync off', 'Reset yes', 'Compare yes', 'Overflow no', 'Repeat yes', 'Toggle no', 'Clock source system clock', 'INTF 1 (no IRQ)', 'EQUF yes', 'OVFF no', 'IRQ request no', 'I_STAT source yes', 'I_MASK yes']) {
    assert.ok(byName('Timer 0')[2].includes(part), `Timer 0 desc has ${part}`);
  }
  // Timer 1 derives HBlank from EXTC bit 8; Timer 2 derives system/8 from PSCL bit 9.
  assert.match(byName('Timer 1')[2], /Clock source HBlank \(every 2154 CPU cycles\)/);
  assert.match(byName('Timer 1')[2], /INTF 0 \(IRQ\)/);
  assert.match(byName('Timer 1')[2], /OVFF yes/);
  assert.match(byName('Timer 2')[2], /Clock source system clock \/ 8/);
  assert.equal(byName('Timer 2')[1], 'counter 0x0015 · target 0x003C · IRQ active no');

  // Sync on, dotclock, stopped and toggle/overflow bits are decoded from modeBits.
  const derived = psxTimerRows({ channels: [
    { index: 0, counter: 0, target: 0xffff, modeBits: 0x01a1, intf: false, equf: false, ovff: false, irqActive: false, irqRequest: true, irqEnabled: false },
    { index: 1, counter: 0, target: 0, modeBits: 0x0000, intf: true, equf: false, ovff: false },
    { index: 2, counter: 0, target: 0, modeBits: 0x02c7, intf: true, equf: false, ovff: false },
  ] });
  assert.match(derived[0][2], /Sync on \(GATM mode 0\)/);
  assert.match(derived[0][2], /Toggle yes/);
  assert.match(derived[0][2], /Overflow yes/);
  assert.match(derived[0][2], /Clock source dotclock \(video clock \/ N: N = 10\/8\/7\/5\/4 for 256\/320\/368\/512\/640 px\)/);
  assert.match(derived[2][2], /Sync on \(GATM mode 3\)/);
  assert.match(derived[2][2], /Clock source stopped \(sync gate\)/);

  const missing = psxTimerRows(null);
  assert.equal(missing.length, 3);
  assert.ok(missing.every((row) => row[1] === NA));
  assert.match(missing[0][2], /does not provide PSX timer state/);
  const missingDe = psxTimerRows({ channels: [] }, 'de');
  assert.ok(missingDe.every((row) => row[1] === 'nicht verfügbar'));
  assert.equal(psxTimerRows({ channels: [{ index: 0, counter: 1, target: 2 }] })[1][1], NA);
});

test('round 34 PSX graphics: interrupt rows list I_STAT/I_MASK bits, IRQ line and last accepted exception', () => {
  const interrupts = {
    iStat: 0x000000c8,
    iMask: 0x000000c0,
    irqLine: true,
    irqEdges: 3,
    causeIp2: true,
    cpuIec: true,
    cpuIm2: true,
    lastException: { code: 0, epc: 0x80000200, bd: false, bt: false, vector: 0x80000080, badVaddr: null, instruction: null },
  };
  const rows = psxInterruptRows(interrupts);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(rows.length, 4 + 4 + 11);
  assert.equal(byName('I_STAT')[1], '0x000000C8');
  assert.equal(byName('I_MASK')[1], '0x000000C0');
  assert.equal(byName('IRQ line to CPU')[1], 'asserted');
  assert.match(byName('IRQ line to CPU')[2], /Cause\.IP2 \(IP2 set\)/);
  assert.match(byName('IRQ line to CPU')[2], /Status\.IEc \(yes\) and Status\.IM2 \(yes\)/);
  assert.equal(byName('Last exception')[1], 'Interrupt (0) · EPC 0x80000200');
  assert.match(byName('Last exception')[2], /BD no · BT no · vector 0x80000080 · BadVAddr not available/);
  assert.equal(byName('Service order')[1], NA);
  assert.equal(byName('Pending masks (I_STAT / I_MASK)')[1], 'I_STAT c8h · I_MASK c0h');
  assert.equal(byName('Pending sources')[1], NA);
  assert.equal(byName('Next IRQ')[1], 'none pending');
  assert.deepEqual(rows.slice(8).map((row) => row[0]), [
    'Bit 0 · VBLANK', 'Bit 1 · GPU', 'Bit 2 · CDROM', 'Bit 3 · DMA', 'Bit 4 · TIMER0', 'Bit 5 · TIMER1',
    'Bit 6 · TIMER2', 'Bit 7 · PAD', 'Bit 8 · SIO', 'Bit 9 · SPU', 'Bit 10 · PIO',
  ]);
  assert.equal(byName('Bit 6 · TIMER2')[1], 'I_STAT set · I_MASK set · line active');
  assert.equal(byName('Bit 7 · PAD')[1], 'I_STAT set · I_MASK set · line active');
  assert.equal(byName('Bit 3 · DMA')[1], 'I_STAT set · I_MASK not set · line inactive');
  assert.equal(byName('Bit 0 · VBLANK')[1], 'I_STAT not set · I_MASK not set · line inactive');
  assert.match(byName('Bit 3 · DMA')[2], /masked in I_MASK/);
  assert.equal(byName('Bit 10 · PIO')[1], 'I_STAT not set · I_MASK not set · line inactive');

  // Explicit source entries win; a null lastException means none since reset.
  const explicit = psxInterruptRows({
    iStat: 0x73, iMask: 0x73, irqLine: true, causeIp2: true, cpuIec: true, cpuIm2: true,
    priorityOrder: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    pendingMasked: [0, 1, 4, 5, 6], pendingUnmasked: [0, 1, 4, 5, 6],
    nextSource: 0, nextSourceName: 'VBLANK',
    programLog: { order: [0, 1, 4, 5, 6], pendingMasks: [0x73, 0x72, 0x70, 0x60, 0x40] },
    sources: [{ bit: 4, name: 'TIMER0', status: true, mask: true, active: true }],
    lastException: null,
  });
  assert.equal(explicit.find((row) => row[0] === 'IRQ line to CPU')[1], 'asserted');
  assert.equal(explicit.find((row) => row[0] === 'Service order')[1], '[0, 1, 4, 5, 6]');
  assert.equal(explicit.find((row) => row[0] === 'Pending masks (I_STAT / I_MASK)')[1], '[73h, 72h, 70h, 60h, 40h]');
  assert.match(explicit.find((row) => row[0] === 'Pending masks (I_STAT / I_MASK)')[2], /dbg-irq\.hex program log/);
  assert.equal(explicit.find((row) => row[0] === 'Pending sources')[1], 'masked [0, 1, 4, 5, 6] · unmasked [0, 1, 4, 5, 6]');
  assert.equal(explicit.find((row) => row[0] === 'Next IRQ')[1], 'Bit 0 · VBLANK');
  assert.equal(explicit.find((row) => row[0] === 'Bit 4 · TIMER0')[1], 'I_STAT set · I_MASK set · line active');
  assert.equal(explicit.find((row) => row[0] === 'Last exception')[1], 'none');
  assert.match(explicit.find((row) => row[0] === 'Last exception')[2], /No exception taken since reset/);

  const missing = psxInterruptRows(null);
  assert.equal(missing.length, 19);
  assert.ok(missing.slice(0, 8).every((row) => row[1] === NA));
  assert.ok(missing.slice(8).every((row) => row[1] === 'I_STAT not available · I_MASK not available · line not available'));
  assert.equal(psxInterruptRows(null, 'de')[0][1], 'nicht verfügbar');
  assert.equal(psxInterruptRows(null, 'de')[8][1], 'I_STAT nicht verfügbar · I_MASK nicht verfügbar · line nicht verfügbar');
  // Live R41 values without a program log: current I_STAT/I_MASK and next IRQ.
  const live = psxInterruptRows({ iStat: 0x48, iMask: 0x40, irqLine: true, causeIp2: true, cpuIec: true, cpuIm2: true, priorityOrder: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], pendingMasked: [6], pendingUnmasked: [3, 6], nextSource: 6, nextSourceName: 'TIMER2', sources: [], lastException: null }, 'de');
  assert.equal(live.find((row) => row[0] === 'Service order')[1], '[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]');
  assert.equal(live.find((row) => row[0] === 'Pending masks (I_STAT / I_MASK)')[1], 'I_STAT 48h · I_MASK 40h');
  assert.match(live.find((row) => row[0] === 'Pending masks (I_STAT / I_MASK)')[2], /Pending masked \[6\]/);
  assert.equal(live.find((row) => row[0] === 'Pending sources')[1], 'masked [6] · unmasked [3, 6]');
  assert.equal(live.find((row) => row[0] === 'Next IRQ')[1], 'Bit 6 · TIMER2');
});

test('round 34 PSX graphics: controller rows show JOY_MODE/BAUD/CTRL/STAT, RX FIFO, Select, pressed buttons and not available fields', () => {
  const controller = {
    mode: 0x000d, baud: 0x0088, ctrl: 0x1001, stat: 0x0005, select: false, port: 0,
    txEnable: true, rxEnable: false, ackIrqEnable: true, dsr: false, irqFlag: false,
    rxFifo: [0x41, 0x5a], rxFifoCapacity: 8, pending: null,
    transfers: 5, ignoredTransfers: 1, acks: 4, bytesWritten: 5,
    lastExchange: { sent: 0x42, port: 0, response: 0x41, ack: true, addressed: true },
    pad: { present: true, id: 0x5a41, buttons: 0xfff6, pressedMask: 0x0009, pressedButtons: ['Select', 'Start'], state: 0, selected: false, addressed: true, sessions: 1 },
  };
  const rows = psxControllerRows(controller);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.deepEqual(rows.map((row) => row[0]), [
    'JOY_MODE', 'BAUD', 'CTRL', 'STAT', 'Select', 'RX FIFO', 'Pressed buttons', 'Digital pad',
    'Last exchange', 'Counters', 'Unavailable hardware',
  ]);
  assert.equal(byName('JOY_MODE')[1], '0x000D');
  assert.match(byName('JOY_MODE')[2], /CPOL clear/);
  assert.equal(byName('BAUD')[1], '0x0088');
  assert.equal(byName('CTRL')[1], '0x1001');
  assert.match(byName('CTRL')[2], /TXEN yes · Select no · RXEN no · ACK IRQ enable yes · port 1/);
  assert.equal(byName('STAT')[1], '0x0005');
  assert.match(byName('STAT')[2], /TX ready, TX empty/);
  assert.match(byName('STAT')[2], /bits 11-31 baud timer not available/);
  assert.equal(byName('Select')[1], 'inactive (high)');
  assert.equal(byName('RX FIFO')[1], '2 bytes · 0x41 0x5A · 2/8');
  assert.equal(byName('Pressed buttons')[1], 'Select, Start');
  assert.match(byName('Pressed buttons')[2], /Active-low pad mask 0xFFF6 · pressed mask 0x0009 · Select yes · L3 no/);
  assert.match(byName('Pressed buttons')[2], /Start yes/);
  assert.match(byName('Digital pad')[1], /present · ID 5A41/);
  assert.match(byName('Last exchange')[1], /^sent 0x42 → 0x41 · ACK yes · addressed$/);
  assert.equal(byName('Counters')[1], 'transfers 5 · ignored 1 · ACKs 4');
  assert.equal(byName('Unavailable hardware')[1], NA);
  assert.match(byName('Unavailable hardware')[2], /analog pad pressure, multitap, rumble/);
  assert.match(byName('Unavailable hardware')[2], /128 KiB memory card on port 1 \(port 2 empty, FFh without \/ACK; see the Memory Card tab\)/);
  assert.match(byName('Unavailable hardware')[2], /SIO1 are not available/);

  const active = psxControllerRows({
    ...controller,
    select: true,
    ctrl: 0x0003,
    rxFifo: [],
    pad: { ...controller.pad, buttons: 0xffff, pressedMask: 0, pressedButtons: [] },
    lastExchange: null,
  });
  assert.equal(active.find((row) => row[0] === 'Select')[1], 'active (low)');
  assert.equal(active.find((row) => row[0] === 'RX FIFO')[1], 'empty · 0/8');
  assert.equal(active.find((row) => row[0] === 'Pressed buttons')[1], 'none');
  assert.equal(active.find((row) => row[0] === 'Last exchange')[1], 'none');

  const missing = psxControllerRows(null);
  assert.equal(missing.length, 11);
  assert.ok(missing.every((row) => row[1] === NA));
  const missingDe = psxControllerRows(null, 'de');
  assert.ok(missingDe.every((row) => row[1] === 'nicht verfügbar'));
  assert.match(missingDe.find((row) => row[0] === 'Unavailable hardware')[2], /nicht verfügbar/);
  assert.equal(psxControllerRows({ mode: 0x000d }, 'de').find((row) => row[0] === 'BAUD')[1], 'nicht verfügbar');
});

test('round 34 PSX graphics: controller binding plan exists in DE and EN and names keys, gamepad API and Select gate', () => {
  const de = psxControllerPlanRows('de');
  const en = psxControllerPlanRows('en');
  assert.equal(de.length, 5);
  assert.equal(en.length, 5);
  assert.deepEqual(de.map((row) => row[0]), ['Steuerkreuz', 'Start / Select', 'Gesichtstasten', 'Gamepad', 'Select-Gate']);
  assert.deepEqual(en.map((row) => row[0]), ['D-pad', 'Start / Select', 'Face buttons', 'Gamepad', 'Select gate']);
  const deText = de.flat().join(' ');
  for (const term of ['Pfeiltasten oder WASD', 'Enter / Leertaste', 'X = Kreuz', 'O = Kreis', 'V = Viereck', 'T = Dreieck', 'Gamepad', 'Gamepad-API', 'Select (JOY_CTRL.1)']) {
    assert.ok(deText.includes(term), `DE plan names ${term}`);
  }
  const enText = en.flat().join(' ');
  for (const term of ['Arrow keys or WASD', 'Enter / Space', 'Cross', 'Circle', 'Square', 'Triangle', 'Gamepad API', 'JOY_CTRL.1', 'Select gate']) {
    assert.ok(enText.includes(term), `EN plan names ${term}`);
  }
  assert.match(en.find((row) => row[0] === 'Gamepad')[1], /A\/B\/X\/Y = Cross\/Circle\/Square\/Triangle/);
  assert.match(en.find((row) => row[0] === 'Gamepad')[2], /buttons 0–3 = A\/B\/X\/Y, 8 = Back\/Select, 9 = Start, 12–15 = D-pad/);
  assert.equal(psxControllerPlanRows().map((row) => row[0])[0], 'D-pad');
});

// ---- Round 35: CD-ROM tab -----------------------------------------------------

function makeCdrom(overrides = {}) {
  return {
    imageLoaded: false,
    index: 0,
    hsts: 0x18,
    irqMask: 0,
    irqType: 0,
    irqName: 'None',
    irqLine: false,
    delayedResponses: [],
    lastEvent: null,
    responseHistory: [],
    paramFifo: [],
    paramFifoCapacity: 16,
    resultFifo: [],
    resultReadPos: 0,
    dataFifo: null,
    pendingData: null,
    commands: [],
    lastCommand: null,
    sector: null,
    status: 0,
    motorOn: false,
    shellOpen: false,
    reading: false,
    readingAudio: false,
    cddaPlayback: false,
    paused: false,
    seeking: null,
    mode: 0,
    audioMuted: false,
    filterFile: 0,
    filterChannel: 0,
    setlocLba: 0,
    positionLba: 0,
    lastDeliveredLba: null,
    lastMessage: '',
    counters: {
      commands: 0, commandWrites: 0, responses: 0, sectorsDelivered: 0, sectorsFiltered: 0,
      xaAdpcmStubSectors: 0, audioStubStarts: 0, dataBytesRead: 0, ignoredBusyWrites: 0, unknownCommands: 0,
    },
    ...overrides,
  };
}

test('round 35 PSX graphics: CD-ROM rows show index/HSTS, IRQ flags, FIFOs, commands and not available fields', () => {
  const rows = psxCdromRows(makeCdrom());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Index / HSTS')[1], 'bank 0 · HSTS 0x18');
  assert.match(byName('Index / HSTS')[2], /ADPBUSY clear · PRMEMPT set · PRMWRDY set · RSLRRDY clear · DRQSTS clear · BUSYSTS clear/);
  assert.match(byName('Index / HSTS')[2], /writes only store bits 0-1/);
  assert.equal(byName('IRQ flags')[1], 'HINTSTS 0 · None · HINTMSK 0x00 · IRQ line clear');
  assert.match(byName('IRQ flags')[2], /0 None, 1 DataReady, 2 Complete, 3 Acknowledge, 4 DataEnd, 5 Error/);
  assert.match(byName('IRQ flags')[2], /INTC source 2 \(CDROM\)/);
  assert.equal(byName('Pending responses')[1], 'none');
  assert.equal(byName('Last response')[1], 'none');
  assert.equal(byName('Parameter FIFO')[1], 'empty · 0/16');
  assert.equal(byName('Response FIFO')[1], 'empty · 0/16');
  assert.match(byName('Response FIFO')[2], /Read position 0 · unread 0/);
  assert.equal(byName('Data FIFO')[1], 'empty');
  assert.equal(byName('Commands')[1], 'none');
  assert.equal(byName('Sector header')[1], NA);
  assert.equal(byName('Sector subheader')[1], NA);
  assert.equal(byName('Sector')[1], 'none');
  assert.equal(byName('Disc image')[1], 'none loaded');
  assert.match(byName('Disc image')[2], /No CD image is loaded right now/);
  assert.match(byName('Disc image')[2], /polycore-r41-cd\.img/);
  assert.match(byName('Disc image')[2], /polycore-r48-cd\.img/);
  assert.match(byName('Disc image')[2], /polycore-r49-cd\.img/);
  assert.match(byName('Disc image')[2], /automatically when an R41\/R48\/R49 program starts/);
  assert.equal(byName('Status')[1], 'motor off · shell closed · not reading · not seeking');
  assert.equal(byName('Counters')[1], 'commands 0 · command writes 0 · responses 0 · sectors 0');
  assert.equal(byName('Last message')[1], 'none');
  assert.equal(byName('Unavailable')[1], NA);
  const joined = rows.flat().join(' ');
  assert.match(joined, /Not available in this model:/);
  assert.doesNotMatch(joined, /⚠/);

  // Live-like state: non-empty FIFOs, commands, IRQ flags and a data sector.
  const live = makeCdrom({
    hsts: 0x50,
    irqType: 3,
    irqName: 'Acknowledge',
    irqMask: 0x08,
    irqLine: true,
    delayedResponses: [{ at: 1000, type: 2, name: 'Complete', kind: 'initComplete' }],
    lastEvent: { type: 3, name: 'Acknowledge', bytes: [0x02], stage: 'ack', command: 'Init', sectorLba: null },
    paramFifo: [0x00, 0x02],
    resultFifo: [0x02, 0x00, 0x20, 0x00, 0x53],
    resultReadPos: 2,
    commands: [
      { command: 0x0a, name: 'Init', params: [] },
      { command: 0x0f, name: 'Getparam', params: [] },
      { command: 0x0e, name: 'Setmode', params: [0x20] },
    ],
    status: 0x22,
    motorOn: true,
    reading: true,
    mode: 0x20,
    filterFile: 3,
    filterChannel: 2,
    lastMessage: 'model note',
    sector: {
      kind: 'data', lba: 2, trackNumber: 1, mode: 2, form: 1, file: 1, channel: 1, submode: 0x08,
      codingInfo: 0x00, header: [0x00, 0x02, 0x02, 0x02], headerBcd: { minute: 0, second: 2, frame: 2 },
      headerMsf: { minute: 0, second: 2, frame: 2 }, subheader: [0x01, 0x01, 0x08, 0x00],
      viewName: 'whole-2340', size: 2340, idError: false,
    },
    counters: {
      commands: 3, commandWrites: 3, responses: 4, sectorsDelivered: 1, sectorsFiltered: 0,
      xaAdpcmStubSectors: 0, audioStubStarts: 0, dataBytesRead: 64, ignoredBusyWrites: 1, unknownCommands: 0,
    },
  });
  const liveRows = psxCdromRows(live);
  const l = (name) => liveRows.find((row) => row[0] === name);
  assert.equal(l('Index / HSTS')[1], 'bank 0 · HSTS 0x50');
  assert.match(l('Index / HSTS')[2], /PRMEMPT clear · PRMWRDY set · RSLRRDY clear · DRQSTS set · BUSYSTS clear/);
  assert.equal(l('IRQ flags')[1], 'HINTSTS 3 · Acknowledge · HINTMSK 0x08 · IRQ line asserted');
  assert.equal(l('Pending responses')[1], 'Complete (initComplete)');
  assert.equal(l('Last response')[1], 'Acknowledge · 0x02 · Init');
  assert.equal(l('Parameter FIFO')[1], '2 bytes · 0x00 0x02 · 2/16');
  assert.equal(l('Response FIFO')[1], '5 bytes · 0x02 0x00 0x20 0x00 0x53 · 5/16');
  assert.match(l('Response FIFO')[2], /Read position 2 · unread 3/);
  assert.equal(l('Commands')[1], '3 sent · last Setmode');
  assert.equal(l('Command 1 · Init')[1], '0x0A');
  assert.equal(l('Command 3 · Setmode')[2], 'Parameters: 0x20');
  assert.equal(l('Sector header')[1], '0x00 0x02 0x02 0x02 · mode 2 · MSF 00:02:02');
  assert.equal(l('Sector subheader')[1], '0x01 0x01 0x08 0x00 · file 1 · channel 1 · submode 0x08 · coding 0x00');
  assert.match(l('Sector subheader')[2], /Submode bits: Data · Form 1/);
  assert.equal(l('Sector')[1], 'LBA 2 · track 1 · Mode 2 · Form 1 · view whole-2340 · 2340 B');
  assert.match(l('Sector')[2], /IdError clear/);
  assert.equal(l('Status')[1], 'motor on · shell closed · reading · not seeking');
  assert.match(l('Status')[2], /Mode 0x20 · filter file 3 \/ channel 2/);
  assert.equal(l('Position')[1], 'SETLOC LBA 0 · position LBA 0 · last delivered LBA not available');
  assert.equal(l('Counters')[1], 'commands 3 · command writes 3 · responses 4 · sectors 1');
  assert.match(l('Counters')[2], /data bytes read 64 · ignored busy writes 1/);
  assert.equal(l('Last message')[1], 'model note');

  // Data FIFO preview with unread bytes, overread and pending data.
  const dataRows = psxCdromRows(makeCdrom({
    dataFifo: { size: 2048, position: 2046, viewName: 'data-2048', sectorLba: 0, nextBytes: [0xfe, 0xff] },
  }));
  assert.equal(dataRows.find((row) => row[0] === 'Data FIFO')[1], 'active · 2046/2048 B · next 0xFE 0xFF');
  const overread = psxCdromRows(makeCdrom({ dataFifo: { size: 2048, position: 2048, viewName: 'data-2048', sectorLba: 0, nextBytes: [] } }));
  assert.equal(overread.find((row) => row[0] === 'Data FIFO')[1], 'active · 2048/2048 B · no bytes left (overread)');
  const pending = psxCdromRows(makeCdrom({ pendingData: { size: 2340, sectorLba: 2, viewName: 'whole-2340' } }));
  assert.equal(pending.find((row) => row[0] === 'Data FIFO')[1], 'not started · 2340 B pending');
  // Audio sector: no header/subheader invented.
  const audio = psxCdromRows(makeCdrom({ sector: { kind: 'audio', lba: 80, trackNumber: 2 } }));
  assert.equal(audio.find((row) => row[0] === 'Sector header')[1], NA);
  assert.equal(audio.find((row) => row[0] === 'Sector subheader')[1], NA);
  assert.match(audio.find((row) => row[0] === 'Sector')[1], /audio track 2/);
});

test('round 35 PSX graphics: CD-ROM rows read "nicht verfügbar" on German when the core provides nothing', () => {
  const missing = psxCdromRows(null);
  assert.equal(missing.find((row) => row[0] === 'Index / HSTS')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'IRQ flags')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Parameter FIFO')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Response FIFO')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Data FIFO')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Commands')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Sector header')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Sector subheader')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Sector')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Status')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Position')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Disc image')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Counters')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Last message')[1], NA);
  assert.equal(missing.find((row) => row[0] === 'Unavailable')[1], NA);
  const de = psxCdromRows(null, 'de');
  assert.ok(de.every((row) => row[1] === 'nicht verfügbar'));
  const dePartial = psxCdromRows({}, 'de');
  assert.equal(dePartial.find((row) => row[0] === 'Index / HSTS')[1], 'nicht verfügbar');
  assert.equal(dePartial.find((row) => row[0] === 'Disc image')[1], 'nicht verfügbar');
  assert.match(dePartial.find((row) => row[0] === 'Unavailable')[2], /nicht verfügbar/);
  const deLive = psxCdromRows(makeCdrom({ commands: [{ command: 0x01, name: 'Getstat/Nop', params: [] }] }), 'de');
  assert.equal(deLive.find((row) => row[0] === 'Sector header')[1], 'nicht verfügbar');
  assert.equal(deLive.find((row) => row[0] === 'Index / HSTS')[1], 'bank 0 · HSTS 0x18');
});

test('round 36 PSX graphics: SPU rows decode control, status, transfer, main volume, reverb, IRQ, noise and audio', () => {
  const voices = Array.from({ length: 24 }, (_, i) => ({ index: i, active: i < 2 }));
  const spu = {
    voiceCount: 24,
    sampleRate: 44100,
    cyclesPerSample: 768,
    control: 0xcde0,
    status: 0x07e0,
    enabled: true,
    unmuted: true,
    reverbMasterEnable: true,
    irq9Enable: true,
    transferMode: 2,
    transferModeName: 'DMAwrite',
    transferAddressReg: 0x0400,
    transferAddress: 0x2000,
    transferControl: 0x0001,
    transferFifo: [0x1234, 0xabcd],
    transferFifoCapacity: 32,
    transferBusy: true,
    dmaRequest: true,
    dmaReadRequest: true,
    dmaWriteRequest: true,
    fifoOverflowCount: 8,
    ignoredDataWrites: 2,
    ignoredRegisterWrites: 1,
    ignored8BitWrites: 3,
    mainVolumeRegisters: [0x3fff, 0x3fff],
    mainVolumes: [0x7ffe, 0x7ffe],
    reverbOutVolumes: [0x4000, 0x4000],
    reverbPreset: 'Hall',
    reverbMBase: 0xea44,
    reverbBaseByteAddress: 0x75220,
    reverbWorkAreaSize: 0xade0,
    reverbRegisters: Array.from({ length: 32 }, (_, i) => i),
    reverbRegisterCount: 32,
    irqAddress: 0x0400,
    irqByteAddress: 0x2000,
    irq9Flag: true,
    irqLine: true,
    irqTriggerable: false,
    keyOnRegister: 0x000003,
    keyOffRegister: 0x000001,
    keyOnPending: 0,
    keyOffPending: 0,
    pitchModulationRegister: 0x000002,
    noiseModeRegister: 0x000002,
    reverbOnRegister: 0x000001,
    endxRegister: 0x00000a,
    noiseLevel: 0x1234,
    noiseTimer: 100,
    noiseStep: 5,
    noiseShift: 3,
    voices,
    audio: {
      enabled: true, sampleRate: 44100, channels: 2, generatedFrames: 1200, pendingFrames: 3,
      queuedFrames: 0, drainedFrames: 1197, droppedOutputSamples: 0, droppedFrames: 0, lastPeak: 0.5, lastRms: 0.2,
    },
  };
  const rows = psxSpuRows(spu);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Control')[1], '0xCDE0 · enabled · unmuted · transfer DMAwrite');
  assert.match(byName('Control')[2], /SPU enable bit 15 set/);
  assert.match(byName('Control')[2], /unmute bit 14 \(MUTE_N\) set/);
  assert.match(byName('Control')[2], /noise shift bits 10-13 3/);
  assert.match(byName('Control')[2], /noise step bits 8-9 1 \(step 5\)/);
  assert.match(byName('Control')[2], /reverb master enable bit 7 set/);
  assert.match(byName('Control')[2], /IRQ9 enable bit 6 set/);
  assert.match(byName('Control')[2], /transfer mode bits 4-5 DMAwrite \(2\)/);
  assert.equal(byName('Status')[1], '0x07E0 · IRQ9 flag, DMA request, DMA read request, DMA write request, transfer busy');
  assert.match(byName('Status')[2], /mode bits 0-5 \(0x20\) mirror SPUCNT bits 0-5 immediately/);
  assert.match(byName('Status')[2], /IRQ9 flag bit 6 set/);
  assert.match(byName('Status')[2], /transfer busy bit 10 set/);
  assert.equal(byName('Transfer address')[1], 'TSA 0x0400 → byte 0x02000 · DMAwrite');
  assert.match(byName('Transfer address')[2], /RAM_CTRL 0x0001/);
  assert.match(byName('Transfer address')[2], /DMA request yes \(read yes \/ write yes\)/);
  assert.equal(byName('Transfer FIFO')[1], '2/32 halfwords · 0x1234 0xABCD');
  assert.match(byName('Transfer FIFO')[2], /Overflow writes 8 · ignored data writes 2 · ignored register writes 1 · ignored 8-bit writes 3/);
  assert.equal(byName('Main volume L/R')[1], 'MVOLL 0x3FFF / MVOLR 0x3FFF · current 0x7FFE / 0x7FFE');
  assert.equal(byName('Reverb')[1], 'preset Hall · ESA 0xEA44 → byte 0x75220 · work area 44512 B');
  assert.match(byName('Reverb')[2], /master enable bit 7 yes/);
  assert.match(byName('Reverb')[2], /reverb out volume L\/R 0x4000 \/ 0x4000/);
  assert.match(byName('Reverb registers')[1], /^0x0000 0x0001 0x0002 .* 0x001F$/);
  assert.equal(byName('Reverb registers')[1].split(' ').length, 32);
  assert.match(byName('Reverb registers')[2], /Reverb registers 1DC0h–1DFEh in register order \(32\/32 halfwords\): Hall preset/);
  assert.match(byName('Reverb registers')[2], /not a silicon capture/);
  assert.equal(byName('IRQ address')[1], 'IRQA 0x0400 → byte 0x02000');
  assert.equal(byName('IRQ flags')[1], 'IRQ9 flag set · enable yes · line asserted');
  assert.match(byName('IRQ flags')[2], /INTC source 9 asserted/);
  assert.match(byName('IRQ flags')[2], /Acknowledge by clearing SPUCNT bit 6/);
  assert.equal(byName('Key On / Off')[1], 'KON 0x000003 · KOFF 0x000001');
  assert.match(byName('Key On / Off')[2], /pending KON 0x000000 \/ KOFF 0x000000/);
  assert.equal(byName('Pitch modulation (PMON)')[1], '0x000002 · voices 1');
  assert.equal(byName('Noise mode (NON)')[1], '0x000002 · voices 1');
  assert.equal(byName('Reverb on (EON)')[1], '0x000001 · voices 0');
  assert.equal(byName('ENDX')[1], '0x00000A · voices 1, 3');
  assert.equal(byName('Noise LFSR')[1], 'LFSR 0x1234 · timer 100');
  assert.match(byName('Noise LFSR')[2], /shift 3 \(reload 0x20000 >> shift\) · step 5/);
  assert.equal(byName('Voices')[1], '24/24 · 2 active');
  assert.equal(byName('Audio output')[1], 'Peak 50% · RMS 20% · audible signal');
  assert.match(byName('Audio output')[2], /1200 44\.1 kHz stereo frame\(s\) generated by the core/);
  assert.match(byName('Audio output')[2], /app audio mixer/);
  assert.equal(byName('Model note')[1], 'ℹ info');
  for (const term of ['768 CPU cycles per 44.1 kHz stereo sample', 'Gaussian interpolation', '512-entry', '39-tap FIR', '20-tap upsampler', '10 PSX-SPX presets', '32 CPU cycles per halfword', 'not errors', 'not a silicon measurement']) {
    assert.ok(byName('Model note')[2].includes(term), `model note names ${term}`);
  }
  assert.equal(byName('Unavailable')[1], NA);
  assert.match(byName('Unavailable')[2], /DMA4 has no bus timing\/FIFO back-pressure/);
  assert.match(byName('Unavailable')[2], /external audio input \(BVOLL\/BVOLR\) has no expansion-port source and stays silent/);
  assert.match(byName('Unavailable')[2], /CD-DA\/XA are decoded in the CD-ROM core \(Round 48\) and mixed when SPUCNT bit 0 is set/);
  assert.match(byName('Unavailable')[2], /reverb IRQs are not triggered/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  const missing = psxSpuRows(null);
  for (const name of ['Control', 'Status', 'Transfer address', 'Transfer FIFO', 'Main volume L/R', 'Reverb', 'Reverb registers', 'IRQ address', 'IRQ flags', 'Key On / Off', 'Pitch modulation (PMON)', 'Noise mode (NON)', 'Reverb on (EON)', 'ENDX', 'Noise LFSR', 'Voices', 'Audio output', 'Unavailable']) {
    assert.equal(missing.find((row) => row[0] === name)[1], NA, `${name} not available`);
  }
  assert.equal(missing.find((row) => row[0] === 'Model note')[1], 'ℹ info');
  const de = psxSpuRows(null, 'de');
  for (const name of ['Control', 'Status', 'Transfer address', 'Transfer FIFO', 'Main volume L/R', 'Reverb', 'Reverb registers', 'IRQ address', 'IRQ flags', 'Key On / Off', 'Pitch modulation (PMON)', 'Noise mode (NON)', 'Reverb on (EON)', 'ENDX', 'Noise LFSR', 'Voices', 'Audio output', 'Unavailable']) {
    assert.equal(de.find((row) => row[0] === name)[1], 'nicht verfügbar', `${name} nicht verfügbar`);
  }
  assert.match(de.find((row) => row[0] === 'Unavailable')[2], /nicht verfügbar/);
  assert.match(de.find((row) => row[0] === 'Transfer address')[2], /nicht verfügbar/);
  assert.match(de.find((row) => row[0] === 'Audio output')[2], /nicht verfügbar/);

  // Honest audio status: no samples yet, silent samples and host audio off are distinct.
  const noFrames = psxSpuRows({ audio: { enabled: true, generatedFrames: 0, pendingFrames: 0, queuedFrames: 0, drainedFrames: 0, droppedOutputSamples: 0, droppedFrames: 0, lastPeak: 0, lastRms: 0 } });
  assert.equal(noFrames.find((row) => row[0] === 'Audio output')[1], 'no samples yet · 0 frames');
  assert.match(noFrames.find((row) => row[0] === 'Audio output')[2], /silence is not reported as audible output/);
  const silentFrames = psxSpuRows({ audio: { enabled: true, generatedFrames: 100, pendingFrames: 0, queuedFrames: 0, drainedFrames: 100, droppedOutputSamples: 0, droppedFrames: 0, lastPeak: 0, lastRms: 0 } });
  assert.equal(silentFrames.find((row) => row[0] === 'Audio output')[1], 'Peak 0% · RMS 0% · silent');
  assert.match(silentFrames.find((row) => row[0] === 'Audio output')[2], /currently silent/);
  const off = psxSpuRows({ audio: { enabled: false, generatedFrames: 100, pendingFrames: 0, queuedFrames: 0, drainedFrames: 0, droppedOutputSamples: 0, droppedFrames: 0, lastPeak: 0, lastRms: 0 } });
  assert.equal(off.find((row) => row[0] === 'Audio output')[1], 'host audio disabled · core frames 100');
});

function makeGteSample(overrides = {}) {
  const dataRegisters = Array.from({ length: 32 }, (_, index) => (index === 9 ? 0x1234 : index === 31 ? 8 : 0));
  const controlRegisters = Array.from({ length: 32 }, (_, index) => (index === 31 ? 0xc1829000 : index === 26 ? 0xffff : 0));
  return {
    present: true,
    dataRegisters,
    controlRegisters,
    flag: 0xc1829000,
    lzcr: 8,
    lastCycles: 8,
    commands: 6,
    unknownCommands: 1,
    lastCommandWord: 0x140006,
    lastCommandOpcode: 6,
    programUsesGte: true,
    ...overrides,
  };
}

test('round 37 PSX graphics: GTE summary rows decode last command, FLAG bits, overflow/saturation, LZCR and counters', () => {
  assert.equal(Object.keys(PSX_GTE_COMMAND_NAMES).length, 22);
  assert.equal(PSX_GTE_COMMAND_NAMES[0x01], 'RTPS');
  assert.equal(PSX_GTE_COMMAND_NAMES[0x06], 'NCLIP');
  assert.equal(PSX_GTE_COMMAND_NAMES[0x30], 'RTPT');
  assert.equal(PSX_GTE_COMMAND_NAMES[0x3f], 'NCCT');
  assert.equal(PSX_GTE_FLAG_BITS.length, 20);
  assert.deepEqual(PSX_GTE_FLAG_BITS.map((entry) => entry.bit), [31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12]);

  const rows = psxGteRows(makeGteSample());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Last GTE command')[1], 'NCLIP · opcode 0x06 · 8 cycles');
  assert.match(byName('Last GTE command')[2], /0x00140006/);
  assert.equal(byName('Command cycles')[1], '8 cycles');
  assert.match(byName('Command cycles')[2], /lastCycles/);
  assert.match(byName('FLAG')[1], /^0xC1829000 · /);
  for (const term of ['31 Error (E)', '30 MAC1 positive overflow', '24 IR1 saturation', '23 IR2 saturation', '17 Divide overflow (H >= 2*SZ3)', '15 MAC0 negative overflow', '12 IR0 saturation']) {
    assert.ok(byName('FLAG')[1].includes(term), `FLAG value names ${term}`);
  }
  assert.match(byName('FLAG')[2], /bit 31 Error \(E\) = OR of error bits 30-23 and 18-13 \(mask 0x7F87E000\)/);
  assert.equal(byName('FLAG bit 31 · Error')[1], 'set');
  assert.equal(byName('FLAG bit 30 · MAC1 positive overflow')[1], 'set');
  const mac = byName('MAC overflow bits 25-30')[1];
  for (const term of ['30 MAC1 positive overflow: set', '29 MAC2 positive overflow: clear', '28 MAC3 positive overflow: clear', '27 MAC1 negative overflow: clear', '26 MAC2 negative overflow: clear', '25 MAC3 negative overflow: clear']) {
    assert.ok(mac.includes(term), `MAC overflow list names ${term}`);
  }
  const err = byName('Error bits 23-30')[1];
  for (const term of ['30 MAC1 positive overflow: set', '29 MAC2 positive overflow: clear', '28 MAC3 positive overflow: clear', '27 MAC1 negative overflow: clear', '26 MAC2 negative overflow: clear', '25 MAC3 negative overflow: clear', '24 IR1 saturation: set', '23 IR2 saturation: set']) {
    assert.ok(err.includes(term), `error bit list names ${term}`);
  }
  const lower = byName('Other FLAG bits 12-22')[1];
  for (const term of ['22 IR3 saturation: clear', '21 Colour R saturation: clear', '20 Colour G saturation: clear', '19 Colour B saturation: clear', '18 SZ3/OTZ saturation: clear', '17 Divide overflow (H >= 2*SZ3): set', '16 MAC0 positive overflow: clear', '15 MAC0 negative overflow: set', '14 SX2 saturation: clear', '13 SY2 saturation: clear', '12 IR0 saturation: set']) {
    assert.ok(lower.includes(term), `lower bit list names ${term}`);
  }
  assert.equal(byName('Overflow flags')[1], 'yes · 30 MAC1 positive overflow, 17 Divide overflow (H >= 2*SZ3), 15 MAC0 negative overflow');
  assert.equal(byName('Saturation flags')[1], 'yes · 24 IR1 saturation, 23 IR2 saturation, 12 IR0 saturation');
  assert.equal(byName('LZCR')[1], '8 leading bits');
  assert.match(byName('LZCR')[2], /readLzcr\(\)/);
  assert.match(byName('LZCR')[2], /register 31 reads the last command cycle count/);
  assert.equal(byName('Commands executed')[1], '6 commands · 1 unknown');
  assert.equal(byName('Model note')[1], 'ℹ info');
  assert.match(byName('Model note')[2], /GTE→GPU 3D chain \(round 45 \/ frontend round 39\)/);
  assert.match(byName('Model note')[2], /3d-\*\.hex programs project with RTPT\/RTPS, filter with NCLIP and draw GP0 polygons/);
  assert.match(byName('Model note')[2], /test camera H=128, TRZ=128/);
  assert.match(byName('Model note')[2], /SZ3→OT slot convention 15 - min\(15, SZ3>>5\)/);
  assert.match(byName('Model note')[2], /frame hashes/);
  assert.equal(byName('Unavailable')[1], NA);
  assert.match(byName('Unavailable')[2], /Not exported by the core for the 3D chain/);
  assert.match(byName('Unavailable')[2], /frame hashes/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  const de = psxGteRows(makeGteSample(), 'de');
  assert.equal(de.find((row) => row[0] === 'Unavailable')[1], 'nicht verfügbar');
  assert.match(de.find((row) => row[0] === 'Last GTE command')[2], /Last COP2 command word/);
  assert.match(de.find((row) => row[0] === 'Unavailable')[2], /nicht verfügbar/);
});

test('round 37 PSX graphics: GTE rows name unknown and missing commands honestly and never report success', () => {
  const unknown = psxGteRows(makeGteSample({ lastCommandOpcode: 0x1a, lastCommandWord: 0x4a000000, lastCycles: 1, commands: 1, unknownCommands: 1, flag: 0, controlRegisters: Array.from({ length: 32 }, (_, index) => (index === 31 ? 0 : 0)) }));
  const u = (name) => unknown.find((row) => row[0] === name)[1];
  assert.equal(u('Last GTE command'), 'Unknown opcode 0x1A · 1 cycle (no-op)');
  assert.match(unknown.find((row) => row[0] === 'Last GTE command')[2], /Unknown opcodes execute as a no-op with FLAG cleared/);
  assert.equal(u('Overflow flags'), 'no overflow flag set');
  assert.equal(u('Saturation flags'), 'no saturation flag set');
  assert.equal(u('FLAG bit 31 · Error'), 'clear');
  assert.equal(u('FLAG bit 30 · MAC1 positive overflow'), 'clear');

  const noCommand = psxGteRows(makeGteSample({ commands: 0, lastCommandOpcode: 0, lastCommandWord: 0, lastCycles: 0, flag: 0x00001000, controlRegisters: Array.from({ length: 32 }, (_, index) => (index === 31 ? 0x00001000 : 0)) }));
  const n = (name) => noCommand.find((row) => row[0] === name)[1];
  assert.equal(n('Last GTE command'), NA);
  assert.match(noCommand.find((row) => row[0] === 'Last GTE command')[2], /No GTE command has executed yet/);
  assert.equal(n('Command cycles'), NA);
  assert.equal(n('LZCR'), '8 leading bits');
  assert.equal(n('Overflow flags'), 'no overflow flag set');
  assert.equal(n('Saturation flags'), 'yes · 12 IR0 saturation');
  assert.equal(n('Commands executed'), '0 commands · 1 unknown');
  assert.match(noCommand.find((row) => row[0] === 'Overflow flags')[2], /No GTE command has run yet/);

  const missing = psxGteRows(null);
  for (const name of ['Last GTE command', 'Command cycles', 'FLAG', 'FLAG bit 31 · Error', 'FLAG bit 30 · MAC1 positive overflow', 'MAC overflow bits 25-30', 'Error bits 23-30', 'Other FLAG bits 12-22', 'Overflow flags', 'Saturation flags', 'LZCR', 'Commands executed', 'Unavailable']) {
    assert.equal(missing.find((row) => row[0] === name)[1], NA, `${name} not available`);
  }
  assert.equal(missing.find((row) => row[0] === 'Model note')[1], 'ℹ info');
  assert.match(missing.find((row) => row[0] === 'Last GTE command')[2], /does not provide the GTE state \(not available\)/);
  const missingDe = psxGteRows(null, 'de');
  assert.equal(missingDe.find((row) => row[0] === 'LZCR')[1], 'nicht verfügbar');
  assert.match(missingDe.find((row) => row[0] === 'Unavailable')[2], /nicht verfügbar/);
});

test('round 37 PSX graphics: GTE register tables show 32 data and 32 control registers with name, width, access and value', () => {
  const gte = makeGteSample();
  const data = psxGteRegisterTable(gte, 'data');
  assert.deepEqual(data.columns, ['#', 'Register', 'Width', 'Access', 'Value']);
  assert.equal(data.rows.length, 32);
  assert.deepEqual(data.rows[0], { index: 0, name: 'VXY0', width: '32-bit (2×16)', access: 'read/write', cells: ['0', 'VXY0', '32-bit (2×16)', 'read/write', '0x00000000'] });
  assert.equal(data.rows[9].cells[4], '0x00001234');
  assert.equal(data.rows[14].name, 'SXY2 (SX2/SY2)');
  assert.equal(data.rows[15].name, 'SXYP');
  assert.match(data.rows[15].access, /^reads 0 · write pushes SXY FIFO$/);
  assert.match(data.rows[28].access, /^reads 0 · write expands IRGB into IR1-3$/);
  assert.match(data.rows[29].access, /^reads 0 · write ignored$/);
  assert.equal(data.rows[30].name, 'LZCS');
  assert.match(data.rows[30].access, /read\/write/);
  assert.equal(data.rows[31].name, 'LZCR / cycles');
  assert.equal(data.rows[31].width, '16-bit');
  assert.match(data.rows[31].access, /^read-only/);
  assert.equal(data.rows[31].cells[4], '0x00000008');
  for (const row of data.rows) {
    assert.ok(row.name && row.width && row.access, `data row ${row.index} complete`);
    for (const cell of row.cells) assert.equal(typeof cell, 'string');
  }

  const control = psxGteRegisterTable(gte, 'control');
  assert.equal(control.rows.length, 32);
  assert.equal(control.rows[0].name, 'RT11-RT12');
  assert.equal(control.rows[4].name, 'RT33');
  assert.equal(control.rows[4].width, '16-bit');
  assert.equal(control.rows[26].name, 'H');
  assert.equal(control.rows[26].width, '16-bit');
  assert.equal(control.rows[26].cells[4], '0x0000FFFF');
  assert.equal(control.rows[29].name, 'ZSF3');
  assert.equal(control.rows[30].name, 'ZSF4');
  assert.equal(control.rows[31].name, 'FLAG');
  assert.equal(control.rows[31].width, '32-bit');
  assert.match(control.rows[31].access, /^read\/write \(write mask 0x7FFFF000\)$/);
  assert.equal(control.rows[31].cells[4], '0xC1829000');
  const rwNames = new Set(['VXY0', 'VZ0', 'RGBC', 'OTZ', 'IR0', 'SXY0', 'MAC0', 'MAC3', 'IRGB', 'ORGB', 'LZCS']);
  for (const row of data.rows) {
    if (rwNames.has(row.name)) assert.ok(row.access.startsWith('read/write') || row.access.startsWith('reads 0'), `${row.name} readable/writable or write-only view noted`);
  }

  // Missing values stay "not available"/"nicht verfügbar" instead of a fake 0.
  const short = psxGteRegisterTable({ dataRegisters: [1, 2], controlRegisters: [] }, 'data');
  assert.equal(short.rows.length, 32);
  assert.equal(short.rows[0].cells[4], '0x00000001');
  assert.equal(short.rows[2].cells[4], NA);
  assert.equal(short.rows[31].cells[4], NA);
  const shortDe = psxGteRegisterTable({ dataRegisters: [1, 2], controlRegisters: [] }, 'data', 'de');
  assert.equal(shortDe.rows[31].cells[4], 'nicht verfügbar');
  const noGte = psxGteRegisterTable(null, 'control');
  assert.equal(noGte.rows, null);
  assert.match(noGte.missing, /does not provide the GTE control registers \(not available\)/);
  assert.match(psxGteRegisterTable(null, 'data', 'de').missing, /nicht verfügbar/);
});

test('round 37 PSX graphics: GTE hint explains the zero state without a GTE program and the live state while running', () => {
  assert.match(psxGteHint(null), /load a GTE test program \(gte-\*\.hex\) and run it to see live values/);
  assert.match(psxGteHint(null, 'de'), /Lade ein GTE-Testprogramm \(gte-\*\.hex\)/);
  assert.match(psxGteHint(makeGteSample({ programUsesGte: false, commands: 0, lastCommandOpcode: 0, lastCycles: 0, flag: 0 })), /this program does not use the GTE, so the registers stay 0/);
  assert.match(psxGteHint(makeGteSample({ programUsesGte: false, commands: 0, lastCommandOpcode: 0, lastCycles: 0, flag: 0 }), 'de'), /dieses Programm nutzt die GTE nicht, daher bleiben die Register 0/);
  assert.match(psxGteHint(makeGteSample({ programUsesGte: true, commands: 0, lastCommandOpcode: 0, lastCycles: 0, flag: 0x1000 })), /no GTE command has executed yet – the registers are 0\. Run the program/);
  assert.match(psxGteHint(makeGteSample({ programUsesGte: true, commands: 0, lastCommandOpcode: 0, lastCycles: 0, flag: 0x1000 }), 'de'), /noch kein GTE-Befehl ausgeführt – die Register sind 0\. Starte das Programm/);
  assert.match(psxGteHint(makeGteSample()), /^GTE active: 6 command\(s\) executed; the registers show the live state of the running program\.$/);
  assert.match(psxGteHint(makeGteSample(), 'de'), /^GTE aktiv: 6 Befehl\(e\) ausgeführt; die Register zeigen den aktuellen Stand des Programms\.$/);
});

test('round 36 PSX graphics: the Stimmen table lists all 24 voices and reads "nicht verfügbar" when data is missing', () => {
  const voices = Array.from({ length: 24 }, (_, i) => ({
    index: i,
    phase: i === 0 ? 3 : i === 1 ? 4 : 0,
    phaseName: i === 0 ? 'Sustain' : i === 1 ? 'Release' : 'Off',
    active: i < 2,
    adsrLevel: i < 2 ? 0x3fff : 0,
    currentLeft: i < 2 ? 0x7ffe : 0,
    currentRight: i < 2 ? 0x4000 : 0,
    pitch: i === 0 ? 0x1000 : 0x0800,
    startAddress: 0x400 + i * 8,
    repeatAddress: 0x400,
    blockFlags: i === 0 ? 0x07 : i === 1 ? 0x05 : 0,
    ignoreLoopAddress: false,
    endx: i === 0 || i === 3,
  }));
  const spu = { voiceCount: 24, voices, endxRegister: 0x9, keyOnRegister: 0x3, keyOffRegister: 0x2, keyOnPending: 0, keyOffPending: 0 };
  const table = psxSpuVoiceRows(spu);
  assert.deepEqual(table.columns, ['#', 'Key', 'ADSR phase', 'ADSR level', 'Vol L/R', 'Pitch', 'Start', 'Repeat', 'Loop', 'ENDX', 'Active']);
  assert.equal(table.rows.length, 24);
  assert.deepEqual(table.rows[0].cells, ['0', 'on', 'Sustain', '0x3FFF', '0x7FFE / 0x4000', '0x1000', '0x00400', '0x00400', '0x07 · start+end+repeat', 'yes', 'on']);
  assert.equal(table.rows[1].cells[1], 'release');
  assert.equal(table.rows[1].cells[8], '0x05 · start+end');
  assert.equal(table.rows[1].cells[10], 'on');
  assert.equal(table.rows[2].cells[1], 'off');
  assert.equal(table.rows[2].cells[9], 'no');
  assert.equal(table.rows[2].cells[10], 'off');
  assert.equal(table.activeCount, 2);
  assert.equal(table.summary.find((row) => row[0] === 'Voices')[1], '24/24 listed');
  assert.equal(table.summary.find((row) => row[0] === 'ENDX')[1], '0x000009 · voices 0, 3');
  assert.match(table.summary.find((row) => row[0] === 'Key registers')[1], /KON 0x000003 · KOFF 0x000002/);

  const partial = psxSpuVoiceRows({ voiceCount: 24, voices: [{ phase: 1 }] });
  assert.equal(partial.rows.length, 24, 'every voice row is kept even when the core provides no data');
  assert.equal(partial.rows[0].cells[1], 'on');
  assert.equal(partial.rows[0].cells[2], 'Attack');
  assert.equal(partial.rows[0].cells[3], NA);
  assert.equal(partial.rows[0].cells[5], NA);
  assert.equal(partial.rows[0].cells[9], NA);
  assert.equal(partial.rows[0].cells[10], NA);
  for (const cell of partial.rows[1].cells.slice(1)) assert.equal(cell, NA);

  const missing = psxSpuVoiceRows(null);
  assert.equal(missing.rows, null);
  assert.equal(missing.missing, NA);
  assert.equal(missing.columns.length, 11);
  assert.ok(missing.summary.every((row) => row[1] === NA));
  const de = psxSpuVoiceRows(null, 'de');
  assert.equal(de.missing, 'nicht verfügbar');
  assert.ok(de.summary.every((row) => row[1] === 'nicht verfügbar'));
  const dePartial = psxSpuVoiceRows({ voiceCount: 24, voices: [{}] }, 'de');
  assert.ok(dePartial.rows[0].cells.slice(1).every((cell) => cell === 'nicht verfügbar'));
  assert.equal(dePartial.rows[0].cells[0], '0');
});
// ---- Round 38: TLB / Cache tabs -------------------------------------------------

function makeTlbSample(overrides = {}) {
  const entries = Array.from({ length: 64 }, (_, index) => ({
    index,
    entryHi: 0,
    entryLo0: 0,
    entryLo1: 0,
    pageMask: 0,
    vpn: 0,
    asid: 0,
    pfn0: 0,
    pfn1: 0,
    valid: false,
    dirty: false,
    global: false,
    v0: false, d0: false, g0: false, v1: false, d1: false, g1: false,
    nonCacheable0: false,
    nonCacheable1: false,
    pageSize: 4096,
    totalSize: 8192,
    singlePage: false,
  }));
  entries[0] = {
    ...entries[0],
    entryHi: 0x00010000, entryLo0: 0x10200700, entryLo1: 0x10201700,
    vpn: 0x00010000, asid: 0, pfn0: 0x10200000, pfn1: 0x10201000,
    valid: true, dirty: true, global: true, v0: true, d0: true, g0: true, v1: true, d1: true, g1: true,
    pageSize: 4096, totalSize: 8192, singlePage: false,
  };
  entries[5] = {
    ...entries[5],
    entryHi: 0xe0000005, entryLo0: 0x00200000, entryLo1: 0,
    vpn: 0xfe000000, asid: 5, pfn0: 0x00200000, pfn1: 0,
    valid: false, dirty: false, global: false, pageSize: 16777216, totalSize: 16777216, singlePage: true, pageMask: 0x01ffe000,
  };
  return {
    present: true,
    entryCount: 64,
    entries,
    registers: {
      index: 0x00000300, random: 0x00001300, entryHi: 0x00000000, entryLo0: 0x10200700,
      entryLo1: 0, context: 0x80000000, badVAddr: 0, epc: 0, pageMask: 0,
    },
    counters: { translations: 11, faults: 2, probes: 4 },
    random: 19,
    randomRaw: 0x1300,
    lastUsedIndex: null,
    programUsesTlb: true,
    ...overrides,
  };
}

test('round 38 PSX graphics: TLB register row shows Index, Random, EntryHi, EntryLo0, EntryLo1, Context, BadVAddr and EPC', () => {
  const row = psxTlbRegisterRow(makeTlbSample());
  assert.deepEqual(row.columns, ['Index', 'Random', 'EntryHi', 'EntryLo0', 'EntryLo1', 'Context', 'BadVAddr', 'EPC']);
  assert.deepEqual(row.values, ['0x00000300', '0x00001300', '0x00000000', '0x10200700', '0x00000000', '0x80000000', '0x00000000', '0x00000000']);
  assert.equal(row.missing, null);
  const missing = psxTlbRegisterRow(null);
  assert.ok(missing.values.every((value) => value === NA));
  assert.match(missing.missing, /does not provide the registers \(not available\)/);
  assert.match(missing.missing, /tlb-\*\.hex/);
  const missingDe = psxTlbRegisterRow(null, 'de');
  assert.ok(missingDe.values.every((value) => value === 'nicht verfügbar'));
  assert.match(missingDe.missing, /Lade ein TLB-Testprogramm \(tlb-\*\.hex\)/);
});

test('round 38 PSX graphics: TLB entry table lists 64 entries with index, VPN, ASID, PFN, V/D/G, PageMask and size', () => {
  const table = psxTlbEntryTable(makeTlbSample());
  assert.deepEqual(table.columns, ['#', 'VPN', 'ASID', 'PFN', 'V', 'D', 'G', 'PageMask', 'Size']);
  assert.equal(table.rows.length, 64);
  assert.deepEqual(table.rows[0].cells, ['0', '0x00010000', '0x00', '0x10200000 / 0x10201000', 'yes', 'yes', 'yes', '0x00000000', '2 × 4 KiB (8 KiB)']);
  assert.equal(table.rows[1].cells[0], '1');
  assert.equal(table.rows[1].cells[1], '0x00000000');
  assert.equal(table.rows[1].cells[4], 'no');
  assert.deepEqual(table.rows[5].cells, ['5', '0xFE000000', '0x05', '0x00200000', 'no', 'no', 'no', '0x01FFE000', '16 MiB (single)']);
  assert.equal(table.rows.every((row) => row.active === false), true, 'no last-used mark when the core reports none');
  assert.equal(table.rows.filter((row) => row.valid).length, 1);

  // Marking only uses a lastUsedIndex the core actually provides.
  const marked = psxTlbEntryTable(makeTlbSample({ lastUsedIndex: 5 }));
  assert.equal(marked.rows[5].active, true);
  assert.equal(marked.rows.filter((row) => row.active).length, 1);

  const missing = psxTlbEntryTable(null);
  assert.equal(missing.rows, null);
  assert.match(missing.missing, /tlb-\*\.hex/);
  assert.match(psxTlbEntryTable(null, 'de').missing, /nicht verfügbar/);
});

test('round 38 PSX graphics: TLB summary and hint are honest about last-used NA and the TLB model (real PS1 has no TLB)', () => {
  const rows = psxTlbRows(makeTlbSample());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Entries')[1], '64/64 listed · 1 valid (V)');
  assert.equal(byName('Translations')[1], '11 translations');
  assert.equal(byName('TLB faults')[1], '2 faults');
  assert.equal(byName('Probes (TLBP)')[1], '4');
  assert.equal(byName('Random index')[1], '19 (8..63)');
  assert.equal(byName('Last used entry')[1], NA);
  assert.match(byName('Last used entry')[2], /does not track a last-used TLB entry/);
  assert.equal(byName('Model note')[1], 'ℹ info');
  assert.match(byName('Model note')[2], /real PlayStation 1 has no TLB/);
  assert.match(byName('Model note')[2], /model that old programs need/);
  assert.match(byName('Model note')[2], /not an error/);
  assert.match(byName('Unavailable')[2], /last-used entry tracking/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);
  assert.equal(psxTlbRows(makeTlbSample({ lastUsedIndex: 5 })).find((row) => row[0] === 'Last used entry')[1], '#5');

  const de = psxTlbRows(makeTlbSample(), 'de');
  assert.match(de.find((row) => row[0] === 'Model note')[2], /echte PlayStation 1 hat keinen TLB/);
  assert.match(de.find((row) => row[0] === 'Model note')[2], /Modell, das alte Programme brauchen/);
  assert.doesNotMatch(de.flat().join(' '), /⚠/);

  const empty = psxTlbRows(null);
  assert.ok(empty.find((row) => row[0] === 'Entries')[1] === NA);
  assert.match(empty.find((row) => row[0] === 'Entries')[2], /tlb-\*\.hex/);
  assert.match(psxTlbRows(null, 'de').find((row) => row[0] === 'Entries')[2], /TLB-Testprogramm/);

  assert.match(psxTlbHint(null), /load and run a TLB test program \(tlb-\*\.hex/);
  assert.match(psxTlbHint(null, 'de'), /Lade ein TLB-Testprogramm \(tlb-\*\.hex/);
  const zero = makeTlbSample({ programUsesTlb: false, entries: Array.from({ length: 64 }, () => ({})), counters: { translations: 0, faults: 0, probes: 0 } });
  assert.match(psxTlbHint(zero), /without a TLB program \(or with a program that does not use the TLB\) entries and registers stay 0/);
  assert.match(psxTlbHint(zero, 'de'), /ohne TLB-Programm \(oder mit einem Programm, das den TLB nicht nutzt\)/);
  assert.match(psxTlbHint(makeTlbSample()), /^TLB active: 1 valid entry, 11 translations, 2 faults, 4 probes; last used entry: not available\.$/);
  assert.match(psxTlbHint(makeTlbSample(), 'de'), /zuletzt benutzter Eintrag: nicht verfügbar/);
});

function makeCacheSample(overrides = {}) {
  const iCacheTags = Array.from({ length: 256 }, (_, index) => ({ index, raw: 0, address: 0, validBits: 0, validWords: [false, false, false, false] }));
  iCacheTags[1] = { index: 1, raw: 0x00001003, address: 0x00001000, validBits: 3, validWords: [true, true, false, false] };
  return {
    present: true,
    programUsesCache: true,
    control: 0x0000188c,
    bcc: 0x0000188c,
    bits: { lock: false, inv: false, tag: true, ram: true, dblksz: 0, ds: true, iblksz: 0, is0: false, is1: true, rdpri: false, nopad: false, bgnt: false, ldsch: false },
    instructionCacheEnabled: true,
    scratchpadEnabled: true,
    dcacheModeEnabled: false,
    tagMode: true,
    isolatedInstructionDataMode: false,
    status: 0x00090000,
    statusIsC: true,
    statusCM: true,
    isolatedMode: 'icache-tag',
    iCacheTags,
    iCacheValidLines: 1,
    stats: { iHits: 12, iMisses: 3, iFills: 3, iFlushes: 0, dHits: 0, dMisses: 1, dFills: 0, isolatedReads: 2, isolatedWrites: 4, tagReads: 2, tagWrites: 4 },
    lastCpuMapping: {
      address: 0x00010004, access: 'load', width: 4, region: 'KUSEG', cached: true, mapped: true,
      physical: 0x00010404, translatedBy: 'tlb', tlbEntryIndex: 2, pageSize: 4096, nonCacheable: false,
      regionKey: 'scratchpad', device: null, fault: null,
    },
    ...overrides,
  };
}

test('round 38 PSX graphics: Cache rows show BCC, IsC/CM, tags and the last CPU address virtual → physical → region', () => {
  const rows = psxCacheRows(makeCacheSample());
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('BCC (FFFE0130h)')[1], '0x0000188C');
  assert.match(byName('BCC (FFFE0130h)')[2], /TAG, RAM, DS, IS1/);
  assert.equal(byName('IsC (Status bit 16)')[1], 'yes');
  assert.equal(byName('CM (Status bit 19)')[1], 'yes');
  assert.equal(byName('Isolated mode')[1], 'icache-tag');
  assert.equal(byName('I-cache')[1], 'yes');
  assert.equal(byName('Scratchpad')[1], 'yes');
  assert.equal(byName('D-cache mode')[1], 'no');
  assert.equal(byName('I-cache tags')[1], '1 / 256 lines valid');
  assert.equal(byName('I-cache counters')[1], 'hits 12 · misses 3 · fills 3 · flushes 0');
  assert.match(byName('Isolated / D-cache counters')[1], /2 reads · 4 writes · tags 2 R \/ 4 W/);
  assert.equal(byName('Last CPU address')[1], '0x00010004 · load · 4 B · KUSEG');
  assert.match(byName('Virtual → physical')[1], /^0x00010004 → 0x00010404 · via TLB #2 · page 4 KiB$/);
  assert.equal(byName('Region')[1], 'Scratchpad');
  assert.equal(byName('Mapping source')[1], 'TLB entry #2');
  assert.equal(byName('Model note')[1], 'ℹ info');
  assert.match(byName('Model note')[2], /4 KiB I-cache and a 1 KiB scratchpad/);
  assert.match(byName('Model note')[2], /no CACHE instruction/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // Region names required by the task and the fault/isolated/direct cases.
  const mapOf = (mapping) => {
    const r = psxCacheRows(makeCacheSample({ lastCpuMapping: mapping }));
    const get = (name) => r.find((row) => row[0] === name)[1];
    return { vp: get('Virtual → physical'), region: get('Region'), source: get('Mapping source'), addr: get('Last CPU address') };
  };
  const io = mapOf({ address: 0x1f801810, access: 'store', width: 4, region: 'KSEG1', mapped: true, physical: 0x1f801810, translatedBy: 'direct', tlbEntryIndex: null, pageSize: null, nonCacheable: false, regionKey: 'io', device: 'gpu', fault: null });
  assert.equal(io.region, 'I/O · gpu');
  assert.match(io.vp, /direct \(29-bit physical mask\)/);
  assert.equal(io.source, 'direct map');
  assert.equal(mapOf({ address: 0x1fc00000, access: 'fetch', width: 4, region: 'KSEG1', mapped: true, physical: 0x1fc00000, translatedBy: 'direct', fault: null, regionKey: 'bios' }).region, 'BIOS');
  assert.equal(mapOf({ address: 0x1f000000, access: 'load', width: 4, region: 'KSEG0', mapped: true, physical: 0x1f000000, translatedBy: 'direct', fault: null, regionKey: 'expansion1' }).region, 'Expansion 1');
  assert.equal(mapOf({ address: 0x00010000, access: 'store', width: 4, region: 'KSEG0', mapped: true, physical: 0x00010000, translatedBy: 'direct', fault: null, regionKey: 'ram' }).region, 'RAM');
  const fault = mapOf({ address: 0xc0000040, access: 'load', width: 4, region: 'KSEG2', mapped: false, physical: null, translatedBy: 'tlb', fault: 'refill', regionKey: 'unmapped' });
  assert.match(fault.vp, /TLB fault: refill/);
  assert.equal(fault.region, 'Unmapped');
  assert.equal(fault.source, 'TLB fault (refill)');
  const isolated = mapOf({ address: 0x00000100, access: 'store', width: 4, region: 'KUSEG', mapped: false, physical: null, translatedBy: 'isolated', fault: null, regionKey: 'isolated' });
  assert.match(isolated.vp, /IsC set/);
  assert.equal(isolated.region, 'Cache (IsC isolated)');
  assert.match(mapOf({ address: 0xfffe0130, access: 'store', width: 4, region: 'KSEG2', mapped: false, physical: null, translatedBy: 'internal', fault: null, regionKey: 'cache-control' }).region, /Cache-Control/);

  // German region labels and missing snapshot.
  const de = psxCacheRows(makeCacheSample({ lastCpuMapping: { address: 0xc1000000, access: 'load', width: 4, region: 'KSEG2', mapped: false, physical: null, translatedBy: 'tlb', fault: 'refill', regionKey: 'unmapped' } }), 'de');
  assert.equal(de.find((row) => row[0] === 'Region')[1], 'nicht abgebildet');
  assert.match(de.find((row) => row[0] === 'Model note')[2], /kein Fehler/);
  const missing = psxCacheRows(null);
  assert.ok(missing.find((row) => row[0] === 'BCC (FFFE0130h)')[1] === NA);
  assert.match(missing.find((row) => row[0] === 'BCC (FFFE0130h)')[2], /cache-\*\.hex/);
  assert.match(missing.find((row) => row[0] === 'Last CPU address')[2], /cache-\*\.hex/);
  assert.match(psxCacheRows(null, 'de').find((row) => row[0] === 'Region')[1], /nicht verfügbar/);
});

test('round 38 PSX graphics: I-cache tag table lists 256 lines with address and valid bits and the hint names cache-*.hex', () => {
  const table = psxCacheTagTable(makeCacheSample());
  assert.deepEqual(table.columns, ['#', 'Tag address', 'Valid bits', 'Valid words', 'Raw']);
  assert.equal(table.rows.length, 256);
  assert.deepEqual(table.rows[0].cells, ['0', '—', '0x0', 'none', '0x00000000']);
  assert.equal(table.rows[0].active, false);
  assert.deepEqual(table.rows[1].cells, ['1', '0x00001000', '0x3', '0,1', '0x00001003']);
  assert.equal(table.rows[1].active, true);
  assert.equal(table.rows.filter((row) => row.active).length, 1);
  const missing = psxCacheTagTable(null);
  assert.equal(missing.rows, null);
  assert.match(missing.missing, /cache-\*\.hex/);
  assert.match(psxCacheTagTable(null, 'de').missing, /nicht verfügbar/);

  assert.match(psxCacheHint(null), /load and run a cache test program \(cache-\*\.hex\)/);
  assert.match(psxCacheHint(null, 'de'), /Lade ein Cache-Testprogramm \(cache-\*\.hex\)/);
  const noCacheProgram = makeCacheSample({ programUsesCache: false, statusIsC: false, statusCM: false, tagMode: false, isolatedMode: 'd-cache', stats: { iHits: 4, iMisses: 1, iFills: 1, iFlushes: 0, isolatedReads: 0, isolatedWrites: 0, tagReads: 0, tagWrites: 0 } });
  assert.match(psxCacheHint(noCacheProgram), /without a cache program \(or with a program that does not use BCC\/IsC\) BCC and the isolation counters stay at their reset\/zero values/);
  assert.match(psxCacheHint(noCacheProgram, 'de'), /bleiben BCC und die Isolations-Zähler auf dem Resetwert \(0\)/);
  assert.match(psxCacheHint(makeCacheSample()), /^Cache active: BCC 0x0000188C, IsC set, mode icache-tag, 1 valid I-cache line\(s\), 12 isolated access\(es\)/);
  assert.match(psxCacheHint(makeCacheSample(), 'de'), /^Cache aktiv: BCC 0x0000188C, IsC gesetzt, Modus icache-tag/);
});


// ---- Round 39: 3D chain (GTE -> GPU) ---------------------------------------

function make3dSample(overrides = {}) {
  const current = {
    frame: 1,
    polygonsSent: 28,
    trianglesSent: 28,
    texturedPolygons: 0,
    gouraudPolygons: 0,
    semiTransparentPolygons: 0,
    nclipCalls: 60,
    nclipKept: 28,
    nclipDegenerate: 0,
    nclipDiscarded: 32,
    lastNclipMac0: 0x15cc,
    lastProjectedSz3: 182,
    lastProjectedSlot: 10,
    gpuClippedTriangles: null,
    frameHash: null,
    ...overrides.current,
  };
  return {
    present: true,
    frame: 1,
    programUsesGte: true,
    current,
    frames: overrides.frames ?? [],
    polygons: overrides.polygons ?? [],
    polygonLogLimit: 10,
    frameHistoryLimit: 8,
    sz3: overrides.sz3 ?? { live: 256, liveSlot: 7, lastProjected: 182, lastProjectedSlot: 10 },
    ...overrides,
  };
}

test('round 39 PSX graphics: 3D chain rows show observed GP0 polygons, NCLIP results, SZ3 -> slot and honest not-available fields', () => {
  const sample = make3dSample();
  const rows = psx3dRows(sample);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.deepEqual(rows.map((row) => row[0]), [
    'Current frame', 'Triangles sent to GPU (GP0)', 'Polygons sent to GPU (GP0)',
    'Discarded by NCLIP', 'NCLIP results (kept / zero / discarded)',
    'Discarded by GPU clip', 'Depth slot (live SZ3 → OT slot)', 'Last projected SZ3 → slot',
    'Ordering Table', 'Frame hash', 'Model values', 'Unavailable',
  ]);
  assert.equal(byName('Current frame')[1], '#1 · 28 polygon(s) · 28 triangle(s)');
  assert.equal(byName('Triangles sent to GPU (GP0)')[1], '28');
  assert.match(byName('Triangles sent to GPU (GP0)')[2], /observed at the GP0 port/);
  assert.match(byName('Triangles sent to GPU (GP0)')[2], /Without core counters this is what went into the GPU/);
  assert.equal(byName('Polygons sent to GPU (GP0)')[1], '28');
  assert.equal(byName('Discarded by NCLIP')[1], '32');
  assert.match(byName('Discarded by NCLIP')[2], /negative MAC0 = backface\/area discarded/);
  assert.equal(byName('NCLIP results (kept / zero / discarded)')[1], 'kept 28 · zero 0 · discarded 32 · calls 60 · last MAC0 0x000015CC');
  assert.equal(byName('Discarded by GPU clip')[1], NA);
  assert.match(byName('Discarded by GPU clip')[2], /The snapshot has no core counters/);
  assert.equal(byName('Depth slot (live SZ3 → OT slot)')[1], 'SZ3 256 → slot 7');
  assert.match(byName('Depth slot (live SZ3 → OT slot)')[2], /15 - min\(15, SZ3>>5\)/);
  assert.match(byName('Depth slot (live SZ3 → OT slot)')[2], /Round 45 model convention/);
  assert.equal(byName('Last projected SZ3 → slot')[1], 'SZ3 182 → slot 10');
  assert.equal(byName('Ordering Table')[1], NA);
  assert.match(byName('Ordering Table')[2], /The snapshot has no OT tracker/);
  assert.equal(byName('Frame hash')[1], NA);
  assert.match(byName('Frame hash')[2], /The snapshot has no frame hash/);
  assert.match(byName('Frame hash')[2], /SHA-256 over the 320×240 framebuffer/);
  assert.equal(byName('Model values')[1], 'ℹ info');
  for (const term of ['H=128', 'TRZ=128', 'H/SZ3 rule', 'SZ3→OT slot convention slot = 15 - min(15, SZ3>>5)', 'own 8×8 texture/CLUT pattern', 'computed by the core since Round 46']) {
    assert.ok(byName('Model values')[2].includes(term), `model note names ${term}`);
  }
  assert.equal(byName('Unavailable')[1], NA);
  assert.match(byName('Unavailable')[2], /no Round 46 core debug values/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // No snapshot: all rows stay "not available"/"nicht verfügbar", no fake numbers.
  const missing = psx3dRows(null);
  assert.ok(missing.filter((row) => row[0] !== 'Model values').every((row) => row[1] === NA));
  assert.match(missing[0][2], /does not provide the 3D chain/);
  assert.match(missing[0][2], /3d-\*\.hex/);
  const missingDe = psx3dRows(null, 'de');
  assert.ok(missingDe.filter((row) => row[0] !== 'Model values').every((row) => row[1] === 'nicht verfügbar'));
  assert.match(missingDe[0][2], /Lade ein 3D-Testprogramm \(3d-\*\.hex\)/);

  const de = psx3dRows(sample, 'de');
  assert.equal(de.find((row) => row[0] === 'Discarded by NCLIP')[1], '32');
  assert.equal(de.find((row) => row[0] === 'Discarded by GPU clip')[1], 'nicht verfügbar');
  assert.equal(de.find((row) => row[0] === 'Depth slot (live SZ3 → OT slot)')[1], 'SZ3 256 → slot 7');
  assert.match(de.find((row) => row[0] === 'Unavailable')[2], /keine R46-Kern-Debugwerte/);

  // A non-GTE program has no live SZ3 and no last projection.
  const empty = psx3dRows(make3dSample({
    programUsesGte: false,
    current: { polygonsSent: 0, trianglesSent: 0, texturedPolygons: 0, gouraudPolygons: 0, semiTransparentPolygons: 0, nclipCalls: 0, nclipKept: 0, nclipDiscarded: 0, nclipDegenerate: 0, lastNclipMac0: null, lastProjectedSz3: null, lastProjectedSlot: null },
    sz3: { live: null, liveSlot: null, lastProjected: null, lastProjectedSlot: null },
  }));
  const byNameEmpty = (name) => empty.find((row) => row[0] === name);
  assert.equal(byNameEmpty('Triangles sent to GPU (GP0)')[1], '0');
  assert.equal(byNameEmpty('Depth slot (live SZ3 → OT slot)')[1], NA);
  assert.equal(byNameEmpty('Last projected SZ3 → slot')[1], NA);
  assert.match(byNameEmpty('Last projected SZ3 → slot')[2], /This program does not use the GTE/);
});

test('round 39 PSX graphics: 3D frame table and GP0 polygon table keep per-frame rows and vertex/texture flags', () => {
  const polygons = [
    { sequence: 1, frame: 1, word: 0x200000ff, opcode: 0x20, name: 'Polygon (triangle, flat)', vertices: 3, triangles: 1, textured: false, gouraud: false, semiTransparent: false, rawTexture: false },
    { sequence: 2, frame: 2, word: 0x2e801f00, opcode: 0x2e, name: 'Polygon (quad, flat, textured, semi-transparent)', vertices: 4, triangles: 2, textured: true, gouraud: false, semiTransparent: true, rawTexture: false },
  ];
  const historyFrame = { frame: 1, polygonsSent: 1, trianglesSent: 1, texturedPolygons: 0, nclipKept: 1, nclipDiscarded: 2, gpuClippedTriangles: null };
  const current = { frame: 2, polygonsSent: 1, trianglesSent: 2, texturedPolygons: 1, nclipKept: 0, nclipDiscarded: 0, gpuClippedTriangles: null };
  const sample = make3dSample({ frames: [historyFrame], current, polygons });

  const frames = psx3dFrameTable(sample);
  assert.deepEqual(frames.columns, ['Frame', 'Polygons', 'Triangles', 'Textured', 'NCLIP kept', 'NCLIP discarded', 'Clip discarded']);
  assert.equal(frames.rows.length, 2);
  assert.deepEqual(frames.rows[0].cells, ['#1', '1', '1', '0', '1', '2', NA]);
  assert.deepEqual(frames.rows[1].cells, ['#2', '1', '2', '1', '0', '0', NA]);
  assert.equal(psx3dFrameTable(null).rows, null);
  assert.match(psx3dFrameTable(null).missing, /does not provide|not available|3D frame table/);
  assert.equal(psx3dFrameTable(null, 'de').missing.includes('nicht verfügbar'), true);

  const polys = psx3dPolygonTable(sample);
  assert.deepEqual(polys.columns, ['Frame', 'GP0 word', 'Command', 'Vertices', 'Textured', 'Semi']);
  assert.equal(polys.rows.length, 2);
  assert.deepEqual(polys.rows[0].cells, ['#1', '0x200000FF', 'Polygon (triangle, flat)', '3', 'no', 'no']);
  assert.deepEqual(polys.rows[1].cells, ['#2', '0x2E801F00', 'Polygon (quad, flat, textured, semi-transparent)', '4', 'yes', 'yes']);
  const empty = psx3dPolygonTable(make3dSample({ polygons: [] }));
  assert.equal(empty.rows, null);
  assert.match(empty.missing, /No GP0 polygon command observed yet/);
  assert.match(empty.missing, /3d-backface\.hex/);
  assert.match(psx3dPolygonTable(null, 'de').missing, /nicht verfügbar/);
  assert.equal(psx3dPolygonTable(null, 'de').rows, null);
});

test('round 39 PSX graphics: 3D hint names 3d-*.hex in the zero state and shows live counts, never inventing hashes', () => {
  assert.match(psx3dHint(null), /3D chain not available: load and run a 3D test program \(3d-\*\.hex\)/);
  assert.match(psx3dHint(null, 'de'), /3D-Kette nicht verfügbar: Lade ein 3D-Testprogramm \(3d-\*\.hex\)/);
  const idle = make3dSample({
    programUsesGte: false,
    current: { polygonsSent: 0, trianglesSent: 0, nclipCalls: 0, lastProjectedSz3: null },
    sz3: { live: null, liveSlot: null, lastProjected: null, lastProjectedSlot: null },
  });
  assert.match(psx3dHint(idle), /without a 3D program the counters stay 0/);
  assert.match(psx3dHint(idle), /the frame hash, GPU counters and OT tracker come from the core once a frame runs/);
  assert.match(psx3dHint(idle, 'de'), /ohne 3D-Programm bleiben die Zähler 0/);
  const gteIdle = make3dSample({ current: { polygonsSent: 0, trianglesSent: 0, nclipCalls: 0, lastProjectedSz3: null }, sz3: { live: null, liveSlot: null } });
  assert.match(psx3dHint(gteIdle), /GTE program loaded, but no projection, NCLIP or GP0 polygon has been observed yet/);
  assert.match(psx3dHint(gteIdle, 'de'), /GTE-Programm geladen, aber noch keine Projektion/);
  const live = make3dSample();
  assert.match(psx3dHint(live), /^3D chain active in frame #1: 28 GP0 polygon\(s\) \(28 triangle\(s\)\) sent to the GPU, NCLIP 60 call\(s\) with 32 discarded backface\(s\)/);
  assert.match(psx3dHint(live), /Core debug values \(frame hash, GPU counters, OT tracker\) are not available in this snapshot/);
  assert.match(psx3dHint(live, 'de'), /^3D-Kette aktiv in Frame #1: 28 GP0-Polygon\(e\) \(28 Dreieck\(e\)\) an die GPU, NCLIP 60 Aufruf\(e\) mit 32 verworfenem Backface/);
  assert.doesNotMatch(psx3dHint(live) + psx3dHint(live, 'de'), /⚠/);
});

const R40_HASH_A = '1a6f7cd46bc5dc802082be3fa426590e0a682572222b8330dfc2711c2c1199b5';
const R40_HASH_B = '518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf';
const R40_COUNTERS = { polygonsDrawn: 1, trianglesDrawn: 1, backfacesRejected: 1, clippedPrimitives: 2, pixelsDrawn: 155, dmaBlocks: 0 };
const R40_OT = { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'dma6' };

function makeCore3dSample(overrides = {}) {
  const counters = { ...R40_COUNTERS, ...(overrides.counters || {}) };
  const lastCounters = { ...R40_COUNTERS, ...(overrides.lastCounters || {}) };
  const orderingTable = overrides.orderingTable === undefined ? R40_OT : overrides.orderingTable;
  const lastFrame = overrides.lastFrame === undefined
    ? { frame: 1, frameHash: R40_HASH_A, counters: lastCounters, orderingTable }
    : overrides.lastFrame;
  const history = overrides.frames ?? [lastFrame];
  const coreDebug = {
    available: true,
    frame: 1,
    open: false,
    frameHash: R40_HASH_A,
    frameHashInfo: { algorithm: 'sha256', width: 320, height: 240, bytes: 230400 },
    counters,
    total: { ...counters },
    lastFrame,
    orderingTable,
    liveOrderingTable: orderingTable,
    frames: history,
    historyLimit: 8,
    ...(overrides.coreDebug || {}),
  };
  return make3dSample({
    current: {
      frame: 1, polygonsSent: 2, trianglesSent: 3, texturedPolygons: 0, gouraudPolygons: 0, semiTransparentPolygons: 0,
      nclipCalls: 3, nclipKept: 3, nclipDegenerate: 0, nclipDiscarded: 0, lastNclipMac0: 0x100,
      lastProjectedSz3: null, lastProjectedSlot: null, ...(overrides.current || {}),
    },
    sz3: overrides.sz3 ?? { live: null, liveSlot: null, lastProjected: null, lastProjectedSlot: null },
    coreDebug,
  });
}

test('round 40 PSX graphics: 3D rows, counter table, frame hash rows and history show real core values (DE/EN)', () => {
  const sample = makeCore3dSample();
  const rows = psx3dRows(sample);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Discarded by GPU clip')[1], '2');
  assert.match(byName('Discarded by GPU clip')[2], /counted by the GPU core/);
  assert.equal(byName('Ordering Table')[1], 'base 0x00014000 · 16 slot(s) · used [7, 11] · source dma6');
  assert.match(byName('Ordering Table')[2], /Core OT tracker/);
  assert.equal(byName('Frame hash')[1], R40_HASH_A);
  assert.match(byName('Frame hash')[2], /SHA-256 of the current 320×240 framebuffer/);
  assert.match(byName('Frame hash')[2], /it changes with every drawn pixel/);
  assert.equal(byName('Unavailable')[1], NA);
  assert.match(byName('Unavailable')[2], /All Round 46 values come from the core/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  const de = psx3dRows(sample, 'de');
  assert.equal(de.find((row) => row[0] === 'Discarded by GPU clip')[1], '2');
  assert.match(de.find((row) => row[0] === 'Ordering Table')[1], /0x00014000.*16 slot.*\[7, 11\].*dma6/);
  assert.equal(de.find((row) => row[0] === 'Frame hash')[1], R40_HASH_A);
  assert.match(de.find((row) => row[0] === 'Unavailable')[2], /Alle R46-Werte kommen aus dem Kern/);
  assert.doesNotMatch(de.flat().join(' '), /⚠/);

  const hint = psx3dHint(sample);
  assert.match(hint, /Core \(R46\/R47\): SHA-256 1a6f7cd46bc5… · 155 pixels, 2 clipped, 0 DMA blocks · OT dma6 \[7, 11\]/);
  assert.match(psx3dHint(sample, 'de'), /Kern \(R46\/R47\): SHA-256 1a6f7cd46bc5… · 155 Pixel, 2 geclippt, 0 DMA-Blöcke · OT dma6 \[7, 11\]/);
  // Core-only activity (dbg-ot.hex: no GP0 polygon, no NCLIP, no GTE, but DMA blocks and an OT) is active too.
  const coreOnly = makeCore3dSample({
    current: { frame: 1, polygonsSent: 0, trianglesSent: 0, nclipCalls: 0, lastProjectedSz3: null },
    counters: { polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 500, dmaBlocks: 2 },
    lastCounters: { polygonsDrawn: 0, trianglesDrawn: 0, backfacesRejected: 0, clippedPrimitives: 0, pixelsDrawn: 500, dmaBlocks: 2 },
  });
  assert.match(psx3dHint(coreOnly), /^3D chain active in frame #1: 0 GP0 polygon\(s\) \(0 triangle\(s\)\) sent to the GPU/);
  assert.match(psx3dHint(coreOnly), /500 pixels, 0 clipped, 2 DMA blocks · OT dma6 \[7, 11\]/);

  const counters = psx3dCounterTable(sample);
  assert.deepEqual(counters.columns, ['Counter', 'Current frame', 'Last completed', 'Total']);
  assert.deepEqual(counters.rows.map((row) => row.cells[0]), ['Polygons', 'Triangles', 'Backfaces rejected', 'Clipped primitives', 'Pixels', 'DMA blocks']);
  assert.deepEqual(counters.rows[0].cells, ['Polygons', '1', '1', '1']);
  assert.deepEqual(counters.rows[3].cells, ['Clipped primitives', '2', '2', '2']);
  assert.equal(counters.missing, null);
  const noCounters = psx3dCounterTable(makeCore3dSample({ lastFrame: null }));
  assert.ok(noCounters.rows.slice(1).every((row) => row.cells[2] === NA), 'missing last-completed counters stay not available');
  const missingCounters = psx3dCounterTable(make3dSample());
  assert.equal(missingCounters.rows, null);
  assert.match(missingCounters.missing, /not available/);
  assert.match(psx3dCounterTable(make3dSample(), 'de').missing, /nicht verfügbar/);

  const hashRows = psxFrameHashRows(sample);
  assert.deepEqual(hashRows.map((row) => row[0]), ['Frame', 'Algorithm', 'Last completed', 'History']);
  assert.equal(hashRows[0][1], '#1');
  assert.equal(hashRows[1][1], 'sha256 · 320×240 · 230400 bytes');
  assert.equal(hashRows[2][1], `#1 · ${R40_HASH_A}`);
  assert.equal(hashRows[3][1], '1 / 8');
  assert.equal(psxFrameHashRows(makeCore3dSample({ coreDebug: { open: true, frame: 2 } }))[0][1], '#2 (open)');
  assert.ok(psxFrameHashRows(null).every((row) => row[1] === NA));
  assert.ok(psxFrameHashRows(null, 'de').every((row) => row[1] === 'nicht verfügbar'));

  const history = psx3dHashHistoryTable(sample);
  assert.deepEqual(history.columns, ['Frame', 'Hash', 'Poly', 'Tri', 'Backface', 'Clip', 'Pixels', 'DMA']);
  assert.equal(history.rows.length, 1);
  assert.deepEqual(history.rows[0].cells, ['#1', `${R40_HASH_A.slice(0, 12)}…`, '1', '1', '1', '2', '155', '0']);
  const emptyHistory = psx3dHashHistoryTable(makeCore3dSample({ frames: [] }));
  assert.equal(emptyHistory.rows, null);
  assert.match(emptyHistory.missing, /No completed core frame yet/);
  assert.match(psx3dHashHistoryTable(makeCore3dSample({ frames: [] }), 'de').missing, /Noch kein abgeschlossener Core-Frame/);
  const missingHistory = psx3dHashHistoryTable(null);
  assert.equal(missingHistory.rows, null);
  assert.match(missingHistory.missing, /not available/);
});

test('round 40/41 PSX graphics: OT tracker rows, hash compare and save-state v5 row (migration hint, DE/EN)', () => {
  const sample = makeCore3dSample();
  const otRows = psx3dOtRows(sample);
  assert.deepEqual(otRows.map((row) => row[0]), ['Base', 'Slot count', 'Used slots', 'Source']);
  assert.equal(otRows[0][1], '0x00014000');
  assert.equal(otRows[1][1], '16');
  assert.equal(otRows[2][1], '[7, 11] · 2 / 16');
  assert.equal(otRows[3][1], 'dma6');
  assert.doesNotMatch(otRows.flat().join(' '), /⚠/);

  const noOt = psx3dOtRows(makeCore3dSample({ orderingTable: null, coreDebug: { orderingTable: null, liveOrderingTable: null }, lastFrame: null }));
  assert.equal(noOt[0][1], 'no OT observed');
  assert.equal(noOt[1][1], NA);
  assert.equal(noOt[2][1], 'no used slots');
  assert.equal(noOt[3][1], 'no source');
  assert.equal(psx3dOtRows(makeCore3dSample({ orderingTable: null, coreDebug: { orderingTable: null, liveOrderingTable: null }, lastFrame: null }), 'de')[0][1], 'keine OT beobachtet');
  const missingOt = psx3dOtRows(null);
  assert.ok(missingOt.every((row) => row[1] === NA));
  assert.match(missingOt[0][2], /no OT tracker/);
  assert.ok(psx3dOtRows(null, 'de').every((row) => row[1] === 'nicht verfügbar'));
  const dma2 = psx3dOtRows(makeCore3dSample({ orderingTable: { base: 0x20000, slotCount: 8, usedSlots: [0, 3], source: 'dma2' }, coreDebug: { orderingTable: { base: 0x20000, slotCount: 8, usedSlots: [0, 3], source: 'dma2' } } }));
  assert.equal(dma2[0][1], '0x00020000');
  assert.equal(dma2[2][1], '[0, 3] · 2 / 8');
  assert.equal(dma2[3][1], 'dma2');
  const cpuOt = psx3dOtRows(makeCore3dSample({ orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' }, coreDebug: { orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' } } }));
  assert.equal(cpuOt[0][1], '0x00014000');
  assert.equal(cpuOt[2][1], '[7, 11] · 2 / 16');
  assert.equal(cpuOt[3][1], 'cpu (CPU stores)');
  assert.match(cpuOt[3][2], /cpu = CPU stores/);
  assert.match(cpuOt[3][2], /distinguished from dma6\/dma2/);
  assert.equal(psx3dOtRows(makeCore3dSample({ orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' }, coreDebug: { orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' } } }), 'de')[3][1], 'cpu (CPU-Stores)');
  const cpuRows = psx3dRows(makeCore3dSample({ orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' }, coreDebug: { orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' } } }));
  assert.equal(cpuRows.find((row) => row[0] === 'Ordering Table')[1], 'base 0x00014000 · 16 slot(s) · used [7, 11] · source cpu (CPU stores)');
  assert.match(cpuRows.find((row) => row[0] === 'Ordering Table')[2], /cpu = CPU stores/);
  const cpuHint = psx3dHint(makeCore3dSample({ orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' }, coreDebug: { orderingTable: { base: 0x14000, slotCount: 16, usedSlots: [7, 11], source: 'cpu' } } }));
  assert.match(cpuHint, /OT cpu \(CPU stores\) \[7, 11\]/);

  assert.deepEqual(psxHashCompare('', ''), { state: 'empty', text: 'Enter two hashes (SHA-256, 64 hex characters) to check one run against another.' });
  assert.equal(psxHashCompare(R40_HASH_A, '').state, 'empty');
  assert.match(psxHashCompare('', '', 'de').text, /Zwei Hashes eingeben/);
  assert.equal(psxHashCompare('abc', R40_HASH_A).state, 'invalid');
  assert.match(psxHashCompare('abc', R40_HASH_A).text, /64 hex characters/);
  assert.match(psxHashCompare('abc', R40_HASH_A, 'de').text, /Ungültiger Hash/);
  assert.deepEqual(psxHashCompare(` ${R40_HASH_A.toUpperCase()} `, R40_HASH_A), { state: 'equal', text: 'Equal: both hashes match.' });
  assert.equal(psxHashCompare(R40_HASH_A, R40_HASH_B).state, 'different');
  assert.equal(psxHashCompare(R40_HASH_A, R40_HASH_B, 'de').state, 'different');
  assert.match(psxHashCompare(R40_HASH_A, R40_HASH_B, 'de').text, /Unterschiedlich/);
  assert.doesNotMatch(psxHashCompare(R40_HASH_A, R40_HASH_B).text + psxHashCompare('', '').text, /⚠/);

  const blocks15 = ['cpu', 'tlb', 'cache', 'gte', 'spu', 'gpu', 'dma', 'ot', 'memory', 'debug', 'timers', 'intc', 'pads', 'sio', 'cdrom'];
  const v5Gfx = makeGfx({ saveState: { supported: true, version: 5, format: 'PSX save state', blocks: blocks15, migrated: false, migratedFrom: null, legacy: false } });
  const v5Row = psxSystemRows(v5Gfx).find((row) => row[0] === 'Save state');
  assert.equal(v5Row[1], 'v5 · 15 blocks');
  assert.match(v5Row[2], /Core save state, version v5 with 15 blocks/);
  assert.match(v5Row[2], /1 MiB VRAM\/GPU, DMA, OT, 2 MiB RAM, debug values/);
  assert.match(v5Row[2], /timers, INTC, pad, SIO and CD-ROM/);
  assert.match(v5Row[2], /v1–v4 states still load and are migrated to v5/);
  assert.match(v5Row[2], /Rewind ring with adjustable length \(default 300 frames, up to 1800/);
  assert.doesNotMatch(v5Row[2], /No rewind|not part of the save state/);
  const v5De = psxSystemRows(v5Gfx, 'de').find((row) => row[0] === 'Save state');
  assert.equal(v5De[1], 'v5 · 15 blocks');
  assert.match(v5De[2], /Kern-Save-State, Version v5 mit 15 Blöcken/);
  assert.match(v5De[2], /Timer, INTC, Pad, SIO und CD-ROM/);
  assert.match(v5De[2], /v1–v4-Stände laden weiter und werden auf v5 migriert/);
  assert.match(v5De[2], /Rewind-Ring mit einstellbarer Länge \(Standard 300 Frames, bis 1800/);

  const migratedGfx = makeGfx({ saveState: { supported: true, version: 5, blocks: blocks15, migrated: true, migratedFrom: 4, legacy: false } });
  const migratedRow = psxSystemRows(migratedGfx).find((row) => row[0] === 'Save state');
  assert.match(migratedRow[1], /^v5 · 15 blocks · migrated from v4$/);
  assert.match(migratedRow[2], /the last loaded state was v4 and was migrated to v5/);
  const migratedDe = psxSystemRows(migratedGfx, 'de').find((row) => row[0] === 'Save state');
  assert.match(migratedDe[1], /^v5 · 15 blocks · migriert von v4$/);
  assert.match(migratedDe[2], /Hinweis: Der zuletzt geladene Stand war v4 und wurde auf v5 migriert/);
  const migratedV3 = psxSystemRows(makeGfx({ saveState: { supported: true, version: 5, blocks: blocks15, migrated: true, migratedFrom: 3, legacy: false } })).find((row) => row[0] === 'Save state');
  assert.match(migratedV3[2], /the last loaded state was v3 and was migrated to v5/);

  const legacyGfx = makeGfx({ saveState: { supported: true, version: 5, blocks: [], migrated: true, migratedFrom: null, legacy: true } });
  const legacyRow = psxSystemRows(legacyGfx).find((row) => row[0] === 'Save state');
  assert.match(legacyRow[1], /migrated from legacy CPU state/);
  assert.match(legacyRow[2], /a legacy CPU state without a version field/);

  const unsupportedRow = psxSystemRows(makeGfx({ saveState: { supported: false } })).find((row) => row[0] === 'Save state');
  assert.equal(unsupportedRow[1], NA);
  assert.match(unsupportedRow[2], /does not support save states/);
  assert.doesNotMatch(psxSystemRows(v5Gfx).flat().join(' '), /⚠/);
});

test('round 41 PSX graphics: rewind rows and summary show ring state, position, length, memory and single-frame step', () => {
  const rewind = {
    available: true,
    enabled: true,
    capacity: 300,
    frames: 4,
    entries: 4,
    cursor: 2,
    position: 3,
    rewindable: 2,
    forwardable: 1,
    canRewind: true,
    canForward: true,
    seconds: 0.05,
    fixedFrames: 300,
    memoryBytes: 3 * 1024 * 1024,
    fps: 60,
    defaultFrames: 300,
    maxFrames: 1800,
    minFrames: 1,
    supportsSingleStep: true,
  };
  const rows = psxRewindRows(rewind);
  assert.deepEqual(rows.map((row) => row[0]), [
    'Rewind ring', 'Ring length', 'Ring position', 'Back / forward',
    'Memory', 'Single-frame step', 'Frame rate', 'Default / maximum',
  ]);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Rewind ring')[1], 'active');
  assert.equal(byName('Ring length')[1], '300 frames · 5.0 s · fixed');
  assert.equal(byName('Ring position')[1], '3 / 4');
  assert.equal(byName('Back / forward')[1], '2 back · 1 forward');
  assert.equal(byName('Memory')[1], '3.00 MB');
  assert.equal(byName('Single-frame step')[1], 'available');
  assert.equal(byName('Frame rate')[1], '60 fps');
  assert.equal(byName('Default / maximum')[1], '300 / 1800');
  assert.match(byName('Rewind ring')[2], /current state \+ 2 rewindable frames/);
  assert.match(byName('Ring position')[2], /After a rewind, later entries stay available for stepping forward/);
  assert.match(byName('Back / forward')[2], /1 s = 60 frames/);
  assert.match(byName('Memory')[2], /shared VRAM\/SPU RAM strings counted once/);
  assert.match(byName('Single-frame step')[2], /rewindFrames\(1\)/);
  const de = psxRewindRows(rewind, 'de');
  assert.equal(de.find((row) => row[0] === 'Rewind ring')[1], 'aktiv');
  assert.equal(de.find((row) => row[0] === 'Ring length')[1], '300 frames · 5,0 s · fest');
  assert.equal(de.find((row) => row[0] === 'Ring position')[1], '3 / 4');
  assert.equal(de.find((row) => row[0] === 'Memory')[1], '3,00 MB');
  assert.equal(de.find((row) => row[0] === 'Single-frame step')[1], 'verfügbar');
  assert.doesNotMatch(rows.flat().join(' ') + de.flat().join(' '), /⚠/);

  const summary = psxRewindSummary(rewind);
  assert.match(summary, /^Rewind active · position 3\/4 in ring \(2 frames back, 1 forward\) · length 300 frames \(5\.0 s\) · memory 3\.00 MB · single-frame step available$/);
  const summaryDe = psxRewindSummary(rewind, 'de');
  assert.match(summaryDe, /^Rewind aktiv · Position 3\/4 im Ring \(2 Frames zurück, 1 vor\) · Länge 300 Frames \(5,0 s\) · Speicher 3,00 MB · Einzel-Frame-Schritt verfügbar$/);
  assert.doesNotMatch(summary + summaryDe, /⚠/);

  // Single-frame step unavailable is honest, not invented.
  const noStep = { ...rewind, supportsSingleStep: false };
  assert.equal(psxRewindRows(noStep).find((row) => row[0] === 'Single-frame step')[1], NA);
  assert.match(psxRewindSummary(noStep), /single-frame step not available/);

  // Missing/disabled rewind reads not available (never throws, never warns).
  assert.match(psxRewindSummary(null), /^Rewind not available\.$/);
  assert.match(psxRewindSummary(null, 'de'), /^Rewind nicht verfügbar\.$/);
  assert.ok(psxRewindRows(null).slice(0, 7).every((row) => row[1] === NA));
  assert.equal(psxRewindRows(null).find((row) => row[0] === 'Default / maximum')[1], '300 / 1800');
  const off = psxRewindRows({ available: false, enabled: false, defaultFrames: 300, maxFrames: 1800 }, 'de');
  assert.equal(off.find((row) => row[0] === 'Rewind ring')[1], 'aus');
  assert.ok(psxRewindRows(null, 'de').slice(0, 7).every((row) => row[1] === 'nicht verfügbar'));
});

test('round 42 PSX graphics: CD audio rows show queue, XA, CD-DA, CD volume, ATV, Mute/Demute and DMA4 live — or not available', () => {
  const ch4 = {
    index: 4, name: 'SPU', madr: 0x00020800, bcr: 0x00000200, chcr: 0x00000200,
    dpcrEnabled: true, start: false, trigger: false, directionBit: 1, direction: 'from-ram',
    sync: 1, syncName: 'block', remainingWords: 0, remainingBytes: 0, dicrMask: true, dicrFlag: false,
  };
  const gfx = {
    cdrom: {
      audioActive: true, audioKind: 'xa', audioQueueFrames: 8852, audioQueueCapacityFrames: 9408,
      audioFramesProduced: 18816, audioFramesConsumed: 9964, audioFramesDropped: 0,
      xaFile: 1, xaChannel: 2,
      xaCoding: { codingInfo: 0x00, stereo: false, mono: true, sampleRate: 37800, bitDepth: 4, emphasis: false, reservedMode: false, reservedBitDepth: false, reservedBit7: false },
      cddaPlayback: false, cddaLoadedLba: null, cddaNextLba: null, cddaFramePos: null, cddaSectorFrames: 588,
      audioMuted: true, xaAdpcmMuted: false, adpctl: 0x01, atv: [0x80, 0x00, 0x80, 0x40],
      counters: {
        xaAdpcmSectors: 6, xaChannelSwitches: 1, xaFormatSwitches: 0, xaEmphasisSectors: 0,
        xaReservedCodingSectors: 0, subheaderCopyMismatches: 0, cddaStarts: 0, cddaSectorsDecoded: 0,
        audioEndOfDisc: 0, muteCommands: 2, demuteCommands: 1, audioStubStarts: 0,
      },
    },
    spu: {
      cdAudioVolumes: [0x0080, 0x0040], cdAudioEnable: true, externalAudioEnable: false, cdAudioReverb: false,
      cdAudioFramesSupplied: 1200, cdAudioFramesMixed: 1000,
    },
    dma: {
      dpcr: 0x0e0c0e0c, dicr: 0x90900000, irqLine: true, irq3Pulses: 2, waitingForSpu: false, lastMessage: '',
      counters: { gpuBlocks: 0, spuWords: 40, spuBlocks: 6, spuTransfers: 4, spuCycles: 224, spuBusConflicts: 2 }, channels: [null, null, null, null, ch4],
    },
    interrupts: { iStat: 0x88, iMask: 0x001, sources: [{ bit: 3, status: true }] },
  };
  const rows = psxCdAudioRows(gfx, 'en');
  assert.deepEqual(rows.map((row) => row[0]), [
    'Audio stream', 'Audio queue', 'XA channel', 'XA coefficient set', 'XA format', 'CD-DA',
    'CD volume (1F801DB0/DB2)', 'CD-ROM ATV (volume matrix)', 'Mute / Demute',
    'DMA4 transfer', 'DMA4 counters', 'DMA4 IRQ',
  ]);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Audio stream')[1], 'active · XA-ADPCM');
  assert.match(byName('Audio stream')[2], /nextAudioFrame\(\)/);
  assert.equal(byName('Audio queue')[1], '8852 / 9408 frames');
  assert.match(byName('Audio queue')[2], /9408 frames \(4×2352\)/);
  assert.match(byName('Audio queue')[2], /Produced 18816 · consumed 9964 · dropped 0/);
  assert.equal(byName('XA channel')[1], 'file 1 · channel 2');
  assert.match(byName('XA channel')[2], /Setfilter 1F801802h/);
  assert.match(byName('XA channel')[2], /XA sectors 6 · channel switches 1/);
  assert.equal(byName('XA coefficient set')[1], '4 sets (pos [0, 60, 115, 98] / neg [0, 0, -52, -55]) · active filter index not available');
  assert.match(byName('XA coefficient set')[2], /old\/older/);
  assert.equal(byName('XA format')[1], 'mono · 37800 Hz · 4 bit · no emphasis');
  assert.match(byName('XA format')[2], /Subheader coding-info byte 3 \(0x00\)/);
  assert.match(byName('XA format')[2], /4-tap Gaussian resampler \(SPU 512-entry table/);
  assert.match(byName('XA format')[2], /not the hardware 25-point zigzag/);
  assert.match(byName('XA format')[2], /8-bit XA is a model path/);
  assert.equal(byName('CD-DA')[1], 'inactive');
  assert.match(byName('CD-DA')[2], /588 stereo frames/);
  assert.equal(byName('CD volume (1F801DB0/DB2)')[1], 'AVOLL 0x0080 (128) = 100 % · AVOLR 0x0040 (64) = 50 %');
  assert.match(byName('CD volume (1F801DB0/DB2)')[2], /0x0080 = 128 = 100 %/);
  assert.match(byName('CD volume (1F801DB0/DB2)')[2], /CD audio enable bit 0 yes/);
  assert.match(byName('CD volume (1F801DB0/DB2)')[2], /CD frames supplied 1200 · CD frames mixed 1000/);
  assert.equal(byName('CD-ROM ATV (volume matrix)')[1], 'ATV0 L→L 0x80 (100 %) · ATV1 L→R 0x00 (0 %) · ATV2 R→R 0x80 (100 %) · ATV3 R→L 0x40 (50 %)');
  assert.equal(byName('Mute / Demute')[1], 'audio muted yes · XA ADPCM muted no · ADPCTL 0x01');
  assert.match(byName('Mute / Demute')[2], /mute 2 · demute 1/);
  assert.equal(byName('DMA4 transfer')[1], 'ch4 (SPU) · MADR 0x00020800 · BCR 0x00000200 · CHCR 0x00000200 · block · RAM→SPU · start no · remaining 0 words');
  assert.match(byName('DMA4 transfer')[2], /waitingForSpu no/);
  assert.equal(byName('DMA4 counters')[1], 'words 40 · blocks 6 · transfers 4 · cycles 224 · bus conflicts 2');
  assert.match(byName('DMA4 counters')[2], /timed cycles 224 · CPU bus conflicts 2/);
  assert.match(byName('DMA4 counters')[2], /Timing model values: 4 cycles per word, 16 per block\/slice, 2 per CPU access/);
  assert.match(byName('DMA4 transfer')[2], /Timed since Round 49: 4 cycles per word, 16 cycles block overhead, 2 cycles per CPU bus conflict/);
  assert.equal(byName('DMA4 IRQ')[1], 'DICR ch4 mask yes · flag yes · master enable yes · master flag yes · IRQ line asserted · INTC source 3 (DMA) yes');
  assert.match(byName('DMA4 IRQ')[2], /I_STAT 0x00000088 · I_MASK 0x00000001/);
  assert.match(byName('DMA4 IRQ')[2], /IRQ3 pulses 2/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // CD-DA state and a missing DMA4 channel are shown honestly.
  const cdda = psxCdAudioRows({
    ...gfx,
    cdrom: {
      ...gfx.cdrom, audioKind: 'cdda', audioQueueFrames: 0, audioFramesProduced: 0, audioFramesConsumed: 1666,
      xaFile: null, xaChannel: null, xaCoding: null, cddaPlayback: true, cddaLoadedLba: 18, cddaNextLba: 19,
      cddaFramePos: 490, cddaSectorFrames: 588, audioMuted: false, adpctl: 0,
    },
    dma: { ...gfx.dma, channels: [] },
  }, 'en');
  const cddaByName = (name) => cdda.find((row) => row[0] === name);
  assert.equal(cddaByName('Audio stream')[1], 'active · CD-DA');
  assert.equal(cddaByName('XA channel')[1], 'no XA stream yet');
  assert.equal(cddaByName('XA format')[1], 'no XA stream yet');
  assert.equal(cddaByName('CD-DA')[1], 'active · LBA 18 → next 19 · frame 490/588');
  assert.equal(cddaByName('DMA4 transfer')[1], 'not available');

  // German descriptions, never a warning symbol.
  const de = psxCdAudioRows(gfx, 'de');
  const deByName = (name) => de.find((row) => row[0] === name);
  assert.match(deByName('Audio queue')[2], /Kern-Audio-Queue/);
  assert.match(deByName('XA format')[2], /Der Kern resampelt mit dem 4-Tap-Gauss-Resampler \(512er-Tabelle des SPU/);
  assert.equal(deByName('DMA4 counters')[1], 'words 40 · blocks 6 · transfers 4 · cycles 224 · bus conflicts 2');
  assert.match(deByName('DMA4 counters')[2], /getimte Zyklen 224 · CPU-Buskonflikte 2/);
  assert.match(deByName('CD volume (1F801DB0/DB2)')[2], /CD-Lautstärke 1F801DB0h \(AVOLL\) \/ 1F801DB2h \(AVOLR\)/);
  assert.match(deByName('DMA4 IRQ')[2], /Kanal-4-Maske Bit 20 ja/);
  assert.equal(deByName('Mute / Demute')[1], 'audio muted ja · XA ADPCM muted nein · ADPCTL 0x01');
  assert.equal(deByName('Audio stream')[1], 'aktiv · XA-ADPCM');
  assert.equal(deByName('CD-DA')[1], 'inaktiv');
  assert.doesNotMatch(de.flat().join(' '), /⚠/);

  // Missing snapshot: every value is "not available" / "nicht verfügbar", never invented.
  const missing = psxCdAudioRows(null);
  assert.equal(missing.length, 12);
  for (const row of missing) assert.equal(row[1], NA, `${row[0]} not available`);
  assert.match(missing.find((row) => row[0] === 'Audio queue')[2], /not available/);
  const missingDe = psxCdAudioRows(null, 'de');
  for (const row of missingDe) assert.equal(row[1], 'nicht verfügbar', `${row[0]} nicht verfügbar`);
  assert.match(missingDe.find((row) => row[0] === 'CD volume (1F801DB0/DB2)')[2], /nicht verfügbar/);
  assert.doesNotMatch(missing.flat().join(' ') + missingDe.flat().join(' '), /⚠/);
});
// ---- Round 43: CD data path rows, CD image and save-state block version 1 ----

function makeCdPathGfx(overrides = {}) {
  const ch3 = {
    index: 3, name: 'CDROM', madr: 0x00030800, bcr: 0x00000100, chcr: 0x00000200,
    dpcrEnabled: true, start: false, trigger: false, directionBit: 0, direction: 'to-ram',
    sync: 1, syncName: 'block', remainingWords: 0, remainingBytes: 0, dicrMask: true, dicrFlag: true,
  };
  const base = {
    cdrom: {
      ring: {
        capacity: 8, length: 5, free: 3, lbas: [2, 3, 4, 5, 6], nextReadLba: 7, pendingLba: 1,
        exhausted: false, overruns: 0, sectorsSkipped: 0, flushes: 0, sectorsBuffered: 7, overrun: false,
      },
      dataRequest: {
        drqsts: false, dataActive: true, pos: 2048, size: 2048, remainingBytes: 0, lba: 0,
        bfrdReloads: 1, bfrdMidSectorWrites: 0, pendingData: true,
      },
      lastSectorCheck: { lba: 1, edcOk: true, eccOk: true, dataError: false, subchannelCrcOk: true },
      subchannelQ: {
        lba: 1, track: 1, index: 1, controlAdr: 0x41,
        bytes: [0x41, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x02, 0x01, 0xb4, 0x40, 0x00],
        crcOk: true, relativeBcd: [0, 0, 1], absoluteBcd: [0, 2, 1],
        locP: [1, 1, 0, 0, 1, 0, 2, 1],
      },
      counters: {
        edcErrors: 0, eccErrors: 0, sectorDataErrors: 0, subchannelQCrcErrors: 0,
        ringOverruns: 0, ringSectorsSkipped: 0, ringFlushes: 0, ringSectorsBuffered: 7,
        bfrdReloads: 1, bfrdMidSectorWrites: 0,
      },
    },
    dma: {
      dpcr: 0x10000000, waitingForCdrom: false, cdromResume: null, lastMessage: '',
      channels: [null, null, null, ch3],
      counters: { cdromWords: 512, cdromBlocks: 2, cdromTransfers: 1 },
    },
  };
  return {
    ...base,
    ...overrides,
    cdrom: { ...base.cdrom, ...(overrides.cdrom || {}) },
    dma: { ...base.dma, ...(overrides.dma || {}) },
  };
}

test('round 43 PSX graphics: CD data path rows show ring, BFRD/DRQSTS, EDC/ECC counters, subchannel Q and DMA3 live — or not available', () => {
  const rows = psxCdDataPathRows(makeCdPathGfx(), 'en');
  assert.deepEqual(rows.map((row) => row[0]), [
    'Ring state', 'Ring contents', 'BFRD / DRQSTS', 'EDC/ECC errors', 'Subchannel Q', 'DMA3 transfer', 'DMA3 counters',
  ]);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Ring state')[1], '5 / 8 sectors · overruns 0 · skipped 0 · flushes 0');
  assert.match(byName('Ring state')[2], /8-sector read-ahead ring of the CD-ROM controller \(Round 49\): fill 5 \/ 8 sectors \(free 3\)/);
  assert.match(byName('Ring state')[2], /buffered total 7 · overruns 0 · skipped sectors 0 · flushes 0/);
  assert.match(byName('Ring state')[2], /Read-ahead fills the ring in the background at the sector period \(600 cycles\)/);
  assert.match(byName('Ring state')[2], /Model: no HC05 buffer, no focus\/detect delays \(shell\/door and spin-up are model values, see the rows above\)/);
  assert.equal(byName('Ring contents')[1], 'LBAs [2, 3, 4, 5, 6] · next read LBA 7 · pending LBA 1 · exhausted no');
  assert.match(byName('Ring contents')[2], /Buffered sector LBAs in the ring \(oldest first\): \[2, 3, 4, 5, 6\]/);
  assert.match(byName('Ring contents')[2], /waiting presented sector \(pendingDataSector\) LBA 1/);
  assert.match(byName('Ring contents')[2], /GetlocL uses the presented sector/);
  assert.equal(byName('BFRD / DRQSTS')[1], 'DRQSTS no · FIFO 2048/2048 B · remaining 0 B · BFRD reloads 1 · mid-sector writes 0');
  assert.match(byName('BFRD / DRQSTS')[2], /BFRD \(HCHPCTL 1F801803h bit 7, bank 0\) and DRQSTS \(HSTS bit 6\): DRQSTS no/);
  assert.match(byName('BFRD / DRQSTS')[2], /data FIFO active, position 2048\/2048 B, 0 B left, sector LBA 0/);
  assert.match(byName('BFRD / DRQSTS')[2], /BFRD \(re\)loads the data view \(800h\/918h\/924h\): reloads 1 · BFRD mid-sector ignored and counted: 0/);
  assert.match(byName('BFRD / DRQSTS')[2], /DMA3 waits for DRQSTS\/BFRD/);
  assert.equal(byName('EDC/ECC errors')[1], 'EDC 0 · ECC 0 · sector data 0 · Q CRC 0 · last sector LBA 1: EDC ok · ECC ok · data error no · Q CRC ok');
  assert.match(byName('EDC/ECC errors')[2], /EDC errors 0 · ECC errors 0 · sector data errors 0 \(EDC or ECC invalid, DataReady status bit 0 ERROR\) · subchannel Q CRC errors 0/);
  assert.match(byName('EDC/ECC errors')[2], /Mode 1 and Mode 2 Form 1 with EDC \(CRC-32 0xD8018001\) and ECC \(Reed-Solomon GF 0x11D, P 86×24 \/ Q 52×43\)/);
  assert.match(byName('EDC/ECC errors')[2], /Form 2 4-byte EDC only, no ECC; audio sectors have no EDC\/ECC/);
  assert.match(byName('EDC/ECC errors')[2], /The sector stays readable despite an error/);
  assert.equal(byName('Subchannel Q')[1], 'LBA 1 · track 1 · index 1 · Q CRC ok · 0x41 0x01 0x01 0x00 0x00 0x01 0x00 0x02 0x01 0xB4 0x40 0x00');
  assert.match(byName('Subchannel Q')[2], /Subchannel Q of the presented sector \(LBA 1, track 1, index 1\): 12 bytes = control\/ADR 0x41/);
  assert.match(byName('Subchannel Q')[2], /relative MSF 00:00:01 · absolute MSF 00:02:01/);
  assert.match(byName('Subchannel Q')[2], /CRC-16 \(0x1021, big-endian bytes 9\/10\) · byte 11 = 0 · CRC status ok/);
  assert.match(byName('Subchannel Q')[2], /Q is synthesised from track\/LBA \(no raw P-W subchannel\)/);
  assert.match(byName('Subchannel Q')[2], /GetlocP returns Q bytes 1\.\.8 \[01 01 00 00 01 00 02 01\] · Q CRC error counter 0/);
  assert.equal(byName('DMA3 transfer')[1], 'ch3 (CDROM) · MADR 0x00030800 · BCR 0x00000100 · CHCR 0x00000200 · block · CDROM→RAM · start no · remaining 0 words · waiting for CD FIFO no');
  assert.match(byName('DMA3 transfer')[2], /DMA channel 3 \(CDROM\) registers 1F8010B0h \(MADR3\) \/ B4h \(BCR3\) \/ B8h \(CHCR3\)/);
  assert.match(byName('DMA3 transfer')[2], /With an empty FIFO the channel waits with START set \(waitingForCdrom no\)/);
  assert.match(byName('DMA3 transfer')[2], /Model without per-cycle timing/);
  assert.equal(byName('DMA3 counters')[1], 'words 512 · blocks 2 · transfers 1');
  assert.match(byName('DMA3 counters')[2], /words transferred 512 · blocks 2 · transfers 1/);
  assert.match(byName('DMA3 counters')[2], /DMA3 has no per-cycle timing/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // Overrun, BFRD reloads/mid-sector writes, Q CRC error, error counters and a waiting DMA3 transfer with resume state.
  const stress = psxCdDataPathRows(makeCdPathGfx({
    cdrom: {
      ring: {
        capacity: 8, length: 7, free: 1, lbas: [8, 9, 10, 11, 12, 13, 14], nextReadLba: 15, pendingLba: 7,
        exhausted: false, overruns: 5, sectorsSkipped: 5, flushes: 2, sectorsBuffered: 15, overrun: true,
      },
      dataRequest: {
        drqsts: true, dataActive: true, pos: 512, size: 2048, remainingBytes: 1536, lba: 3,
        bfrdReloads: 4, bfrdMidSectorWrites: 2, pendingData: false,
      },
      lastSectorCheck: { lba: 5, edcOk: false, eccOk: false, dataError: true, subchannelCrcOk: false },
      subchannelQ: {
        lba: 5, track: 1, index: 1, controlAdr: 0x41,
        bytes: [0x41, 0x01, 0x01, 0x00, 0x00, 0x05, 0x00, 0x02, 0x05, 0x3e, 0x35, 0x00],
        crcOk: false, relativeBcd: [0, 0, 5], absoluteBcd: [0, 2, 5],
        locP: [1, 1, 0, 0, 5, 0, 2, 5],
      },
      counters: {
        edcErrors: 1, eccErrors: 1, sectorDataErrors: 1, subchannelQCrcErrors: 1,
        ringOverruns: 5, ringSectorsSkipped: 5, ringFlushes: 2, ringSectorsBuffered: 15,
        bfrdReloads: 4, bfrdMidSectorWrites: 2,
      },
    },
    dma: {
      waitingForCdrom: true,
      cdromResume: { sync: 1, wordsDone: 128, wordCount: 512, block: 1, blockCount: 2, wordsDoneInBlock: 0, blockSize: 256, address: 0x00040000 },
      lastMessage: 'DMA3 waits for CD FIFO',
      channels: [null, null, null, { ...makeCdPathGfx().dma.channels[3], madr: 0x00040000, bcr: 0x00000201, chcr: 0x11000201, start: true, remainingWords: 384, remainingBytes: 1536 }],
    },
  }), 'en');
  const s = (name) => stress.find((row) => row[0] === name);
  assert.equal(s('Ring state')[1], '7 / 8 sectors · overruns 5 · skipped 5 · flushes 2');
  assert.match(s('Ring state')[2], /overrun occurred/);
  assert.equal(s('Ring contents')[1], 'LBAs [8, 9, 10, 11, 12, 13, 14] · next read LBA 15 · pending LBA 7 · exhausted no');
  assert.equal(s('BFRD / DRQSTS')[1], 'DRQSTS yes · FIFO 512/2048 B · remaining 1536 B · BFRD reloads 4 · mid-sector writes 2');
  assert.match(s('BFRD / DRQSTS')[2], /data FIFO active, position 512\/2048 B, 1536 B left, sector LBA 3/);
  assert.match(s('BFRD / DRQSTS')[2], /BFRD mid-sector ignored and counted: 2/);
  assert.equal(s('EDC/ECC errors')[1], 'EDC 1 · ECC 1 · sector data 1 · Q CRC 1 · last sector LBA 5: EDC failed · ECC failed · data error yes · Q CRC failed');
  assert.equal(s('Subchannel Q')[1], 'LBA 5 · track 1 · index 1 · Q CRC failed · 0x41 0x01 0x01 0x00 0x00 0x05 0x00 0x02 0x05 0x3E 0x35 0x00');
  assert.match(s('Subchannel Q')[2], /CRC status failed/);
  assert.match(s('Subchannel Q')[2], /Q CRC error counter 1/);
  assert.match(s('DMA3 transfer')[1], /ch3 \(CDROM\) · MADR 0x00040000 · BCR 0x00000201 · CHCR 0x11000201 · block · CDROM→RAM · start yes · remaining 384 words · waiting for CD FIFO yes/);
  assert.match(s('DMA3 transfer')[2], /waitingForCdrom yes/);
  assert.match(s('DMA3 transfer')[2], /Active transfer: SyncMode 1 · 128\/512 words · block 1\/2 \(0\/256 words\) · address 0x00040000/);
  assert.match(s('DMA3 transfer')[2], /Last message "DMA3 waits for CD FIFO"/);
  assert.doesNotMatch(stress.flat().join(' '), /⚠/);

  // German values and descriptions, never a warning symbol.
  const de = psxCdDataPathRows(makeCdPathGfx(), 'de');
  const d = (name) => de.find((row) => row[0] === name);
  assert.equal(d('Ring state')[1], '5 / 8 Sektoren · Überläufe 0 · übersprungen 0 · Flushes 0');
  assert.equal(d('Ring contents')[1], 'LBAs [2, 3, 4, 5, 6] · nächster Read-LBA 7 · Pending-LBA 1 · erschöpft nein');
  assert.equal(d('BFRD / DRQSTS')[1], 'DRQSTS nein · FIFO 2048/2048 B · Rest 0 B · BFRD-Reloads 1 · Mid-Sector-Writes 0');
  assert.equal(d('EDC/ECC errors')[1], 'EDC 0 · ECC 0 · Sektordaten 0 · Q-CRC 0 · letzter Sektor LBA 1: EDC ok · ECC ok · Datenfehler nein · Q-CRC ok');
  assert.match(d('EDC/ECC errors')[2], /EDC-Fehler 0 · ECC-Fehler 0 · Sektor-Datenfehler 0/);
  assert.match(d('Subchannel Q')[2], /relative MSF 00:00:01 · absolute MSF 00:02:01/);
  assert.equal(d('DMA3 transfer')[1], 'ch3 (CDROM) · MADR 0x00030800 · BCR 0x00000100 · CHCR 0x00000200 · block · CDROM→RAM · Start nein · Rest 0 Wörter · wartet auf CD-FIFO nein');
  assert.match(d('Subchannel Q')[2], /Control\/ADR 0x41/);
  assert.equal(d('DMA3 counters')[1], 'Wörter 512 · Blöcke 2 · Transfers 1');
  assert.doesNotMatch(de.flat().join(' '), /⚠/);
  const deStress = psxCdDataPathRows({ ...makeCdPathGfx(), cdrom: { ...makeCdPathGfx().cdrom, lastSectorCheck: { lba: 5, edcOk: false, eccOk: false, dataError: true, subchannelCrcOk: false }, subchannelQ: { ...makeCdPathGfx().cdrom.subchannelQ, crcOk: false }, counters: { ...makeCdPathGfx().cdrom.counters, edcErrors: 1, eccErrors: 1, sectorDataErrors: 1, subchannelQCrcErrors: 1 } } }, 'de');
  assert.match(deStress.find((row) => row[0] === 'EDC/ECC errors')[1], /letzter Sektor LBA 5: EDC fehlgeschlagen · ECC fehlgeschlagen · Datenfehler ja · Q-CRC fehlgeschlagen/);
  assert.match(deStress.find((row) => row[0] === 'Subchannel Q')[1], /Q-CRC fehlgeschlagen/);

  // Missing snapshot: every value is "not available" / "nicht verfügbar", never invented.
  const missing = psxCdDataPathRows(null);
  assert.equal(missing.length, 7);
  for (const row of missing) assert.equal(row[1], NA, `${row[0]} not available`);
  assert.match(missing.find((row) => row[0] === 'Ring state')[2], /not available/);
  assert.match(missing.find((row) => row[0] === 'DMA3 transfer')[2], /not available/);
  const missingDe = psxCdDataPathRows(null, 'de');
  for (const row of missingDe) assert.equal(row[1], 'nicht verfügbar', `${row[0]} nicht verfügbar`);
  assert.match(missingDe.find((row) => row[0] === 'EDC/ECC errors')[2], /nicht verfügbar/);
  assert.doesNotMatch(missing.flat().join(' ') + missingDe.flat().join(' '), /⚠/);
  // Partial snapshots keep missing pieces as "not available" instead of inventing values.
  const partial = psxCdDataPathRows({ cdrom: {}, dma: {} }, 'en');
  assert.equal(partial.find((row) => row[0] === 'Ring state')[1], NA);
  assert.equal(partial.find((row) => row[0] === 'Subchannel Q')[1], NA);
  assert.equal(partial.find((row) => row[0] === 'DMA3 transfer')[1], NA);
  assert.match(partial.find((row) => row[0] === 'DMA3 transfer')[2], /Channel 3 is missing from the DMA snapshot/);
  // German partial values stay German, including nested missing fields.
  const partialDe = psxCdDataPathRows({ cdrom: { dataRequest: { drqsts: null, dataActive: true, pos: null, size: null, remainingBytes: null, lba: null, bfrdReloads: 0, bfrdMidSectorWrites: 0, pendingData: false } }, dma: { channels: [{ index: 3, madr: null, bcr: null, chcr: null, syncName: null, direction: null, start: null, remainingWords: null }] } }, 'de');
  const bfrdDe = partialDe.find((row) => row[0] === 'BFRD / DRQSTS')[1];
  assert.match(bfrdDe, /FIFO nicht verfügbar\/nicht verfügbar B · Rest nicht verfügbar B/);
  assert.doesNotMatch(bfrdDe, /not available/);
  const dma3De = partialDe.find((row) => row[0] === 'DMA3 transfer')[1];
  assert.match(dma3De, /MADR nicht verfügbar · BCR nicht verfügbar · CHCR nicht verfügbar/);
  assert.doesNotMatch(dma3De, /not available|\bwords\b/);
  assert.equal(partial.find((row) => row[0] === 'DMA3 counters')[1], NA);
  // BFRD/DRQSTS alone works without ring or DMA data.
  const bfrdOnly = psxCdDataPathRows({ cdrom: { dataRequest: { drqsts: true, dataActive: false, pos: null, size: null, remainingBytes: null, lba: null, bfrdReloads: 0, bfrdMidSectorWrites: 0, pendingData: false }, drqsts: true } }, 'en');
  assert.equal(bfrdOnly.find((row) => row[0] === 'BFRD / DRQSTS')[1], 'DRQSTS yes · FIFO not available/not available B · remaining not available B · BFRD reloads 0 · mid-sector writes 0');
  assert.match(bfrdOnly.find((row) => row[0] === 'BFRD / DRQSTS')[2], /data FIFO inactive/);
});
test('round 43 PSX graphics: system rows show the loaded CD image and save-state block version 1 (old v4/v5 states load with defaults)', () => {
  const blocks = ['cpu', 'tlb', 'cache', 'gte', 'spu', 'gpu', 'dma', 'ot', 'memory', 'debug', 'timers', 'intc', 'pads', 'sio', 'cdrom'];
  const blockVersions = {
    cpu: null, tlb: 1, cache: 1, gte: 1, spu: 1, gpu: 1, dma: 1,
    ot: 1, memory: 1, debug: 1, timers: 1, intc: 1, pads: 1, sio: 1, cdrom: 1,
  };
  const gfx = makeGfx({
    program: { format: 'PolyCore PSX hex', origin: 0x80000000, wordCount: 607, size: 2428, romSize: 4000, romHash: 'ABCD1234' },
    cdImage: {
      loaded: true, file: 'polycore-r49-cd.img', name: 'polycore-r49-cd.img', round: 49,
      sectorCount: 24, byteLength: 56448, region: 'SCEE', discType: 'mode2',
      tracks: [{ number: 1, type: 'data', startLba: 0 }, { number: 2, type: 'audio', startLba: 16 }],
    },
    saveState: { supported: true, version: 5, blocks, blockVersion: 1, blockVersions, migrated: false },
  });
  const rows = psxSystemRows(gfx, 'en');
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.match(byName('Program')[2], /no BIOS loaded/);
  assert.equal(byName('CD image')[1], 'polycore-r49-cd.img · 24 sectors · 56448 B');
  assert.match(byName('CD image')[2], /file polycore-r49-cd\.img · 24 sectors · 56448 bytes · tracks #1 data @ LBA 0 · #2 audio @ LBA 16/);
  assert.match(byName('CD image')[2], /region SCEE · disc type mode2/);
  assert.match(byName('CD image')[2], /The image stays external \(not part of the save state\)/);
  assert.equal(byName('Save state')[1], 'v5 · 15 blocks · block version 1');
  assert.match(byName('Save state')[2], /Core save state, version v5 with 15 blocks/);
  assert.match(byName('Save state')[2], /block version 1 \(cpu no version field, tlb v1, cache v1, gte v1, spu v1, gpu v1, dma v1, ot v1, memory v1, debug v1, timers v1, intc v1, pads v1, sio v1, cdrom v1\)/);
  assert.match(byName('Save state')[2], /The new Round 49 fields \(8-sector ring, error counters, subchannel Q, DMA3\/DMA4 counters and timing\) are optional and the Round 50 fields \(MDEC block, memory card sectors in SIO, shell\/seek\/speed counters in CD-ROM\) are optional too; old v4\/v5 states load with defaults \(empty ring, counters 0, DMA3 not waiting, Q from the image, MDEC idle, cards as created, shell closed\)/);
  assert.match(byName('Save state')[2], /v1–v4 states still load and are migrated to v5/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // German labels: Blockversion 1.
  const de = psxSystemRows(gfx, 'de');
  const byNameDe = (name) => de.find((row) => row[0] === name);
  assert.equal(byNameDe('CD image')[1], 'polycore-r49-cd.img · 24 sectors · 56448 B');
  assert.match(byNameDe('CD image')[2], /Tracks #1 data @ LBA 0 · #2 audio @ LBA 16 · Region SCEE · Disc-Typ mode2/);
  assert.equal(byNameDe('Save state')[1], 'v5 · 15 blocks · Blockversion 1');
  assert.match(byNameDe('Save state')[2], /Blockversion 1 \(cpu ohne Versionsfeld, tlb v1/);
  assert.match(byNameDe('Save state')[2], /alte v4\/v5-Stände laden mit Defaults \(leerer Ring, Zähler 0, DMA3 wartet nicht, Q aus dem Image\)/);
  assert.doesNotMatch(de.flat().join(' '), /⚠/);

  // Legacy migration label and optional block version list with missing field.
  const migrated = psxSystemRows({ ...gfx, saveState: { supported: true, version: 5, blocks: ['cpu', 'dma', 'cdrom'], blockVersion: 1, blockVersions: { cpu: null, dma: 1, cdrom: 1 }, migrated: true, migratedFrom: 4 } }, 'en');
  const migratedRow = migrated.find((row) => row[0] === 'Save state');
  assert.equal(migratedRow[1], 'v5 · 3 blocks · block version 1 · migrated from v4');
  assert.match(migratedRow[2], /the last loaded state was v4 and was migrated to v5/);
  const legacy = psxSystemRows({ ...gfx, saveState: { supported: true, version: 5, blocks: ['cpu', 'dma'], blockVersion: 1, blockVersions: { cpu: null, dma: 1 }, migrated: true, legacy: true } }, 'en');
  assert.match(legacy.find((row) => row[0] === 'Save state')[1], /migrated from legacy CPU state/);

  // No image loaded in the snapshot (adapter object with loaded false) and missing snapshot data.
  const none = psxSystemRows({ ...gfx, cdImage: { loaded: false } }, 'en');
  assert.equal(none.find((row) => row[0] === 'CD image')[1], 'none loaded');
  const noneDe = psxSystemRows({ ...gfx, cdImage: { loaded: false } }, 'de');
  assert.equal(noneDe.find((row) => row[0] === 'CD image')[1], 'keins geladen');
  // Save state without block version fields (old snapshot shape): version/blocks only, block version "not available" in the description.
  const oldShape = psxSystemRows({ ...gfx, saveState: { supported: true, version: 5, blocks: ['cpu', 'dma'], migrated: false } }, 'en');
  const oldRow = oldShape.find((row) => row[0] === 'Save state');
  assert.equal(oldRow[1], 'v5 · 2 blocks');
  assert.match(oldRow[2], /block version not available/);
});

// ---- Round 44: MDEC status/image/hint, memory-card rows/table and CD R50 rows ----

function makeMdec(overrides = {}) {
  const counters = {
    commands: 6, decodeCommands: 4, quantCommands: 1, scaleCommands: 1, nopCommands: 0,
    decodeErrors: 1, truncatedStreams: 1, runPast63Errors: 0, wordsIn: 82, wordsOut: 216,
    blocksDecoded: 9, macroblocksDecoded: 4, resets: 1,
    ...(overrides.counters || {}),
  };
  return {
    present: true,
    status: 0x0a44ffff,
    busy: false, dreqIn: false, dreqOut: true, inFull: false, outEmpty: false,
    depthBits: 1, depth: '8bpp', signed: false, bit15: false, errorFlag: true,
    currentBlock: 4, remainingWords: 65535, coreBusy: false, coreErrorFlag: true,
    lastError: 'MDEC stream truncated: missing block data', command: null,
    outputWords: 16, paramWords: 0, enableIn: true, enableOut: true,
    qtY: Array.from({ length: 64 }, () => 0), qtUV: Array.from({ length: 64 }, () => 0),
    scale: Array.from({ length: 64 }, () => 0), counters,
    decodeCommands: 4, quantCommands: 1, scaleCommands: 1, resets: 1,
    decodeErrors: 1, truncatedStreams: 1, runPast63Errors: 0, wordsIn: 82, wordsOut: 216,
    blocksDecoded: 9, macroblocksDecoded: 4,
    vramRegion: { x: 0, y: 0, width: 24, height: 16, halfwords: 384 },
    ...overrides,
  };
}

test('round 44 PSX graphics: MDEC rows show live status bits (busy, DREQ0/1, depth, error flag), tables, counters and the VRAM excerpt', () => {
  const mdec = makeMdec();
  const rows = psxMdecRows(mdec, 'en');
  assert.deepEqual(rows.map((row) => row[0]), [
    'Status', 'Busy', 'DREQ0 (data-in)', 'DREQ1 (data-out)', 'Output depth', 'Input FIFO', 'Output FIFO',
    'Error flag', 'Last error', 'Block / remaining', 'Commands / tables', 'Counters', 'Decode errors',
    'VRAM excerpt', 'Model note',
  ]);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Status')[1], '0x0A44FFFF');
  for (const term of [
    'MDEC status register (1F801824h)', 'bit 31 OUT_EMPTY clear', 'bit 30 IN_FULL clear', 'bit 29 BUSY clear',
    'bit 28 DREQ0 (data-in) clear', 'bit 27 DREQ1 (data-out) set', 'bits 26-25 depth 1', 'bit 24 signed clear',
    'bit 23 bit15 clear', 'bit 22 ERROR set', 'bits 18-16 block 4', 'bits 15-0 remaining words 65535',
  ]) {
    assert.ok(byName('Status')[2].includes(term), `Status desc names ${term}`);
  }
  assert.equal(byName('Busy')[1], 'no');
  assert.match(byName('Busy')[2], /Status bit 29 BUSY: clear; the core marks running decode commands busy \(busy=no\)/);
  assert.equal(byName('DREQ0 (data-in)')[1], 'no');
  assert.match(byName('DREQ0 (data-in)')[2], /DMA channel 0 \(MDECin\) may write input words while DREQ0 is clear/);
  assert.equal(byName('DREQ1 (data-out)')[1], 'yes');
  assert.match(byName('DREQ1 (data-out)')[2], /DMA channel 1 \(MDECout\) may read output words while DREQ1 is set/);
  assert.equal(byName('Output depth')[1], '8bpp (bits 26-25 = 01) · signed no · bit15 no');
  assert.match(byName('Output depth')[2], /0 = 4bpp, 1 = 8bpp, 2 = 24bpp, 3 = 15bpp/);
  assert.equal(byName('Input FIFO')[1], 'not full');
  assert.match(byName('Input FIFO')[2], /Status bit 30 IN_FULL: clear · parameter words 0 · input enable yes · last pending command none/);
  assert.equal(byName('Output FIFO')[1], '16 words waiting');
  assert.match(byName('Output FIFO')[2], /Status bit 31 OUT_EMPTY: clear · output words waiting 16 · output enable yes/);
  assert.equal(byName('Error flag')[1], 'set');
  assert.match(byName('Error flag')[2], /Status bit 22 ERROR: set – a corrupt\/truncated stream sets the model error bit; the note above names the cause/);
  assert.equal(byName('Last error')[1], 'MDEC stream truncated: missing block data');
  assert.equal(byName('Block / remaining')[1], 'block 4 · remaining 65535');
  assert.equal(byName('Commands / tables')[1], 'decode 4 · quant 1 · scale 1 · resets 1 · QT Y 64 entries · QT UV 64 entries · scale table 64 entries');
  assert.equal(byName('Counters')[1], 'decode errors 1 · truncated streams 1 · run-past-63 0 · words in 82 · words out 216 · blocks 9 · macroblocks 4');
  assert.equal(byName('Decode errors')[1], '1 · truncated 1');
  assert.match(byName('Decode errors')[2], /truncatedStreams counts streams that ended before the required block data/);
  assert.equal(byName('VRAM excerpt')[1], '24×16 halfwords at (0,0) · 384 halfwords');
  assert.match(byName('VRAM excerpt')[2], /RGB555 \(bit 15 ignored\), the golden picture of mdec-decode\.hex/);
  assert.equal(byName('Model note')[1], 'ℹ info');
  assert.match(byName('Model note')[2], /MDEC model \(info, not errors\): RLE\/IDCT\/YUV decode in software, 4\/8\/24\/15-bit output, DMA0\/DMA1/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // Live 15bpp state with command pending and a busy core.
  const live = makeMdec({
    status: 0x3b800001, busy: true, coreBusy: true, dreqIn: true, dreqOut: false, inFull: true, outEmpty: true,
    depthBits: 3, depth: '15bpp', signed: true, bit15: true, errorFlag: false, coreErrorFlag: false, lastError: null,
    command: 2, outputWords: 0, paramWords: 3, currentBlock: 1, remainingWords: 1,
    decodeCommands: 2, quantCommands: 2, resets: 2, decodeErrors: 0, truncatedStreams: 0,
    counters: { decodeCommands: 2, quantCommands: 2, decodeErrors: 0, truncatedStreams: 0, resets: 2 },
    qtY: Array.from({ length: 64 }, () => 0), qtUV: [], scale: [],
  });
  const liveRows = psxMdecRows(live, 'en');
  const l = (name) => liveRows.find((row) => row[0] === name);
  assert.equal(l('Busy')[1], 'yes');
  assert.equal(l('DREQ0 (data-in)')[1], 'yes');
  assert.equal(l('DREQ1 (data-out)')[1], 'no');
  assert.equal(l('Output depth')[1], '15bpp (bits 26-25 = 11) · signed yes · bit15 yes');
  assert.equal(l('Input FIFO')[1], 'full');
  assert.match(l('Input FIFO')[2], /last pending command set quant/);
  assert.equal(l('Output FIFO')[1], 'empty');
  assert.equal(l('Error flag')[1], 'clear');
  assert.match(l('Error flag')[2], /the last stream decoded without an error/);
  assert.equal(l('Last error')[1], 'none');
  assert.equal(l('Commands / tables')[1], 'decode 2 · quant 2 · scale 1 · resets 2 · QT Y 64 entries · QT UV 0 entries · scale table 0 entries');
  assert.equal(l('Counters')[1], 'decode errors 0 · truncated streams 0 · run-past-63 0 · words in 82 · words out 216 · blocks 9 · macroblocks 4');

  // German rows: translated values, descriptions and not available.
  const de = psxMdecRows(mdec, 'de');
  const d = (name) => de.find((row) => row[0] === name);
  assert.equal(d('Status')[1], '0x0A44FFFF');
  assert.match(d('Status')[2], /MDEC-Statusregister \(1F801824h\).*Bit 27 DREQ1 \(Data-Out\) gesetzt.*Bit 22 ERROR gesetzt.*Bits 18-16 Block 4.*Bits 15-0 Restwörter 65535/);
  assert.equal(d('Busy')[1], 'nein');
  assert.match(d('Busy')[2], /Statusbit 29 BUSY: gelöscht; der Kern markiert laufende Dekodierbefehle als beschäftigt \(busy=nein\)/);
  assert.equal(d('DREQ0 (data-in)')[1], 'nein');
  assert.equal(d('DREQ1 (data-out)')[1], 'ja');
  assert.equal(d('Output depth')[1], '8bpp (bits 26-25 = 01) · signed nein · bit15 nein');
  assert.equal(d('Input FIFO')[1], 'nicht voll');
  assert.equal(d('Output FIFO')[1], '16 Wörter warten');
  assert.equal(d('Error flag')[1], 'gesetzt');
  assert.match(d('Error flag')[2], /Statusbit 22 ERROR: gesetzt – ein kaputter\/abgeschnittener Stream setzt das Modell-Fehlerbit/);
  assert.equal(d('Last error')[1], 'MDEC stream truncated: missing block data');
  assert.equal(d('Block / remaining')[1], 'block 4 · remaining 65535');
  assert.match(d('VRAM excerpt')[2], /RGB555 \(bit 15 ignored\), the golden picture of mdec-decode\.hex/);
  assert.doesNotMatch(de.flat().join(' '), /⚠/);

  // Missing MDEC data: every value is not available (EN) or nicht verfügbar (DE).
  const none = psxMdecRows(null, 'en');
  assert.equal(none.length, 14);
  assert.ok(none.every((row) => row[1] === NA), 'all MDEC rows read not available without data');
  assert.match(none[0][2], /MDEC not available: status bits, error flag and tables become available with an MDEC program \(mdec-decode\.hex\)/);
  const noneDe = psxMdecRows(null, 'de');
  assert.ok(noneDe.every((row) => row[1] === 'nicht verfügbar'), 'all MDEC rows read nicht verfügbar in German');
  assert.match(noneDe[0][2], /MDEC nicht verfügbar: Statusbits, Fehlerflag und Tabellen sind erst mit einem MDEC-Programm \(mdec-decode\.hex\) verfügbar/);
});

test('round 44 PSX graphics: MDEC hint names a corrupt stream, an ok stream, a missing command and missing data in DE and EN', () => {
  const broken = makeMdec();
  const brokenEn = psxMdecHint(broken, 'en');
  assert.match(brokenEn, /^Stream corrupt: MDEC stream truncated: missing block data – status bit 22 \(error flag\) is set, decode errors 1, truncated streams 1\./);
  assert.match(brokenEn, /The picture in the VRAM excerpt shows the last block decoded before the error; fix the stream or use a complete test block\./);
  const brokenDe = psxMdecHint(broken, 'de');
  assert.match(brokenDe, /^Stream beschädigt: MDEC stream truncated: missing block data – Statusbit 22 \(Fehlerflag\) ist gesetzt, Dekodierfehler 1, abgeschnittene Streams 1\./);
  assert.match(brokenDe, /Das Bild im VRAM-Ausschnitt zeigt den zuletzt erfolgreich dekodierten Block/);
  // Error flag alone or last error alone both trigger the corrupt-stream hint.
  assert.match(psxMdecHint(makeMdec({ errorFlag: true, lastError: null }), 'en'), /^Stream corrupt: stream truncated – status bit 22/);
  assert.match(psxMdecHint(makeMdec({ errorFlag: false, lastError: 'RLE run past 63' }), 'en'), /^Stream corrupt: RLE run past 63 – status bit 22/);
  assert.match(psxMdecHint(makeMdec({ errorFlag: true, lastError: null, decodeErrors: null, truncatedStreams: null }), 'en'), /^Stream corrupt: stream truncated – status bit 22 \(error flag\) is set, decode errors not available, truncated streams not available\./);

  const ok = makeMdec({ errorFlag: false, coreErrorFlag: false, lastError: null, decodeErrors: 0, truncatedStreams: 0 });
  assert.equal(psxMdecHint(ok, 'en'), 'Stream ok: error bit 22 clear · decode commands 4 · blocks 9 · output 8bpp; no corrupt stream detected.');
  assert.equal(psxMdecHint(ok, 'de'), 'Stream ok: Fehlerbit 22 gelöscht · Dekodierbefehle 4 · Blöcke 9 · Ausgabe 8bpp; kein beschädigter Stream erkannt.');
  assert.match(psxMdecHint(makeMdec({ errorFlag: false, lastError: null, decodeCommands: 0, blocksDecoded: 0 }), 'en'), /^No MDEC command yet: load and run mdec-decode\.hex to see the golden picture and status bits\.$/);
  assert.match(psxMdecHint(makeMdec({ errorFlag: false, lastError: null, decodeCommands: 0, blocksDecoded: 0 }), 'de'), /^Noch kein MDEC-Befehl: Lade mdec-decode\.hex und starte das Programm/);
  assert.equal(psxMdecHint(null, 'en'), `MDEC ${NA}: load and run mdec-decode.hex to see the picture and status bits live.`);
  assert.equal(psxMdecHint(null, 'de'), 'MDEC nicht verfügbar: Lade mdec-decode.hex und starte das Programm, um das Bild und die Statusbits live zu sehen.');
  for (const text of [brokenEn, brokenDe, psxMdecHint(ok, 'en'), psxMdecHint(ok, 'de'), psxMdecHint(null, 'de')]) {
    assert.doesNotMatch(text, /⚠/);
  }
});

test('round 44 PSX graphics: MDEC image converts the VRAM excerpt to RGB555 pixels (bit 15 ignored, no row wrap, null without VRAM)', () => {
  const vram = new Uint16Array(1024 * 512);
  vram[0] = 0x001f; // red at (0,0)
  vram[1] = 0x03e0; // green at (1,0)
  vram[2] = 0x8010; // red 16 with bit 15 set -> expanded 132
  vram[23] = 0x7c00; // blue at (23,0)
  vram[24] = 0x03e0; // next row, must not show up at (0,0) or (23,0)
  vram[1024] = 0x7c00; // blue at (0,1)
  vram[15 * 1024 + 23] = 0x7fff; // white at (23,15)
  const picture = psxMdecImage(vram);
  assert.ok(picture, 'image generated from VRAM');
  assert.equal(picture.width, 24);
  assert.equal(picture.height, 16);
  assert.equal(picture.x, 0);
  assert.equal(picture.y, 0);
  assert.equal(picture.halfwords, 384);
  assert.ok(picture.pixels instanceof Uint8ClampedArray);
  assert.equal(picture.pixels.length, 24 * 16 * 4);
  const px = (col, row) => Array.from(picture.pixels.slice((row * picture.width + col) * 4, (row * picture.width + col) * 4 + 4));
  assert.deepEqual(px(0, 0), [255, 0, 0, 255]);
  assert.deepEqual(px(1, 0), [0, 255, 0, 255]);
  assert.deepEqual(px(2, 0), [132, 0, 0, 255], '5-bit red 16 expands to 132 and bit 15 is ignored');
  assert.deepEqual(px(23, 0), [0, 0, 255, 255]);
  assert.deepEqual(px(0, 1), [0, 0, 255, 255]);
  assert.deepEqual(px(23, 15), [255, 255, 255, 255]);
  assert.deepEqual(px(22, 15), [0, 0, 0, 255]);
  assert.deepEqual(px(3, 0), [0, 0, 0, 255]);

  // Explicit region: offset x/y, compact width/height.
  const small = new Uint16Array(1024 * 512);
  small[7 * 1024 + 5] = 0x03e0;
  small[8 * 1024 + 6] = 0x7fff;
  const crop = psxMdecImage(small, { x: 5, y: 7, width: 2, height: 2 });
  assert.deepEqual({ width: crop.width, height: crop.height, x: crop.x, y: crop.y, halfwords: crop.halfwords }, { width: 2, height: 2, x: 5, y: 7, halfwords: 4 });
  assert.equal(crop.pixels.length, 16);
  assert.deepEqual(Array.from(crop.pixels.slice(0, 4)), [0, 255, 0, 255]);
  assert.deepEqual(Array.from(crop.pixels.slice(4, 8)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(crop.pixels.slice(12, 16)), [255, 255, 255, 255]);
  assert.equal(psxMdecImage(null), null);
  assert.equal(psxMdecImage(undefined), null);
  assert.equal(psxMdecImage([]), null);
  assert.equal(psxMdecImage({}), null);
});

function makeMemCardSnapshot(overrides = {}) {
  const bytes = Array.from({ length: 128 }, (_, i) => (i < 127 ? (0x40 + 3 * i) & 0xff : 0xbd));
  const port1 = {
    present: true, port: 1, size: 131072, sectorSize: 128, sectorCount: 1024,
    flag: 0, newCard: false, command: null, state: 0, address: 0,
    counters: { bytes: 290, reads: 1, writes: 1, getIds: 2, checksumErrors: 0, badSectors: 0, invalidCommands: 0, sessions: 15 },
    usedSectors: [{ index: 16, hex: '0010', nonZeroBytes: 127, checksum: 0x90, bytes }],
    usedSectorCount: 1, usedBytes: 128, nonZeroBytes: 127, freeBytes: 130944, totalSectorBytes: 131072,
  };
  return {
    supported: true, size: 131072, sectorSize: 128, sectorCount: 1024,
    ports: [port1, null], port1, port2: null, port2Present: false,
    cardMissing: 2, cardResponses: 290, sessionDevice: null,
    lastExchange: { sent: 0x52, port: 1, response: 0xff, ack: false, addressed: false, device: 'card-missing' },
    lastCommand: { port: 2, name: 'read', byte: 0x52 },
    ...overrides,
  };
}

test('round 44 PSX graphics: memory-card rows show card content, checksums, flag, last command, missing card and counters', () => {
  const mc = makeMemCardSnapshot();
  const rows = psxMemCardRows(mc, 'en');
  assert.deepEqual(rows.map((row) => row[0]), [
    'Card port 1', 'Card port 2', 'Card content', 'Sector checksums', 'Flag',
    'Last command', 'Last exchange', 'Missing card', 'Counters', 'Model note', 'Unavailable',
  ]);
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Card port 1')[1], 'present · 131072 B (128 KiB) · 1024 sectors × 128 B');
  assert.match(byName('Card port 1')[2], /Memory card on SIO0 port 1 \(128 KiB, 1024 × 128-byte sectors, JOY byte protocol\)/);
  assert.equal(byName('Card port 2')[1], 'missing');
  assert.match(byName('Card port 2')[2], /Port 2 has no card by default: 81h is not addressed, every response is FFh without \/ACK/);
  assert.equal(byName('Card content')[1], '1 used sector · 128 used · 127 non-zero bytes · 130944 free');
  assert.equal(byName('Sector checksums')[1], 'sector 0010: checksum 0x90');
  assert.match(byName('Sector checksums')[2], /XOR of address MSB, address LSB and the 128 data bytes \(PSX-SPX\)\. Error counters: checksumErrors 0 · badSectors 0/);
  assert.equal(byName('Flag')[1], '0x00 (bit 3 clear (written))');
  assert.match(byName('Flag')[2], /power-up 08h \(new card\); the first successful write clears bit 3 to 00h/);
  assert.equal(byName('Last command')[1], 'read (0x52) on port 2 – card missing');
  assert.match(byName('Last command')[2], /Last memory-card command observed on the SIO0 bus \(52h Read, 57h Write, 53h Get ID\)/);
  assert.equal(byName('Last exchange')[1], 'port 2: sent 0x52 → 0xFF · ACK no · card-missing');
  assert.equal(byName('Missing card')[1], 'port 2 missing · cardMissing 2 · cardResponses 290');
  assert.match(byName('Missing card')[2], /cardMissing counts bytes without \/ACK, cardResponses counts card answers on port 1/);
  assert.equal(byName('Counters')[1], 'bytes 290 · reads 1 · writes 1 · GetIDs 2 · sessions 15 · checksum errors 0 · bad sectors 0 · invalid commands 0');
  assert.equal(byName('Model note')[1], 'ℹ info');
  assert.match(byName('Model note')[2], /Memory Card model \(info, not errors\): 128 KiB RAM card, 1024 × 128-byte sectors/);
  assert.equal(byName('Unavailable')[1], NA);
  assert.match(byName('Unavailable')[2], /Not available in this model: not available for the Sony read extra delay/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // German: translated values, not available in DE; card payload row values stay numeric.
  const de = psxMemCardRows(mc, 'de');
  const d = (name) => de.find((row) => row[0] === name);
  assert.equal(d('Card port 1')[1], 'present · 131072 B (128 KiB) · 1024 sectors × 128 B');
  assert.match(d('Card port 1')[2], /Memory Card auf SIO0-Port 1 \(128 KiB, 1024 × 128-Byte-Sektoren, JOY-Byte-Protokoll\)/);
  assert.equal(d('Card port 2')[1], 'Karte fehlt');
  assert.equal(d('Flag')[1], '0x00 (Bit 3 gelöscht (beschrieben))');
  assert.equal(d('Last command')[1], 'read (0x52) on port 2 – Karte fehlt');
  assert.equal(d('Last exchange')[1], 'port 2: sent 0x52 → 0xFF · ACK nein · card-missing');
  assert.equal(d('Missing card')[1], 'Port 2 fehlt · cardMissing 2 · cardResponses 290');
  assert.equal(d('Unavailable')[1], 'nicht verfügbar');
  assert.match(d('Unavailable')[2], /nicht verfügbar/);
  assert.doesNotMatch(de.flat().join(' '), /⚠/);

  // Second card present on port 2 flips the missing-card and port rows.
  const both = makeMemCardSnapshot({
    ports: [makeMemCardSnapshot().port1, { ...makeMemCardSnapshot().port1, port: 2, flag: 8, newCard: true, usedSectors: [], usedSectorCount: 0, usedBytes: 0, nonZeroBytes: 0, freeBytes: 131072 }],
    port2: { ...makeMemCardSnapshot().port1, port: 2, flag: 8, newCard: true, usedSectors: [], usedSectorCount: 0, usedBytes: 0, nonZeroBytes: 0, freeBytes: 131072 },
    port2Present: true,
  });
  const bothRows = psxMemCardRows(both, 'en');
  assert.equal(bothRows.find((row) => row[0] === 'Card port 2')[1], 'present · 131072 B (128 KiB) · 1024 sectors × 128 B');
  assert.equal(bothRows.find((row) => row[0] === 'Missing card')[1], 'none (port 2 has a card)');

  // Empty card without traffic: no used sectors, new-card flag, no command, no exchange.
  const emptyPort = {
    present: true, port: 1, size: 131072, sectorSize: 128, sectorCount: 1024, flag: 8, newCard: true, command: null,
    counters: { bytes: 0, reads: 0, writes: 0, getIds: 0, checksumErrors: 0, badSectors: 0, invalidCommands: 0, sessions: 1 },
    usedSectors: [], usedSectorCount: 0, usedBytes: 0, nonZeroBytes: 0, freeBytes: 131072, totalSectorBytes: 131072,
  };
  const empty = makeMemCardSnapshot({ ports: [emptyPort, null], port1: emptyPort, cardMissing: 0, cardResponses: 0, lastCommand: null, lastExchange: null });
  const emptyRows = psxMemCardRows(empty, 'en');
  const e = (name) => emptyRows.find((row) => row[0] === name);
  assert.equal(e('Card content')[1], '0 used sectors · 0 used · 0 non-zero bytes · 131072 free');
  assert.equal(e('Sector checksums')[1], 'no used sectors');
  assert.equal(e('Flag')[1], '0x08 (new card, bit 3 set)');
  assert.equal(e('Last command')[1], 'none yet');
  assert.equal(e('Last exchange')[1], 'no exchange');
  assert.equal(e('Missing card')[1], 'port 2 missing · cardMissing 0 · cardResponses 0');
  assert.equal(psxMemCardRows(empty, 'de').find((row) => row[0] === 'Sector checksums')[1], 'keine benutzten Sektoren');
  assert.equal(psxMemCardRows(empty, 'de').find((row) => row[0] === 'Last command')[1], 'noch keiner');
  assert.equal(psxMemCardRows(empty, 'de').find((row) => row[0] === 'Last exchange')[1], 'kein Austausch');

  // Missing memory-card data: all values not available / nicht verfügbar.
  const none = psxMemCardRows(null, 'en');
  assert.equal(none.length, 11);
  assert.ok(none.every((row) => row[1] === NA));
  assert.match(none[0][2], /Memory card not available: the snapshot provides no card data \(card missing or core without memory-card support\)/);
  const noneDe = psxMemCardRows(null, 'de');
  assert.ok(noneDe.every((row) => row[1] === 'nicht verfügbar'));
  assert.match(noneDe[0][2], /Memory Card nicht verfügbar: der Snapshot liefert keine Kartenangaben/);
});

test('round 44 PSX graphics: memory-card sector table lists the 128-byte content of every used sector, a missing port 2 and unavailable data in DE and EN', () => {
  const mc = makeMemCardSnapshot();
  const table = psxMemCardSectorTable(mc, 'en');
  assert.deepEqual(table.columns, ['Port', 'Sector', 'Checksum', 'Non-zero bytes', 'Content (128 bytes, hex)']);
  assert.equal(table.missing, null);
  assert.equal(table.rows.length, 2);
  assert.deepEqual(table.rows[0].cells.slice(0, 4), ['Port 1', '0x0010', '0x90', '127/128']);
  const content = table.rows[0].cells[4];
  assert.ok(content.startsWith('40 43 46 49 4C 4F 52 55'), 'content hex starts with the written pattern');
  assert.equal(content.split(' ').length, 128, 'content lists all 128 bytes');
  assert.ok(content.endsWith('BD'), 'last content byte is BDh');
  assert.ok(content.split(' ').includes('00'), 'index 64 is the zero byte');
  assert.deepEqual(table.rows[1].cells, ['Port 2', 'missing', NA, NA, 'no card on this port']);
  assert.doesNotMatch(JSON.stringify(table), /⚠/);
  const tableDe = psxMemCardSectorTable(mc, 'de');
  assert.equal(tableDe.columns[4], 'Content (128 bytes, hex)');
  assert.deepEqual(tableDe.rows[1].cells, ['Port 2', 'Karte fehlt', 'nicht verfügbar', 'nicht verfügbar', 'keine Karte auf diesem Port']);
  assert.equal(tableDe.rows[0].cells[1], '0x0010');
  assert.equal(tableDe.rows[0].cells[2], '0x90');
  const emptyPort = { present: true, port: 1, usedSectors: [], usedSectorCount: 0, flag: 8, counters: {} };
  const emptyTable = psxMemCardSectorTable({ ports: [emptyPort, null], port1: emptyPort, port2: null }, 'en');
  assert.deepEqual(emptyTable.rows[0].cells, ['Port 1', 'none', NA, '0/128', 'card empty (0 used sectors)']);
  assert.deepEqual(psxMemCardSectorTable({ ports: [emptyPort, null], port1: emptyPort, port2: null }, 'de').rows[0].cells, ['Port 1', 'keine', 'nicht verfügbar', '0/128', 'Karte leer (0 benutzte Sektoren)']);
  const none = psxMemCardSectorTable(null, 'en');
  assert.equal(none.rows, null);
  assert.equal(none.missing, `Memory-card sectors ${NA}: no card content in the snapshot.`);
  const noneDe = psxMemCardSectorTable(null, 'de');
  assert.equal(noneDe.rows, null);
  assert.equal(noneDe.missing, 'Memory-Card-Sektoren nicht verfügbar: kein Karteninhalt im Snapshot.');
});

test('round 44 PSX graphics: CD rows add Door / shell, Spin-up, Seek distance and Speed 1x/2x live, with not available fallbacks', () => {
  // Old snapshot shape (makeCdrom has no Round 50 fields): the four new rows read not available.
  const oldRows = psxCdromRows(makeCdrom(), 'en');
  const old = (name) => oldRows.find((row) => row[0] === name);
  for (const name of ['Door / shell', 'Spin-up', 'Seek distance', 'Speed 1x/2x']) {
    assert.ok(old(name), `${name} row present`);
    assert.equal(old(name)[1], NA, `${name} not available without Round 50 fields`);
  }
  assert.equal(old('Door / shell')[2], 'The snapshot does not provide the CD shell/door state.');
  assert.equal(old('Spin-up')[2], 'The snapshot does not provide CD spin-up state.');
  assert.equal(old('Seek distance')[2], 'The snapshot does not provide CD seek-distance data.');
  assert.equal(old('Speed 1x/2x')[2], 'The snapshot does not provide the CD 1x/2x speed state.');
  const oldDe = psxCdromRows(makeCdrom(), 'de');
  for (const name of ['Door / shell', 'Spin-up', 'Seek distance', 'Speed 1x/2x']) {
    assert.equal(oldDe.find((row) => row[0] === name)[1], 'nicht verfügbar', `${name} nicht verfügbar in German`);
  }
  assert.ok(psxCdromRows(null, 'de').filter((row) => ['Door / shell', 'Spin-up', 'Seek distance', 'Speed 1x/2x'].includes(row[0])).every((row) => row[1] === 'nicht verfügbar'));

  // Live values from the core snapshot of cd-shell-door.hex.
  const live = makeCdrom({
    shellOpen: false, shellLatch: false, shellStatus: 4, shellOpens: 1, shellCloses: 1,
    motorOn: true, spinUpPending: false, spinUpRemaining: null, standbyCommands: 1, pauseCommands: 1,
    lastSeekDistance: 10, seekCommands: 1, seekDistanceTotal: 10, seekingActive: false, seeking: null,
    doubleSpeed: false, sectorPeriod: 600, doubleSpeedSwitches: 0,
  });
  const rows = psxCdromRows(live, 'en');
  const byName = (name) => rows.find((row) => row[0] === name);
  assert.equal(byName('Door / shell')[1], 'shell closed · latch clear · hook bits 0x04 (closed, no latch, motor on) · opens 1 · closes 1');
  assert.match(byName('Door / shell')[2], /Round 50 shell\/door model: model hook register 1F801060h, write 1 opens the shell and write 2 closes it/);
  assert.match(byName('Door / shell')[2], /Status bit 10h \(ShellOpen\) stays set while open or latched/);
  assert.equal(byName('Spin-up')[1], 'motor on · spin-up idle · standby commands 1 · pause commands 1');
  assert.match(byName('Spin-up')[2], /Round 50 model spin-up: closing the shell \(latch\) and Standby\/MotorOn from motor off start a 1200-cycle spin-up/);
  assert.equal(byName('Seek distance')[1], 'last distance 10 sectors · total 10 · seek commands 1 · active no');
  assert.match(byName('Seek distance')[2], /Round 50 seek timing: an explicit SeekL takes 300 \+ min\(4800, 32 × distance\) CPU cycles/);
  assert.equal(byName('Speed 1x/2x')[1], '1x (mode bit 7 clear) · sector period 600 cycles · speed switches 0');
  assert.match(byName('Speed 1x/2x')[2], /Round 50 1x\/2x mode: Setmode bit 7 switches the sector period between 600 cycles \(1x\) and 300 cycles \(2x\)/);
  assert.doesNotMatch(rows.flat().join(' '), /⚠/);

  // Shell open with latch, pending spin-up with remaining cycles, active seek to LBA 20, 2x mode.
  const busy = makeCdrom({
    shellOpen: true, shellLatch: true, shellStatus: 7, shellOpens: 2, shellCloses: 1,
    motorOn: true, spinUpPending: true, spinUpRemaining: 450, standbyCommands: 2, pauseCommands: 2,
    lastSeekDistance: 1, seekCommands: 2, seekDistanceTotal: 11, seekingActive: true, seeking: { logical: false, targetLba: 20 },
    doubleSpeed: true, sectorPeriod: 300, doubleSpeedSwitches: 1,
  });
  const busyRows = psxCdromRows(busy, 'en');
  assert.equal(busyRows.find((row) => row[0] === 'Door / shell')[1], 'shell open · latch set · hook bits 0x07 (open, latch set, motor on) · opens 2 · closes 1');
  assert.equal(busyRows.find((row) => row[0] === 'Spin-up')[1], 'motor on · spin-up pending · 450 cycles left · standby commands 2 · pause commands 2');
  assert.equal(busyRows.find((row) => row[0] === 'Seek distance')[1], 'last distance 1 sector · total 11 · seek commands 2 · active yes to LBA 20');
  assert.equal(busyRows.find((row) => row[0] === 'Speed 1x/2x')[1], '2x (mode bit 7 set) · sector period 300 cycles · speed switches 1');
  // Motor off with pending spin-up shows motor off; seeking object alone counts as active.
  const offRows = psxCdromRows(makeCdrom({
    shellOpen: false, shellLatch: false, shellStatus: 0, shellOpens: 1, shellCloses: 2,
    motorOn: false, spinUpPending: true, spinUpRemaining: 1200, standbyCommands: 3, pauseCommands: 1,
    lastSeekDistance: 0, seekCommands: 1, seekDistanceTotal: 0, seekingActive: false, seeking: { logical: true, targetLba: 7 },
    doubleSpeed: false, sectorPeriod: 600, doubleSpeedSwitches: 1,
  }), 'de');
  assert.equal(offRows.find((row) => row[0] === 'Door / shell')[1], 'shell closed · latch clear · hook bits 0x00 (closed, no latch, motor off) · opens 1 · closes 2');
  assert.equal(offRows.find((row) => row[0] === 'Spin-up')[1], 'motor off · spin-up pending · 1200 cycles left · standby commands 3 · pause commands 1');
  assert.equal(offRows.find((row) => row[0] === 'Seek distance')[1], 'last distance 0 sectors · total 0 · seek commands 1 · active yes to LBA 7');
  assert.equal(offRows.find((row) => row[0] === 'Speed 1x/2x')[1], '1x (mode bit 7 clear) · sector period 600 cycles · speed switches 1');
});
