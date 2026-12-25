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
    ['Core', 'R3000A · GPU · DMA · timers · INTC · SIO', 'systems/psx: MIPS-I interpreter, 2 MiB RAM bus, GPU (1 MiB VRAM, software rasteriser, 320×240 output), DMA controller (channels 2 GPU and 6 OTC), three root counters/timers, INTC (I_STAT/I_MASK → Cause.IP2), DigitalPad and SIO0. One instruction = one cycle; no cache, write queue, GTE/COP2 or TLB.'],
    ['Program', programText, `Plain-text test program (${program && program.format ? program.format : NA}); no BIOS, no CD image.`],
    ['Model limits', 'ℹ CD, SPU, GTE, MMU/TLB, cache, BIOS missing', 'ℹ Model limits, not errors: CD-ROM, SPU, GTE, MMU/TLB, cache and BIOS are not built yet. Timer assumptions: dot clock 11/7 per CPU cycle, HBlank every 2154 CPU cycles, IRQ pulse width 2 timer ticks; SIO0 ACK delay and /ACK pulse are 100 CPU cycles each. Audio is silent; display output is a fixed 320×240 RGB888 frame.'],
    ['BIOS / CD / EXE', 'ℹ not supported', 'ℹ No BIOS, no CD images, no PS-X EXE or ELF: only plain-text test programs (@origin + hex words) load.'],
    ['Save state', NA, 'Save states and rewind are not implemented in the PSX core yet (not available, not an error).'],
    ['Input', 'keyboard · Gamepad API · DigitalPad 5A41', 'Keyboard arrows/WASD, Enter/Space, X/O/V/T and the standard Gamepad API drive the PSX DigitalPad on SIO0 port 1. Bytes move only while JOY_CTRL.1 (Select) and TXEN are active.'],
  ];
}

// ---- GPU / DMA / VRAM (Round 33) ------------------------------------------

const GPU_STAT_BITS = Object.freeze({
  ODE2: 0x00002000,
  IRS: 0x00400000,
  DREQ: 0x02000000,
  IDLE: 0x04000000,
  RFFL: 0x08000000,
  WFEP: 0x10000000,
});
const GPU_DMA_DIRECTION_LABELS = Object.freeze([
  'off', 'FIFO write (WFNF)', 'FIFO write (WFEP)', 'readback (RFFL)',
]);
const DMA_SYNC_NAMES = Object.freeze(['burst', 'block', 'linked list', 'reserved']);

/** True when `value` is a live Uint16Array/Uint8Array-style VRAM buffer of 1024x512 halfwords. */
export function isPsxVram(vram) {
  return !!vram && typeof vram === 'object' && isNum(vram.length) && vram.length >= 1024 * 512;
}

/** Decode one VRAM halfword at pixel (x, y): halfword address and RGB555 value plus mask bit 15. */
export function psxVramReadout(x, y, value) {
  if (!isNum(x) || !isNum(y) || !isNum(value)) return NA;
  const px = Math.trunc(x) & 0x3ff;
  const py = Math.trunc(y) & 0x1ff;
  const address = ((py << 10) | px) >>> 0;
  const raw = value & 0xffff;
  const r = raw & 31;
  const g = (raw >>> 5) & 31;
  const b = (raw >>> 10) & 31;
  const rgb555 = raw & 0x7fff;
  const hex = (v, digits) => `0x${(v >>> 0).toString(16).toUpperCase().padStart(digits, '0')}`;
  return `Halfword ${hex(address, 5)} · x=${px}, y=${py} · raw ${hex(raw, 4)} · RGB555 ${hex(rgb555, 4)} (R${r} G${g} B${b}) · mask bit ${(raw & 0x8000) ? 1 : 0}`;
}

/** GPU status rows: GPUSTAT and its bits (ready flags, DMA request, field, interlace, DMA direction, display area). */
export function psxGpuStatusRows(gpu) {
  const g = gpu && typeof gpu === 'object' ? gpu : null;
  const status = g && isRegValue(g.status) ? g.status >>> 0 : null;
  if (!g || status === null) {
    return [
      ['GPUSTAT', NA, 'The snapshot does not provide the PSX GPU status register.'],
      ['Ready (IDLE · WFEP · RFFL)', NA, ''],
      ['DMA request', NA, ''],
      ['Field', NA, ''],
      ['Interlaced', NA, ''],
      ['DMA direction', NA, ''],
      ['Display area', NA, ''],
    ];
  }
  const bit = (mask) => (status & mask) !== 0;
  const dreq = bit(GPU_STAT_BITS.DREQ);
  const idle = bit(GPU_STAT_BITS.IDLE);
  const rffl = bit(GPU_STAT_BITS.RFFL);
  const wfep = bit(GPU_STAT_BITS.WFEP);
  const fieldBit = bit(GPU_STAT_BITS.ODE2);
  const interlaced = bit(GPU_STAT_BITS.IRS);
  const dmd = (status >>> 29) & 3;

  const displayMode = g.displayMode;
  const modeKnown = isNum(displayMode);
  const mode = modeKnown ? (displayMode >>> 0) : 0;
  const widthRes = (mode & 0x40) ? 368 : [256, 320, 512, 640][mode & 3];
  const displayDisabled = boolOrNa(g.displayDisabled);
  const hasRange = [g.displayX1, g.displayX2, g.displayY1, g.displayY2, g.displayStartX, g.displayStartY].every(isNum);
  const areaText = hasRange
    ? `X ${g.displayX1}–${g.displayX2} · Y ${g.displayY1}–${g.displayY2} · start ${g.displayStartX},${g.displayStartY}`
    : NA;
  const areaDesc = hasRange
    ? `GP1(06h/07h) display range and GP1(05h) display start; `
      + `mode ${modeKnown ? `${widthRes} px horizontal, ${interlaced ? 'interlaced' : 'progressive'}, ${mode & 0x10 ? '24-bit' : '15-bit'} colour` : NA}, `
      + `${displayDisabled === null ? NA : displayDisabled ? 'display off' : 'display on'}; frame output fixed 320×240 RGB888.`
    : 'The snapshot does not provide the display range/start registers.';

  return [
    ['GPUSTAT', hexOrNa(status), 'GPUSTAT (0x1F801814 read) from the GPU core; bits 24-28 are parser/ready state, not a timed busy period.'],
    ['Ready (IDLE · WFEP · RFFL)', `IDLE ${yesNo(idle)} · WFEP ${yesNo(wfep)} · RFFL ${yesNo(rffl)}`, 'GPUSTAT.26 IDLE (command parser idle), .28 WFEP (ready for GPU write commands and upload data), .25 RFFL (VRAM-to-CPU readback data available).'],
    ['DMA request', yesNo(dreq), 'GPUSTAT.25 DREQ: 1 when the selected DMA direction is ready (WFNF always; WFEP while no command is pending; RFFL while readback data is available).'],
    ['Field', `${fieldBit ? 1 : 0} · ${fieldBit ? 'long' : 'short'}`, 'GPUSTAT.13 ODE2: 1 while interlace is off or the modelled field is long. The core only toggles interlaceField; there is no 262/263-line field timing.'],
    ['Interlaced', yesNo(interlaced), 'GPUSTAT.22 IRS from GP1(08h).5. The 480-line output and field parity timing are not modelled; output stays 320×240.'],
    ['DMA direction', `${dmd} · ${GPU_DMA_DIRECTION_LABELS[dmd]}`, 'GPUSTAT.30-29 DMD from GP1(04h): 0 off, 1 FIFO write (not full), 2 FIFO write (empty), 3 readback. The core keeps CHCR.24 start pending until direction 1 or 2 is selected.'],
    ['Display area', areaText, areaDesc],
  ];
}

/** GP0/GP1 command list rows: address, decoded name and raw word (empty array = no commands yet, null = log missing). */
export function psxGpuCommandRows(gpu, port = 'gp0') {
  const key = port === 'gp1' ? 'gp1' : 'gp0';
  const log = gpu && gpu.commandLog && typeof gpu.commandLog === 'object' ? gpu.commandLog[key] : null;
  if (!Array.isArray(log)) return null;
  return log.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      return { address: NA, name: NA, word: NA };
    }
    return {
      address: isRegValue(entry.address) ? `0x${hex8(entry.address)}` : NA,
      name: typeof entry.name === 'string' && entry.name ? entry.name : NA,
      word: isRegValue(entry.word) ? `0x${hex8(entry.word)}` : NA,
    };
  });
}

/** DMA rows: DPCR/DICR with masks and flags, plus every channel with direction, remaining size and DICR flag. */
export function psxDmaRows(dma) {
  const d = dma && typeof dma === 'object' ? dma : null;
  if (!d) {
    return [
      ['DPCR', NA, 'The snapshot does not provide the PSX DMA controller state.'],
      ['DICR', NA, ''],
      ['DICR flags', NA, ''],
      ['IRQ line', NA, ''],
      ['DMA channels', NA, 'The snapshot does not provide DMA channel registers.'],
    ];
  }
  const channels = Array.isArray(d.channels) ? d.channels : null;
  const dpcr = isRegValue(d.dpcr) ? d.dpcr >>> 0 : null;
  const dicr = isRegValue(d.dicr) ? d.dicr >>> 0 : null;
  const channelLabel = (index) => {
    const entry = channels && channels[index];
    const name = entry && typeof entry.name === 'string' && entry.name ? entry.name : null;
    return name ? `ch${index} (${name})` : `ch${index}`;
  };
  const enabled = [];
  const masks = [];
  const flags = [];
  const channelCount = channels ? Math.max(7, channels.length) : 7;
  for (let i = 0; i < channelCount; i++) {
    if (dpcr !== null && (dpcr & (1 << (i * 4 + 3)))) enabled.push(channelLabel(i));
    if (dicr !== null && (dicr & (1 << (16 + i)))) masks.push(channelLabel(i));
    if (dicr !== null && (dicr & (1 << (24 + i)))) flags.push(channelLabel(i));
  }
  const dpcrDesc = dpcr === null
    ? 'The snapshot does not provide DPCR.'
    : `0x1F8010F0 DMA control: channels enabled in DPCR: ${enabled.length ? enabled.join(', ') : 'none'} (bit 3 of each nibble).`;
  let dicrDesc = 'The snapshot does not provide DICR.';
  let flagsDesc = '';
  if (dicr !== null) {
    const timing = dicr & 0x3f;
    const masterEnable = (dicr & (1 << 23)) !== 0;
    const masterFlag = (dicr & 0x80000000) !== 0;
    const busError = (dicr & 0x8000) !== 0;
    dicrDesc = `0x1F8010F4 DMA interrupt control: timing ${timing} · master enable ${masterEnable ? 'set' : 'clear'} · master flag ${masterFlag ? 'set' : 'clear'} · bus error ${busError ? 'set' : 'clear'}.`;
    flagsDesc = `Channel flags (bits 24-30, write 1 to clear): ${flags.length ? flags.join(', ') : 'none'} · masks (bits 16-22): ${masks.length ? masks.join(', ') : 'none'} · master flag = bus error OR (master enable AND any channel flag).`;
  } else {
    flagsDesc = 'The snapshot does not provide DICR masks and flags.';
  }
  const irq = boolOrNa(d.irqLine);
  const irqDesc = 'DICR.31 master flag level; drives INTC source bit 3 (DMA) while set.';
  const rows = [
    ['DPCR', dpcr === null ? NA : hexOrNa(dpcr), dpcrDesc],
    ['DICR', dicr === null ? NA : hexOrNa(dicr), dicrDesc],
    ['DICR flags', dicr === null ? NA : `channels: ${flags.length ? flags.join(', ') : 'none'} · masks: ${masks.length ? masks.join(', ') : 'none'}`, flagsDesc],
    ['IRQ line', irq === null ? NA : irq ? 'asserted' : 'clear', irqDesc],
  ];
  if (!channels || !channels.length) {
    rows.push(['DMA channels', NA, 'The snapshot does not provide DMA channel registers.']);
    return rows;
  }
  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i] && typeof channels[i] === 'object' ? channels[i] : null;
    if (!ch) {
      rows.push([`DMA${i}`, NA, 'The snapshot does not provide this DMA channel.']);
      continue;
    }
    const index = isNum(ch.index) ? Math.trunc(ch.index) : i;
    const name = typeof ch.name === 'string' && ch.name ? ch.name : `ch${index}`;
    const dir = typeof ch.direction === 'string'
      ? ch.direction
      : (isNum(ch.directionBit) ? (ch.directionBit & 1 ? 'from-ram' : 'to-ram') : null);
    const dirText = dir === 'from-ram' ? 'RAM→device' : dir === 'to-ram' ? 'device→RAM' : NA;
    const sync = isNum(ch.sync) ? (ch.sync & 3) : null;
    const syncText = typeof ch.syncName === 'string' && ch.syncName ? ch.syncName : (sync === null ? NA : DMA_SYNC_NAMES[sync]);
    let remText = NA;
    if (isNum(ch.remainingWords)) {
      const bytes = isNum(ch.remainingBytes) ? ch.remainingBytes : ch.remainingWords * 4;
      remText = `${intOrNa(ch.remainingWords)} words (${intOrNa(bytes)} B)`;
    } else if (sync === 2) {
      remText = 'n/a (linked list)';
    }
    const flag = boolOrNa(ch.dicrFlag);
    const mask = boolOrNa(ch.dicrMask);
    const dpcrState = boolOrNa(ch.dpcrEnabled);
    const start = boolOrNa(ch.start);
    const value = `${dirText} · ${syncText} · ${remText} · flag ${yesNo(flag)}`;
    const desc = `MADR ${hexOrNa(ch.madr)} · BCR ${hexOrNa(ch.bcr)} · CHCR ${hexOrNa(ch.chcr)} · ${yesNo(dpcrState)} in DPCR · start ${yesNo(start)} · DICR mask ${yesNo(mask)}`;
    rows.push([`DMA${index} · ${name}`, value, desc]);
  }
  return rows;
}

// ---- Timers / INTC / Controller (Round 34) ---------------------------------

const PSX_INTC_SOURCES = Object.freeze([
  'VBLANK', 'GPU', 'CDROM', 'DMA', 'TIMER0', 'TIMER1', 'TIMER2', 'PAD', 'SIO', 'SPU', 'PIO',
]);
const PSX_PAD_BUTTON_NAMES = Object.freeze([
  ['Select', 0x0001], ['L3', 0x0002], ['R3', 0x0004], ['Start', 0x0008],
  ['Up', 0x0010], ['Right', 0x0020], ['Down', 0x0040], ['Left', 0x0080],
  ['L2', 0x0100], ['R2', 0x0200], ['L1', 0x0400], ['R1', 0x0800],
  ['Triangle', 0x1000], ['Circle', 0x2000], ['Cross', 0x4000], ['Square', 0x8000],
]);
const hex4 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(4, '0');
const hex2 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(2, '0');

function naFor(lang) {
  return String(lang || 'en').toLowerCase().startsWith('de') ? 'nicht verfügbar' : NA;
}

function yn(value, na = NA) {
  return typeof value === 'boolean' ? (value ? 'yes' : 'no') : na;
}

function timerClockFromBits(index, modeBits) {
  if (index === 2) {
    const syncEnable = (modeBits & 0x0001) !== 0;
    const syncMode = (modeBits >>> 1) & 7;
    if (syncEnable && (syncMode === 0 || syncMode === 3)) return 'stopped';
    return (modeBits & 0x0200) !== 0 ? 'system/8' : 'system';
  }
  if (index === 0 && (modeBits & 0x0100) !== 0) return 'dotclock';
  if (index === 1 && (modeBits & 0x0100) !== 0) return 'hblank';
  return 'system';
}

const TIMER_CLOCK_TEXT = Object.freeze({
  system: 'system clock',
  dotclock: 'dotclock (11/7 per CPU cycle)',
  hblank: 'HBlank (every 2154 CPU cycles)',
  'system/8': 'system clock / 8',
  stopped: 'stopped (sync gate)',
});

/** Timer rows: three root counters with counter, target, mode bits, flags and IRQ state. */
export function psxTimerRows(timers, lang = 'en') {
  const na = naFor(lang);
  const channels = timers && Array.isArray(timers.channels) ? timers.channels : null;
  const rows = [];
  for (let index = 0; index < 3; index++) {
    const t = channels ? channels[index] : null;
    if (!t || typeof t !== 'object' || !isNum(t.counter) || !isNum(t.target)) {
      rows.push([
        `Timer ${index}`,
        na,
        channels ? 'The snapshot does not provide this timer.' : 'The snapshot does not provide PSX timer state.',
      ]);
      continue;
    }
    const modeBits = isNum(t.modeBits) ? (t.modeBits & 0x3ff) : (isNum(t.mode) ? (t.mode & 0x3ff) : null);
    const mode = isNum(t.mode) ? (t.mode >>> 0) : null;
    const syncEnable = modeBits === null ? null : (modeBits & 0x0001) !== 0;
    const syncMode = modeBits === null ? null : ((modeBits >>> 1) & 7);
    const reset = modeBits === null ? null : (modeBits & 0x0008) !== 0;
    const compare = modeBits === null ? null : (modeBits & 0x0010) !== 0;
    const overflow = modeBits === null ? null : (modeBits & 0x0020) !== 0;
    const repeat = modeBits === null ? null : (modeBits & 0x0040) !== 0;
    const toggle = modeBits === null ? null : (modeBits & 0x0080) !== 0;
    const clock = typeof t.clock === 'string' && t.clock
      ? t.clock
      : (modeBits === null ? null : timerClockFromBits(index, modeBits));
    const intf = boolOrNa(t.intf);
    const equf = boolOrNa(t.equf);
    const ovff = boolOrNa(t.ovff);
    const irqActive = typeof t.irqActive === 'boolean'
      ? t.irqActive
      : (typeof t.irqPending === 'boolean' ? t.irqPending : null);
    const irqRequest = boolOrNa(t.irqRequest);
    const irqEnabled = boolOrNa(t.irqEnabled);
    const syncText = syncEnable === null
      ? na
      : syncEnable ? `on (GATM mode ${syncMode})` : 'off';
    const clockText = clock === null ? na : (TIMER_CLOCK_TEXT[clock] || clock);
    const value = `counter 0x${hex4(t.counter)} · target 0x${hex4(t.target)} · IRQ active ${yn(irqActive, na)}`;
    const desc = [
      `MODE ${mode === null ? na : `0x${hex4(mode)}`}`,
      `Sync ${syncText}`,
      `Reset ${yn(reset, na)}`,
      `Compare ${yn(compare, na)}`,
      `Overflow ${yn(overflow, na)}`,
      `Repeat ${yn(repeat, na)}`,
      `Toggle ${yn(toggle, na)}`,
      `Clock source ${clockText}`,
      `INTF ${intf === null ? na : intf ? '1 (no IRQ)' : '0 (IRQ)'}`,
      `EQUF ${yn(equf, na)}`,
      `OVFF ${yn(ovff, na)}`,
      `IRQ request ${yn(irqRequest, na)}`,
      `I_STAT source ${yn(irqActive, na)}`,
      `I_MASK ${yn(irqEnabled, na)}`,
    ].join(' · ');
    rows.push([`Timer ${index}`, value, desc]);
  }
  return rows;
}

/** INTC rows: I_STAT/I_MASK bit list, IRQ line to the CPU and last accepted exception. */
export function psxInterruptRows(interrupts, lang = 'en') {
  const na = naFor(lang);
  const src = interrupts && typeof interrupts === 'object' ? interrupts : null;
  const iStat = src && isRegValue(src.iStat) ? (src.iStat >>> 0) : null;
  const iMask = src && isRegValue(src.iMask) ? (src.iMask >>> 0) : null;
  const irqLine = src ? boolOrNa(src.irqLine) : null;
  const causeIp2 = src ? boolOrNa(src.causeIp2) : null;
  const cpuIec = src ? boolOrNa(src.cpuIec) : null;
  const cpuIm2 = src ? boolOrNa(src.cpuIm2) : null;
  const sources = src && Array.isArray(src.sources) ? src.sources : null;

  let exceptionText = na;
  let exceptionDesc = 'The snapshot does not provide the last exception.';
  if (src && Object.prototype.hasOwnProperty.call(src, 'lastException')) {
    const ex = src.lastException;
    if (ex === null) {
      exceptionText = 'none';
      exceptionDesc = 'No exception taken since reset.';
    } else if (ex && typeof ex === 'object') {
      exceptionText = `${exceptionLabel(ex.code)} · EPC ${hexOrNa(ex.epc)}`;
      exceptionDesc = `BD ${yn(boolOrNa(ex.bd), na)} · BT ${yn(boolOrNa(ex.bt), na)} · vector ${hexOrNa(ex.vector)}`
        + ` · BadVAddr ${ex.badVaddr === null || ex.badVaddr === undefined ? na : hexOrNa(ex.badVaddr)}`
        + ` · instruction ${ex.instruction === null || ex.instruction === undefined ? na : hexOrNa(ex.instruction)}`;
    }
  }

  const lineDesc = `(I_STAT & I_MASK) != 0 drives COP0 Cause.IP2 (${causeIp2 === null ? `IP2 ${na}` : `IP2 ${causeIp2 ? 'set' : 'clear'}`})`
    + `; the CPU takes the Interrupt exception when Status.IEc (${yn(cpuIec, na)}) and Status.IM2 (${yn(cpuIm2, na)}) are set.`;
  const rows = [
    ['I_STAT', iStat === null ? na : `0x${hex8(iStat)}`, 'Interrupt status 0x1F801070: an IRQ source sets its bit on a 0→1 edge; writing 0 clears the bit, writing 1 leaves it unchanged.'],
    ['I_MASK', iMask === null ? na : `0x${hex8(iMask)}`, 'Interrupt mask 0x1F801074: 1 enables a source, 0 disables it; bits 11-15 are always 0.'],
    ['IRQ line to CPU', irqLine === null ? na : irqLine ? 'asserted' : 'clear', lineDesc],
    ['Last exception', exceptionText, exceptionDesc],
  ];
  for (let bit = 0; bit < PSX_INTC_SOURCES.length; bit++) {
    const name = PSX_INTC_SOURCES[bit];
    const entry = sources ? (sources.find((s) => s && s.bit === bit) || sources[bit] || null) : null;
    const status = entry && typeof entry.status === 'boolean'
      ? entry.status
      : (iStat === null ? null : (iStat & (1 << bit)) !== 0);
    const mask = entry && typeof entry.mask === 'boolean'
      ? entry.mask
      : (iMask === null ? null : (iMask & (1 << bit)) !== 0);
    const active = status !== null && mask !== null ? (status && mask) : null;
    const value = `I_STAT ${status === null ? na : status ? 'set' : 'not set'}`
      + ` · I_MASK ${mask === null ? na : mask ? 'set' : 'not set'}`
      + ` · line ${active === null ? na : active ? 'active' : 'inactive'}`;
    const desc = `Bit ${bit} · ${name}: edge-triggered I_STAT source, ${mask === null ? `mask ${na}` : mask ? 'enabled in I_MASK' : 'masked in I_MASK'}`
      + `${status === null ? '' : `, I_STAT bit ${status ? 'set' : 'not set'}`}.`;
    rows.push([`Bit ${bit} · ${name}`, value, desc]);
  }
  return rows;
}

/** Localized keyboard/Gamepad binding plan for the debugger Controller tab. */
export function psxControllerPlanRows(lang = 'en') {
  const de = String(lang || 'en').toLowerCase().startsWith('de');
  if (de) {
    return [
      ['Steuerkreuz', 'Pfeiltasten oder WASD', 'Pfeiltasten (↑ ↓ ← →) oder W A S D bewegen das PSX-Steuerkreuz.'],
      ['Start / Select', 'Enter / Leertaste', 'Enter (oder Num Enter) = Start, Leertaste = Select.'],
      ['Gesichtstasten', 'X = Kreuz · O = Kreis · V = Viereck · T = Dreieck', 'Tastatur: X = Kreuz (Cross), O = Kreis (Circle), V = Viereck (Square), T = Dreieck (Triangle).'],
      ['Gamepad', 'D-Pad/linker Stick · A/B/X/Y = Kreuz/Kreis/Viereck/Dreieck · Back/Start = Select/Start', 'Standard-Gamepad-API (navigator.getGamepads): Buttons 0–3 = A/B/X/Y, 8 = Back/Select, 9 = Start, 12–15 = D-Pad, linker Stick mit Totzone.'],
      ['Select-Gate', 'Bytes nur bei aktivem Select (JOY_CTRL.1)', 'Der PSX-Kern überträgt SIO0-Bytes nur, während Select (JOY_CTRL.1) und TXEN (JOY_CTRL.0) gesetzt sind; DR-Writes ohne Select werden verworfen.'],
    ];
  }
  return [
    ['D-pad', 'Arrow keys or WASD', 'Arrow keys (↑ ↓ ← →) or W A S D move the PSX D-pad.'],
    ['Start / Select', 'Enter / Space', 'Enter (or Num Enter) = Start, Space = Select.'],
    ['Face buttons', 'X = Cross · O = Circle · V = Square · T = Triangle', 'Keyboard face buttons: X (Cross), O (Circle), V (Square), T (Triangle).'],
    ['Gamepad', 'D-pad/left stick · A/B/X/Y = Cross/Circle/Square/Triangle · Back/Start = Select/Start', 'Standard Gamepad API (navigator.getGamepads): buttons 0–3 = A/B/X/Y, 8 = Back/Select, 9 = Start, 12–15 = D-pad, left stick with deadzone.'],
    ['Select gate', 'Bytes only while JOY_CTRL.1 Select is active', 'The PSX core transfers SIO0 bytes only while Select (JOY_CTRL.1) and TXEN (JOY_CTRL.0) are set; DR writes without Select are ignored.'],
  ];
}

/** Controller rows: JOY_MODE/BAUD/CTRL/STAT, RX FIFO, Select, pressed buttons and SIO counters. */
export function psxControllerRows(controller, lang = 'en') {
  const na = naFor(lang);
  const c = controller && typeof controller === 'object' ? controller : null;
  const mode = c && isNum(c.mode) ? (c.mode >>> 0) : null;
  const baud = c && isNum(c.baud) ? (c.baud & 0xffff) : null;
  const ctrl = c && isNum(c.ctrl) ? (c.ctrl & 0xffff) : null;
  const stat = c && isNum(c.stat) ? (c.stat & 0xffff) : null;
  const select = c ? boolOrNa(c.select) : null;
  const port = c && isNum(c.port) ? c.port : null;
  const txEnable = c ? boolOrNa(c.txEnable) : null;
  const rxEnable = c ? boolOrNa(c.rxEnable) : null;
  const ackIrqEnable = c ? boolOrNa(c.ackIrqEnable) : null;
  const rxFifo = c && Array.isArray(c.rxFifo) ? c.rxFifo.map((b) => b & 0xff) : null;
  const pad = c && c.pad && typeof c.pad === 'object' ? c.pad : null;
  const buttons = pad && isNum(pad.buttons) ? (pad.buttons & 0xffff) : null;
  const pressedMask = pad && isNum(pad.pressedMask)
    ? (pad.pressedMask & 0xffff)
    : (buttons === null ? null : (~buttons) & 0xffff);
  const pressedNames = pressedMask === null
    ? null
    : PSX_PAD_BUTTON_NAMES.filter(([, bit]) => (pressedMask & bit) !== 0).map(([name]) => name);
  const buttonStates = pressedMask === null
    ? null
    : PSX_PAD_BUTTON_NAMES.map(([name, bit]) => `${name} ${(pressedMask & bit) !== 0 ? 'yes' : 'no'}`).join(' · ');
  const exchange = c && c.lastExchange && typeof c.lastExchange === 'object' ? c.lastExchange : null;

  let statDesc;
  if (stat === null) {
    statDesc = `JOY_STAT ${na}.`;
  } else {
    const bits = [
      stat & 0x0001 ? 'TX ready' : null,
      stat & 0x0002 ? 'RX FIFO not empty' : null,
      stat & 0x0004 ? 'TX empty' : null,
      stat & 0x0008 ? 'parity error' : null,
      stat & 0x0080 ? '/ACK low (DSR)' : null,
      stat & 0x0200 ? 'IRQ request (JOY_STAT.9)' : null,
    ].filter(Boolean);
    statDesc = `JOY_STAT (0x1F801044): ${bits.length ? bits.join(', ') : 'no flags set'} · IRQ flag ${yn(boolOrNa(c && c.irqFlag), na)} · bits 11-31 baud timer ${na} (core returns 0).`;
  }

  const rows = [
    ['JOY_MODE', mode === null ? na : `0x${hex4(mode)}`, `JOY_MODE (0x1F801048): CPOL ${mode === null ? na : (mode & 0x0100) ? 'set' : 'clear'} · stored mask 013Fh (bits 0-5 baud factor, bit 8 CPOL; bits 6-7 read 0).`],
    ['BAUD', baud === null ? na : `0x${hex4(baud)}`, 'JOY_BAUD (0x1F80104E): 16-bit reload value; the core stores it but does not model the SCK/BAUD timer.'],
    ['CTRL', ctrl === null ? na : `0x${hex4(ctrl)}`, `JOY_CTRL (0x1F80104A): TXEN ${yn(txEnable, na)} · Select ${yn(select, na)} · RXEN ${yn(rxEnable, na)} · ACK IRQ enable ${yn(ackIrqEnable, na)} · port ${port === null ? na : port + 1}; stored bits 0-2 and 8-13 (3F07h).`],
    ['STAT', stat === null ? na : `0x${hex4(stat)}`, statDesc],
    ['Select', select === null ? na : select ? 'active (low)' : 'inactive (high)', `JOY_CTRL.1 Select: ${select === null ? na : select ? 'active' : 'inactive'}. Input bytes are exchanged only while Select is active; DR writes without Select are ignored by the core.`],
    ['RX FIFO', rxFifo === null ? na : rxFifo.length === 0 ? 'empty · 0/8' : `${rxFifo.length} byte${rxFifo.length === 1 ? '' : 's'} · ${rxFifo.map((b) => `0x${hex2(b)}`).join(' ')} · ${rxFifo.length}/8`, '8-entry RX FIFO (oldest first). DR reads pop entries: 8-bit one entry, 16-bit one entry plus next preview, 32-bit four entries; empty reads return FFFFh.'],
    ['Pressed buttons', pressedMask === null ? na : pressedNames.length ? pressedNames.join(', ') : 'none', buttons === null ? `DigitalPad state ${na}.` : `Active-low pad mask 0x${hex4(buttons)} · pressed mask 0x${hex4(pressedMask)} · ${buttonStates}`],
    ['Digital pad', !pad ? na : !pad.present ? 'not present' : `present · ID 5A41 · ${pad.sessions ?? na} session(s)`, !pad ? `Port ${port === null ? '?' : port + 1} pad ${na}.` : `DigitalPad on port ${port === null ? '?' : port + 1} (optional port 2 ${na} when detached): state ${pad.state ?? na} · addressed ${yn(boolOrNa(pad.addressed), na)} · selected ${yn(boolOrNa(pad.selected), na)}.`],
    ['Last exchange', !exchange ? (c ? 'none' : na) : `sent 0x${hex2(exchange.sent)} → 0x${hex2(exchange.response)} · ACK ${yn(boolOrNa(exchange.ack), na)} · ${exchange.addressed ? 'addressed' : 'not addressed'}`, exchange ? `Last SIO0 byte: port ${isNum(exchange.port) ? exchange.port + 1 : na}; response pushed into the RX FIFO.` : 'No byte exchange yet.'],
    ['Counters', !c ? na : `transfers ${intOrNa(c.transfers)} · ignored ${intOrNa(c.ignoredTransfers)} · ACKs ${intOrNa(c.acks)}`, `Bytes written ${intOrNa(c && c.bytesWritten)} · pending ${c && c.pending ? `0x${hex2(c.pending.byte)} (${intOrNa(c.pending.remaining)} cycles left)` : 'none'} · RX FIFO ${rxFifo === null ? na : `${rxFifo.length}/8`}.`],
    ['Unavailable hardware', na, `The core models the digital pad (ID 5A41) on SIO0 only: analog pad pressure, memory card, multitap, rumble, exact SCK/bit timing, TX/RX FIFO interrupts and SIO1 are ${na}.`],
  ];
  return rows;
}
