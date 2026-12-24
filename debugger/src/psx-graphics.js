// Pure formatting helpers for the PSX debugger views (PlayStation R3000A).
// Every helper returns `[name, value, description]` rows or cell objects and
// never invents data: fields the snapshot does not provide read
// "not available" (debugger language is English, like the other panes).

export const PSX_NOT_AVAILABLE = 'not available';

export const PSX_GPR_NAMES = Object.freeze([
  'zero', 'at', 'v0', 'v1', 'a0', 'a1', 'a2', 'a3',
  't0', 't1', 't2', 't3', 't4', 't5', 't6', 't7',
  's0', 's1', 's2', 's3', 's4', 's5', 's6', 's7',
  't8', 't9', 'k0', 'k1', 'gp', 'sp', 'fp', 'ra',
]);

export const PSX_EXCEPTION_NAMES = Object.freeze({
  0: 'Interrupt',
  1: 'TLB modification',
  2: 'TLB load miss',
  3: 'TLB store miss',
  4: 'Address error on load (AdEL)',
  5: 'Address error on store (AdES)',
  6: 'Instruction bus error',
  7: 'Data bus error',
  8: 'Syscall',
  9: 'Break',
  10: 'Reserved instruction',
  11: 'Coprocessor unusable',
  12: 'Arithmetic overflow',
});

const NA = PSX_NOT_AVAILABLE;
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const isRegValue = (value) => isNum(value) && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const hex8 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
const hexOrNa = (value) => (isNum(value) ? `0x${hex8(value)}` : NA);
const intOrNa = (value) => (isNum(value) ? String(Math.trunc(value)) : NA);
const boolOrNa = (value) => (typeof value === 'boolean' ? value : null);
const yesNo = (value) => (value === null ? NA : value ? 'yes' : 'no');

function exceptionLabel(code) {
  if (!isRegValue(code)) return NA;
  return PSX_EXCEPTION_NAMES[code] ? `${PSX_EXCEPTION_NAMES[code]} (${code})` : `Exception ${code}`;
}

/** Register cells for the CPU section: PC, HI, LO plus the 32 GPRs (value null = not available). */
export function psxRegisterCells(snap) {
  const r = snap && snap.registers && typeof snap.registers === 'object' ? snap.registers : null;
  const value = (key) => {
    if (!r) return null;
    const v = r[key];
    return isRegValue(v) ? v : null;
  };
  const cells = [];
  for (const name of PSX_GPR_NAMES) cells.push({ name: `$${name}`, value: value(name), wide: false });
  cells.push({ name: 'PC', value: value('PC'), wide: true, pc: true });
  cells.push({ name: 'HI', value: value('HI'), wide: false });
  cells.push({ name: 'LO', value: value('LO'), wide: false });
  return cells;
}

/** Counter tiles for the CPU section. The PSX core has no cycleBase, so Absolute is not available. */
export function psxCycleCounters(snap) {
  const num = (key) => {
    if (!snap || !isNum(snap[key])) return null;
    return snap[key];
  };
  return [
    { id: 'ticks', label: 'Ticks', value: num('ticks'), title: 'CPU cycles since reset (R3000A foundation: one instruction = one cycle)' },
    { id: 'instructions', label: 'Instr', value: num('instructions'), title: 'Executed instructions since reset' },
    { id: 'absolute', label: 'Absolute', value: num('absoluteCycles'), title: 'Absolute cycle timeline (cycleBase + cycles); the PSX core does not provide cycleBase' },
  ];
}

/** Execution state rows: halt/end loop, delay slot, pending branch, load delay, last exception. */
export function psxStateRows(gfx) {
  const snap = gfx && typeof gfx === 'object' ? gfx : null;
  const ex = snap && snap.execution && typeof snap.execution === 'object' ? snap.execution : null;
  if (!ex) {
    return [
      ['Execution state', NA, 'The snapshot does not provide execution state fields.'],
      ['Delay slot', NA, ''],
      ['Pending branch', NA, ''],
      ['Load delay', NA, ''],
      ['Last exception', NA, ''],
    ];
  }
  const halted = boolOrNa(ex.halted);
  const endLoop = boolOrNa(ex.endLoop);
  const stateText = halted === null
    ? NA
    : halted ? (endLoop ? 'halted · end loop' : 'halted') : 'running';
  const stateDesc = halted === true
    ? 'PC sits on a self-branch (_halt: j _halt). Registers and RAM stay readable; Reset restarts the program.'
    : 'Each instruction costs 1 cycle in this foundation; no cache, write queue or pipeline stalls.';

  const inDelay = boolOrNa(ex.inDelaySlot);
  const branch = ex.pendingBranch && typeof ex.pendingBranch === 'object' ? ex.pendingBranch : null;
  let delayText = NA;
  let delayDesc = 'Next instruction is a branch delay slot.';
  if (inDelay !== null) {
    if (!inDelay) {
      delayText = 'no';
      delayDesc = 'No branch delay slot is pending.';
    } else {
      const taken = boolOrNa(branch && branch.taken);
      const target = branch && isNum(branch.target) ? `0x${hex8(branch.target)}` : NA;
      delayText = `yes · branch ${taken === null ? NA : taken ? 'taken' : 'not taken'} → ${target}`;
    }
  }

  let loadText = NA;
  let loadDesc = 'Delayed register write from the previous load (R3000A load delay slot).';
  if (Object.prototype.hasOwnProperty.call(ex, 'loadDelay')) {
    const load = ex.loadDelay;
    if (load === null) {
      loadText = 'none';
      loadDesc = 'No in-flight load write.';
    } else if (load && typeof load === 'object') {
      const name = typeof load.name === 'string' && load.name ? `$${load.name}` : (isNum(load.reg) ? `r${load.reg}` : '?');
      loadText = `${name} ← ${hexOrNa(load.value)}`;
      const sched = ex.loadDelayNext && typeof ex.loadDelayNext === 'object'
        ? ` · scheduled next: $${ex.loadDelayNext.name || '?'} ← ${hexOrNa(ex.loadDelayNext.value)}`
        : '';
      loadDesc = `In-flight load write lands after the next instruction${sched}.`;
    }
  }

  let exceptionText = NA;
  let exceptionDesc = '';
  if (Object.prototype.hasOwnProperty.call(ex, 'lastException')) {
    const last = ex.lastException;
    if (last === null) {
      exceptionText = 'none';
      exceptionDesc = 'No exception raised since reset.';
    } else if (last && typeof last === 'object') {
      exceptionText = `${exceptionLabel(last.code)} · EPC ${hexOrNa(last.epc)}`;
      exceptionDesc = `BD ${yesNo(boolOrNa(last.bd))} · BT ${yesNo(boolOrNa(last.bt))} · vector ${hexOrNa(last.vector)}`
        + ` · BadVAddr ${last.badVaddr === null || last.badVaddr === undefined ? NA : hexOrNa(last.badVaddr)}`
        + ` · instruction ${last.instruction === null || last.instruction === undefined ? NA : hexOrNa(last.instruction)}`;
    }
  }

  return [
    ['Execution state', stateText, stateDesc],
    ['Delay slot', delayText, delayDesc],
    ['Load delay', loadText, loadDesc],
    ['Last exception', exceptionText, exceptionDesc],
    ['Cycles', intOrNa(ex.cycles), 'CPU cycles since reset (R3000A foundation: 1 instruction = 1 cycle, no stalls).'],
    ['Instructions', intOrNa(ex.instructions), 'Executed instructions since reset.'],
    ['Frames', intOrNa(ex.frames), 'Frames run since ROM load or reset.'],
  ];
}

/** COP0 rows: Status (SR), Cause, EPC and BadVAddr, decoded from the live core registers. */
export function psxCop0Rows(gfx) {
  const cop0 = gfx && gfx.cop0 && typeof gfx.cop0 === 'object' ? gfx.cop0 : null;
  const val = (key) => {
    if (!cop0) return null;
    return isNum(cop0[key]) ? cop0[key] >>> 0 : null;
  };
  const sr = val('sr');
  const cause = val('cause');
  const epc = val('epc');
  const bad = val('badvaddr');

  let srDesc = NA;
  if (sr !== null) {
    const bits = [
      ['IEc', sr & 1], ['KUc', (sr >>> 1) & 1], ['IEp', (sr >>> 2) & 1], ['KUp', (sr >>> 3) & 1],
      ['IEo', (sr >>> 4) & 1], ['KUo', (sr >>> 5) & 1],
    ].filter(([, bit]) => bit).map(([name]) => name);
    const im = (sr >>> 8) & 0xff;
    srDesc = `IEc/KUc current mode bits: ${bits.length ? bits.join(', ') : 'none'} · IM 0x${im.toString(16).toUpperCase().padStart(2, '0')}`
      + ` · BEV ${sr & 0x00400000 ? 'set' : 'clear'} · CU0 ${sr & 0x10000000 ? 'set' : 'clear'}`;
  }

  let causeDesc = NA;
  if (cause !== null) {
    const code = (cause >>> 2) & 0x1f;
    const ip = (cause >>> 8) & 0xff;
    causeDesc = `ExcCode ${exceptionLabel(code)} · IP 0x${ip.toString(16).toUpperCase().padStart(2, '0')}`
      + ` · BD ${cause & 0x80000000 ? 'set' : 'clear'} · BT ${cause & 0x40000000 ? 'set' : 'clear'}`;
  }

  return [
    ['SR (Status)', hexOrNa(sr), srDesc],
    ['Cause', hexOrNa(cause), causeDesc],
    ['EPC', hexOrNa(epc), 'Exception program counter: address of the instruction that raised the last exception (branch address for BD exceptions).'],
    ['BadVAddr', hexOrNa(bad), 'Address of the last address-error exception (AdEL/AdES).'],
  ];
}

/** Memory map rows for KUSEG, KSEG0, KSEG1 (plus the unmapped KSEG2 note). */
export function psxMemoryRows(gfx) {
  const memory = gfx && gfx.memory && typeof gfx.memory === 'object' ? gfx.memory : null;
  const ramSize = memory && isNum(memory.ramSize) ? memory.ramSize : null;
  const ramText = ramSize === null ? NA : `${Math.round(ramSize / 1024)} KiB`;
  const regions = memory && Array.isArray(memory.regions) ? memory.regions : null;
  const byName = (name) => (regions ? regions.find((region) => region && region.name === name) || null : null);
  const baseDesc = `29-bit physical mask · maps to 2 MiB main RAM (${ramText}) at physical 0x00000000; reads are side-effect-free.`;

  const row = (name, note) => {
    const region = byName(name);
    if (!region) return [name, NA, `The snapshot does not provide the ${name} region.`];
    if (region.mapped === false) return [name, `${hexOrNa(region.start)}–${hexOrNa(region.end)}`, 'not mapped · no TLB in this core'];
    const range = `${hexOrNa(region.start)}–${hexOrNa(region.end)}`;
    const cached = boolOrNa(region.cached);
    return [name, range, `${cached === null ? NA : cached ? 'cached' : 'uncached'} · ${note || baseDesc}`];
  };

  const kseg2 = !regions || !byName('KSEG2')
    ? ['KSEG2', NA, `The snapshot does not provide the KSEG2 region.`]
    : ['KSEG2', 'not mapped', 'KSEG2 (0xC0000000–0xFFFFFFFF) needs the TLB; this core has no MMU/TLB, so reads return 0.'];
  return [
    row('KUSEG', 'direct-mapped via 29-bit mask to 2 MiB main RAM (no TLB yet)'),
    row('KSEG0', 'cached kernel window, direct-mapped via 29-bit mask to 2 MiB main RAM'),
    row('KSEG1', 'uncached kernel window, direct-mapped via 29-bit mask to 2 MiB main RAM'),
    kseg2,
  ];
}

/** System rows: program, model limits and unsupported features as ℹ notes (never errors). */
export function psxSystemRows(gfx) {
  const program = gfx && gfx.program && typeof gfx.program === 'object' ? gfx.program : null;
  const programText = program
    ? `@${hexOrNa(program.origin)} · ${intOrNa(program.wordCount)} words · ${intOrNa(program.size)} B · ROM ${intOrNa(program.romSize)} B · #${typeof program.romHash === 'string' && program.romHash ? program.romHash : NA}`
    : NA;
  return [
    ['Core', 'R3000A · CPU only', 'systems/psx: MIPS-I interpreter + 2 MiB RAM bus stub. One instruction = one cycle; no cache, write queue, GTE/COP2 or TLB.'],
    ['Program', programText, `Plain-text test program (${program && program.format ? program.format : NA}); no BIOS, no CD image.`],
    ['Model limits', 'ℹ GPU, CD, SPU, timer, DMA, INTC missing', 'ℹ Model limits, not errors: GPU, CD-ROM, SPU, timers, DMA and the interrupt controller (INTC) are not built yet. The screen is a placeholder and audio is silent.'],
    ['BIOS / CD / EXE', 'ℹ not supported', 'ℹ No BIOS, no CD images, no PS-X EXE or ELF: only plain-text test programs (@origin + hex words) load.'],
    ['Save state / input', NA, 'Save states, controllers, memory cards and audio output are not implemented in the PSX core yet (not available, not an error).'],
  ];
}
