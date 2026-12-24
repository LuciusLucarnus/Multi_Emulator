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
    ['Core', 'R3000A · GPU · DMA', 'systems/psx: MIPS-I interpreter, 2 MiB RAM bus, GPU (1 MiB VRAM, software rasteriser, 320×240 output) and DMA controller (channels 2 GPU and 6 OTC). One instruction = one cycle; no cache, write queue, GTE/COP2 or TLB.'],
    ['Program', programText, `Plain-text test program (${program && program.format ? program.format : NA}); no BIOS, no CD image.`],
    ['Model limits', 'ℹ CD, SPU, timer, INTC, controller, BIOS missing', 'ℹ Model limits, not errors: CD-ROM, SPU, timers, interrupt controller (INTC), controllers and BIOS are not built yet. Audio is silent; display output is a fixed 320×240 RGB888 frame.'],
    ['BIOS / CD / EXE', 'ℹ not supported', 'ℹ No BIOS, no CD images, no PS-X EXE or ELF: only plain-text test programs (@origin + hex words) load.'],
    ['Save state / input', NA, 'Save states, controllers/pads, memory cards and audio output are not implemented in the PSX core yet (not available, not an error).'],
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
  const irqDesc = 'DICR.31 master flag level (IRQ3 source; the interrupt controller INTC is not built yet).';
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
