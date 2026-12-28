// @ts-check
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

/** Memory map rows for KUSEG, KSEG0, KSEG1 and KSEG2 (TLB model in R44). */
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
    if (region.mapped === false) {
      return [name, `${hexOrNa(region.start)}–${hexOrNa(region.end)}`, region.tlb
        ? 'translated through the TLB model · no valid TLB entry (mapped: no)'
        : 'not mapped'];
    }
    const range = `${hexOrNa(region.start)}–${hexOrNa(region.end)}`;
    const cached = boolOrNa(region.cached);
    return [name, range, `${cached === null ? NA : cached ? 'cached' : 'uncached'} · ${note || baseDesc}`];
  };

  const tlbModel = !!(memory && memory.tlb === true) || !!(byName('KSEG2') && byName('KSEG2').tlb === true);
  let kseg2;
  if (tlbModel) {
    kseg2 = byName('KSEG2')
      ? ['KSEG2', `${hexOrNa(byName('KSEG2').start)}–${hexOrNa(byName('KSEG2').end)}`, 'cached · KSEG2 translates through the TLB; FFFE0000h–FFFE01FFh is the CPU-internal Cache-Control window (BCC at FFFE0130h). ℹ The TLB is a model: the real PlayStation 1 has no TLB, so KSEG2 is not used by PS1 software. Reads through the legacy bus still return 0.']
      : ['KSEG2', NA, 'The snapshot does not provide the KSEG2 region.'];
  } else {
    kseg2 = !regions || !byName('KSEG2')
      ? ['KSEG2', NA, 'The snapshot does not provide the KSEG2 region.']
      : ['KSEG2', 'not mapped', 'KSEG2 (0xC0000000–0xFFFFFFFF) needs the TLB; this snapshot reports no TLB.'];
  }
  const kusegNote = tlbModel
    ? 'translated through the TLB model (KUSEG is not direct-mapped); valid TLB entries map 4 KiB–16 MiB pages to RAM or devices. ℹ The TLB is a model for old programs; the real PS1 has no TLB.'
    : 'direct-mapped via 29-bit mask to 2 MiB main RAM';
  return [
    row('KUSEG', kusegNote),
    row('KSEG0', 'cached kernel window, direct-mapped via 29-bit mask to 2 MiB main RAM'),
    row('KSEG1', 'uncached kernel window, direct-mapped via 29-bit mask to 2 MiB main RAM'),
    kseg2,
  ];
}

/** System rows: program, model limits and unsupported features as ℹ notes (never errors). */
export function psxSystemRows(gfx, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const program = gfx && gfx.program && typeof gfx.program === 'object' ? gfx.program : null;
  const cdImage = gfx && gfx.cdImage && typeof gfx.cdImage === 'object' ? gfx.cdImage : null;
  let cdImageText = na;
  let cdImageDesc;
  if (cdImage && cdImage.loaded === true) {
    const tracks = Array.isArray(cdImage.tracks) ? cdImage.tracks.filter((track) => track && isNum(track.number)) : [];
    const trackText = tracks.length
      ? tracks.map((track) => `#${track.number} ${track.type || na}${isNum(track.startLba) ? ` @ LBA ${track.startLba}` : ''}`).join(' · ')
      : na;
    cdImageText = `${cdImage.file || na} · ${intOrNa(cdImage.sectorCount)} sectors · ${intOrNa(cdImage.byteLength)} B`;
    cdImageDesc = de
      ? `Roh-CD-Test-Image im Kern (2352-Byte-Sektoren aus tests/psx/images/): Datei ${cdImage.file || na} · ${intOrNa(cdImage.sectorCount)} Sektoren · ${intOrNa(cdImage.byteLength)} Byte · Tracks ${trackText} · Region ${cdImage.region || na} · Disc-Typ ${cdImage.discType || na}. Das Image bleibt extern (nicht Teil des Save-States); der Picker lädt das passende Image beim Start eines R41/R48/R49/R50-CD-Programms automatisch (cd-shell-door.hex nutzt das R49-Image) oder per Klick auf einen CD-Image-Eintrag.`
      : `Raw CD test image in the core (2352-byte sectors from tests/psx/images/): file ${cdImage.file || na} · ${intOrNa(cdImage.sectorCount)} sectors · ${intOrNa(cdImage.byteLength)} bytes · tracks ${trackText} · region ${cdImage.region || na} · disc type ${cdImage.discType || na}. The image stays external (not part of the save state); the picker loads the matching image automatically when an R41/R48/R49/R50 CD program starts (cd-shell-door.hex uses the R49 image) or when a CD-image entry is clicked.`;
  } else {
    cdImageText = cdImage ? (de ? 'keins geladen' : 'none loaded') : na;
    cdImageDesc = de
      ? 'Derzeit ist kein CD-Test-Image im Kern geladen. Der Picker lädt die Roh-Images aus tests/psx/images/ (R41 90 Sektoren, R48/R49 je 24 Sektoren) per Klick oder automatisch beim Start eines CD-Programms.'
      : 'No CD test image is loaded in the core right now. The picker loads the raw images from tests/psx/images/ (R41 90 sectors, R48/R49 24 sectors each) on click or automatically when a CD program starts.';
  }
  const programText = program
    ? `@${hexOrNa(program.origin)} · ${intOrNa(program.wordCount)} words · ${intOrNa(program.size)} B · ROM ${intOrNa(program.romSize)} B · #${typeof program.romHash === 'string' && program.romHash ? program.romHash : NA}`
    : NA;
  const saveState = gfx && gfx.saveState && typeof gfx.saveState === 'object' ? gfx.saveState : null;
  let saveStateText = na;
  let saveStateDesc;
  if (saveState && saveState.supported === true) {
    const version = Number.isInteger(saveState.version) ? saveState.version : null;
    const blocks = Array.isArray(saveState.blocks) ? saveState.blocks.filter((block) => typeof block === 'string' && block) : [];
    const migrated = saveState.migrated === true;
    const fromVersion = Number.isInteger(saveState.migratedFrom) ? saveState.migratedFrom : null;
    const blockVersion = Number.isInteger(saveState.blockVersion) ? saveState.blockVersion : null;
    const blockVersions = saveState.blockVersions && typeof saveState.blockVersions === 'object' ? saveState.blockVersions : null;
    const blockVersionList = blockVersions
      ? Object.entries(blockVersions).map(([name, ver]) => `${name} ${ver === null ? (de ? 'ohne Versionsfeld' : 'no version field') : `v${ver}`}`).join(', ')
      : na;
    const migratedLabel = migrated
      ? (saveState.legacy === true
        ? (de ? 'migriert aus altem CPU-Stand' : 'migrated from legacy CPU state')
        : (de ? `migriert von v${fromVersion ?? '?'}` : `migrated from v${fromVersion ?? '?'}`))
      : null;
    saveStateText = version === null
      ? na
      : `v${version}${blocks.length ? ` · ${blocks.length} blocks` : ''}${blockVersion === null ? '' : ` · ${de ? 'Blockversion' : 'block version'} ${blockVersion}`}${migratedLabel ? ` · ${migratedLabel}` : ''}`;
    const blockList = blocks.length ? blocks.join(', ') : na;
    saveStateDesc = de
      ? `Kern-Save-State, Version ${version === null ? na : `v${version}`} mit ${blocks.length} Blöcken (${blockList}) und Blockversion ${blockVersion === null ? na : blockVersion} (${blockVersionList}): inklusive 1 MiB VRAM/GPU, DMA, OT, 2 MiB RAM, Debug-Werten (Frame, Hash, Zähler, OT) sowie Timer, INTC, Pad, SIO und CD-ROM. Die neuen R49-Felder (8-Sektor-Ring, Fehlerzähler, Subchannel-Q, DMA3/DMA4-Zähler/Timing) sind optional; alte v4/v5-Stände laden mit Defaults (leerer Ring, Zähler 0, DMA3 wartet nicht, Q aus dem Image). v1–v4-Stände laden weiter und werden auf v5 migriert: fehlende Blöcke starten im Einschaltzustand, und der nächste saveState schreibt v5. Rewind-Ring mit einstellbarer Länge (Standard 300 Frames, bis 1800; Steuerung im System-Tab).${migrated ? ` ℹ Hinweis: Der zuletzt geladene Stand war ${saveState.legacy === true ? 'ein alter CPU-Stand ohne Versionsfeld' : `v${fromVersion ?? '?'}`} und wurde auf v${version ?? 5} migriert.` : ''}`
      : `Core save state, version ${version === null ? na : `v${version}`} with ${blocks.length} blocks (${blockList}) and block version ${blockVersion === null ? na : blockVersion} (${blockVersionList}): includes 1 MiB VRAM/GPU, DMA, OT, 2 MiB RAM, debug values (frame, hash, counters, OT) plus timers, INTC, pad, SIO and CD-ROM. The new Round 49 fields (8-sector ring, error counters, subchannel Q, DMA3/DMA4 counters and timing) are optional and the Round 50 fields (MDEC block, memory card sectors in SIO, shell/seek/speed counters in CD-ROM) are optional too; old v4/v5 states load with defaults (empty ring, counters 0, DMA3 not waiting, Q from the image, MDEC idle, cards as created, shell closed). v1–v4 states still load and are migrated to v5: missing blocks use power-on defaults, and the next saveState writes v5. Rewind ring with adjustable length (default 300 frames, up to 1800; controls in the System tab).${migrated ? ` ℹ Note: the last loaded state was ${saveState.legacy === true ? 'a legacy CPU state without a version field' : `v${fromVersion ?? '?'}`} and was migrated to v${version ?? 5}.` : ''}`;
  } else if (saveState && saveState.supported === false) {
    saveStateDesc = de
      ? `Dieser Kern unterstützt keine Save-States (${na}, kein Fehler).`
      : `This core does not support save states (${na}, not an error).`;
  } else {
    saveStateDesc = de
      ? `Der Snapshot enthält keine Save-State-Angaben (${na}).`
      : `The snapshot does not provide save-state data (${na}).`;
  }
  return [
    ['Core', 'R3000A · TLB (model) · cache · GTE (COP2) · GPU · DMA · timers · INTC · SIO · CD-ROM · SPU · MDEC · Memory Card', 'systems/psx: MIPS-I interpreter, TLB model (64 entries, 4 KiB–16 MiB, dual flags V/D/G, Random 8–63, KUSEG/KSEG2 translated; the real PS1 has no TLB), cache model (256 I-cache tags, BCC, IsC isolation, D-cache via scratchpad, 1 KiB scratchpad), GTE/COP2 (32 data and 32 control registers, all 22 commands, UNR divide, FLAG/saturation, cycle count per command), 2 MiB RAM bus with RAM mirror and physical regions (scratchpad, I/O, BIOS, expansion 1-3), GPU (1 MiB VRAM, software rasteriser, 320×240 output), DMA controller (channels 2 GPU, 3 CD-ROM, 4 SPU and 6 OTC), channels 0/1 MDEC since Round 50, three root counters/timers, INTC (I_STAT/I_MASK → Cause.IP2), DigitalPad and SIO0, CD-ROM controller (HSTS/index, result/parameter/data FIFOs, HINTMSK/HINTSTS, command set with sector pipeline, 8-sector read-ahead ring, EDC/ECC and subchannel-Q verification, XA-ADPCM/CD-DA decoder with 4-tap Gaussian resampling, audio queue, Mute/Demute, ATV matrix), shell/door hook, spin-up, seek distance and 1x/2x mode since Round 50, SPU (24 ADPCM voices, ADSR, key on/off, loop/ENDX, noise LFSR, pitch modulation, reverb with 10 presets, transfer FIFO, IRQ9, 44.1 kHz stereo output, CD input with AVOL/AVOLR 0x0080 = 100 %), MDEC (RLE/IDCT/YUV decoder, 4/8/15/24-bit output, DMA0/DMA1 with 16×16 raster reorder) and memory card (128 KiB, 1024 × 128-byte sectors, JOY byte protocol). One instruction = one cycle; no write queue or pipeline stalls.'],
    ['Program', programText, `Plain-text test program (${program && program.format ? program.format : NA}); no BIOS loaded.`],
    ['CD image', cdImageText, cdImageDesc],
    ['GTE', 'present · GTE→GPU 3D chain (3d-*.hex)', 'ℹ GTE (COP2) computes with 32 data and 32 control registers, all 22 official commands, UNR/Newton-Raphson divide, FLAG/saturation and cycle count per command. ℹ GTE→GPU 3D chain since round 45 (frontend round 39): the 3d-*.hex programs project with RTPT/RTPS, filter with NCLIP and draw GP0 polygons (also via DMA2/ordering table) through the R39 GPU rasteriser; the GPU tab shows observed GP0 polygon commands and NCLIP results per frame (note, not an error). ℹ 3D model values (info, not hardware values): test camera H=128, TRZ=128, OFX=160<<16, OFY=120<<16; H/SZ3 overflow rule (only SZ3<=0 or H>=2*SZ3); SZ3→OT slot convention 15 - min(15, SZ3>>5); own 8×8 texture/CLUT pattern (tpage 0, CLUT at 16,8). The core supplies the frame hash, GPU counters and OT tracker since round 46 (live SHA-256 over the 320×240 framebuffer, shown in the GPU tab). ℹ GTE model values (info, not an error): synchronous execution in one CPU step (no pipeline stalls/CU2 gate), unknown opcode 1 cycle no-op, registers 15/28/29 read 0, register 31 reads the last command cycles, LZCR via readLzcr().'],
    ['Model limits', 'ℹ BIOS/HLE missing', 'ℹ Model limits, not errors: BIOS/HLE is not built yet. ℹ TLB model (info, not an error): the real PlayStation 1 has no TLB; this project models a 64-entry TLB (4 KiB–16 MiB, dual flags V/D/G, Random 8–63) that old programs need; KUSEG/KSEG0/KSEG1 are direct-mapped on real hardware, KSEG2 is unused. ℹ Cache model (info, not an error): real PS1 has a 4 KiB I-cache and 1 KiB scratchpad; the model has 256 I-cache tags, BCC (reset 0001E988h), IsC isolation and D-cache via the scratchpad, no CACHE instruction (the R3000A has none) and no bus timing. ℹ GTE: see the GTE row; the GTE→GPU 3D chain (3d-*.hex) draws through GP0 and the GPU tab shows the observed polygons and NCLIP results plus the Round 46 core values (frame hash, counters, OT tracker; note, not an error). ℹ SPU model values (info, not an error): 768 CPU cycles per 44.1 kHz stereo sample, exact 512-entry Gaussian interpolation table, 39-tap FIR/20-tap upsampler reverb coefficients with 10 presets (PSX-SPX/DuckStation model, not a silicon measurement), transfer FIFO 32 CPU cycles/halfword, KON/KOFF applied every second sample; CD-DA/XA from the CD-ROM decoder are mixed when SPUCNT bit 0 is set (AVOL/AVOLR 0x0080 = 100 %, capture buffers get the CD input before AVOL), external audio (BVOLL/BVOLR) stays silent, DMA channel 4 (SPU) is timed (4 cycles/word, 16 cycles block overhead, 2 cycles per CPU bus conflict; model values) and DMA channel 3 (CD-ROM) copies the CD FIFO to RAM, reverb IRQs are not modelled. CD-ROM model values (info, not an error): timings 120/240/300/600 CPU cycles (2x sector 300), fixed Test-20h answer 99h,02h,01h,C3h, XA-ADPCM (18 sound groups, 4 filter pairs, mono/stereo, 37.8/18.9 kHz, 4 bit; 8 bit is a model path, 4-tap Gaussian resampling with the SPU 512-entry table instead of the 25-point zigzag, emphasis is detected but not filtered) and CDDA (588 stereo frames per sector, 44.1 kHz) are decoded and mixed, Mute/Demute and the ATV matrix (80h = 100 %) work; EDC (CRC-32 0xD8018001) and ECC (Reed-Solomon GF 0x11D, P/Q) are checked for Mode 1 and Form 1 (Form 2 only 4-byte EDC), subchannel Q is synthesised from track/LBA (no raw P-W subchannel), the 8-sector ring prefetches with overrun/flush counters and BFRD reloads the data view; the frontend loads the R41/R48/R49 test images from tests/psx/images/ and runs the twelve CD programs. Round 50 adds MDEC (status bits, error flag 22, 24×16 VRAM excerpt at (0,0)), the memory card (128 KiB, used sectors/checksums, last command, missing port 2) and CD shell/door, spin-up, seek distance and 1x/2x; their timings are model values. Timer assumptions: dot clock is the video clock divided by N (10/8/7/5/4 for 256/320/368/512/640 px), HBlank every 2154 CPU cycles, IRQ pulse width 2 timer ticks; SIO0 ACK delay and /ACK pulse are 100 CPU cycles each. Display output is a fixed 320×240 RGB888 frame.'],
    ['TLB (model)', 'present · 64 entries · real PS1 has no TLB', 'ℹ TLB model note (not an error): the real PlayStation 1 has no TLB; KUSEG/KSEG0/KSEG1 are direct-mapped and TLB COP0 instructions are reserved. This project models a 64-entry TLB (4 KiB–16 MiB, dual flags V/D/G, Random 8–63) that old programs need, so KUSEG can translate and TLB exceptions can be tested. ℹ Model values: first match wins, no duplicate detection/TS shutdown, TLBP probes invalid entries too, Random counts down once per CPU step. The TLB tab shows all 64 entries and the COP0 register row live; the core does not track a last-used entry.'],
    ['Cache (model)', 'present · 256 I-cache tags · BCC · IsC', 'ℹ Cache model note (not an error): the real PS1 has a 4 KiB I-cache and a 1 KiB scratchpad. This project models 256 I-cache tag lines with tag address and 4 valid bits, BCC (reset 0001E988h, write mask FFFFFBBFh), IsC isolation (tag/I-cache data/D-cache) and D-cache via the scratchpad; the R3000A has no CACHE instruction, SwC is a no-op, and normal D-cache mode (BCC.RAM=0, DS=1) is a test-only model value. The Cache tab shows tags, BCC, IsC/CM and the last CPU address mapping live.'],
    ['Address mapping', 'virtual → physical → region (RAM, Scratchpad, I/O, BIOS, Expansion)', 'ℹ The cache snapshot maps the last CPU address using the same segment/TLB/cache rules as the CPU: KSEG0/KSEG1 direct, KUSEG/KSEG2 through the TLB model, FFFE0000h–FFFE01FFh Cache-Control internal, IsC accesses isolated to the cache, and physical addresses classified into RAM, Scratchpad, I/O, BIOS, Expansion 1-3 or unmapped.'],
    ['BIOS/HLE / EXE', 'ℹ BIOS/HLE and EXE not supported', 'ℹ No BIOS/HLE, no PS-X EXE or ELF: only plain-text test programs (@origin + hex words) load, plus raw 2352-byte CD test images from tests/psx/images/ (R41 90 sectors, R48/R49 24 sectors) through the picker. The R41, R48 and R49 CD programs run in the frontend with these images; the image stays external to the save state. Round 50: the three R50 programs (mdec-decode.hex, cd-shell-door.hex with the R49 image, memcard-roundtrip.hex) run in the frontend too.'],
    ['Save state', saveStateText, saveStateDesc],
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
  dotclock: 'dotclock (video clock / N: N = 10/8/7/5/4 for 256/320/368/512/640 px)',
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
  const de = naFor(lang) !== NA;
  const src = interrupts && typeof interrupts === 'object' ? interrupts : null;
  const iStat = src && isRegValue(src.iStat) ? (src.iStat >>> 0) : null;
  const iMask = src && isRegValue(src.iMask) ? (src.iMask >>> 0) : null;
  const irqLine = src ? boolOrNa(src.irqLine) : null;
  const causeIp2 = src ? boolOrNa(src.causeIp2) : null;
  const cpuIec = src ? boolOrNa(src.cpuIec) : null;
  const cpuIm2 = src ? boolOrNa(src.cpuIm2) : null;
  const sources = src && Array.isArray(src.sources) ? src.sources : null;
  const priorityOrder = src && Array.isArray(src.priorityOrder)
    ? src.priorityOrder.filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
    : null;
  const pendingMasked = src && Array.isArray(src.pendingMasked)
    ? src.pendingMasked.filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
    : null;
  const pendingUnmasked = src && Array.isArray(src.pendingUnmasked)
    ? src.pendingUnmasked.filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
    : null;
  const nextSource = src && Number.isInteger(src.nextSource) && src.nextSource >= 0 && src.nextSource <= 10
    ? src.nextSource
    : null;
  const nextName = nextSource === null
    ? null
    : (src && typeof src.nextSourceName === 'string' && src.nextSourceName
      ? src.nextSourceName
      : (PSX_INTC_SOURCES[nextSource] || null));
  const programLog = src && src.programLog && typeof src.programLog === 'object' ? src.programLog : null;
  const logOrder = programLog && Array.isArray(programLog.order)
    ? programLog.order.filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
    : null;
  const logMasks = programLog && Array.isArray(programLog.pendingMasks)
    ? programLog.pendingMasks.filter((mask) => Number.isInteger(mask) && mask >= 0)
    : null;
  const listText = (list) => (list === null ? na : `[${list.join(', ')}]`);
  const maskHex = (mask) => `${(mask >>> 0).toString(16).toLowerCase().padStart(2, '0')}h`;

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
    ['Service order', listText(logOrder && logOrder.length ? logOrder : priorityOrder), de
      ? `Reihenfolge der IRQ-Bedienung: ${logOrder && logOrder.length ? 'aus dem Programm-Log von dbg-irq.hex (0x8001F000)' : 'Kern-Reihenfolge INTC_PRIORITY_ORDER'}; der Kern bedient Quellen nach Priorität (${listText(priorityOrder)}), niedrigere Nummer zuerst.`
      : `IRQ service order: ${logOrder && logOrder.length ? 'from the dbg-irq.hex program log (0x8001F000)' : 'core order INTC_PRIORITY_ORDER'}; the core serves sources by priority (${listText(priorityOrder)}), lower number first.`],
    ['Pending masks (I_STAT / I_MASK)', logMasks && logMasks.length ? `[${logMasks.map(maskHex).join(', ')}]` : (iStat === null || iMask === null ? na : `I_STAT ${maskHex(iStat)} · I_MASK ${maskHex(iMask)}`), de
      ? `${logMasks && logMasks.length ? 'I_STAT-Maske beim Eintritt in den Handler (Programm-Log dbg-irq.hex)' : 'Aktueller I_STAT-/I_MASK-Stand'}; live: I_STAT 0x${iStat === null ? na : hex8(iStat)} · I_MASK 0x${iMask === null ? na : hex8(iMask)}. Pending masked ${listText(pendingMasked)} · pending unmasked ${listText(pendingUnmasked)}.`
      : `${logMasks && logMasks.length ? 'I_STAT mask when the handler was entered (dbg-irq.hex program log)' : 'Current I_STAT/I_MASK value'}; live: I_STAT 0x${iStat === null ? na : hex8(iStat)} · I_MASK 0x${iMask === null ? na : hex8(iMask)}. Pending masked ${listText(pendingMasked)} · pending unmasked ${listText(pendingUnmasked)}.`],
    ['Pending sources', pendingMasked === null && pendingUnmasked === null ? na : `masked ${listText(pendingMasked)} · unmasked ${listText(pendingUnmasked)}`, de
      ? 'Quellen mit gesetztem I_STAT-Bit und gesetztem I_MASK-Bit (masked = bedienbar, Kern getPendingSources(true)) und alle Quellen mit gesetztem I_STAT-Bit (unmasked, getPendingSources(false)).'
      : 'Sources with I_STAT set and I_MASK set (masked = serviceable, core getPendingSources(true)) and all sources with I_STAT set (unmasked, getPendingSources(false)).'],
    ['Next IRQ', nextSource === null ? (iStat === null ? na : de ? 'keiner pending' : 'none pending') : `Bit ${nextSource} · ${nextName || na}`, de
      ? 'Nächste bedienbare Quelle laut Kern (getHighestPriorityPending, höchste Priorität zuerst); fällt auf die erste pending-maskierte Quelle zurück, wenn der Kern die Methode nicht hat.'
      : 'Next serviceable source from the core (getHighestPriorityPending, highest priority first); falls back to the first pending-masked source when the core lacks the method.'],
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

// ---- CD-ROM (Round 35) ------------------------------------------------------

const CDROM_SUBMODE_BITS = Object.freeze([
  ['EOR', 0x01], ['Video', 0x02], ['Audio', 0x04], ['Data', 0x08],
  ['Trigger', 0x10], ['Form2', 0x20], ['Realtime', 0x40], ['EOF', 0x80],
]);
const CDROM_IRQ_TYPE_TEXT = '0 None, 1 DataReady, 2 Complete, 3 Acknowledge, 4 DataEnd, 5 Error';

/** CD-ROM controller rows: HSTS/index, IRQ flags, FIFOs, commands, sector header/subheader. */
export function psxCdromRows(cdrom, lang = 'en') {
  const na = naFor(lang);
  const c = cdrom && typeof cdrom === 'object' ? cdrom : null;
  const byteList = (bytes) => (Array.isArray(bytes) ? bytes.map((b) => `0x${hex2(b)}`).join(' ') : null);
  const hsts = c && isNum(c.hsts) ? (c.hsts & 0xff) : null;
  const index = c && isNum(c.index) ? (c.index & 0x03) : null;
  const irqType = c && isNum(c.irqType) ? (c.irqType & 0x07) : null;
  const irqMask = c && isNum(c.irqMask) ? (c.irqMask & 0x1f) : null;
  const irqLine = c ? boolOrNa(c.irqLine) : null;
  const irqName = c && typeof c.irqName === 'string' && c.irqName ? c.irqName : null;
  const resultFifo = c && Array.isArray(c.resultFifo) ? c.resultFifo.map((b) => b & 0xff) : null;
  const resultReadPos = c && isNum(c.resultReadPos) ? c.resultReadPos : null;
  const paramFifo = c && Array.isArray(c.paramFifo) ? c.paramFifo.map((b) => b & 0xff) : null;
  const commands = c && Array.isArray(c.commands) ? c.commands : null;
  const lastEvent = c && c.lastEvent && typeof c.lastEvent === 'object' ? c.lastEvent : null;
  const delayed = c && Array.isArray(c.delayedResponses) ? c.delayedResponses : null;
  const dataFifo = c && c.dataFifo && typeof c.dataFifo === 'object' ? c.dataFifo : null;
  const pendingData = c && c.pendingData && typeof c.pendingData === 'object' ? c.pendingData : null;
  const sector = c && c.sector && typeof c.sector === 'object' ? c.sector : null;
  const counters = c && c.counters && typeof c.counters === 'object' ? c.counters : null;
  const imageLoaded = c ? boolOrNa(c.imageLoaded) : null;

  let hstsText = na;
  let hstsDesc = 'The snapshot does not provide the CD-ROM index/status register (1F801800h).';
  if (hsts !== null && index !== null) {
    const bit = (mask) => (hsts & mask) !== 0;
    hstsText = `bank ${index} · HSTS 0x${hex2(hsts)}`;
    hstsDesc = `HSTS bits: ADPBUSY ${bit(0x04) ? 'set' : 'clear'} · PRMEMPT ${bit(0x08) ? 'set' : 'clear'}`
      + ` · PRMWRDY ${bit(0x10) ? 'set' : 'clear'} · RSLRRDY ${bit(0x20) ? 'set' : 'clear'}`
      + ` · DRQSTS ${bit(0x40) ? 'set' : 'clear'} · BUSYSTS ${bit(0x80) ? 'set' : 'clear'} (BUSYSTS is never set by the core).`
      + ' 1F801800h reads HSTS; writes only store bits 0-1 (bank), upper bits are ignored and counted. DRQSTS (bit 6) is set while the data FIFO holds unread bytes (BFRD loaded, see CD data path table).';
  }

  let irqText = na;
  let irqDesc = 'The snapshot does not provide the CD-ROM interrupt flags (HINTSTS/HINTMSK).';
  if (irqType !== null && irqMask !== null && irqLine !== null) {
    irqText = `HINTSTS ${irqType} · ${irqName || NA} · HINTMSK 0x${hex2(irqMask)} · IRQ line ${irqLine ? 'asserted' : 'clear'}`;
    irqDesc = `HINTSTS bits 0-2 interrupt type (${CDROM_IRQ_TYPE_TEXT}); HINTMSK bits 0-4 enable types 1-5; bits 5-7 read 1.`
      + ' The CD-ROM IRQ line (HINTMSK & HINTSTS != 0) drives INTC source 2 (CDROM).';
  }

  let pendingText = na;
  let pendingDesc = 'The snapshot does not provide queued CD-ROM responses.';
  if (delayed !== null) {
    pendingText = delayed.length === 0
      ? 'none'
      : delayed.map((event) => { const type = isNum(event.type) ? event.type & 0x07 : null; return `${type === null ? NA : cdromIrqTypeName(type)}${event.kind ? ` (${event.kind})` : ''}`; }).join(' · ');
    pendingDesc = `${delayed.length} queued response(s); second responses and delayed events are posted only while HINTSTS is 0.`;
  }

  let lastEventText = c ? 'none' : na;
  let lastEventDesc = 'No CD-ROM response has been posted yet.';
  if (lastEvent) {
    const type = isNum(lastEvent.type) ? (lastEvent.type & 0x07) : null;
    const bytes = byteList(lastEvent.bytes);
    lastEventText = `${lastEvent.name || (type === null ? NA : cdromIrqTypeName(type))} · ${bytes === null ? NA : bytes || 'no bytes'}`
      + `${lastEvent.command ? ` · ${lastEvent.command}` : ''}`;
    lastEventDesc = `Stage ${lastEvent.stage || NA} · command ${lastEvent.command || NA} · sector LBA ${isNum(lastEvent.sectorLba) ? lastEvent.sectorLba : NA}; last response recorded by the core.`;
  }

  const paramText = paramFifo === null
    ? na
    : (paramFifo.length === 0 ? 'empty · 0/16' : `${paramFifo.length} byte${paramFifo.length === 1 ? '' : 's'} · ${byteList(paramFifo)} · ${paramFifo.length}/16`);
  const resultText = resultFifo === null
    ? na
    : (resultFifo.length === 0
      ? 'empty · 0/16'
      : `${resultFifo.length} byte${resultFifo.length === 1 ? '' : 's'} · ${byteList(resultFifo)} · ${resultFifo.length}/16`);
  const readPos = resultReadPos === null ? null : resultReadPos;
  const resultUnread = resultFifo === null || readPos === null ? null : Math.max(0, resultFifo.length - readPos);

  const dataText = dataFifo
    ? `active · ${intOrNa(dataFifo.position)}/${intOrNa(dataFifo.size)} B · ${Array.isArray(dataFifo.nextBytes) && dataFifo.nextBytes.length ? `next ${byteList(dataFifo.nextBytes)}` : 'no bytes left (overread)'}`
    : pendingData
      ? `not started · ${intOrNa(pendingData.size)} B pending`
      : (c ? 'empty' : na);
  const dataDesc = dataFifo
    ? `RDDATA 1F801802h: sector LBA ${isNum(dataFifo.sectorLba) ? dataFifo.sectorLba : NA} · view ${dataFifo.viewName || NA}; BFRD (HCHPCTL.7) loads the sector, DRQSTS is set while bytes remain. Preview: up to 16 next unread bytes.`
    : pendingData
      ? `Sector data delivered but not loaded into the FIFO: LBA ${isNum(pendingData.sectorLba) ? pendingData.sectorLba : NA} · view ${pendingData.viewName || NA} · ${intOrNa(pendingData.size)} B; writing BFRD=1 starts the data FIFO.`
      : 'No sector data in the data FIFO; write BFRD=1 after a DataReady response to load a sector.';

  const rows = [
    ['Index / HSTS', hstsText, hstsDesc],
    ['IRQ flags', irqText, irqDesc],
    ['Pending responses', pendingText, pendingDesc],
    ['Last response', lastEventText, lastEventDesc],
    ['Parameter FIFO', paramText, '16-byte PARAMETER FIFO written at 1F801802h bank 0; the next COMMAND takes and clears it.'],
    ['Response FIFO', resultText, resultFifo === null
      ? 'The snapshot does not provide the CD-ROM result FIFO.'
      : `RESULT FIFO at 1F801801h (all banks), 16-byte slot. Read position ${readPos === null ? NA : readPos} · unread ${resultUnread === null ? NA : resultUnread}; RSLRRDY is set while bytes are unread; CLRINT drains the FIFO.`],
    ['Data FIFO', dataText, dataDesc],
  ];

  if (commands === null) {
    rows.push(['Commands', na, 'The snapshot does not provide the CD-ROM command log.']);
  } else if (commands.length === 0) {
    rows.push(['Commands', 'none', 'No accepted CD-ROM COMMAND write since reset (writes while HSTS.BUSYSTS is set are ignored and counted separately).']);
  } else {
    rows.push(['Commands', `${commands.length} sent · last ${commands[commands.length - 1]?.name || NA}`, 'Last accepted COMMAND writes (1F801801h bank 0); newest last. Names come from the core command table.']);
    commands.forEach((entry, i) => {
      const name = entry && typeof entry.name === 'string' && entry.name ? entry.name : NA;
      const code = entry && isNum(entry.command) ? `0x${hex2(entry.command & 0xff)}` : NA;
      const params = entry && Array.isArray(entry.params) ? entry.params : null;
      rows.push([
        `Command ${i + 1} · ${name}`,
        code,
        `Parameters: ${params === null ? NA : params.length ? byteList(params) : 'none'}`,
      ]);
    });
  }

  if (!sector) {
    rows.push(['Sector header', na, 'No data sector header available: no sector has been read or delivered.']);
    rows.push(['Sector subheader', na, 'No sector subheader available: no sector has been read or delivered.']);
    rows.push(['Sector', c ? 'none' : na, c ? 'No current sector: the core holds no decoded sector (no disc image is loaded, or no read/seek succeeded).' : 'The snapshot does not provide CD-ROM sector data.']);
  } else if (sector.kind === 'audio') {
    rows.push(['Sector header', na, 'Audio track sector: raw CD-DA audio has no header.']);
    rows.push(['Sector subheader', na, 'Audio track sector: raw CD-DA audio has no subheader.']);
    rows.push(['Sector', `LBA ${isNum(sector.lba) ? sector.lba : NA} · audio track ${isNum(sector.trackNumber) ? sector.trackNumber : NA}`, 'Current sector is an audio track: CD-DA playback is decoded to 44.1 kHz stereo frames and mixed through the SPU CD input (Round 48); no data FIFO.']);
  } else {
    const header = Array.isArray(sector.header) ? sector.header : null;
    const subheader = Array.isArray(sector.subheader) ? sector.subheader : null;
    const msf = sector.headerMsf && typeof sector.headerMsf === 'object'
      ? sector.headerMsf
      : (sector.headerBcd && typeof sector.headerBcd === 'object'
        ? {
          minute: bcdOrNa(sector.headerBcd.minute, na),
          second: bcdOrNa(sector.headerBcd.second, na),
          frame: bcdOrNa(sector.headerBcd.frame, na),
        }
        : null);
    const msfText = msf ? `${fmt2(msf.minute)}:${fmt2(msf.second)}:${fmt2(msf.frame)}` : NA;
    rows.push(['Sector header', header
      ? `${byteList(header)} · mode ${isNum(sector.mode) ? sector.mode : NA} · MSF ${msfText}`
      : na, 'Sector header bytes 12-15 (minutes, seconds, frames in BCD, mode) from the image pipeline; shown only when the core holds a decoded data sector.']);
    rows.push(['Sector subheader', subheader
      ? `${byteList(subheader)} · file ${isNum(sector.file) ? sector.file : NA} · channel ${isNum(sector.channel) ? sector.channel : NA} · submode 0x${isNum(sector.submode) ? hex2(sector.submode) : NA} · coding 0x${isNum(sector.codingInfo) ? hex2(sector.codingInfo) : NA}`
      : na, subheader
      ? `Submode bits: ${CDROM_SUBMODE_BITS.filter(([, mask]) => (sector.submode & Number(mask)) !== 0).map(([name]) => name).join(', ') || 'none'} · Form ${isNum(sector.form) ? sector.form : NA}.`
      : 'No subheader bytes in the core sector state (Mode 1 sectors carry header bytes only).']);
    const checkFlag = (value) => value === true ? 'ok' : value === false ? 'failed' : NA;
    const lastEdc = sector.edcOk === undefined || sector.edcOk === null ? NA : checkFlag(sector.edcOk);
    const lastEcc = sector.eccOk === undefined || sector.eccOk === null ? NA : checkFlag(sector.eccOk);
    const lastQ = sector.subchannelCrcOk === undefined || sector.subchannelCrcOk === null ? NA : checkFlag(sector.subchannelCrcOk);
    rows.push(['Sector', `LBA ${isNum(sector.lba) ? sector.lba : NA} · track ${isNum(sector.trackNumber) ? sector.trackNumber : NA} · Mode ${isNum(sector.mode) ? sector.mode : NA} · Form ${isNum(sector.form) ? sector.form : NA}${sector.viewName ? ` · view ${sector.viewName}` : ''}${isNum(sector.size) ? ` · ${sector.size} B` : ''}`, `Decoded sector held by the core; IdError ${sector.idError === true ? 'set' : sector.idError === false ? 'clear' : NA}. Round 49 checks: EDC ${lastEdc} · ECC ${lastEcc} · data error ${sector.dataError === true ? 'yes' : sector.dataError === false ? 'no' : NA} · subchannel Q CRC ${lastQ}.`]);
  }

  const status = c && isNum(c.status) ? (c.status & 0xff) : null;
  let statusText = na;
  if (status !== null) {
    const bits = [
      status & 0x02 ? 'motor on' : 'motor off',
      status & 0x10 ? 'shell open' : 'shell closed',
      status & 0x20 ? 'reading' : 'not reading',
      status & 0x40 ? 'seeking' : 'not seeking',
    ];
    statusText = bits.join(' · ');
  }
  const mode = c && isNum(c.mode) ? (c.mode & 0xff) : null;
  rows.push(['Status', statusText, `Computed from the core controller flags (Motor, ShellOpen, Read, Seek); Error/IdError are only carried in response status bytes. Mode 0x${mode === null ? NA : hex2(mode)} · filter file ${c && isNum(c.filterFile) ? c.filterFile : NA} / channel ${c && isNum(c.filterChannel) ? c.filterChannel : NA} · audio muted ${yn(c && boolOrNa(c.audioMuted), na)} · paused ${yn(c && boolOrNa(c.paused), na)} · CD-DA playback ${yn(c && boolOrNa(c.cddaPlayback), na)}.`]);
  rows.push(['Position', c && (isNum(c.setlocLba) || isNum(c.positionLba) || isNum(c.lastDeliveredLba))
    ? `SETLOC LBA ${isNum(c.setlocLba) ? c.setlocLba : NA} · position LBA ${isNum(c.positionLba) ? c.positionLba : NA} · last delivered LBA ${isNum(c.lastDeliveredLba) ? c.lastDeliveredLba : NA}`
    : na, c && c.seeking
    ? `Seeking: ${c.seeking.logical ? 'SeekL' : 'SeekP'} to LBA ${isNum(c.seeking.targetLba) ? c.seeking.targetLba : NA}${isNum(c.seeking.errorCode) ? ` · error code 0x${hex2(c.seeking.errorCode)}` : ''}.`
    : 'Logical LBA from Setloc, the current seek/read position and the last delivered sector LBA.']);
  // Round 44: Round 50 CD shell/door, spin-up, seek distance and 1x/2x mode.
  const shellBits = c && isNum(c.shellStatus) ? (c.shellStatus & 0x07) : null;
  const shellOpen = c && typeof c.shellOpen === 'boolean' ? c.shellOpen : null;
  const shellLatch = c && typeof c.shellLatch === 'boolean' ? c.shellLatch : null;
  let shellText = na;
  let shellDesc = 'The snapshot does not provide the CD shell/door state.';
  const shellR50 = c && (shellLatch !== null || shellBits !== null || isNum(c.shellOpens) || isNum(c.shellCloses));
  if (shellR50) {
    const bitList = shellBits === null
      ? ''
      : ` · hook bits 0x${hex2(shellBits)} (${[shellBits & 1 ? 'open' : 'closed', shellBits & 2 ? 'latch set' : 'no latch', shellBits & 4 ? 'motor on' : 'motor off'].join(', ')})`;
    shellText = `shell ${shellOpen === null ? na : shellOpen ? 'open' : 'closed'} · latch ${shellLatch === null ? na : shellLatch ? 'set' : 'clear'}${bitList} · opens ${intOrNa(c.shellOpens)} · closes ${intOrNa(c.shellCloses)}`;
    shellDesc = 'Round 50 shell/door model: model hook register 1F801060h, write 1 opens the shell and write 2 closes it. Status bit 10h (ShellOpen) stays set while open or latched and clears after the first Getstat following close; commands other than Getstat fail with INT5 (status|01h, error 80h) while open; MotorOn fails with error 20h while the motor runs. Opens/closes come from the core counters. Model values (no real door, focus or detect timing).';
  }
  rows.push(['Door / shell', shellText, shellDesc]);
  const spinPending = c && typeof c.spinUpPending === 'boolean' ? c.spinUpPending : null;
  let spinText = na;
  let spinDesc = 'The snapshot does not provide CD spin-up state.';
  const spinR50 = c && (spinPending !== null || isNum(c.standbyCommands) || isNum(c.pauseCommands) || isNum(c.spinUpRemaining));
  if (spinR50) {
    const motor = typeof c.motorOn === 'boolean' ? (c.motorOn ? 'motor on' : 'motor off') : `motor ${na}`;
    const pending = spinPending === null ? na : spinPending ? 'pending' : 'idle';
    const left = spinPending === true && isNum(c.spinUpRemaining) ? ` · ${c.spinUpRemaining} cycles left` : '';
    spinText = `${motor} · spin-up ${pending}${left} · standby commands ${intOrNa(c.standbyCommands)} · pause commands ${intOrNa(c.pauseCommands)}`;
    spinDesc = 'Round 50 model spin-up: closing the shell (latch) and Standby/MotorOn from motor off start a 1200-cycle spin-up before the motor-on status bit 02h appears; Pause completes after 240 cycles. The remaining cycles count down live from the core (spinUpAt - cycles). Model values, not silicon timing.';
  }
  rows.push(['Spin-up', spinText, spinDesc]);
  let seekText = na;
  let seekDesc = 'The snapshot does not provide CD seek-distance data.';
  if (c && (isNum(c.lastSeekDistance) || isNum(c.seekCommands))) {
    const distance = isNum(c.lastSeekDistance) ? c.lastSeekDistance : null;
    const active = c.seekingActive === true || !!(c.seeking && typeof c.seeking === 'object');
    const target = c.seeking && typeof c.seeking === 'object' && isNum(c.seeking.targetLba) ? ` to LBA ${c.seeking.targetLba}` : '';
    seekText = `last distance ${distance === null ? na : `${distance} sector${distance === 1 ? '' : 's'}`} · total ${intOrNa(c.seekDistanceTotal)} · seek commands ${intOrNa(c.seekCommands)} · active ${yn(active, na)}${target}`;
    seekDesc = 'Round 50 seek timing: an explicit SeekL takes 300 + min(4800, 32 × distance) CPU cycles; the distance is the LBA delta from the current position (last distance and total come from the core counters). Setloc/ReadN implicit seeks and Pause stay at 240 cycles (model values).';
  }
  rows.push(['Seek distance', seekText, seekDesc]);
  let speedText = na;
  let speedDesc = 'The snapshot does not provide the CD 1x/2x speed state.';
  if (c && (typeof c.doubleSpeed === 'boolean' || isNum(c.sectorPeriod))) {
    const doubleSpeed = typeof c.doubleSpeed === 'boolean' ? c.doubleSpeed : null;
    speedText = `${doubleSpeed === null ? na : doubleSpeed ? '2x' : '1x'} (mode bit 7 ${doubleSpeed === null ? na : doubleSpeed ? 'set' : 'clear'}) · sector period ${isNum(c.sectorPeriod) ? `${c.sectorPeriod} cycles` : na} · speed switches ${intOrNa(c.doubleSpeedSwitches)}`;
    speedDesc = 'Round 50 1x/2x mode: Setmode bit 7 switches the sector period between 600 cycles (1x) and 300 cycles (2x); doubleSpeedSwitches counts changes of the bit. Audio resampling/CD-DA output stays on the 44.1 kHz stereo path; model values.';
  }
  rows.push(['Speed 1x/2x', speedText, speedDesc]);
  rows.push(['Disc image', imageLoaded === null ? na : imageLoaded ? 'loaded' : 'none loaded', imageLoaded
    ? 'Raw 2352-byte CD test image loaded in the core from tests/psx/images/ (R41 90 sectors, R48/R49 24 sectors); the picker loads the matching image automatically when an R41/R48/R49 program starts or when a CD-image entry is clicked (Round 43), or an R50 CD program (cd-shell-door.hex uses the R49 image). No BIOS is loaded. The image stays external to the save state; the System tab shows file, sectors and tracks.'
    : 'No CD image is loaded right now. The picker loads the core-owned test images from tests/psx/images/ (R41: polycore-r41-cd.img, R48: polycore-r48-cd.img, R49: polycore-r49-cd.img) on click or automatically when an R41/R48/R49 program starts, or an R50 CD program (cd-shell-door.hex uses the R49 image); commands that need a disc answer with errors (80h/40h).']);
  rows.push(['Counters', counters
    ? `commands ${intOrNa(counters.commands)} · command writes ${intOrNa(counters.commandWrites)} · responses ${intOrNa(counters.responses)} · sectors ${intOrNa(counters.sectorsDelivered)}`
    : na, counters
    ? `Filtered ${intOrNa(counters.sectorsFiltered)} · XA-ADPCM stub ${intOrNa(counters.xaAdpcmStubSectors)} · CDDA stub starts ${intOrNa(counters.audioStubStarts)} · data bytes read ${intOrNa(counters.dataBytesRead)} · ignored busy writes ${intOrNa(counters.ignoredBusyWrites)} · unknown commands ${intOrNa(counters.unknownCommands)}.`
    : 'The snapshot does not provide CD-ROM counters.']);
  rows.push(['Last message', c ? (typeof c.lastMessage === 'string' && c.lastMessage ? c.lastMessage : 'none') : na, 'Last note or model warning recorded by the CD-ROM core.']);
  rows.push(['Unavailable', na, `Not available in this model: ${na} for raw P-W subchannel data (subchannel Q is synthesised from track/LBA), ISO9660/multi-session and focus/detect delays, HC05 firmware quirks, DMA3 per-cycle timing, DMA4 chopping/CPU stall/priority/FIFO back-pressure, the hardware 25-point zigzag resampler and audio FIFO overrun model, the XA emphasis filter (emphasis is detected only), and external audio (BVOLL/BVOLR stays silent). Round 49 works and is shown below: EDC (CRC-32 0xD8018001) and ECC (Reed-Solomon GF 0x11D, P/Q) for Mode 1 and Mode 2 Form 1 (Form 2 only 4-byte EDC), subchannel Q with CRC-16 0x1021, the 8-sector read-ahead ring with overrun/flush counters, BFRD/DRQSTS, DMA3 (CD FIFO to RAM) and timed DMA4 (4 cycles/word, 16 cycles block overhead, 2 cycles per CPU bus conflict: model values). Round 50 works and is shown above: shell/door hook (1F801060h), shell open/close state and counters, model spin-up (1200 cycles), Pause 240, explicit SeekL 300 + min(4800, 32 × distance) cycles, last/total seek distance and 1x/2x mode with a 600/300-cycle sector period; these timings are model values, not hardware values. CD audio and DMA4 are in the CD audio table; ring, BFRD/DRQSTS, error counters, subchannel Q and DMA3 are in the CD data path table below.`]);
  return rows;
}

// ---- CD audio (Round 42: Round 48 core values) ------------------------------

const CD_AUDIO_FILTER_NOTE = 'pos [0, 60, 115, 98] / neg [0, 0, -52, -55]';

/**
 * CD audio rows (Round 48 core values) for the existing CD-ROM tab: audio
 * stream/queue, XA channel/coefficient set/format, CD-DA, CD volume
 * (1F801DB0/DB2 in percent), ATV matrix, Mute/Demute and DMA4 status
 * (MADR/BCR/counters/IRQ). Takes the graphics snapshot object with `cdrom`,
 * `spu`, `dma` and `interrupts`; everything the core does not provide reads
 * "not available" / "nicht verfügbar".
 */
export function psxCdAudioRows(gfx, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const source = gfx && typeof gfx === 'object' ? gfx : null;
  const c = source && source.cdrom && typeof source.cdrom === 'object' ? source.cdrom : null;
  const s = source && source.spu && typeof source.spu === 'object' ? source.spu : null;
  const d = source && source.dma && typeof source.dma === 'object' ? source.dma : null;
  const ints = source && source.interrupts && typeof source.interrupts === 'object' ? source.interrupts : null;
  const counters = c && c.counters && typeof c.counters === 'object' ? c.counters : null;
  const s16 = (value) => (value & 0xffff) > 0x7fff ? (value & 0xffff) - 0x10000 : (value & 0xffff);
  const pct = (value) => `${Math.round((s16(value) / 128) * 100)} %`;
  const hex2Of = (value) => hex2(value & 0xff);
  const yesNo = (value) => value === null ? na : value ? (de ? 'ja' : 'yes') : (de ? 'nein' : 'no');

  // ---- Audio stream and queue.
  const audioActive = c ? boolOrNa(c.audioActive) : null;
  const audioKind = c && (c.audioKind === 'cdda' || c.audioKind === 'xa') ? c.audioKind : null;
  let streamText = na;
  let streamDesc = de
    ? `Der Snapshot enthält keine CD-Audio-Angaben (${na}).`
    : `The snapshot does not provide CD audio data (${na}).`;
  if (c) {
    const kindLabel = audioKind === 'cdda' ? 'CD-DA' : audioKind === 'xa' ? 'XA-ADPCM' : null;
    const stateLabel = audioActive === null ? na : audioActive ? (de ? 'aktiv' : 'active') : (de ? 'inaktiv' : 'inactive');
    const kindText = kindLabel || (de ? 'kein Stream' : 'no stream');
    streamText = `${stateLabel} · ${kindText}`;
    streamDesc = de
      ? `CD-Audio-Stream des CD-ROM-Dekoders (Runde 48): CD-DA- und XA-ADPCM-Sektoren werden dekodiert und über nextAudioFrame() als 44,1-kHz-Stereo-Frames an den SPU-CDEingang gegeben. Aktiv ${yesNo(audioActive)} · Art ${kindText} · CDDA-Playback ${yesNo(c ? boolOrNa(c.cddaPlayback) : null)} · XA-Stream ${c.xaFile === null || c.xaFile === undefined ? 'noch keiner' : `Datei ${intOrNa(c.xaFile)} / Kanal ${intOrNa(c.xaChannel)}`}.`
      : `CD audio stream of the CD-ROM decoder (Round 48): CD-DA and XA-ADPCM sectors are decoded and passed to the SPU CD input as 44.1 kHz stereo frames via nextAudioFrame(). Active ${yesNo(audioActive)} · kind ${kindText} · CD-DA playback ${yesNo(c ? boolOrNa(c.cddaPlayback) : null)} · XA stream ${c.xaFile === null || c.xaFile === undefined ? 'none yet' : `file ${intOrNa(c.xaFile)} / channel ${intOrNa(c.xaChannel)}`}.`;
  }

  let queueText = na;
  let queueDesc = de
    ? `Audio-Queue ${na}: der Snapshot enthält keine Queue-Angaben.`
    : `Audio queue ${na}: the snapshot does not provide queue data.`;
  if (c) {
    const frames = isNum(c.audioQueueFrames) ? Math.max(0, Math.trunc(c.audioQueueFrames)) : null;
    const capacity = isNum(c.audioQueueCapacityFrames) ? Math.trunc(c.audioQueueCapacityFrames) : null;
    queueText = frames === null ? na : `${frames} / ${capacity === null ? na : capacity} frames`;
    queueDesc = de
      ? `${queueText} in der Kern-Audio-Queue (interleaved Int16, 1 Frame = 2 Werte = 4 Byte${frames === null ? '' : `, ca. ${frames * 4} Byte`}); Kapazität ${capacity === null ? na : `${capacity} Frames (4×2352)`} bei 44,1 kHz. Überlauf verwirft die ältesten Frames und zählt sie (audioFramesDropped). Erzeugt ${intOrNa(c.audioFramesProduced)} · verbraucht ${intOrNa(c.audioFramesConsumed)} · verworfen ${intOrNa(c.audioFramesDropped)} (Zähler, kumulativ).`
      : `${queueText} in the core audio queue (interleaved Int16, 1 frame = 2 values = 4 bytes${frames === null ? '' : `, about ${frames * 4} bytes`}); capacity ${capacity === null ? na : `${capacity} frames (4×2352)`} at 44.1 kHz. Overflow drops the oldest frames and counts them (audioFramesDropped). Produced ${intOrNa(c.audioFramesProduced)} · consumed ${intOrNa(c.audioFramesConsumed)} · dropped ${intOrNa(c.audioFramesDropped)} (cumulative counters).`;
  }

  // ---- XA channel, coefficient set and format.
  let xaChannelText = na;
  let xaChannelDesc = de
    ? `XA-Kanal ${na}: der Snapshot enthält keine XA-Angaben.`
    : `XA channel ${na}: the snapshot does not provide XA data.`;
  if (c) {
    const hasXa = isNum(c.xaFile) || isNum(c.xaChannel);
    xaChannelText = hasXa ? `file ${intOrNa(c.xaFile)} · channel ${intOrNa(c.xaChannel)}` : (de ? 'noch kein XA-Stream' : 'no XA stream yet');
    xaChannelDesc = de
      ? `XA-Stream aus dem Subheader des zuletzt dekodierten XA-Sektors: Datei ${isNum(c.xaFile) ? Math.trunc(c.xaFile) : na} · Kanal ${isNum(c.xaChannel) ? Math.trunc(c.xaChannel) : na} (Setfilter 1F801802h Bank 1: Datei/Kanal, 8 Bit). Zähler: XA-Sektoren ${intOrNa(counters?.xaAdpcmSectors)} · Kanalwechsel ${intOrNa(counters?.xaChannelSwitches)} · Formatwechsel ${intOrNa(counters?.xaFormatSwitches)} · Emphasis-Sektoren ${intOrNa(counters?.xaEmphasisSectors)} · reservierte Codings ${intOrNa(counters?.xaReservedCodingSectors)} · Copy-Header-Mismatches ${intOrNa(counters?.subheaderCopyMismatches)}.`
      : `XA stream from the subheader of the last decoded XA sector: file ${intOrNa(c.xaFile)} · channel ${intOrNa(c.xaChannel)} (Setfilter 1F801802h bank 1: file/channel, 8 bit). Counters: XA sectors ${intOrNa(counters?.xaAdpcmSectors)} · channel switches ${intOrNa(counters?.xaChannelSwitches)} · format switches ${intOrNa(counters?.xaFormatSwitches)} · emphasis sectors ${intOrNa(counters?.xaEmphasisSectors)} · reserved coding sectors ${intOrNa(counters?.xaReservedCodingSectors)} · subheader copy mismatches ${intOrNa(counters?.subheaderCopyMismatches)}.`;
  }

  let xaCoeffText = na;
  let xaCoeffDesc = de
    ? `XA-Koeffizientensatz ${na}: der Snapshot enthält keine CD-ROM-Angaben.`
    : `XA coefficient set ${na}: the snapshot does not provide CD-ROM data.`;
  if (c) {
    xaCoeffText = `4 sets (${CD_AUDIO_FILTER_NOTE}) · active filter index ${na}`;
    xaCoeffDesc = de
      ? `XA-ADPCM nutzt die ersten vier SPU-Filterpaare laut PSX-SPX: f0 (pos) [0, 60, 115, 98], f1 (neg) [0, 0, -52, -55]; Set 0..3 wird pro Sound-Gruppe in den Header-Bits 4–5 des Sektors gewählt (18 Gruppen × 128 Byte, 4 Blöcke × 28 Samples). Der Kern speichert nur den Decoder-Zustand (old/older), nicht den zuletzt benutzten Filterindex einer Gruppe; der aktive Koeffizientensatz je Gruppe ist deshalb ${na}.`
      : `XA-ADPCM uses the first four SPU filter pairs from PSX-SPX: f0 (pos) [0, 60, 115, 98], f1 (neg) [0, 0, -52, -55]; set 0..3 is chosen per sound group in header bits 4–5 of the sector (18 groups × 128 bytes, 4 blocks × 28 samples). The core stores only the decoder state (old/older), not the last used filter index of a group, so the active coefficient set per group is ${na}.`;
  }

  let xaFormatText = na;
  let xaFormatDesc = de
    ? `XA-Format ${na}: der Snapshot enthält keine XA-Angaben.`
    : `XA format ${na}: the snapshot does not provide XA data.`;
  if (c) {
    const coding = c.xaCoding && typeof c.xaCoding === 'object' ? c.xaCoding : null;
    if (!coding) {
      xaFormatText = de ? 'noch kein XA-Stream' : 'no XA stream yet';
      xaFormatDesc = de
        ? 'Noch kein XA-Sektor dekodiert; Mono/Stereo, Rate und Bittiefe erscheinen, sobald der Kern xaCodingInfo aus dem Subheader liest.'
        : 'No XA sector decoded yet; mono/stereo, rate and bit depth appear once the core reads xaCodingInfo from the subheader.';
    } else {
      const modeText = coding.stereo ? 'stereo' : coding.mono ? 'mono' : 'reserved';
      const rateText = `${intOrNa(coding.sampleRate)} Hz`;
      const depthText = `${intOrNa(coding.bitDepth)} bit${coding.bitDepth === 8 ? ' (model)' : ''}`;
      const emphText = coding.emphasis ? 'emphasis detected (not filtered)' : 'no emphasis';
      xaFormatText = `${modeText} · ${rateText} · ${depthText} · ${emphText}`;
      xaFormatDesc = de
        ? `Coding-Info-Byte 3 des Subheaders (0x${coding.codingInfo === undefined ? NA : hex2Of(coding.codingInfo)}): Bits 0–1 Mono/Stereo ${modeText} · Bit 2 Rate ${rateText} (37,8 kHz = 0, 18,9 kHz = 1) · Bits 4–5 Bittiefe ${depthText}${coding.reservedMode || coding.reservedBitDepth || coding.reservedBit7 ? ' · reservierte Coding-Bits gesetzt' : ''} · Bit 6 ${emphText}. Der Kern resampelt mit dem 4-Tap-Gauss-Resampler (512er-Tabelle des SPU, Phase floor(frac*256), >>15, Clamp; Raten 7/6 bzw. 7/3) auf 44,1 kHz – Modellwert, kein Hardware-25-Punkt-Zigzag; 8-Bit-XA ist ein Modellpfad.`
        : `Subheader coding-info byte 3 (0x${coding.codingInfo === undefined ? NA : hex2Of(coding.codingInfo)}): bits 0–1 mono/stereo ${modeText} · bit 2 rate ${rateText} (37.8 kHz = 0, 18.9 kHz = 1) · bits 4–5 bit depth ${depthText}${coding.reservedMode || coding.reservedBitDepth || coding.reservedBit7 ? ' · reserved coding bits set' : ''} · bit 6 ${emphText}. The core resamples with the 4-tap Gaussian resampler (SPU 512-entry table, phase floor(frac*256), >>15, clamp; rates 7/6 and 7/3) to 44.1 kHz – a model value, not the hardware 25-point zigzag; 8-bit XA is a model path.`;
    }
  }

  // ---- CD-DA.
  let cddaText = na;
  let cddaDesc = de
    ? `CD-DA ${na}: der Snapshot enthält keine CD-ROM-Angaben.`
    : `CD-DA ${na}: the snapshot does not provide CD-ROM data.`;
  if (c) {
    const playing = boolOrNa(c.cddaPlayback);
    const loaded = isNum(c.cddaLoadedLba) ? c.cddaLoadedLba : null;
    const next = isNum(c.cddaNextLba) ? c.cddaNextLba : null;
    const framePos = isNum(c.cddaFramePos) ? c.cddaFramePos : null;
    const sectorFrames = isNum(c.cddaSectorFrames) ? c.cddaSectorFrames : null;
    cddaText = playing === null ? na : playing
      ? `${de ? 'aktiv' : 'active'} · LBA ${loaded === null ? na : loaded} → ${de ? 'nächster' : 'next'} ${next === null ? na : next} · ${de ? 'Frame' : 'frame'} ${framePos === null ? na : framePos}/${sectorFrames === null ? na : sectorFrames}`
      : (de ? 'inaktiv' : 'inactive');
    const playingNow = c.audioKind === 'cdda' && c.audioActive === true;
    cddaDesc = de
      ? `CD-DA-Wiedergabe (ReadN/ReadS auf einem Audio-Track mit Setmode-Bit 0): 2352-Byte-Sektoren werden als 588 Stereo-Frames (16 Bit LE, 44,1 kHz) dekodiert. ${playingNow || playing ? `Aktiv · geladener Sektor LBA ${loaded === null ? na : loaded} · nächster LBA ${next === null ? na : next} · Position ${framePos === null ? na : framePos}/${sectorFrames === null ? na : sectorFrames} Frames.` : 'Zurzeit kein CD-DA-Stream.'} Zähler: CDDA-Starts ${intOrNa(counters?.cddaStarts)} · dekodierte Sektoren ${intOrNa(counters?.cddaSectorsDecoded)} · Disc-Ende ${intOrNa(counters?.audioEndOfDisc)} · Streams insgesamt aktiv ${yesNo(audioActive)} (Art ${audioKind === 'cdda' ? 'CDDA' : audioKind === 'xa' ? 'XA' : 'keine'}).`
      : `CD-DA playback (ReadN/ReadS on an audio track with Setmode bit 0): 2352-byte sectors are decoded as 588 stereo frames (16-bit LE, 44.1 kHz). ${playingNow || playing ? `Active · loaded sector LBA ${loaded === null ? na : loaded} · next LBA ${next === null ? na : next} · position ${framePos === null ? na : framePos}/${sectorFrames === null ? na : sectorFrames} frames.` : 'No CD-DA stream right now.'} Counters: CDDA starts ${intOrNa(counters?.cddaStarts)} · decoded sectors ${intOrNa(counters?.cddaSectorsDecoded)} · end of disc ${intOrNa(counters?.audioEndOfDisc)} · stream active ${yesNo(audioActive)} (kind ${audioKind === 'cdda' ? 'CDDA' : audioKind === 'xa' ? 'XA' : 'none'}).`;
  }

  // ---- CD volume (SPU AVOLL/AVOLR 1F801DB0/DB2).
  let volumeText = na;
  let volumeDesc = de
    ? `CD-Volumen ${na}: der Snapshot enthält keine SPU-Angaben.`
    : `CD volume ${na}: the snapshot does not provide SPU data.`;
  if (s && Array.isArray(s.cdAudioVolumes) && s.cdAudioVolumes.length >= 2) {
    const avoll = s.cdAudioVolumes[0] & 0xffff;
    const avolr = s.cdAudioVolumes[1] & 0xffff;
    volumeText = `AVOLL 0x${hex4(avoll)} (${s16(avoll)}) = ${pct(avoll)} · AVOLR 0x${hex4(avolr)} (${s16(avolr)}) = ${pct(avolr)}`;
    volumeDesc = de
      ? `CD-Lautstärke 1F801DB0h (AVOLL) / 1F801DB2h (AVOLR): vorzeichenbehaftete 16-Bit-Register; Modellwert 0x0080 = 128 = 100 % (Gain value/128, 16-Bit-Clamp), 0x0040 = 50 %, 0x0000 = stumm, negative Werte invertieren. SPUCNT: CD-Audio-Enable Bit 0 ${yesNo(s ? boolOrNa(s.cdAudioEnable) : null)} · CD-Reverb-Send Bit 2 ${yesNo(s ? boolOrNa(s.cdAudioReverb) : null)} · externes Audio Enable Bit 1 ${yesNo(s ? boolOrNa(s.externalAudioEnable) : null)}. Der Kern mischt den CD-Eingang nach der Hauptlautstärke; gelieferte CD-Frames ${intOrNa(s.cdAudioFramesSupplied)} · gemischte CD-Frames ${intOrNa(s.cdAudioFramesMixed)}. Externe Lautstärke BVOLL/BVOLR (1F801DB4/DB6) wird gespeichert, bleibt aber ohne Quelle stumm.`
      : `CD volume 1F801DB0h (AVOLL) / 1F801DB2h (AVOLR): signed 16-bit registers; model value 0x0080 = 128 = 100 % (gain value/128, 16-bit clamp), 0x0040 = 50 %, 0x0000 = silent, negative values invert. SPUCNT: CD audio enable bit 0 ${yesNo(s ? boolOrNa(s.cdAudioEnable) : null)} · CD reverb send bit 2 ${yesNo(s ? boolOrNa(s.cdAudioReverb) : null)} · external audio enable bit 1 ${yesNo(s ? boolOrNa(s.externalAudioEnable) : null)}. The core mixes the CD input after the main volume; CD frames supplied ${intOrNa(s.cdAudioFramesSupplied)} · CD frames mixed ${intOrNa(s.cdAudioFramesMixed)}. External volume BVOLL/BVOLR (1F801DB4/DB6) is stored but stays silent because no source exists.`;
  }

  // ---- CD-ROM ATV matrix.
  let atvText = na;
  let atvDesc = de
    ? `ATV-Matrix ${na}: der Snapshot enthält keine CD-ROM-Angaben.`
    : `ATV matrix ${na}: the snapshot does not provide CD-ROM data.`;
  if (c && Array.isArray(c.atv) && c.atv.length >= 4) {
    const labels = ['ATV0 L→L', 'ATV1 L→R', 'ATV2 R→R', 'ATV3 R→L'];
    atvText = c.atv.slice(0, 4).map((byte, i) => `${labels[i]} 0x${hex2Of(byte)} (${pct(byte & 0xff)})`).join(' · ');
    atvDesc = de
      ? 'CD-ROM-ATV-Matrix (ATV0..3, Schreibzugriffe 1F801802h/1F801803h Bank 2/3): 0..FFh je Pfad mit 80h = 100 %; der Kern wendet die Matrix auf jeden CD-DA- und XA-Frame vor dem SPU-CDEingang an. Modellwert: 80h = 100 % auch hier (PSX-SPX: 80h = 0 dB).'
      : 'CD-ROM ATV matrix (ATV0..3, writes at 1F801802h/1F801803h bank 2/3): 0..FFh per path with 80h = 100 %; the core applies the matrix to every CD-DA and XA frame before the SPU CD input. Model value: 80h = 100 % here as well (PSX-SPX: 80h = 0 dB).';
  }

  // ---- Mute / Demute.
  let muteText = na;
  let muteDesc = de
    ? `Mute/Demute ${na}: der Snapshot enthält keine CD-ROM-Angaben.`
    : `Mute/Demute ${na}: the snapshot does not provide CD-ROM data.`;
  if (c) {
    const muted = boolOrNa(c.audioMuted);
    const xaMuted = boolOrNa(c.xaAdpcmMuted);
    const adpctl = isNum(c.adpctl) ? (c.adpctl & 0xff) : null;
    muteText = `audio muted ${muted === null ? na : muted ? (de ? 'ja' : 'yes') : (de ? 'nein' : 'no')} · XA ADPCM muted ${xaMuted === null ? na : xaMuted ? (de ? 'ja' : 'yes') : (de ? 'nein' : 'no')} · ADPCTL 0x${adpctl === null ? NA : hex2Of(adpctl)}`;
    muteDesc = de
      ? `Mute-/Demute-Kommandos (0Bh/0Ch) schalten audioMuted für CD-DA und XA; ADPCTL Bit 0 (1F801803h Bank 3) stummt nur XA-ADPCM. Zähler: Mute ${intOrNa(counters?.muteCommands)} · Demute ${intOrNa(counters?.demuteCommands)}. Aktuell: audioMuted ${yesNo(muted)} · xaAdpcmMuted ${yesNo(xaMuted)}. Die ATV-Matrix bleibt wirksam; Mute setzt die abgegebenen Frames auf 0.`
      : `Mute/Demute commands (0Bh/0Ch) toggle audioMuted for CD-DA and XA; ADPCTL bit 0 (1F801803h bank 3) mutes XA-ADPCM only. Counters: mute ${intOrNa(counters?.muteCommands)} · demute ${intOrNa(counters?.demuteCommands)}. Current: audioMuted ${yesNo(muted)} · xaAdpcmMuted ${yesNo(xaMuted)}. The ATV matrix stays active; Mute zeroes the emitted frames.`;
  }

  // ---- DMA4 status, counters and IRQ.
  const channels = d && Array.isArray(d.channels) ? d.channels : null;
  const ch4 = channels ? (channels[4] || channels.find((entry) => entry && entry.index === 4) || null) : null;
  let dmaText = na;
  let dmaDesc = de
    ? `DMA4-Transfer ${na}: der Snapshot enthält keine DMA-Angaben.`
    : `DMA4 transfer ${na}: the snapshot does not provide DMA data.`;
  if (d) {
    if (!ch4) {
      dmaText = `not available`;
      dmaDesc = de ? `Kanal 4 ist im DMA-Snapshot nicht enthalten (${na}).` : `Channel 4 is missing from the DMA snapshot (${na}).`;
    } else {
      const dir = ch4.direction === 'from-ram' ? 'RAM→SPU' : ch4.direction === 'to-ram' ? 'SPU→RAM' : null;
      const syncText = typeof ch4.syncName === 'string' && ch4.syncName ? ch4.syncName : NA;
      const remaining = isNum(ch4.remainingWords) ? `${Math.trunc(ch4.remainingWords)} words` : NA;
      dmaText = `ch4 (SPU) · MADR 0x${isNum(ch4.madr) ? hex8(ch4.madr) : NA} · BCR 0x${isNum(ch4.bcr) ? hex8(ch4.bcr) : NA} · CHCR 0x${isNum(ch4.chcr) ? hex8(ch4.chcr) : NA} · ${syncText} · ${dir || NA} · start ${yesNo(boolOrNa(ch4.start))} · remaining ${remaining}`;
      dmaDesc = de
        ? `DMA-Kanal 4 (SPU) Register 1F8010C0h (MADR4) / C4h (BCR4) / C8h (CHCR4): CHCR Bit 0 = Richtung (1 = RAM→SPU, 0 = SPU→RAM), Bits 9–10 SyncMode (0 Burst mit BC Wörtern, 1 Block/Request mit BS×BA Wörtern), Bit 24 Start, Bit 28 Trigger; 32-Bit-Wörter gehen als zwei Halfwords über TSA (transferAddress += 2). Seit Runde 49 getimt: 4 Zyklen je Wort, 16 Zyklen Block-Overhead, 2 Zyklen je CPU-Buskonflikt auf RAM/SPU (Modellwerte), DICR-Flag pro Slice im Request-Modus. Der Kanal wartet mit gesetztem Start, wenn SPUCNT-Transfermodus (Bits 4–5) nicht 2 (Write) bzw. 3 (Read) ist: waitingForSpu ${yesNo(d ? boolOrNa(d.waitingForSpu) : null)} · letzte Meldung ${d.lastMessage ? `„${d.lastMessage}“` : 'keine'}. DPCR 0x${hex8(d.dpcr ?? 0)} · Kanal in DPCR ${yesNo(ch4.dpcrEnabled)}.`
        : `DMA channel 4 (SPU) registers 1F8010C0h (MADR4) / C4h (BCR4) / C8h (CHCR4): CHCR bit 0 = direction (1 = RAM→SPU, 0 = SPU→RAM), bits 9–10 SyncMode (0 burst with BC words, 1 block/request with BS×BA words), bit 24 start, bit 28 trigger; 32-bit words go through TSA as two halfwords (transferAddress += 2). Timed since Round 49: 4 cycles per word, 16 cycles block overhead, 2 cycles per CPU bus conflict on RAM/SPU (model values), DICR flag per slice in request mode. The channel waits with start set while SPUCNT transfer mode (bits 4–5) is not 2 (write) or 3 (read): waitingForSpu ${yesNo(d ? boolOrNa(d.waitingForSpu) : null)} · last message ${d.lastMessage ? `"${d.lastMessage}"` : 'none'}. DPCR 0x${hex8(d.dpcr ?? 0)} · channel enabled in DPCR ${yesNo(ch4.dpcrEnabled)}.`;
    }
  }

  let dmaCountersText = na;
  let dmaCountersDesc = de
    ? `DMA4-Zähler ${na}: der Snapshot enthält keine DMA-Zähler.`
    : `DMA4 counters ${na}: the snapshot does not provide DMA counters.`;
  if (d && d.counters && typeof d.counters === 'object') {
    const dc = d.counters;
    dmaCountersText = `words ${intOrNa(dc.spuWords)} · blocks ${intOrNa(dc.spuBlocks)} · transfers ${intOrNa(dc.spuTransfers)} · cycles ${intOrNa(dc.spuCycles)} · bus conflicts ${intOrNa(dc.spuBusConflicts)}`;
    dmaCountersDesc = de
      ? `Kumulative DMA4-Zähler des Kerns seit Reset: übertragene Wörter ${intOrNa(dc.spuWords)} · Blöcke ${intOrNa(dc.spuBlocks)} · Transfers ${intOrNa(dc.spuTransfers)} · getimte Zyklen ${intOrNa(dc.spuCycles)} · CPU-Buskonflikte ${intOrNa(dc.spuBusConflicts)}. Im Blockmodus zählt jeder Block (BS Wörter), im Burstmodus ein Block je Transfer; Wörter werden als 32-Bit-Wörter gezählt (2 Halfwords je Wort). Timing-Modellwerte: 4 Zyklen je Wort, 16 je Block/Slice, 2 je CPU-Zugriff auf RAM oder SPU während aktivem DMA4.`
      : `Cumulative DMA4 counters of the core since reset: words transferred ${intOrNa(dc.spuWords)} · blocks ${intOrNa(dc.spuBlocks)} · transfers ${intOrNa(dc.spuTransfers)} · timed cycles ${intOrNa(dc.spuCycles)} · CPU bus conflicts ${intOrNa(dc.spuBusConflicts)}. Block mode counts each block (BS words), burst mode one block per transfer; words are counted as 32-bit words (2 halfwords per word). Timing model values: 4 cycles per word, 16 per block/slice, 2 per CPU access to RAM or SPU while DMA4 is active.`;
  }

  let dmaIrqText = na;
  let dmaIrqDesc = de
    ? `DMA4-IRQ ${na}: der Snapshot enthält keine DMA-Angaben.`
    : `DMA4 IRQ ${na}: the snapshot does not provide DMA data.`;
  if (d) {
    const dicr = isNum(d.dicr) ? (d.dicr >>> 0) : null;
    const ch4Mask = dicr === null ? null : (dicr & (1 << 20)) !== 0;
    const ch4Flag = dicr === null ? null : (dicr & (1 << 28)) !== 0;
    const masterEnable = dicr === null ? null : (dicr & (1 << 23)) !== 0;
    const masterFlag = dicr === null ? null : (dicr & 0x80000000) !== 0;
    const irqLine = boolOrNa(d.irqLine);
    let intc3 = null;
    if (ints) {
      const src3 = Array.isArray(ints.sources) ? ints.sources.find((entry) => entry && entry.bit === 3) : null;
      if (src3 && typeof src3.status === 'boolean') intc3 = src3.status;
      else if (isNum(ints.iStat)) intc3 = ((ints.iStat >>> 3) & 1) !== 0;
    }
    dmaIrqText = `DICR ch4 mask ${yesNo(ch4Mask)} · flag ${yesNo(ch4Flag)} · master enable ${yesNo(masterEnable)} · master flag ${yesNo(masterFlag)} · IRQ line ${irqLine === null ? na : irqLine ? 'asserted' : 'clear'} · INTC source 3 (DMA) ${yesNo(intc3)}`;
    dmaIrqDesc = de
      ? `DICR (1F8010F4h): Kanal-4-Maske Bit 20 ${yesNo(ch4Mask)} · Kanal-4-Flag Bit 28 ${yesNo(ch4Flag)} (Write-1-Clear) · Master-Enable Bit 23 ${yesNo(masterEnable)} · Master-Flag Bit 31 ${yesNo(masterFlag)}. Der Master-Flag (Busfehler ODER Master-Enable UND ein Kanal-Flag) treibt die IRQ-Leitung und INTC-Quelle 3 (DMA): IRQ-Leitung ${irqLine === null ? na : irqLine ? 'asserted' : 'clear'} · INTC I_STAT Bit 3 ${yesNo(intc3)}${ints && isNum(ints.iStat) ? ` (I_STAT 0x${hex8(ints.iStat)} · I_MASK 0x${hex8(ints.iMask ?? 0)})` : ''}. DICR gesamt 0x${dicr === null ? NA : hex8(dicr)} · IRQ3-Pulse ${intOrNa(d.irq3Pulses)}.`
      : `DICR (1F8010F4h): channel 4 mask bit 20 ${yesNo(ch4Mask)} · channel 4 flag bit 28 ${yesNo(ch4Flag)} (write 1 to clear) · master enable bit 23 ${yesNo(masterEnable)} · master flag bit 31 ${yesNo(masterFlag)}. The master flag (bus error OR master enable AND any channel flag) drives the IRQ line and INTC source 3 (DMA): IRQ line ${irqLine === null ? na : irqLine ? 'asserted' : 'clear'} · INTC I_STAT bit 3 ${yesNo(intc3)}${ints && isNum(ints.iStat) ? ` (I_STAT 0x${hex8(ints.iStat)} · I_MASK 0x${hex8(ints.iMask ?? 0)})` : ''}. DICR total 0x${dicr === null ? NA : hex8(dicr)} · IRQ3 pulses ${intOrNa(d.irq3Pulses)}.`;
  }

  return [
    ['Audio stream', streamText, streamDesc],
    ['Audio queue', queueText, queueDesc],
    ['XA channel', xaChannelText, xaChannelDesc],
    ['XA coefficient set', xaCoeffText, xaCoeffDesc],
    ['XA format', xaFormatText, xaFormatDesc],
    ['CD-DA', cddaText, cddaDesc],
    ['CD volume (1F801DB0/DB2)', volumeText, volumeDesc],
    ['CD-ROM ATV (volume matrix)', atvText, atvDesc],
    ['Mute / Demute', muteText, muteDesc],
    ['DMA4 transfer', dmaText, dmaDesc],
    ['DMA4 counters', dmaCountersText, dmaCountersDesc],
    ['DMA4 IRQ', dmaIrqText, dmaIrqDesc],
  ];
}

/**
 * CD data path rows (Round 43 / core Round 49) for the existing CD-ROM tab:
 * 8-sector read-ahead ring (fill level, LBAs, overruns/skips/flushes), BFRD /
 * DRQSTS, EDC/ECC/sector/Q-CRC error counters with the last sector check,
 * synthesised subchannel Q (track, index, LBAs, relative/absolute MSF, CRC
 * status) and DMA3 (CD FIFO to RAM) transfer/counters. DMA4 counters live in
 * the CD audio table. Everything comes live from the core snapshot; missing
 * data reads "not available" / "nicht verfügbar".
 */
export function psxCdDataPathRows(gfx, lang = 'en') {
  const na = naFor(lang);
  const intOrNa = (value) => (isNum(value) ? String(Math.trunc(value)) : na);
  const hexOrNa = (value, digits = 8) => (isNum(value) ? `0x${(value >>> 0).toString(16).padStart(digits, '0').slice(-digits)}` : na);
  const de = naFor(lang) !== NA;
  const source = gfx && typeof gfx === 'object' ? gfx : null;
  const c = source && source.cdrom && typeof source.cdrom === 'object' ? source.cdrom : null;
  const d = source && source.dma && typeof source.dma === 'object' ? source.dma : null;
  const counters = c && c.counters && typeof c.counters === 'object' ? c.counters : null;
  const yesNo = (value) => value === null || value === undefined ? na : value ? (de ? 'ja' : 'yes') : (de ? 'nein' : 'no');
  const status = (value, okWord, failWord) => value === true ? okWord : value === false ? failWord : na;
  const byteList = (bytes) => (Array.isArray(bytes) ? bytes.map((b) => `0x${hex2(b & 0xff)}`).join(' ') : null);
  const bcdMsf = (bytes) => {
    if (!Array.isArray(bytes) || bytes.length < 3) return na;
    const bcd = (v) => { const b = v & 0xff; return ((b >>> 4) * 10) + (b & 0x0f); };
    const m = bytes.map((v) => String(bcd(v)).padStart(2, '0'));
    return `${m[0]}:${m[1]}:${m[2]}`;
  };

  // ---- 8-sector read-ahead ring.
  const ring = c && c.ring && typeof c.ring === 'object' ? c.ring : null;
  let ringText = na;
  let ringDesc = de
    ? `Ringzustand ${na}: der Snapshot enthält keine Ring-Angaben.`
    : `Ring state ${na}: the snapshot does not provide ring data.`;
  if (ring) {
    ringText = de
      ? `${intOrNa(ring.length)} / ${intOrNa(ring.capacity)} Sektoren · Überläufe ${intOrNa(ring.overruns)} · übersprungen ${intOrNa(ring.sectorsSkipped)} · Flushes ${intOrNa(ring.flushes)}`
      : `${intOrNa(ring.length)} / ${intOrNa(ring.capacity)} sectors · overruns ${intOrNa(ring.overruns)} · skipped ${intOrNa(ring.sectorsSkipped)} · flushes ${intOrNa(ring.flushes)}`;
    ringDesc = de
      ? `8-Sektor-Read-Ahead-Ring des CD-ROM-Controllers (Runde 49): Füllstand ${intOrNa(ring.length)} / ${intOrNa(ring.capacity)} Sektoren (frei ${intOrNa(ring.free)}) · insgesamt gepuffert ${intOrNa(ring.sectorsBuffered)} · Überläufe ${intOrNa(ring.overruns)} · übersprungene Sektoren ${intOrNa(ring.sectorsSkipped)} · Flushes ${intOrNa(ring.flushes)}${ring.overrun ? ' · Überlauf aufgetreten' : ''}. Read-Ahead füllt den Ring im Hintergrund im Sektortakt (600 Zyklen); ein Überlauf verwirft den ältesten ungelesenen Sektor und zählt ihn; Mode-/Filterwechsel leeren den Ring und lesen ab dem frühesten gepufferten LBA neu. Modell: kein HC05-Puffer, keine Focus-/Detect-Delays (Shell/Door und Spin-up sind Modellwerte, siehe Zeilen oben).`
      : `8-sector read-ahead ring of the CD-ROM controller (Round 49): fill ${intOrNa(ring.length)} / ${intOrNa(ring.capacity)} sectors (free ${intOrNa(ring.free)}) · buffered total ${intOrNa(ring.sectorsBuffered)} · overruns ${intOrNa(ring.overruns)} · skipped sectors ${intOrNa(ring.sectorsSkipped)} · flushes ${intOrNa(ring.flushes)}${ring.overrun ? ' · overrun occurred' : ''}. Read-ahead fills the ring in the background at the sector period (600 cycles); an overrun drops and counts the oldest unread sector; mode/filter switches flush the ring and re-read from the earliest buffered LBA. Model: no HC05 buffer, no focus/detect delays (shell/door and spin-up are model values, see the rows above).`;
  }
  let ringContentsText = na;
  let ringContentsDesc = de
    ? `Ringinhalt ${na}: der Snapshot enthält keine Ring-Angaben.`
    : `Ring contents ${na}: the snapshot does not provide ring data.`;
  if (ring) {
    const lbas = Array.isArray(ring.lbas) ? ring.lbas : [];
    const lbaText = lbas.length ? lbas.map((lba) => (isNum(lba) ? String(lba) : na)).join(', ') : (de ? 'leer' : 'empty');
    ringContentsText = de
      ? `LBAs [${lbaText}] · nächster Read-LBA ${intOrNa(ring.nextReadLba)} · Pending-LBA ${intOrNa(ring.pendingLba)} · erschöpft ${yesNo(ring.exhausted === true)}`
      : `LBAs [${lbaText}] · next read LBA ${intOrNa(ring.nextReadLba)} · pending LBA ${intOrNa(ring.pendingLba)} · exhausted ${yesNo(ring.exhausted === true)}`;
    ringContentsDesc = de
      ? `Gepufferte Sektor-LBAs im Ring (ältester zuerst): [${lbaText}] · nächster Read-Ahead-LBA ${intOrNa(ring.nextReadLba)} · wartender präsentierter Sektor (pendingDataSector) LBA ${intOrNa(ring.pendingLba)} · Ring erschöpft ${yesNo(ring.exhausted === true)}. Der zuerst präsentierte Sektor bleibt außerhalb des Rings als pendingDataSector erhalten; GetlocL nutzt den präsentierten Sektor (lastSectorInfo).`
      : `Buffered sector LBAs in the ring (oldest first): [${lbaText}] · next read-ahead LBA ${intOrNa(ring.nextReadLba)} · waiting presented sector (pendingDataSector) LBA ${intOrNa(ring.pendingLba)} · ring exhausted ${yesNo(ring.exhausted === true)}. The first presented sector stays outside the ring as pendingDataSector; GetlocL uses the presented sector (lastSectorInfo).`;
  }

  // ---- BFRD / DRQSTS.
  const req = c && c.dataRequest && typeof c.dataRequest === 'object' ? c.dataRequest : null;
  let bfrdText = na;
  let bfrdDesc = de
    ? `BFRD/DRQSTS ${na}: der Snapshot enthält keine CD-ROM-Daten-FIFO-Angaben.`
    : `BFRD/DRQSTS ${na}: the snapshot does not provide CD-ROM data FIFO data.`;
  if (req) {
    const drqsts = typeof req.drqsts === 'boolean' ? req.drqsts : (c && typeof c.drqsts === 'boolean' ? c.drqsts : null);
    bfrdText = de
      ? `DRQSTS ${yesNo(drqsts)} · FIFO ${intOrNa(req.pos)}/${intOrNa(req.size)} B · Rest ${intOrNa(req.remainingBytes)} B · BFRD-Reloads ${intOrNa(req.bfrdReloads)} · Mid-Sector-Writes ${intOrNa(req.bfrdMidSectorWrites)}`
      : `DRQSTS ${yesNo(drqsts)} · FIFO ${intOrNa(req.pos)}/${intOrNa(req.size)} B · remaining ${intOrNa(req.remainingBytes)} B · BFRD reloads ${intOrNa(req.bfrdReloads)} · mid-sector writes ${intOrNa(req.bfrdMidSectorWrites)}`;
    bfrdDesc = de
      ? `BFRD (HCHPCTL 1F801803h Bit 7, Bank 0) und DRQSTS (HSTS Bit 6): DRQSTS ${yesNo(drqsts)} · Daten-FIFO ${req.dataActive ? `aktiv, Position ${intOrNa(req.pos)}/${intOrNa(req.size)} B, noch ${intOrNa(req.remainingBytes)} B, Sektor-LBA ${isNum(req.lba) ? req.lba : na}` : 'inaktiv'} · wartender Sektor (pendingData) ${yesNo(req.pendingData === true)}. BFRD lädt die Datensicht (800h/918h/924h) neu: Reloads ${intOrNa(req.bfrdReloads)} · BFRD mitten im Sektor wirkungslos und gezählt: ${intOrNa(req.bfrdMidSectorWrites)}. Nach dem letzten Byte lädt BFRD denselben Sektor erneut; DMA3 wartet auf DRQSTS/BFRD.`
      : `BFRD (HCHPCTL 1F801803h bit 7, bank 0) and DRQSTS (HSTS bit 6): DRQSTS ${yesNo(drqsts)} · data FIFO ${req.dataActive ? `active, position ${intOrNa(req.pos)}/${intOrNa(req.size)} B, ${intOrNa(req.remainingBytes)} B left, sector LBA ${isNum(req.lba) ? req.lba : na}` : 'inactive'} · pending sector (pendingData) ${yesNo(req.pendingData === true)}. BFRD (re)loads the data view (800h/918h/924h): reloads ${intOrNa(req.bfrdReloads)} · BFRD mid-sector ignored and counted: ${intOrNa(req.bfrdMidSectorWrites)}. After the last byte BFRD reloads the same sector; DMA3 waits for DRQSTS/BFRD.`;
  }

  // ---- EDC/ECC/Q-CRC error counters and last sector check.
  let errorsText = na;
  let errorsDesc = de
    ? `Fehlerzähler ${na}: der Snapshot enthält keine CD-ROM-Zähler.`
    : `Error counters ${na}: the snapshot does not provide CD-ROM counters.`;
  if (counters) {
    const check = c && c.lastSectorCheck && typeof c.lastSectorCheck === 'object' ? c.lastSectorCheck : null;
    const ok = de ? 'ok' : 'ok';
    const fail = de ? 'fehlgeschlagen' : 'failed';
    const checkText = check
      ? (de
        ? ` · letzter Sektor LBA ${isNum(check.lba) ? check.lba : na}: EDC ${status(check.edcOk, ok, fail)} · ECC ${status(check.eccOk, ok, fail)} · Datenfehler ${yesNo(check.dataError === true)} · Q-CRC ${status(check.subchannelCrcOk, ok, fail)}`
        : ` · last sector LBA ${isNum(check.lba) ? check.lba : na}: EDC ${status(check.edcOk, ok, fail)} · ECC ${status(check.eccOk, ok, fail)} · data error ${yesNo(check.dataError === true)} · Q CRC ${status(check.subchannelCrcOk, ok, fail)}`)
      : '';
    errorsText = de
      ? `EDC ${intOrNa(counters.edcErrors)} · ECC ${intOrNa(counters.eccErrors)} · Sektordaten ${intOrNa(counters.sectorDataErrors)} · Q-CRC ${intOrNa(counters.subchannelQCrcErrors)}${checkText}`
      : `EDC ${intOrNa(counters.edcErrors)} · ECC ${intOrNa(counters.eccErrors)} · sector data ${intOrNa(counters.sectorDataErrors)} · Q CRC ${intOrNa(counters.subchannelQCrcErrors)}${checkText}`;
    errorsDesc = de
      ? `Kumulative Fehlerzähler des CD-Datenpfads (Runde 49): EDC-Fehler ${intOrNa(counters.edcErrors)} · ECC-Fehler ${intOrNa(counters.eccErrors)} · Sektor-Datenfehler ${intOrNa(counters.sectorDataErrors)} (EDC oder ECC ungültig, DataReady-Statusbit0 ERROR) · Subchannel-Q-CRC-Fehler ${intOrNa(counters.subchannelQCrcErrors)}. Letzter präsentierter Sektor: LBA ${isNum(c?.lastSectorCheck?.lba) ? c.lastSectorCheck.lba : na} · EDC ${status(c?.lastSectorCheck?.edcOk, ok, fail)} · ECC ${status(c?.lastSectorCheck?.eccOk, ok, fail)} · Datenfehler ${yesNo(c?.lastSectorCheck?.dataError === true)}. Geprüft: Mode 1 und Mode 2 Form 1 mit EDC (CRC-32 0xD8018001) und ECC (Reed-Solomon GF 0x11D, P 86×24 / Q 52×43); Form 2 nur 4-Byte-EDC, kein ECC; Audio-Sektoren ohne EDC/ECC. Der Sektor bleibt trotz Fehler lesbar.`
      : `Cumulative error counters of the CD data path (Round 49): EDC errors ${intOrNa(counters.edcErrors)} · ECC errors ${intOrNa(counters.eccErrors)} · sector data errors ${intOrNa(counters.sectorDataErrors)} (EDC or ECC invalid, DataReady status bit 0 ERROR) · subchannel Q CRC errors ${intOrNa(counters.subchannelQCrcErrors)}. Last presented sector: LBA ${isNum(c?.lastSectorCheck?.lba) ? c.lastSectorCheck.lba : na} · EDC ${status(c?.lastSectorCheck?.edcOk, ok, fail)} · ECC ${status(c?.lastSectorCheck?.eccOk, ok, fail)} · data error ${yesNo(c?.lastSectorCheck?.dataError === true)}. Checked: Mode 1 and Mode 2 Form 1 with EDC (CRC-32 0xD8018001) and ECC (Reed-Solomon GF 0x11D, P 86×24 / Q 52×43); Form 2 4-byte EDC only, no ECC; audio sectors have no EDC/ECC. The sector stays readable despite an error.`;
  }

  // ---- Subchannel Q (synthesised from track/LBA).
  const q = c && c.subchannelQ && typeof c.subchannelQ === 'object' ? c.subchannelQ : null;
  let qText = na;
  let qDesc = de
    ? `Subchannel-Q ${na}: kein Sektor präsentiert oder kein Image geladen.`
    : `Subchannel Q ${na}: no presented sector or no image loaded.`;
  if (q) {
    const crc = status(q.crcOk, de ? 'ok' : 'ok', de ? 'fehlgeschlagen' : 'failed');
    qText = de
      ? `LBA ${isNum(q.lba) ? q.lba : na} · Track ${isNum(q.track) ? q.track : na} · Index ${isNum(q.index) ? q.index : na} · Q-CRC ${crc} · ${byteList(q.bytes) || na}`
      : `LBA ${isNum(q.lba) ? q.lba : na} · track ${isNum(q.track) ? q.track : na} · index ${isNum(q.index) ? q.index : na} · Q CRC ${crc} · ${byteList(q.bytes) || na}`;
    qDesc = de
      ? `Subchannel-Q des präsentierten Sektors (LBA ${isNum(q.lba) ? q.lba : na}, Track ${isNum(q.track) ? q.track : na}, Index ${isNum(q.index) ? q.index : na}): 12 Byte = Control/ADR ${hexOrNa(q.controlAdr, 2)} · TNO/Index (BCD) · relative MSF ${bcdMsf(q.relativeBcd)} · absolute MSF ${bcdMsf(q.absoluteBcd)} · CRC-16 (0x1021, big-endian Byte 9/10) · Byte 11 = 0 · CRC-Status ${crc}. Q wird aus Track/LBA synthetisiert (kein rohes P-W-Subchannel); GetlocP liefert Q-Bytes 1..8 [${Array.isArray(q.locP) ? q.locP.map((b) => hex2(b & 0xff)).join(' ') : na}] · Q-CRC-Fehlerzähler ${intOrNa(counters?.subchannelQCrcErrors)}.`
      : `Subchannel Q of the presented sector (LBA ${isNum(q.lba) ? q.lba : na}, track ${isNum(q.track) ? q.track : na}, index ${isNum(q.index) ? q.index : na}): 12 bytes = control/ADR ${hexOrNa(q.controlAdr, 2)} · TNO/index (BCD) · relative MSF ${bcdMsf(q.relativeBcd)} · absolute MSF ${bcdMsf(q.absoluteBcd)} · CRC-16 (0x1021, big-endian bytes 9/10) · byte 11 = 0 · CRC status ${crc}. Q is synthesised from track/LBA (no raw P-W subchannel); GetlocP returns Q bytes 1..8 [${Array.isArray(q.locP) ? q.locP.map((b) => hex2(b & 0xff)).join(' ') : na}] · Q CRC error counter ${intOrNa(counters?.subchannelQCrcErrors)}.`;
  }

  // ---- DMA3 (CD FIFO -> RAM).
  const channels = d && Array.isArray(d.channels) ? d.channels : null;
  const ch3 = channels ? (channels[3] || channels.find((entry) => entry && entry.index === 3) || null) : null;
  let dma3Text = na;
  let dma3Desc = de
    ? `DMA3-Transfer ${na}: der Snapshot enthält keine DMA-Angaben.`
    : `DMA3 transfer ${na}: the snapshot does not provide DMA data.`;
  if (d) {
    if (!ch3) {
      dma3Text = na;
      dma3Desc = de ? `Kanal 3 ist im DMA-Snapshot nicht enthalten (${na}).` : `Channel 3 is missing from the DMA snapshot (${na}).`;
    } else {
      const syncText = typeof ch3.syncName === 'string' && ch3.syncName ? ch3.syncName : na;
      const dir = ch3.direction === 'from-ram' ? 'RAM→CDROM' : ch3.direction === 'to-ram' ? 'CDROM→RAM' : na;
      const remainingDe = isNum(ch3.remainingWords) ? `${Math.trunc(ch3.remainingWords)} Wörter` : na;
      const remainingEn = isNum(ch3.remainingWords) ? `${Math.trunc(ch3.remainingWords)} words` : na;
      const waiting = typeof d.waitingForCdrom === 'boolean' ? d.waitingForCdrom : null;
      const resume = d.cdromResume && typeof d.cdromResume === 'object' ? d.cdromResume : null;
      dma3Text = de
        ? `ch3 (CDROM) · MADR ${hexOrNa(ch3.madr)} · BCR ${hexOrNa(ch3.bcr)} · CHCR ${hexOrNa(ch3.chcr)} · ${syncText} · ${dir} · Start ${yesNo(boolOrNa(ch3.start))} · Rest ${remainingDe} · wartet auf CD-FIFO ${yesNo(waiting)}`
        : `ch3 (CDROM) · MADR ${hexOrNa(ch3.madr)} · BCR ${hexOrNa(ch3.bcr)} · CHCR ${hexOrNa(ch3.chcr)} · ${syncText} · ${dir} · start ${yesNo(boolOrNa(ch3.start))} · remaining ${remainingEn} · waiting for CD FIFO ${yesNo(waiting)}`;
      dma3Desc = de
        ? `DMA-Kanal 3 (CDROM) Register 1F8010B0h (MADR3) / B4h (BCR3) / B8h (CHCR3): liest die CD-Daten-FIFO (RDDATA 1F801802h) nach RAM, Direction 0 = CD→RAM, SynMode 0 Burst (BC Wörter) oder 1 Block (BS×BA Wörter); Direction 1 (RAM→CDROM) und SyncMode 2/3 sind Stubs mit Meldung. Bei leerer FIFO wartet der Kanal mit gesetztem START (waitingForCdrom ${yesNo(waiting)}); BFRD lädt die FIFO und weckt ihn.${resume ? ` Laufender Transfer: SyncMode ${intOrNa(resume.sync)} · ${intOrNa(resume.wordsDone)}/${intOrNa(resume.wordCount)} Wörter · Block ${intOrNa(resume.block)}/${intOrNa(resume.blockCount)} (${intOrNa(resume.wordsDoneInBlock)}/${intOrNa(resume.blockSize)} Wörter) · Adresse ${hexOrNa(resume.address)}.` : ''} Letzte Meldung ${d.lastMessage ? `„${d.lastMessage}“` : 'keine'} · DPCR 0x${hex8(d.dpcr ?? 0)} · Kanal in DPCR ${yesNo(ch3.dpcrEnabled)}. Modell ohne Einzelzyklus-Timing.`
        : `DMA channel 3 (CDROM) registers 1F8010B0h (MADR3) / B4h (BCR3) / B8h (CHCR3): reads the CD data FIFO (RDDATA 1F801802h) to RAM, direction 0 = CD→RAM, SyncMode 0 burst (BC words) or 1 block (BS×BA words); direction 1 (RAM→CDROM) and SyncMode 2/3 are stubs with a message. With an empty FIFO the channel waits with START set (waitingForCdrom ${yesNo(waiting)}); BFRD loads the FIFO and wakes it.${resume ? ` Active transfer: SyncMode ${intOrNa(resume.sync)} · ${intOrNa(resume.wordsDone)}/${intOrNa(resume.wordCount)} words · block ${intOrNa(resume.block)}/${intOrNa(resume.blockCount)} (${intOrNa(resume.wordsDoneInBlock)}/${intOrNa(resume.blockSize)} words) · address ${hexOrNa(resume.address)}.` : ''} Last message ${d.lastMessage ? `"${d.lastMessage}"` : 'none'} · DPCR 0x${hex8(d.dpcr ?? 0)} · channel enabled in DPCR ${yesNo(ch3.dpcrEnabled)}. Model without per-cycle timing.`;
    }
  }
  let dma3CountersText = na;
  let dma3CountersDesc = de
    ? `DMA3-Zähler ${na}: der Snapshot enthält keine DMA-Zähler.`
    : `DMA3 counters ${na}: the snapshot does not provide DMA counters.`;
  if (d && d.counters && typeof d.counters === 'object') {
    const dc = d.counters;
    dma3CountersText = de
      ? `Wörter ${intOrNa(dc.cdromWords)} · Blöcke ${intOrNa(dc.cdromBlocks)} · Transfers ${intOrNa(dc.cdromTransfers)}`
      : `words ${intOrNa(dc.cdromWords)} · blocks ${intOrNa(dc.cdromBlocks)} · transfers ${intOrNa(dc.cdromTransfers)}`;
    dma3CountersDesc = de
      ? `Kumulative DMA3-Zähler des Kerns seit Reset: übertragene Wörter ${intOrNa(dc.cdromWords)} · Blöcke ${intOrNa(dc.cdromBlocks)} · Transfers ${intOrNa(dc.cdromTransfers)}. Im Blockmodus (SyncMode 1) zählt jeder Block (BS Wörter), im Burstmodus (SyncMode 0) ein Block je Transfer; Wörter sind 32-Bit-Wörter aus 4 FIFO-Bytes (RDDATA). DMA3 hat kein Einzelzyklus-Timing.`
      : `Cumulative DMA3 counters of the core since reset: words transferred ${intOrNa(dc.cdromWords)} · blocks ${intOrNa(dc.cdromBlocks)} · transfers ${intOrNa(dc.cdromTransfers)}. Block mode (SyncMode 1) counts each block (BS words), burst mode (SyncMode 0) one block per transfer; words are 32-bit words from 4 FIFO bytes (RDDATA). DMA3 has no per-cycle timing.`;
  }

  return [
    ['Ring state', ringText, ringDesc],
    ['Ring contents', ringContentsText, ringContentsDesc],
    ['BFRD / DRQSTS', bfrdText, bfrdDesc],
    ['EDC/ECC errors', errorsText, errorsDesc],
    ['Subchannel Q', qText, qDesc],
    ['DMA3 transfer', dma3Text, dma3Desc],
    ['DMA3 counters', dma3CountersText, dma3CountersDesc],
  ];
}

function cdromIrqTypeName(type) {
  return ['None', 'DataReady', 'Complete', 'Acknowledge', 'DataEnd', 'Error'][type & 0x07] || `Unknown(${type})`;
}

function bcdOrNa(value, na) {
  if (!isNum(value)) return na;
  const byte = value & 0xff;
  if ((byte & 0x0f) > 9 || ((byte >>> 4) & 0x0f) > 9) return na;
  return ((byte >>> 4) * 10) + (byte & 0x0f);
}

function fmt2(value) {
  return isNum(value) ? String(Math.trunc(value)).padStart(2, '0') : NA;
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
    : PSX_PAD_BUTTON_NAMES.filter(([, bit]) => (pressedMask & Number(bit)) !== 0).map(([name]) => name);
  const buttonStates = pressedMask === null
    ? null
    : PSX_PAD_BUTTON_NAMES.map(([name, bit]) => `${name} ${(pressedMask & Number(bit)) !== 0 ? 'yes' : 'no'}`).join(' · ');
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
    ['Unavailable hardware', na, `The core models the digital pad (ID 5A41) on SIO0 and the 128 KiB memory card on port 1 (port 2 empty, FFh without /ACK; see the Memory Card tab): analog pad pressure, multitap, rumble, exact SCK/bit timing, TX/RX FIFO interrupts and SIO1 are ${na}.`],
  ];
  return rows;
}

// ---- SPU (Round 36) --------------------------------------------------------

const SPU_TRANSFER_MODE_NAMES = Object.freeze(['Stopped', 'ManualWrite', 'DMAwrite', 'DMAread']);
const SPU_ADSR_PHASE_LABELS = Object.freeze(['Off', 'Attack', 'Decay', 'Sustain', 'Release']);
const hex5 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(5, '0');
const hex6 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(6, '0');

function spuBit(value, mask, na) {
  return value === null ? na : (value & mask) !== 0 ? 'set' : 'clear';
}

/** SPU rows: control, status, transfer address/FIFO, main volume, reverb registers, IRQ address/flags, noise LFSR, audio output. */
export function psxSpuRows(spu, lang = 'en') {
  const na = naFor(lang);
  const s = spu && typeof spu === 'object' ? spu : null;
  const control = s && isNum(s.control) ? (s.control & 0xffff) : null;
  const status = s && isNum(s.status) ? (s.status & 0xffff) : null;
  const mode = control === null ? null : (control >> 4) & 3;
  const transferFifo = s && Array.isArray(s.transferFifo) ? s.transferFifo.map((v) => v & 0xffff) : null;
  const fifoCapacity = s && isNum(s.transferFifoCapacity) ? s.transferFifoCapacity : 32;
  const mainRegs = s && Array.isArray(s.mainVolumeRegisters) ? s.mainVolumeRegisters : null;
  const mainVols = s && Array.isArray(s.mainVolumes) ? s.mainVolumes : null;
  const reverbRegs = s && Array.isArray(s.reverbRegisters) ? s.reverbRegisters.map((v) => v & 0xffff) : null;
  const reverbCount = s && isNum(s.reverbRegisterCount) ? s.reverbRegisterCount : 32;
  const outVols = s && Array.isArray(s.reverbOutVolumes) ? s.reverbOutVolumes : null;

  let controlText = na;
  let controlDesc = `SPUCNT (0x1F801DAA) ${na}: the snapshot does not provide the SPU control register.`;
  if (control !== null) {
    controlText = `0x${hex4(control)} · ${(control & 0x8000) !== 0 ? 'enabled' : 'disabled'} · ${(control & 0x4000) !== 0 ? 'unmuted' : 'muted'} · transfer ${SPU_TRANSFER_MODE_NAMES[mode]}`;
    controlDesc = `SPUCNT (0x1F801DAA): SPU enable bit 15 ${spuBit(control, 0x8000, na)} · unmute bit 14 (MUTE_N) ${spuBit(control, 0x4000, na)}`
      + ` · noise shift bits 10-13 ${(control >> 10) & 0x0f} · noise step bits 8-9 ${(control >> 8) & 3} (step ${4 + ((control >> 8) & 3)})`
      + ` · reverb master enable bit 7 ${spuBit(control, 0x0080, na)} · IRQ9 enable bit 6 ${spuBit(control, 0x0040, na)}`
      + ` · transfer mode bits 4-5 ${SPU_TRANSFER_MODE_NAMES[mode]} (${mode}) · external audio reverb bit 3 ${spuBit(control, 0x0008, na)}`
      + ` · CD audio reverb bit 2 ${spuBit(control, 0x0004, na)} · external audio enable bit 1 ${spuBit(control, 0x0002, na)}`
      + ` · CD audio enable bit 0 ${spuBit(control, 0x0001, na)}. The unmute bit 14 must be set for voices to reach the output.`;
  }

  let statusText = na;
  let statusDesc = `SPUSTAT/STATX (0x1F801DAE) ${na}: the snapshot does not provide the SPU status register.`;
  if (status !== null) {
    const flags = [];
    if (status & 0x0040) flags.push('IRQ9 flag');
    if (status & 0x0080) flags.push('DMA request');
    if (status & 0x0100) flags.push('DMA read request');
    if (status & 0x0200) flags.push('DMA write request');
    if (status & 0x0400) flags.push('transfer busy');
    if (status & 0x0800) flags.push('second half capture');
    statusText = `0x${hex4(status)} · ${flags.length ? flags.join(', ') : 'no flags set'}`;
    statusDesc = `SPUSTAT/STATX (0x1F801DAE): mode bits 0-5 (0x${hex2(status & 0x3f)}) mirror SPUCNT bits 0-5 immediately (model: no up-to-one-sample delay)`
      + ` · IRQ9 flag bit 6 ${spuBit(status, 0x0040, na)} · DMA request bit 7 ${spuBit(status, 0x0080, na)}`
      + ` · DMA read request bit 8 ${spuBit(status, 0x0100, na)} · DMA write request bit 9 ${spuBit(status, 0x0200, na)}`
      + ` · transfer busy bit 10 ${spuBit(status, 0x0400, na)} · second half capture bit 11 ${spuBit(status, 0x0800, na)}.`;
  }

  let transferText = na;
  let transferDesc = `TSA (0x1F801DA6) ${na}: the snapshot does not provide the SPU transfer address.`;
  if (s && isNum(s.transferAddressReg) && isNum(s.transferAddress)) {
    transferText = `TSA 0x${hex4(s.transferAddressReg)} → byte 0x${hex5(s.transferAddress & 0x7ffff)} · ${s.transferModeName || (mode === null ? na : SPU_TRANSFER_MODE_NAMES[mode])}`;
    transferDesc = `Transfer address: TSA register 0x${hex4(s.transferAddressReg)} (16-bit halfword slot, ×8 = byte address) · current transfer byte address 0x${hex5(s.transferAddress & 0x7ffff)}`
      + ` · transfer mode ${s.transferModeName || (mode === null ? na : SPU_TRANSFER_MODE_NAMES[mode])} · RAM_CTRL ${isNum(s.transferControl) ? `0x${hex4(s.transferControl & 0xffff)}` : na}`
      + ` · busy ${yn(s.transferBusy, na)} · DMA request ${yn(s.dmaRequest, na)} (read ${yn(s.dmaReadRequest, na)} / write ${yn(s.dmaWriteRequest, na)}). TSA is updated as halfwords move; DMA channel 4 (SPU) connects main RAM and SPU RAM through TSA and needs SPUCNT transfer mode 2 (write) or 3 (read); DMA4 state is in the CD-ROM tab (CD audio table).`;
  }

  let fifoText = na;
  let fifoDesc = `Transfer FIFO ${na}: the snapshot does not provide the SPU transfer FIFO.`;
  if (transferFifo !== null) {
    const shown = transferFifo.slice(0, 8).map((v) => `0x${hex4(v)}`).join(' ');
    fifoText = `${transferFifo.length}/${fifoCapacity} halfword${transferFifo.length === 1 ? '' : 's'}${transferFifo.length ? ` · ${shown}${transferFifo.length > 8 ? ' …' : ''}` : ''}`;
    fifoDesc = `DATA FIFO (0x1F801DA8): ${transferFifo.length} of ${fifoCapacity} halfwords stored (33rd write is dropped and counted). Overflow writes ${intOrNa(s.fifoOverflowCount)} · ignored data writes ${intOrNa(s.ignoredDataWrites)} · ignored register writes ${intOrNa(s.ignoredRegisterWrites)} · ignored 8-bit writes ${intOrNa(s.ignored8BitWrites)}.`;
  }

  let mainText = na;
  let mainDesc = `Main volume ${na}: the snapshot does not provide MVOLL/MVOLR.`;
  if (mainRegs && mainRegs.length >= 2) {
    const curL = mainVols && isNum(mainVols[0]) ? `0x${hex4(mainVols[0] & 0xffff)}` : na;
    const curR = mainVols && isNum(mainVols[1]) ? `0x${hex4(mainVols[1] & 0xffff)}` : na;
    mainText = `MVOLL 0x${hex4(mainRegs[0] & 0xffff)} / MVOLR 0x${hex4(mainRegs[1] & 0xffff)} · current ${curL} / ${curR}`;
    mainDesc = `Main volume registers 0x1F801D80/0x1F801D82 (signed 16-bit linear volume) and the live sweep levels read back at 0x1F801DB8/0x1F801DBA; the core applies them after mixing.`;
  }

  let reverbText = na;
  let reverbDesc = `Reverb ${na}: the snapshot does not provide the SPU reverb state.`;
  if (s && typeof s.reverbPreset === 'string' && isNum(s.reverbMBase)) {
    reverbText = `preset ${s.reverbPreset} · ESA 0x${hex4(s.reverbMBase & 0xffff)} → byte 0x${hex5((s.reverbBaseByteAddress ?? 0) & 0x7ffff)}`
      + `${isNum(s.reverbWorkAreaSize) ? ` · work area ${s.reverbWorkAreaSize} B` : ''}`;
    reverbDesc = `Reverb: master enable bit 7 ${yn(s.reverbMasterEnable, na)} · preset ${s.reverbPreset} (matched against the 10 PSX-SPX presets; Custom when no preset matches)`
      + ` · ESA/MBASE 0x${hex4(s.reverbMBase & 0xffff)} → base byte 0x${hex5((s.reverbBaseByteAddress ?? 0) & 0x7ffff)}`
      + `${isNum(s.reverbWorkAreaSize) ? ` · work area ${s.reverbWorkAreaSize} B to 7FFFFh` : ''}`
      + ` · reverb out volume L/R ${outVols ? `0x${hex4(outVols[0] & 0xffff)} / 0x${hex4(outVols[1] & 0xffff)}` : na} · ${reverbRegs ? `${reverbRegs.length}/32 registers present` : `reverb registers ${na}`}.`;
  }

  let reverbRegText = na;
  let reverbRegDesc = `Reverb registers 1DC0h–1DFEh ${na}: the snapshot does not provide the 32 reverb registers.`;
  if (reverbRegs !== null) {
    reverbRegText = reverbRegs.map((v) => `0x${hex4(v & 0xffff)}`).join(' ');
    reverbRegDesc = `Reverb registers 1DC0h–1DFEh in register order (${reverbRegs.length}/${reverbCount} halfwords): ${s && typeof s.reverbPreset === 'string' ? s.reverbPreset : na} preset. Values are the documented PSX-SPX model coefficients (dAPF, vIIR, vLOOP, vWALL, vIIR, etc.), not a silicon capture.`;
  }

  let irqAddrText = na;
  let irqAddrDesc = `IRQA (0x1F801DA4) ${na}: the snapshot does not provide the SPU IRQ address.`;
  if (s && isNum(s.irqAddress)) {
    const byte = isNum(s.irqByteAddress) ? s.irqByteAddress : ((s.irqAddress * 8) & 0x7ffff);
    irqAddrText = `IRQA 0x${hex4(s.irqAddress & 0xffff)} → byte 0x${hex5(byte & 0x7ffff)}`;
    irqAddrDesc = `IRQ address register 0x1F801DA4: 16-bit address slot ×8 = byte address 0x${hex5(byte & 0x7ffff)}. A voice block start, +8 byte fetch, TSA or capture write at this byte address triggers IRQ9 when enabled and not yet pending.`;
  }

  let irqText = na;
  let irqDesc = `IRQ9 flags ${na}: the snapshot does not provide the SPU IRQ flags.`;
  if (s && typeof s.irq9Flag === 'boolean' && typeof s.irqLine === 'boolean') {
    irqText = `IRQ9 flag ${s.irq9Flag ? 'set' : 'clear'} · enable ${yn(s.irq9Enable, na)} · line ${s.irqLine ? 'asserted' : 'clear'}`;
    irqDesc = `SPUSTAT.IRQ9 bit 6 ${s.irq9Flag ? 'set' : 'clear'} · SPUCNT.IRQ9 enable bit 6 ${yn(s.irq9Enable, na)} · IRQ line to INTC source 9 ${s.irqLine ? 'asserted' : 'clear'}`
      + ` · triggerable now ${yn(s.irqTriggerable, na)}. Acknowledge by clearing SPUCNT bit 6; reverb IRQs and arbitrary RAM accesses are not modelled.`;
  }

  let keyText = na;
  let keyDesc = `KON/KOFF ${na}: the snapshot does not provide the key registers.`;
  if (s && (isNum(s.keyOnRegister) || isNum(s.keyOffRegister))) {
    keyText = `KON 0x${hex6(s.keyOnRegister ?? 0)} · KOFF 0x${hex6(s.keyOffRegister ?? 0)}`;
    keyDesc = `KON/KOFF (0x1F801D88–0x1F801D8E) are write-only on hardware; the core keeps the last written values (24 voice bits): KON 0x${hex6(s.keyOnRegister ?? 0)} · KOFF 0x${hex6(s.keyOffRegister ?? 0)}`
      + ` · pending KON 0x${hex6(s.keyOnPending ?? 0)} / KOFF 0x${hex6(s.keyOffPending ?? 0)}. KON/KOFF are latched and applied every second output sample; a Key On clears the voice ENDX bit and starts a 4-sample key-on delay.`;
  }

  const voiceBits = (value) => {
    if (!isNum(value)) return na;
    const voices = [];
    for (let i = 0; i < 24; i++) if (((value >>> i) & 1) !== 0) voices.push(i);
    return voices.length ? `voices ${voices.join(', ')}` : 'no voice';
  };
  const pmonText = s && isNum(s.pitchModulationRegister) ? `0x${hex6(s.pitchModulationRegister)} · ${voiceBits(s.pitchModulationRegister)}` : na;
  const nonText = s && isNum(s.noiseModeRegister) ? `0x${hex6(s.noiseModeRegister)} · ${voiceBits(s.noiseModeRegister)}` : na;
  const eonText = s && isNum(s.reverbOnRegister) ? `0x${hex6(s.reverbOnRegister)} · ${voiceBits(s.reverbOnRegister)}` : na;
  const endx = s && isNum(s.endxRegister) ? (s.endxRegister & 0xffffff) : null;

  let noiseText = na;
  let noiseDesc = `Noise LFSR ${na}: the snapshot does not provide the noise state.`;
  if (s && isNum(s.noiseLevel)) {
    noiseText = `LFSR 0x${hex4(s.noiseLevel & 0xffff)} · timer ${intOrNa(s.noiseTimer)}`;
    noiseDesc = `Noise LFSR (16-bit, reset seed 0001h): current value 0x${hex4(s.noiseLevel & 0xffff)} · step counter ${intOrNa(s.noiseTimer)} (PSX-SPX timer formula, model timing)`
      + ` · shift ${intOrNa(s.noiseShift)} (reload 0x20000 >> shift) · step ${intOrNa(s.noiseStep)} (4 + SPUCNT bits 8-9) · NON 0x${hex6(s.noiseModeRegister ?? 0)} selects the voices.`;
  }

  let voicesText = na;
  let voicesDesc = `Voices ${na}: the snapshot does not provide the 24 SPU voices.`;
  if (s && Array.isArray(s.voices)) {
    const active = s.voices.filter((v) => v && v.active === true).length;
    voicesText = `${s.voices.length}/${isNum(s.voiceCount) ? s.voiceCount : 24} · ${active} active`;
    voicesDesc = `${active} of ${s.voices.length} voices are active (ADSR phase Attack/Decay/Sustain/Release). The Stimmen tab lists every voice with key state, phase, level, current volume, pitch, start/repeat address, loop flags, ENDX and active/off.`;
  }

  let audioText = na;
  let audioDesc = `Audio output ${na}: the snapshot does not provide SPU audio counters.`;
  const a = s && s.audio && typeof s.audio === 'object' ? s.audio : null;
  if (a) {
    const peak = Math.max(0, Math.min(1, Number(a.lastPeak) || 0));
    const rms = Math.max(0, Math.min(1, Number(a.lastRms) || 0));
    const peakPct = Math.round(peak * 100);
    const rmsPct = Math.round(rms * 100);
    const generated = isNum(a.generatedFrames) ? a.generatedFrames : null;
    if (!a.enabled) {
      audioText = `host audio disabled · core frames ${intOrNa(generated)}`;
    } else if (generated === null) {
      audioText = na;
    } else if (generated === 0) {
      audioText = 'no samples yet · 0 frames';
    } else {
      audioText = `Peak ${peakPct}% · RMS ${rmsPct}% · ${peak > 0.001 ? 'audible signal' : 'silent'}`;
    }
    audioDesc = `SPU stereo samples callback → app audio mixer (volume slider and mute button in the transport bar): ${intOrNa(generated)} 44.1 kHz stereo frame(s) generated by the core`
      + ` · ${intOrNa(a.pendingFrames)} pending in the core · ${intOrNa(a.queuedFrames)} queued in the adapter · ${intOrNa(a.drainedFrames)} drained to the mixer`
      + ` · dropped output samples ${intOrNa(a.droppedOutputSamples)} (core queue) / ${intOrNa(a.droppedFrames)} frame(s) (adapter backlog)`
      + ` · last drained block Peak ${peakPct}% RMS ${rmsPct}% (${peak > 0.001 ? 'audible signal' : 'silent'}).`
      + (generated === 0 ? ' The core has not generated any samples yet; silence is not reported as audible output.' : '')
      + (generated > 0 && peak <= 0.001 ? ' Samples are generated, but the output is currently silent (SPU muted/disabled or no active voice).' : '')
      + ' CD-DA/XA from the CD-ROM decoder are mixed into the SPU output when SPUCNT bit 0 (CD audio enable) is set, scaled by AVOL/AVOLR (0x0080 = 100 %); supplied CD frames ' + intOrNa(s.cdAudioFramesSupplied) + ' · mixed CD frames ' + intOrNa(s.cdAudioFramesMixed) + '. External audio (BVOLL/BVOLR) stays silent because no expansion-port source exists. The CD-ROM tab (CD audio table) shows the live CD volume, mute and DMA4 state.';
  }

  return [
    ['Control', controlText, controlDesc],
    ['Status', statusText, statusDesc],
    ['Transfer address', transferText, transferDesc],
    ['Transfer FIFO', fifoText, fifoDesc],
    ['Main volume L/R', mainText, mainDesc],
    ['Reverb', reverbText, reverbDesc],
    ['Reverb registers', reverbRegText, reverbRegDesc],
    ['IRQ address', irqAddrText, irqAddrDesc],
    ['IRQ flags', irqText, irqDesc],
    ['Key On / Off', keyText, keyDesc],
    ['Pitch modulation (PMON)', pmonText, 'PMON0/PMON1 (0x1F801D90/0x1F801D92): bit n enables pitch modulation of voice n by voice n-1 (voice 0 cannot be modulated; bit 0 is cleared by the core).'],
    ['Noise mode (NON)', nonText, 'NON0/NON1 (0x1F801D94/0x1F801D96): bit n makes voice n read the shared noise LFSR instead of ADPCM samples; ENDX and End+Mute behave differently in noise mode.'],
    ['Reverb on (EON)', eonText, 'EON0/EON1 (0x1F801D98/0x1F801D9A): bit n routes voice n into the reverb input.'],
    ['ENDX', endx === null ? na : `0x${hex6(endx)} · ${endx === 0 ? 'no voice ended' : voiceBits(endx)}`, 'ENDX0/ENDX1 (0x1F801D9C/0x1F801D9E): bit n is set when voice n reaches Loop End and cleared by the next Key On of that voice; writes are ignored.'],
    ['Noise LFSR', noiseText, noiseDesc],
    ['Voices', voicesText, voicesDesc],
    ['Audio output', audioText, audioDesc],
    ['Model note', 'ℹ info', 'ℹ SPU model values (info, not errors, not a silicon measurement): 768 CPU cycles per 44.1 kHz stereo sample; Gaussian interpolation with the exact 512-entry PSX-SPX/DuckStation table (4-tap, sum >> 15, start window counter 3<<12); reverb uses the 39-tap FIR / 20-tap upsampler coefficients and the 10 PSX-SPX presets (Room, Studio Small/Medium/Large, Hall, Half Echo, Space Echo, Chaos Echo, Delay, Off); transfer FIFO drains at 32 CPU cycles per halfword (DuckStation model); KON/KOFF are applied every second output sample with a 4-sample key-on delay; SPUSTAT mode bits update immediately (no up-to-one-sample ATTR delay). Round 48: the CD input (CD-DA/XA from the CD-ROM decoder) is mixed after the main volume when SPUCNT bit 0 is set; AVOL/AVOLR (1F801DB0/DB2) scale by value/128 with 0x0080 = 100 % (model value), capture buffers receive the CD input before AVOL and voices 1/3; DMA4 moves RAM <-> SPU RAM in burst/block mode (no bus timing/FIFO back-pressure).'],
    ['Unavailable', na, `Not modelled in this SPU: external audio input (BVOLL/BVOLR) has no expansion-port source and stays silent, capture buffers capture only the CD input plus voices 1/3, reverb IRQs are not triggered, RAM_CTRL addressing units beyond one 512 KiB bank and the hardware RAM_CTRL initialization requirement are not modelled, DMA4 has no bus timing/FIFO back-pressure, and exact silicon timing/rounding of the reverb filter and transfer FIFO is not cycle-verified. CD-DA/XA are decoded in the CD-ROM core (Round 48) and mixed when SPUCNT bit 0 is set; the CD-ROM tab (CD audio table) shows queue, XA/CD-DA state, CD volume, mute and DMA4. Fields the core does not provide read "${na}".`],
  ];
}

/**
 * Voice table for the PSX debugger Stimmen tab: one entry per voice with key
 * state (derived from the ADSR phase), phase, ENVX level, current volume L/R,
 * pitch, start/repeat byte addresses, loop flags, ENDX and active/off.
 */
export function psxSpuVoiceRows(spu, lang = 'en') {
  const na = naFor(lang);
  const s = spu && typeof spu === 'object' ? spu : null;
  const list = s && Array.isArray(s.voices) ? s.voices : null;
  const count = s && isNum(s.voiceCount) ? s.voiceCount : 24;
  const columns = ['#', 'Key', 'ADSR phase', 'ADSR level', 'Vol L/R', 'Pitch', 'Start', 'Repeat', 'Loop', 'ENDX', 'Active'];
  const endx = s && isNum(s.endxRegister) ? (s.endxRegister & 0xffffff) : null;
  const endxVoices = endx === null ? null : Array.from({ length: count }, (_, i) => i).filter((i) => ((endx >>> i) & 1) !== 0);
  const keyBits = (value) => (isNum(value) ? `0x${hex6(value >>> 0)}` : na);
  const summary = [
    ['Voices', list ? `${list.length}/${count} listed` : na, list ? 'All SPU voices straight from the core.' : `The snapshot does not provide the SPU voice list (${na}).`],
    ['ENDX', endx === null ? na : `0x${hex6(endx)} · ${endxVoices.length ? `voices ${endxVoices.join(', ')}` : 'no voice ended'}`, endx === null ? `The snapshot does not provide the ENDX register (${na}).` : 'ENDX (0x1F801D9C): bit n is set when voice n reaches Loop End and cleared by the next Key On of that voice.'],
    ['Key registers', s && (isNum(s.keyOnRegister) || isNum(s.keyOffRegister)) ? `KON ${keyBits(s.keyOnRegister)} · KOFF ${keyBits(s.keyOffRegister)} · pending KON ${keyBits(s.keyOnPending)} / KOFF ${keyBits(s.keyOffPending)}` : na, s && (isNum(s.keyOnRegister) || isNum(s.keyOffRegister)) ? 'KON/KOFF are write-only on hardware; the core keeps the last written values and the pending latch until the next apply cycle. Per-voice key state is derived from the ADSR phase.' : `The snapshot does not provide the KON/KOFF registers (${na}).`],
  ];
  if (!list) return { columns, rows: null, summary, missing: na, activeCount: null };
  const keyLabel = (phase) => {
    if (!isNum(phase)) return na;
    if (phase === 1 || phase === 2 || phase === 3) return 'on';
    if (phase === 4) return 'release';
    return 'off';
  };
  const phaseLabel = (phase) => (isNum(phase) ? (SPU_ADSR_PHASE_LABELS[phase] ?? `Phase ${phase}`) : na);
  const loopLabel = (v) => {
    if (!v || !isNum(v.blockFlags)) return na;
    const flags = v.blockFlags & 0xff;
    const parts = [];
    if (flags & 0x04) parts.push('start');
    if (flags & 0x01) parts.push('end');
    if (flags & 0x02) parts.push('repeat');
    let text = `0x${hex2(flags)}${parts.length ? ` · ${parts.join('+')}` : ''}`;
    if (v.ignoreLoopAddress === true) text += ' · LSAX ignored';
    return text;
  };
  const rows = [];
  for (let index = 0; index < count; index++) {
    const v = list[index] && typeof list[index] === 'object' ? list[index] : null;
    const active = v && typeof v.active === 'boolean' ? v.active : null;
    const cells = [
      String(index),
      v ? keyLabel(v.phase) : na,
      v && isNum(v.phase) ? (typeof v.phaseName === 'string' && v.phaseName ? v.phaseName : phaseLabel(v.phase)) : na,
      v && isNum(v.adsrLevel) ? `0x${hex4(v.adsrLevel & 0xffff)}` : na,
      v && isNum(v.currentLeft) && isNum(v.currentRight)
        ? `0x${hex4(v.currentLeft & 0xffff)} / 0x${hex4(v.currentRight & 0xffff)}` : na,
      v && isNum(v.pitch) ? `0x${hex4(v.pitch & 0xffff)}` : na,
      v && isNum(v.startAddress) ? `0x${hex5(v.startAddress & 0x7ffff)}` : na,
      v && isNum(v.repeatAddress) ? `0x${hex5(v.repeatAddress & 0x7ffff)}` : na,
      loopLabel(v),
      v && typeof v.endx === 'boolean' ? (v.endx ? 'yes' : 'no') : na,
      active === null ? na : active ? 'on' : 'off',
    ];
    rows.push({ index, cells, active: active === true });
  }
  const activeCount = rows.filter((row) => row.active).length;
  return { columns, rows, summary, missing: null, activeCount };
}

// ---- GTE (Round 37) -------------------------------------------------------

/** Official GTE command opcodes (bits 0-5 of the COP2 command word) and names. */
export const PSX_GTE_COMMAND_NAMES = Object.freeze({
  0x01: 'RTPS', 0x06: 'NCLIP', 0x0c: 'OP', 0x10: 'DPCS', 0x11: 'INTPL', 0x12: 'MVMVA',
  0x13: 'NCDS', 0x14: 'CDP', 0x16: 'NCDT', 0x1b: 'NCCS', 0x1c: 'CC', 0x1e: 'NCS',
  0x20: 'NCT', 0x28: 'SQR', 0x29: 'DCPL', 0x2a: 'DPCT', 0x2d: 'AVSZ3', 0x2e: 'AVSZ4',
  0x30: 'RTPT', 0x3d: 'GPF', 0x3e: 'GPL', 0x3f: 'NCCT',
});

const GTE_RW = 'read/write';
const GTE_READ_ZERO = 'reads 0 · ';
const GTE_DATA_INFO = Object.freeze([
  ['VXY0', '32-bit (2×16)', GTE_RW], ['VZ0', '16-bit', GTE_RW],
  ['VXY1', '32-bit (2×16)', GTE_RW], ['VZ1', '16-bit', GTE_RW],
  ['VXY2', '32-bit (2×16)', GTE_RW], ['VZ2', '16-bit', GTE_RW],
  ['RGBC', '32-bit (4×8)', GTE_RW], ['OTZ', '16-bit', GTE_RW],
  ['IR0', '16-bit', GTE_RW], ['IR1', '16-bit', GTE_RW], ['IR2', '16-bit', GTE_RW], ['IR3', '16-bit', GTE_RW],
  ['SXY0', '32-bit (2×16)', GTE_RW], ['SXY1', '32-bit (2×16)', GTE_RW],
  ['SXY2 (SX2/SY2)', '32-bit (2×16)', GTE_RW],
  ['SXYP', '32-bit (2×16)', `${GTE_READ_ZERO}write pushes SXY FIFO`],
  ['SZ0', '16-bit', GTE_RW], ['SZ1', '16-bit', GTE_RW], ['SZ2', '16-bit', GTE_RW], ['SZ3', '16-bit', GTE_RW],
  ['RGB0', '32-bit', GTE_RW], ['RGB1', '32-bit', GTE_RW], ['RGB2', '32-bit', GTE_RW], ['RES1', '32-bit', GTE_RW],
  ['MAC0', '32-bit', GTE_RW], ['MAC1', '32-bit', GTE_RW], ['MAC2', '32-bit', GTE_RW], ['MAC3', '32-bit', GTE_RW],
  ['IRGB', '32-bit', `${GTE_READ_ZERO}write expands IRGB into IR1-3`],
  ['ORGB', '32-bit', `${GTE_READ_ZERO}write ignored`],
  ['LZCS', '32-bit', 'read/write · write updates LZCR'],
  ['LZCR / cycles', '16-bit', 'read-only · returns last command cycles'],
]);
const GTE_CONTROL_INFO = Object.freeze([
  ['RT11-RT12', '32-bit (2×16)', GTE_RW], ['RT13-RT21', '32-bit (2×16)', GTE_RW],
  ['RT22-RT23', '32-bit (2×16)', GTE_RW], ['RT31-RT32', '32-bit (2×16)', GTE_RW],
  ['RT33', '16-bit', GTE_RW], ['TRX', '32-bit', GTE_RW], ['TRY', '32-bit', GTE_RW], ['TRZ', '32-bit', GTE_RW],
  ['L11-L12', '32-bit (2×16)', GTE_RW], ['L13-L21', '32-bit (2×16)', GTE_RW],
  ['L22-L23', '32-bit (2×16)', GTE_RW], ['L31-L32', '32-bit (2×16)', GTE_RW],
  ['L33', '16-bit', GTE_RW], ['RBK', '32-bit', GTE_RW], ['GBK', '32-bit', GTE_RW], ['BBK', '32-bit', GTE_RW],
  ['LR1-LR2', '32-bit (2×16)', GTE_RW], ['LR3-LG1', '32-bit (2×16)', GTE_RW],
  ['LG2-LG3', '32-bit (2×16)', GTE_RW], ['LB1-LB2', '32-bit (2×16)', GTE_RW],
  ['LB3', '16-bit', GTE_RW], ['RFC', '32-bit', GTE_RW], ['GFC', '32-bit', GTE_RW], ['BFC', '32-bit', GTE_RW],
  ['OFX', '32-bit', GTE_RW], ['OFY', '32-bit', GTE_RW], ['H', '16-bit', 'read/write (signed 16-bit)'],
  ['DQA', '16-bit', 'read/write (signed 16-bit)'], ['DQB', '32-bit', GTE_RW],
  ['ZSF3', '16-bit', 'read/write (signed 16-bit)'], ['ZSF4', '16-bit', 'read/write (signed 16-bit)'],
  ['FLAG', '32-bit', 'read/write (write mask 0x7FFFF000)'],
]);

/** FLAG bits 31..12 with names; groups drive the overflow and saturation rows. */
export const PSX_GTE_FLAG_BITS = Object.freeze([
  { bit: 31, name: 'Error (E)', group: 'error' },
  { bit: 30, name: 'MAC1 positive overflow', group: 'overflow' },
  { bit: 29, name: 'MAC2 positive overflow', group: 'overflow' },
  { bit: 28, name: 'MAC3 positive overflow', group: 'overflow' },
  { bit: 27, name: 'MAC1 negative overflow', group: 'overflow' },
  { bit: 26, name: 'MAC2 negative overflow', group: 'overflow' },
  { bit: 25, name: 'MAC3 negative overflow', group: 'overflow' },
  { bit: 24, name: 'IR1 saturation', group: 'saturation' },
  { bit: 23, name: 'IR2 saturation', group: 'saturation' },
  { bit: 22, name: 'IR3 saturation', group: 'saturation' },
  { bit: 21, name: 'Colour R saturation', group: 'saturation' },
  { bit: 20, name: 'Colour G saturation', group: 'saturation' },
  { bit: 19, name: 'Colour B saturation', group: 'saturation' },
  { bit: 18, name: 'SZ3/OTZ saturation', group: 'saturation' },
  { bit: 17, name: 'Divide overflow (H >= 2*SZ3)', group: 'overflow' },
  { bit: 16, name: 'MAC0 positive overflow', group: 'overflow' },
  { bit: 15, name: 'MAC0 negative overflow', group: 'overflow' },
  { bit: 14, name: 'SX2 saturation', group: 'saturation' },
  { bit: 13, name: 'SY2 saturation', group: 'saturation' },
  { bit: 12, name: 'IR0 saturation', group: 'saturation' },
]);

function gteFlagSet(flag, bit) {
  return (flag & (1 << bit)) !== 0;
}

function gteBitList(flag, bits) {
  return bits.map((entry) => `${entry.bit} ${entry.name}: ${gteFlagSet(flag, entry.bit) ? 'set' : 'clear'}`).join(' · ');
}

/**
 * Register table for the PSX debugger GTE tab: 32 data or 32 control
 * registers with index, name, width, access and live value (or "not
 * available"/"nicht verfügbar"). Every register row stays present even when
 * the core provides only part of the values.
 */
export function psxGteRegisterTable(gte, kind = 'data', lang = 'en') {
  const na = naFor(lang);
  const isControl = kind === 'control';
  const info = isControl ? GTE_CONTROL_INFO : GTE_DATA_INFO;
  const columns = ['#', 'Register', 'Width', 'Access', 'Value'];
  const g = gte && typeof gte === 'object' ? gte : null;
  if (!g) {
    return {
      columns,
      rows: null,
      missing: `The snapshot does not provide the GTE ${isControl ? 'control' : 'data'} registers (${na}).`,
    };
  }
  const raw = isControl ? g.controlRegisters : g.dataRegisters;
  const list = Array.isArray(raw) ? raw : [];
  const rows = info.map((entry, index) => {
    const value = list[index];
    const valueText = isNum(value) ? `0x${hex8(value)}` : na;
    return {
      index,
      name: entry[0],
      width: entry[1],
      access: entry[2],
      cells: [String(index), entry[0], entry[1], entry[2], valueText],
    };
  });
  return { columns, rows, missing: null };
}

/**
 * Dynamic hint line for the GTE tab: without a GTE program the registers
 * stay 0; while a GTE program runs the registers change with the live state.
 */
export function psxGteHint(gte, lang = 'en') {
  const de = naFor(lang) !== NA;
  const na = naFor(lang);
  const g = gte && typeof gte === 'object' ? gte : null;
  if (!g) {
    return de
      ? `GTE ${na}: Lade ein GTE-Testprogramm (gte-*.hex) und starte es, um Live-Werte zu sehen.`
      : `GTE ${na}: load a GTE test program (gte-*.hex) and run it to see live values.`;
  }
  if (!(isNum(g.commands) && g.commands > 0)) {
    if (g.programUsesGte === true) {
      return de
        ? 'Hinweis: GTE-Programm geladen, aber noch kein GTE-Befehl ausgeführt – die Register sind 0. Starte das Programm, um Live-Werte zu sehen.'
        : 'Note: GTE program loaded, but no GTE command has executed yet – the registers are 0. Run the program to see live values.';
    }
    return de
      ? 'Hinweis: Lade ein GTE-Testprogramm (gte-*.hex) und starte es – dieses Programm nutzt die GTE nicht, daher bleiben die Register 0.'
      : 'Note: load a GTE test program (gte-*.hex) and run it – this program does not use the GTE, so the registers stay 0.';
  }
  return de
    ? `GTE aktiv: ${g.commands} Befehl(e) ausgeführt; die Register zeigen den aktuellen Stand des Programms.`
    : `GTE active: ${g.commands} command(s) executed; the registers show the live state of the running program.`;
}

/**
 * Summary rows for the PSX debugger GTE tab: last command with name and
 * cycle count, decoded FLAG (bit 31/30, error bits 23-30 and lower bits),
 * overflow/saturation of the last command, LZCR from readLzcr() and the
 * command counters. Missing fields read "not available"/"nicht verfügbar".
 */
export function psxGteRows(gte, lang = 'en') {
  const na = naFor(lang);
  const g = gte && typeof gte === 'object' ? gte : null;
  const modelNote = 'ℹ GTE model values (info, not errors, not a silicon measurement): UNR Newton-Raphson divide with the 257-byte table (no real division), 44-bit MAC1-3/32-bit MAC0 fixed-point arithmetic, FLAG cleared at the start of every command with bit 31 as the OR of error bits 30-23/18-13, synchronous execution in one CPU step without pipeline stalls or CU2 gate, unknown opcode 1 cycle no-op, registers 15/28/29 read 0 (writes push SXY, expand IRGB or are ignored), register 31 reads the last command cycle count instead of LZCR, LZCR via readLzcr(). ℹ GTE→GPU 3D chain (round 45 / frontend round 39): the 3d-*.hex programs project with RTPT/RTPS, filter with NCLIP and draw GP0 polygons (also via DMA2/ordering table) through the GPU rasteriser; the GPU tab shows observed polygon and NCLIP counts plus the Round 46 core values (SHA-256 frame hashes live and in history, per-frame GPU/GTE/DMA counters, OT tracker); fields the core does not provide read not available. ℹ 3D model values (info, not hardware values): test camera H=128, TRZ=128, OFX=160<<16, OFY=120<<16; H/SZ3 overflow rule (only SZ3<=0 or H>=2*SZ3); SZ3→OT slot convention 15 - min(15, SZ3>>5); own 8×8 texture/CLUT pattern.';
  const unavailableDesc = `Not modelled in this GTE: pipeline stalls/CU2 gate, GTE interrupt/timing coupling, LZCR through data register 31 (readLzcr() only), DCPL alias 1Ah, hardware measurement of flag/rounding details. Not exported by the core for the 3D chain: VBlank/GPU-IRQ frame timing and more than the last 8 completed frames (history kept by the adapter). Round 46 supplies frame hashes, GPU counters and the OT tracker; round 47 adds CPU-written OT tracking (source cpu) and the rewind ring (default 300 frames, up to 1800). Fields the core does not provide read "${na}".`;
  const flagBits31 = PSX_GTE_FLAG_BITS.find((entry) => entry.bit === 31);
  const flagBit30 = PSX_GTE_FLAG_BITS.find((entry) => entry.bit === 30);
  const macOverflowBits = PSX_GTE_FLAG_BITS.filter((entry) => entry.group === 'overflow' && entry.bit >= 25 && entry.bit <= 30);
  const errorBits = PSX_GTE_FLAG_BITS.filter((entry) => entry.bit >= 23 && entry.bit <= 30);
  const lowerBits = PSX_GTE_FLAG_BITS.filter((entry) => entry.bit >= 12 && entry.bit <= 22);
  const overflowBits = PSX_GTE_FLAG_BITS.filter((entry) => entry.group === 'overflow');
  const saturationBits = PSX_GTE_FLAG_BITS.filter((entry) => entry.group === 'saturation');

  const rowNames = [
    'Last GTE command', 'Command cycles', 'FLAG',
    'FLAG bit 31 · Error', 'FLAG bit 30 · MAC1 positive overflow',
    'MAC overflow bits 25-30', 'Error bits 23-30', 'Other FLAG bits 12-22',
    'Overflow flags', 'Saturation flags', 'LZCR', 'Commands executed', 'Model note', 'Unavailable',
  ];
  if (!g) {
    return rowNames.map((name) => {
      if (name === 'Model note') return [name, 'ℹ info', modelNote];
      if (name === 'Unavailable') return [name, na, unavailableDesc];
      return [name, na, `The snapshot does not provide the GTE state (${na}). Load and run a GTE test program (gte-*.hex).`];
    });
  }

  const commands = isNum(g.commands) ? g.commands : null;
  const unknownCommands = isNum(g.unknownCommands) ? g.unknownCommands : null;
  const opcode = isNum(g.lastCommandOpcode) ? (g.lastCommandOpcode & 0x3f) : null;
  const cycles = isNum(g.lastCycles) ? (g.lastCycles >>> 0) : null;
  const word = isNum(g.lastCommandWord) ? (g.lastCommandWord >>> 0) : null;
  const hasCommand = opcode !== null && (commands === null || commands > 0);
  let lastText = na;
  let lastDesc = `No GTE command has executed yet (${na}). Load and run a GTE test program (gte-*.hex); the registers stay 0 until then.`;
  let cyclesText = na;
  let cyclesDesc = `The core reports no cycle count until a GTE command runs (${na}).`;
  if (hasCommand) {
    const name = PSX_GTE_COMMAND_NAMES[opcode] || null;
    const cyc = cycles === null ? na : String(cycles);
    if (name) {
      lastText = `${name} · opcode 0x${hex2(opcode)} · ${cyc} cycle${cycles === 1 ? '' : 's'}`;
    } else {
      lastText = `Unknown opcode 0x${hex2(opcode)} · ${cyc} cycle${cycles === 1 ? '' : 's'} (no-op)`;
    }
    lastDesc = `Last COP2 command word ${word === null ? na : `0x${hex8(word)}`}: opcode bits 0-5 = 0x${hex2(opcode)}; the name comes from the 22 official GTE commands.${name ? '' : ' Unknown opcodes execute as a no-op with FLAG cleared.'}`;
    if (cycles !== null) {
      cyclesText = `${cycles} cycle${cycles === 1 ? '' : 's'}`;
      cyclesDesc = 'Cycles of the last GTE command from the core (lastCycles / getCommandCyclesLast(), CFC2 register 31). Cycle table from PSX-SPX/DuckStation; unknown opcodes cost 1 cycle (PsxEmu model). Execution is synchronous in one CPU step without pipeline stalls.';
    }
  }

  const flag = isNum(g.flag) ? (g.flag >>> 0) : null;
  let flagText = na;
  let flagDesc = `FLAG (CFC2 register 31) ${na}: the snapshot does not provide the GTE FLAG register.`;
  let bit31Text = na;
  let bit30Text = na;
  let macOverflowText = na;
  let errorBitsText = na;
  let lowerBitsText = na;
  let overflowText = na;
  let saturationText = na;
  if (flag !== null) {
    const setBits = PSX_GTE_FLAG_BITS.filter((entry) => gteFlagSet(flag, entry.bit));
    flagText = `0x${hex8(flag)} · ${setBits.length ? setBits.map((entry) => `${entry.bit} ${entry.name}`).join(', ') : 'no flag bits set'}`;
    flagDesc = 'FLAG (CFC2 register 31): bit 31 Error (E) = OR of error bits 30-23 and 18-13 (mask 0x7F87E000); bit 30 MAC1 positive overflow. Writes are masked to 0x7FFFF000 and bit 31 is recomputed by the core. FLAG is cleared at the start of every GTE command.';
    bit31Text = gteFlagSet(flag, 31) ? 'set' : 'clear';
    bit30Text = gteFlagSet(flag, 30) ? 'set' : 'clear';
    macOverflowText = gteBitList(flag, macOverflowBits);
    errorBitsText = gteBitList(flag, errorBits);
    lowerBitsText = gteBitList(flag, lowerBits);
    const overflowSet = overflowBits.filter((entry) => gteFlagSet(flag, entry.bit));
    const saturationSet = saturationBits.filter((entry) => gteFlagSet(flag, entry.bit));
    overflowText = overflowSet.length ? `yes · ${overflowSet.map((entry) => `${entry.bit} ${entry.name}`).join(', ')}` : 'no overflow flag set';
    saturationText = saturationSet.length ? `yes · ${saturationSet.map((entry) => `${entry.bit} ${entry.name}`).join(', ')}` : 'no saturation flag set';
  }
  const lastStateDesc = hasCommand
    ? 'FLAG holds the last command result: it is cleared at the start of every GTE command and shows overflow/saturation flags, not an abort.'
    : 'No GTE command has run yet; this is the current FLAG register value.';

  let lzcrText = na;
  let lzcrDesc = `LZCR ${na}: the snapshot does not provide LZCR (readLzcr()).`;
  if (isNum(g.lzcr)) {
    lzcrText = `${g.lzcr} leading bit${g.lzcr === 1 ? '' : 's'}`;
    lzcrDesc = `LZCR from readLzcr(): leading-bit count of LZCS (data register 30).${isNum(g.lzcs) ? ` LZCS = 0x${hex8(g.lzcs)}.` : ''} In this core data register 31 reads the last command cycle count instead of LZCR; LZCR stays available through readLzcr().`;
  }

  let commandsText = na;
  let commandsDesc = `GTE command counter ${na}: the snapshot does not provide it.`;
  if (commands !== null) {
    commandsText = `${commands} command${commands === 1 ? '' : 's'}${unknownCommands === null ? '' : ` · ${unknownCommands} unknown`}`;
    commandsDesc = 'GTE commands executed since reset (unknown opcodes run as a no-op with FLAG cleared and cost 1 cycle). The register snapshot is read live with readDataRegister/readControlRegister.';
  }

  return [
    ['Last GTE command', lastText, lastDesc],
    ['Command cycles', cyclesText, cyclesDesc],
    ['FLAG', flagText, flagDesc],
    ['FLAG bit 31 · Error', bit31Text, 'Bit 31 is the error summary bit E: set when any error bit 30-23 or 18-13 is set. It is not an independent sticky bit; the core recomputes it after each command and write.'],
    ['FLAG bit 30 · MAC1 positive overflow', bit30Text, 'Bit 30: MAC1 positive overflow (MAC1 > 2^43-1); part of the error bits 23-30.'],
    ['MAC overflow bits 25-30', macOverflowText, 'FLAG bits 30-25: MAC1-MAC3 positive/negative overflow, each named with set/clear.'],
    ['Error bits 23-30', errorBitsText, 'Error bits 23-30, each named with set/clear: bits 30-25 MAC1-MAC3 positive/negative overflow, 24 IR1 saturation, 23 IR2 saturation. All of them are part of bit 31 (Error).'],
    ['Other FLAG bits 12-22', lowerBitsText, 'Remaining FLAG bits 22-12, each named with set/clear: IR3/colour/SZ3-OTZ/SX2/SY2/IR0 saturation, divide overflow and MAC0 positive/negative overflow.'],
    ['Overflow flags', overflowText, `FLAG overflow bits ${flagBits31 ? '(bit 31 is the error summary, not an overflow bit)' : ''}: 30-25 MAC1-MAC3 positive/negative overflow, 17 divide overflow (H >= 2*SZ3), 16 MAC0 positive overflow, 15 MAC0 negative overflow. ${lastStateDesc}`],
    ['Saturation flags', saturationText, `FLAG saturation bits 24-18 (IR1-3, colour R/G/B, SZ3/OTZ) and 14-12 (SX2, SY2, IR0). ${lastStateDesc}`],
    ['LZCR', lzcrText, lzcrDesc],
    ['Commands executed', commandsText, commandsDesc],
    ['Model note', 'ℹ info', modelNote],
    ['Unavailable', na, unavailableDesc],
  ];
}
// ---- TLB / Cache (Round 38) ------------------------------------------------

const TLB_REGISTER_KEYS = Object.freeze([
  ['Index', 'index'],
  ['Random', 'random'],
  ['EntryHi', 'entryHi'],
  ['EntryLo0', 'entryLo0'],
  ['EntryLo1', 'entryLo1'],
  ['Context', 'context'],
  ['BadVAddr', 'badVAddr'],
  ['EPC', 'epc'],
]);

function sizeText(bytes) {
  if (!isNum(bytes) || bytes <= 0) return NA;
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes} B`;
}

const PSX_PHYSICAL_REGION_LABELS = Object.freeze({
  ram: ['RAM', 'RAM'],
  scratchpad: ['Scratchpad', 'Scratchpad'],
  io: ['I/O', 'I/O'],
  bios: ['BIOS', 'BIOS'],
  expansion1: ['Expansion 1', 'Expansion 1'],
  expansion2: ['Expansion 2', 'Expansion 2'],
  expansion3: ['Expansion 3', 'Expansion 3'],
  unmapped: ['Unmapped', 'nicht abgebildet'],
  'cache-control': ['Cache-Control (internal)', 'Cache-Control (intern)'],
  isolated: ['Cache (IsC isolated)', 'Cache (IsC-isoliert)'],
});

function regionLabel(key, lang) {
  const entry = PSX_PHYSICAL_REGION_LABELS[key];
  if (!entry) return NA;
  return (naFor(lang) !== NA ? entry[1] : entry[0]);
}

/**
 * One compact register row for the TLB tab: Index, Random, EntryHi, EntryLo0,
 * EntryLo1, Context, BadVAddr and EPC. Missing fields read "not available" /
 * "nicht verfügbar"; a live core with a reset TLB shows 0x00000000.
 */
export function psxTlbRegisterRow(tlb, lang = 'en') {
  const na = naFor(lang);
  const g = tlb && typeof tlb === 'object' ? tlb : null;
  const regs = g && g.registers && typeof g.registers === 'object' ? g.registers : null;
  const columns = TLB_REGISTER_KEYS.map(([name]) => name);
  const values = TLB_REGISTER_KEYS.map(([, key]) => {
    if (!regs) return na;
    const value = regs[key];
    return isNum(value) ? `0x${hex8(value)}` : na;
  });
  return {
    columns,
    values,
    keys: TLB_REGISTER_KEYS.map(([, key]) => key),
    missing: regs ? null : (naFor(lang) !== NA
      ? `Der TLB-Snapshot liefert die Register nicht (${na}). Lade ein TLB-Testprogramm (tlb-*.hex) und starte es.`
      : `The TLB snapshot does not provide the registers (${na}). Load and run a TLB test program (tlb-*.hex).`),
  };
}

/**
 * Table of all 64 TLB entries: index, VPN, ASID, PFN, V/D/G flags, PageMask
 * and page size. `active` marks the last-used entry when the core reports it
 * (it does not, so no row is marked and the summary says "not available").
 */
export function psxTlbEntryTable(tlb, lang = 'en') {
  const na = naFor(lang);
  const columns = ['#', 'VPN', 'ASID', 'PFN', 'V', 'D', 'G', 'PageMask', 'Size'];
  const g = tlb && typeof tlb === 'object' ? tlb : null;
  if (!g) {
    return {
      columns,
      rows: null,
      missing: naFor(lang) !== NA
        ? `Die TLB-Einträge sind ${na}. Lade ein TLB-Testprogramm (tlb-*.hex) und starte es.`
        : `The TLB entries are ${na}. Load and run a TLB test program (tlb-*.hex).`,
    };
  }
  const raw = Array.isArray(g.entries) ? g.entries : [];
  const lastUsed = Number.isInteger(g.lastUsedIndex) ? g.lastUsedIndex : null;
  const rows = Array.from({ length: 64 }, (_, index) => {
    const e = raw[index] && typeof raw[index] === 'object' ? raw[index] : null;
    const num = (key) => (e && isNum(e[key]) ? e[key] >>> 0 : null);
    const flag = (key) => (e ? boolOrNa(e[key]) : null);
    const single = e ? boolOrNa(e.singlePage) : null;
    const pageSize = e && isNum(e.pageSize) ? e.pageSize : null;
    const totalSize = e && isNum(e.totalSize) ? e.totalSize : null;
    let pfnText = na;
    if (e) {
      const pfn0 = num('pfn0');
      const pfn1 = num('pfn1');
      if (single === true) pfnText = pfn0 === null ? na : `0x${hex8(pfn0)}`;
      else if (pfn0 !== null || pfn1 !== null) {
        pfnText = `${pfn0 === null ? na : `0x${hex8(pfn0)}`} / ${pfn1 === null ? na : `0x${hex8(pfn1)}`}`;
      }
    }
    let sizeLabel = na;
    if (pageSize !== null) {
      sizeLabel = single === true
        ? `${sizeText(pageSize)} (single)`
        : `2 × ${sizeText(pageSize)} (${sizeText(totalSize)})`;
    }
    return {
      index,
      active: lastUsed === index,
      valid: flag('valid') === true,
      cells: [
        String(index),
        e ? `0x${hex8(num('vpn') ?? 0)}` : na,
        e ? `0x${hex2(num('asid') ?? 0)}` : na,
        pfnText,
        yn(flag('valid'), na),
        yn(flag('dirty'), na),
        yn(flag('global'), na),
        e ? `0x${hex8(num('pageMask') ?? 0)}` : na,
        sizeLabel,
      ],
    };
  });
  return { columns, rows, missing: null };
}

/** Summary rows for the TLB tab: counters, last-used availability and the honest model note. */
export function psxTlbRows(tlb, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const g = tlb && typeof tlb === 'object' ? tlb : null;
  const note = de
    ? 'ℹ Die echte PlayStation 1 hat keinen TLB; der TLB im Projekt (64 Einträge, 4 KiB bis 16 MiB, Dual-Flags V/D/G, Random 8–63) ist ein Modell, das alte Programme brauchen – kein Fehler.'
    : 'ℹ The real PlayStation 1 has no TLB; the TLB in this project (64 entries, 4 KiB to 16 MiB, dual flags V/D/G, Random 8–63) is a model that old programs need – not an error.';
  const unavailableDesc = de
    ? `Nicht im Kern: zuletzt benutzter Eintrag (lastUsedIndex), Duplikat-Erkennung/TS-Shutdown, hardware-nahes Timing und die echte PS1 ohne TLB. Felder, die der Kern nicht liefert, lesen „${na}“.`
    : `Not in the core: last-used entry tracking (lastUsedIndex), duplicate detection/TS shutdown, silicon timing and the real PS1 without a TLB. Fields the core does not provide read "${na}".`;
  if (!g) {
    const missing = de
      ? `TLB ${na}. Lade ein TLB-Testprogramm (tlb-*.hex, kseg-*.hex oder memory-*.hex) und starte es, um Einträge und Register zu füllen.`
      : `TLB ${na}. Load and run a TLB test program (tlb-*.hex, kseg-*.hex or memory-*.hex) to fill entries and registers.`;
    return [
      ['Entries', na, missing],
      ['Registers', na, missing],
      ['Translations', na, missing],
      ['TLB faults', na, missing],
      ['Probes (TLBP)', na, missing],
      ['Random index', na, missing],
      ['Last used entry', na, de
        ? `Der Kern führt keinen zuletzt benutzten TLB-Eintrag; daher ist keiner markiert („${na}“).`
        : `The core does not track a last-used TLB entry, so no entry is marked ("${na}").`],
      ['Model note', 'ℹ info', note],
      ['Unavailable', na, unavailableDesc],
    ];
  }
  const entries = Array.isArray(g.entries) ? g.entries : [];
  const validCount = entries.filter((entry) => entry && entry.valid === true).length;
  const counters = g.counters && typeof g.counters === 'object' ? g.counters : null;
  const c = (key) => (counters && isNum(counters[key]) ? counters[key] : null);
  const lastUsed = Number.isInteger(g.lastUsedIndex) ? g.lastUsedIndex : null;
  const soFar = de
    ? 'Noch keine Werte: Lade ein TLB-Testprogramm (tlb-*.hex) und starte es.'
    : 'No values yet: load and run a TLB test program (tlb-*.hex).';
  return [
    ['Entries', `${entries.length}/64 listed · ${validCount} valid (V)`, entries.length ? 'All 64 TLB entries straight from the core (readEntry 0-63). VPN, ASID, PFN, V/D/G flags, PageMask and page size are decoded per entry.' : soFar],
    ['Registers', `${TLB_REGISTER_KEYS.length}/8 registers live`, 'COP0 registers read live with readCop0(); the table below shows Index, Random, EntryHi, EntryLo0, EntryLo1, Context, BadVAddr and EPC.'],
    ['Translations', c('translations') === null ? na : `${c('translations')} translation${c('translations') === 1 ? '' : 's'}`, 'TLB translations counted by the core (KUSEG/KSEG2 accesses through the TLB).'],
    ['TLB faults', c('faults') === null ? na : `${c('faults')} fault${c('faults') === 1 ? '' : 's'}`, 'TLB refill/invalid/modified faults counted by the core.'],
    ['Probes (TLBP)', c('probes') === null ? na : String(c('probes')), 'TLBP probes counted by the core.'],
    ['Random index', isNum(g.random) ? `${g.random} (8..63)` : na, 'Random register index (8..63, counts down once per CPU step; the raw COP0 value is Random << 8).'],
    ['Last used entry', lastUsed === null ? na : `#${lastUsed}`, lastUsed === null ? (de
      ? `Der Kern führt keinen zuletzt benutzten TLB-Eintrag; daher ist keiner markiert („${na}“), kein Fehler.`
      : `The core does not track a last-used TLB entry, so no entry is marked ("${na}"), not an error.`) : 'Last-used TLB entry reported by the core.'],
    ['Model note', 'ℹ info', note],
    ['Unavailable', na, unavailableDesc],
  ];
}

/** Hint line for the TLB tab: names the program that fills the tab and explains the zero state. */
export function psxTlbHint(tlb, lang = 'en') {
  const de = naFor(lang) !== NA;
  const na = naFor(lang);
  const g = tlb && typeof tlb === 'object' ? tlb : null;
  if (!g) {
    return de
      ? `TLB ${na}: Lade ein TLB-Testprogramm (tlb-*.hex, kseg-*.hex oder memory-*.hex) und starte es, um Einträge und Register live zu sehen.`
      : `TLB ${na}: load and run a TLB test program (tlb-*.hex, kseg-*.hex or memory-*.hex) to see entries and registers live.`;
  }
  const entries = Array.isArray(g.entries) ? g.entries : [];
  const validCount = entries.filter((entry) => entry && entry.valid === true).length;
  const counters = g.counters && typeof g.counters === 'object' ? g.counters : {};
  const activeCount = (isNum(counters.translations) ? counters.translations : 0)
    + (isNum(counters.faults) ? counters.faults : 0) + (isNum(counters.probes) ? counters.probes : 0);
  if (activeCount === 0 && validCount === 0) {
    if (g.programUsesTlb === true) {
      return de
        ? 'Hinweis: TLB-Programm geladen, aber noch keine TLB-Operation ausgeführt – Einträge und Register sind 0. Starte das Programm, um Live-Werte zu sehen.'
        : 'Note: TLB program loaded, but no TLB operation has executed yet – entries and registers are 0. Run the program to see live values.';
    }
    return de
      ? 'Hinweis: Lade ein TLB-Testprogramm (tlb-*.hex) und starte es – ohne TLB-Programm (oder mit einem Programm, das den TLB nicht nutzt) bleiben Einträge und Register 0.'
      : 'Note: load and run a TLB test program (tlb-*.hex) – without a TLB program (or with a program that does not use the TLB) entries and registers stay 0.';
  }
  const lastUsed = Number.isInteger(g.lastUsedIndex) ? `#${g.lastUsedIndex}` : na;
  return de
    ? `TLB aktiv: ${validCount} gültige(r) Eintrag/Einträge, ${isNum(counters.translations) ? counters.translations : 0} Übersetzungen, ${isNum(counters.faults) ? counters.faults : 0} Faults, ${isNum(counters.probes) ? counters.probes : 0} Probes; zuletzt benutzter Eintrag: ${lastUsed}.`
    : `TLB active: ${validCount} valid entr${validCount === 1 ? 'y' : 'ies'}, ${isNum(counters.translations) ? counters.translations : 0} translations, ${isNum(counters.faults) ? counters.faults : 0} faults, ${isNum(counters.probes) ? counters.probes : 0} probes; last used entry: ${lastUsed}.`;
}

function decodeBccBits(bcc) {
  if (!isNum(bcc)) return [];
  const bits = [
    ['LOCK', 0x00000001], ['INV', 0x00000002], ['TAG', 0x00000004], ['RAM', 0x00000008],
    ['DS', 0x00000080], ['IS0', 0x00000400], ['IS1', 0x00000800], ['RDPRI', 0x00002000],
    ['NOPAD', 0x00004000], ['BGNT', 0x00008000], ['LDSCH', 0x00010000],
  ];
  const set = bits.filter(([, mask]) => (bcc & Number(mask)) !== 0).map(([name]) => name);
  const out = [`set: ${set.length ? set.join(', ') : 'none'}`];
  out.push(`IBLKSZ ${(bcc >>> 8) & 3}`, `DBLKSZ ${(bcc >>> 4) & 3}`);
  return out;
}

/**
 * Summary rows for the Cache tab: BCC value and decoded bits, IsC and CM
 * status, isolated mode, I-cache and scratchpad/D-cache state, counters, the
 * last CPU address mapping (virtual -> physical -> region) and model notes.
 */
export function psxCacheRows(cache, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const c = cache && typeof cache === 'object' ? cache : null;
  const note = de
    ? 'ℹ Die echte PlayStation 1 hat einen 4-KiB-I-Cache und ein 1-KiB-Scratchpad; das Projekt modelliert 256 I-Cache-Tags, BCC (Reset 0001E988h), IsC-Isolation und D-Cache über das Scratchpad, aber keinen CACHE-Befehl (den hat der R3000A nicht) und kein Bus-Timing – kein Fehler.'
    : 'ℹ The real PlayStation 1 has a 4 KiB I-cache and a 1 KiB scratchpad; the project models 256 I-cache tags, BCC (reset 0001E988h), IsC isolation and D-cache via the scratchpad, but no CACHE instruction (the R3000A has none) and no bus timing – not an error.';
  const unavailableDesc = de
    ? `Nicht im Modell: CACHE-Befehl (existiert auf dem R3000A nicht), Bus-Timing, echte Cache-Kohärenz und Hardware-Messwerte; der normale D-Cache-Modus (BCC.RAM=0, DS=1) ist nur ein Modell für Tests. Felder, die der Snapshot nicht liefert, lesen „${na}“.`
    : `Not modelled: CACHE instruction (does not exist on the R3000A), bus timing, real cache coherence and silicon measurements; normal D-cache mode (BCC.RAM=0, DS=1) is only a test model. Fields the snapshot does not provide read "${na}".`;
  if (!c) {
    const missing = de
      ? `Cache ${na}. Lade ein Cache-Testprogramm (cache-*.hex) und starte es, um BCC, IsC, Tags und die Adressabbildung zu füllen.`
      : `Cache ${na}. Load and run a cache test program (cache-*.hex) to fill BCC, IsC, tags and the address mapping.`;
    const rowNames = [
      'BCC (FFFE0130h)', 'IsC (Status bit 16)', 'CM (Status bit 19)', 'Isolated mode',
      'I-cache', 'Scratchpad', 'D-cache mode', 'I-cache tags', 'I-cache counters',
      'Isolated / D-cache counters', 'Last CPU address', 'Virtual → physical', 'Region', 'Mapping source',
    ];
    const rows = rowNames.map((name) => [name, na, missing]);
    rows.push(['Model note', 'ℹ info', note]);
    rows.push(['Unavailable', na, unavailableDesc]);
    return rows;
  }
  const bcc = isNum(c.bcc) ? c.bcc >>> 0 : (isNum(c.control) ? c.control >>> 0 : null);
  const bitState = (value) => (typeof value === 'boolean' ? (value ? 'yes' : 'no') : na);
  const isolated = typeof c.isolatedMode === 'string' ? c.isolatedMode : na;
  const tags = Array.isArray(c.iCacheTags) ? c.iCacheTags : [];
  const validLines = isNum(c.iCacheValidLines) ? c.iCacheValidLines : tags.filter((t) => t && isNum(t.validBits) && t.validBits !== 0).length;
  const stats = c.stats && typeof c.stats === 'object' ? c.stats : {};
  const stat = (key) => (isNum(stats[key]) ? stats[key] : na);
  const isoReads = stat('isolatedReads');
  const isoWrites = stat('isolatedWrites');
  const isoText = isoReads === na && isoWrites === na ? na : `${isoReads} reads · ${isoWrites} writes · tags ${stat('tagReads')} R / ${stat('tagWrites')} W · D ${stat('dHits')} hits / ${stat('dMisses')} misses / ${stat('dFills')} fills`;

  const m = c.lastCpuMapping && typeof c.lastCpuMapping === 'object' ? c.lastCpuMapping : null;
  let lastText = na;
  let vpText = na;
  let regionText = na;
  let sourceText = na;
  let lastDesc = de
    ? 'Der Adapter merkt sich die letzte CPU-Adresse (Fetch/Load/Store) über die CPU-Zugriffsmethoden, ohne den Kern zu ändern.'
    : 'The adapter remembers the last CPU address (fetch/load/store) through the CPU access methods without changing the core.';
  let vpDesc = de
    ? 'Aktuelle Abbildung der letzten CPU-Adresse: virtuell → physikalisch → Region, mit denselben Segment-/TLB-/Cache-Regeln wie die CPU.'
    : 'Current mapping of the last CPU address: virtual → physical → region, using the same segment/TLB/cache rules as the CPU.';
  if (m) {
    const addr = isNum(m.address) ? `0x${hex8(m.address)}` : na;
    const kind = typeof m.access === 'string' ? m.access : na;
    const width = isNum(m.width) ? `${m.width} B` : na;
    lastText = `${addr} · ${kind} · ${width} · ${m.region || na}`;
    if (m.translatedBy === 'isolated') {
      vpText = `${addr} → cache only (IsC set; no TLB/main-memory access)`;
      vpDesc = de
        ? 'Status.IsC ist gesetzt: Die letzte CPU-Adresse ging in den isolierten Cache-Modus (kein TLB, kein Hauptspeicher).'
        : 'Status.IsC is set: the last CPU address went to isolated cache mode (no TLB, no main memory).';
    } else if (m.translatedBy === 'internal') {
      vpText = `${addr} → CPU-internal Cache-Control window (FFFE0000h–FFFE01FFh)`;
    } else if (m.mapped === true && isNum(m.physical)) {
      const via = m.translatedBy === 'tlb' && isNum(m.tlbEntryIndex)
        ? `via TLB #${m.tlbEntryIndex}${isNum(m.pageSize) ? ` · page ${sizeText(m.pageSize)}` : ''}`
        : 'direct (29-bit physical mask)';
      vpText = `${addr} → 0x${hex8(m.physical)} · ${via}${m.nonCacheable ? ' · non-cacheable (N)' : ''}`;
    } else if (m.fault) {
      vpText = `${addr} → TLB fault: ${m.fault} (no physical address)`;
    } else {
      vpText = `${addr} → ${na}`;
    }
    regionText = regionLabel(m.regionKey, lang);
    if (m.device) regionText += ` · ${m.device}`;
    if (m.translatedBy === 'direct') sourceText = 'direct map';
    else if (m.translatedBy === 'tlb' && m.fault) sourceText = `TLB fault (${m.fault})`;
    else if (m.translatedBy === 'tlb' && isNum(m.tlbEntryIndex)) sourceText = `TLB entry #${m.tlbEntryIndex}`;
    else if (m.translatedBy === 'internal') sourceText = 'Cache-Control internal';
    else if (m.translatedBy === 'isolated') sourceText = `Isolated cache (${isolated})`;
  } else if (c.programUsesCache === false) {
    lastDesc = de
      ? 'Noch keine CPU-Adresse aufgezeichnet. Lade ein Cache-Testprogramm (cache-*.hex) und starte es; dann füllt sich die Abbildung.'
      : 'No CPU address recorded yet. Load and run a cache test program (cache-*.hex); the mapping then fills in.';
  }

  return [
    ['BCC (FFFE0130h)', bcc === null ? na : `0x${hex8(bcc)}`, bcc === null ? 'BCC value not provided.' : `BIU/BCC control register (mask FFFFFBBFh): ${decodeBccBits(bcc).join(' · ')}. Reset value 0001E988h.`],
    ['IsC (Status bit 16)', bitState(c.statusIsC), 'IsC set: loads/stores go to the cache instead of the TLB/main memory (Status bit 16).'],
    ['CM (Status bit 19)', bitState(c.statusCM), 'CM is set by an isolated D-cache load miss (Status bit 19).'],
    ['Isolated mode', isolated, 'Selected by BCC.TAG + BCC.IS1 (I-cache tag memory), BCC.IS1 only (I-cache code words) or neither (D-cache/scratchpad).'],
    ['I-cache', bitState(c.instructionCacheEnabled), 'I-cache enable from BCC.IS1 (bit 11). Cached KSEG0/KUSEG fetches fill the 256-line, 4 KiB I-cache from side-effect-free physical peeks.'],
    ['Scratchpad', bitState(c.scratchpadEnabled), 'Scratchpad enable from BCC.RAM and BCC.DS; the 1 KiB scratchpad is also the D-cache data store in this model.'],
    ['D-cache mode', bitState(c.dcacheModeEnabled), 'Generic R3000A D-cache mode (BCC.RAM=0, BCC.DS=1, write-through/read-allocate): a test model, the PS1 does not use it.'],
    ['I-cache tags', isNum(c.iCacheValidLines) || tags.length ? `${validLines} / ${tags.length || 256} lines valid` : na, 'I-cache tag lines with tag address (physical & FFFFF000h) and four valid bits; the table below lists all 256 lines.'],
    ['I-cache counters', stats && (isNum(stats.iHits) || isNum(stats.iMisses)) ? `hits ${stat('iHits')} · misses ${stat('iMisses')} · fills ${stat('iFills')} · flushes ${stat('iFlushes')}` : na, 'I-cache hits, misses, line fills and debug flushes counted by the core.'],
    ['Isolated / D-cache counters', isoText, 'Isolated reads/writes, tag reads/writes and D-cache hits/misses/fills counted by the core.'],
    ['Last CPU address', lastText, lastDesc],
    ['Virtual → physical', vpText, vpDesc],
    ['Region', regionText, 'Physical region decoded with the bus classifier: RAM, Scratchpad, I/O, BIOS, Expansion 1-3 or unmapped.'],
    ['Mapping source', sourceText, 'How the last CPU address reached the region: direct segment mask, TLB entry, CPU-internal Cache-Control window or IsC isolated cache.'],
    ['Model note', 'ℹ info', note],
    ['Unavailable', na, unavailableDesc],
  ];
}

/** Table of the 256 I-cache tag lines: index, tag address, valid bits, valid words and raw word. */
export function psxCacheTagTable(cache, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const columns = ['#', 'Tag address', 'Valid bits', 'Valid words', 'Raw'];
  const c = cache && typeof cache === 'object' ? cache : null;
  if (!c) {
    return {
      columns,
      rows: null,
      missing: de
        ? `Die I-Cache-Tags sind ${na}. Lade ein Cache-Testprogramm (cache-*.hex) und starte es.`
        : `The I-cache tags are ${na}. Load and run a cache test program (cache-*.hex).`,
    };
  }
  const rawTags = Array.isArray(c.iCacheTags) ? c.iCacheTags : [];
  const rows = Array.from({ length: 256 }, (_, index) => {
    const tag = rawTags[index] && typeof rawTags[index] === 'object' ? rawTags[index] : null;
    const raw = tag && isNum(tag.raw) ? tag.raw >>> 0 : null;
    const validBits = tag && isNum(tag.validBits) ? tag.validBits & 0x0f : null;
    const address = tag && isNum(tag.address) ? tag.address >>> 0 : null;
    const valid = validBits !== null && validBits !== 0;
    const words = validBits === null ? na : [0, 1, 2, 3].filter((w) => (validBits & (1 << w)) !== 0).join(',') || 'none';
    return {
      index,
      active: valid,
      cells: [
        String(index),
        valid && address !== null ? `0x${hex8(address)}` : '—',
        validBits === null ? na : `0x${(validBits & 0x0f).toString(16).toUpperCase()}`,
        words,
        raw === null ? na : `0x${hex8(raw)}`,
      ],
    };
  });
  return { columns, rows, missing: null };
}

/** Hint line for the Cache tab: names cache-*.hex and explains the reset/zero state. */
export function psxCacheHint(cache, lang = 'en') {
  const de = naFor(lang) !== NA;
  const na = naFor(lang);
  const c = cache && typeof cache === 'object' ? cache : null;
  if (!c) {
    return de
      ? `Cache ${na}: Lade ein Cache-Testprogramm (cache-*.hex) und starte es, um BCC, IsC, Tags und die Adressabbildung live zu sehen.`
      : `Cache ${na}: load and run a cache test program (cache-*.hex) to see BCC, IsC, tags and the address mapping live.`;
  }
  const stats = c.stats && typeof c.stats === 'object' ? c.stats : {};
  const isoCount = (isNum(stats.isolatedReads) ? stats.isolatedReads : 0)
    + (isNum(stats.isolatedWrites) ? stats.isolatedWrites : 0)
    + (isNum(stats.tagReads) ? stats.tagReads : 0) + (isNum(stats.tagWrites) ? stats.tagWrites : 0);
  const validLines = isNum(c.iCacheValidLines) ? c.iCacheValidLines : 0;
  if (c.statusIsC === true || isoCount > 0 || c.tagMode === true) {
    const bcc = isNum(c.bcc) ? `0x${hex8(c.bcc)}` : na;
    return de
      ? `Cache aktiv: BCC ${bcc}, IsC ${c.statusIsC === true ? 'gesetzt' : 'frei'}, Modus ${c.isolatedMode || na}, ${validLines} gültige I-Cache-Zeile(n), ${isoCount} isolierte Zugriffe; die Werte folgen dem laufenden Programm.`
      : `Cache active: BCC ${bcc}, IsC ${c.statusIsC === true ? 'set' : 'clear'}, mode ${c.isolatedMode || na}, ${validLines} valid I-cache line(s), ${isoCount} isolated access(es); the values follow the running program.`;
  }
  if (c.programUsesCache === true) {
    return de
      ? `Hinweis: Cache-Programm geladen, aber noch keine IsC-/Tag-Operation ausgeführt – BCC steht auf dem Resetwert, IsC ist frei; ${validLines} I-Cache-Zeile(n) sind bereits mit Befehlen gefüllt. Starte das Programm für Live-Werte.`
      : `Note: cache program loaded, but no IsC/tag operation has executed yet – BCC is at its reset value, IsC is clear; ${validLines} I-cache line(s) already hold instructions. Run the program for live values.`;
  }
  return de
    ? `Hinweis: Lade ein Cache-Testprogramm (cache-*.hex) und starte es – ohne Cache-Programm (oder mit einem Programm, das BCC/IsC nicht nutzt) bleiben BCC und die Isolations-Zähler auf dem Resetwert (0); die I-Cache-Tags füllen sich nur mit den Befehlen des geladenen Programms.`
    : `Note: load and run a cache test program (cache-*.hex) – without a cache program (or with a program that does not use BCC/IsC) BCC and the isolation counters stay at their reset/zero values; the I-cache tags only fill with the loaded program's instructions.`;
}
// ---- 3D chain GTE -> GPU (Round 39, core values Round 40) ------------------

const PSX_3D_MODEL_NOTE = 'ℹ 3D model values (info, not errors, not hardware values): test camera of the Round 45 programs H=128, TRZ=128, OFX=160<<16, OFY=120<<16, DQA=0, DQB=2000h; H/SZ3 rule: overflow (FLAG.17, quotient 1FFFFh) only for SZ3<=0 or H>=2*SZ3, H=SZ3 and H<SZ3 give no overflow; SZ3→OT slot convention slot = 15 - min(15, SZ3>>5) (larger SZ3 draws later – a round convention, not game behaviour); own 8×8 texture/CLUT pattern (tpage 0, CLUT at 16,8, entry 0 transparent), no foreign textures; frame hashes are computed by the core since Round 46 (SHA-256 over the 320×240 RGB888 framebuffer, 230400 bytes) and shown live in the GPU tab.';

/** Round 40: Round 46 core debug values from the adapter snapshot, or null. */
function coreDebugOf(gpu3d) {
  const g = gpu3d && typeof gpu3d === 'object' ? gpu3d : null;
  const core = g && g.coreDebug && typeof g.coreDebug === 'object' ? g.coreDebug : null;
  return core && core.available === true ? core : null;
}

/** Round 40: value of one core counter field, or null when missing. */
function counterOf(source, key) {
  if (!source || typeof source !== 'object') return null;
  const value = source[key];
  return isNum(value) ? Math.max(0, Math.trunc(value)) : null;
}

/** Round 40: counters of the latest core frame (live when open, else last completed). */
function latestCoreCounters(core) {
  if (!core) return null;
  const cur = core.counters && typeof core.counters === 'object' ? core.counters : null;
  const last = core.lastFrame && core.lastFrame.counters ? core.lastFrame.counters : null;
  if (core.open === true) return cur || last;
  const curHasValue = cur && Object.values(cur).some((value) => isNum(value) && value > 0);
  return curHasValue ? cur : (last || cur);
}

/** Round 40: compact OT summary for the 3D block and hint. */
function formatPsxOt(ot, na, de) {
  if (!ot || typeof ot !== 'object') return na;
  const base = isNum(ot.base) ? `0x${hex8(ot.base)}` : (de ? 'keine Basis beobachtet' : 'no base observed');
  const slotCount = isNum(ot.slotCount) ? ot.slotCount : null;
  const used = Array.isArray(ot.usedSlots) ? ot.usedSlots : [];
  const usedText = used.length ? `[${used.join(', ')}]` : (de ? 'keine belegten Slots' : 'no used slots');
  const rawSource = typeof ot.source === 'string' && ot.source ? ot.source : null;
  const source = rawSource
    ? (rawSource === 'cpu' ? `cpu (${de ? 'CPU-Stores' : 'CPU stores'})` : rawSource)
    : (de ? 'keine Quelle' : 'no source');
  return `base ${base} · ${slotCount === null ? na : slotCount} slot(s) · used ${usedText} · source ${source}`;
}

/**
 * Summary rows for the 3D chain block in the GPU tab: per-frame polygons and
 * triangles observed at the GP0 port, NCLIP results observed from the GTE,
 * live SZ3 -> model OT slot, last projected SZ3 and the Round 46 core values
 * (GPU clip counter, OT tracker, live frame hash). Missing values stay
 * "not available"/"nicht verfügbar".
 */
/**
 * Summary rows for the 3D chain block in the GPU tab: per-frame polygons and
 * triangles observed at the GP0 port, NCLIP results observed from the GTE,
 * live SZ3 -> model OT slot, last projected SZ3 and the fields the core does
 * not export (GPU clip/draw counts, OT pointer/list, frame hash), which stay
 * "not available"/"nicht verfügbar".
 */
export function psx3dRows(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const g = gpu3d && typeof gpu3d === 'object' ? gpu3d : null;
  const rowNames = [
    'Current frame', 'Triangles sent to GPU (GP0)', 'Polygons sent to GPU (GP0)',
    'Discarded by NCLIP', 'NCLIP results (kept / zero / discarded)',
    'Discarded by GPU clip', 'Depth slot (live SZ3 → OT slot)', 'Last projected SZ3 → slot',
    'Ordering Table', 'Frame hash', 'Model values', 'Unavailable',
  ];
  if (!g) {
    return rowNames.map((name) => {
      if (name === 'Model values') return [name, 'ℹ info', PSX_3D_MODEL_NOTE];
      if (name === 'Unavailable') {
        return [name, na, de
          ? `Die 3D-Ketten-Daten sind ${na}. Lade ein 3D-Testprogramm (3d-*.hex oder dbg-*.hex) und starte es; Frame-Hash, GPU-Zähler und OT-Tracker liefert der Kern ab Runde 46, sobald ein Snapshot vorliegt.`
          : `The 3D chain data is ${na}. Load and run a 3D test program (3d-*.hex or dbg-*.hex); since Round 46 the core supplies the frame hash, GPU counters and OT tracker once a snapshot exists.`];
      }
      return [name, na, de
        ? `Der Snapshot liefert die 3D-Kette nicht (${na}). Lade ein 3D-Testprogramm (3d-*.hex) und starte es.`
        : `The snapshot does not provide the 3D chain (${na}). Load and run a 3D test program (3d-*.hex).`];
    });
  }
  const cur = g.current && typeof g.current === 'object' ? g.current : {};
  const count = (value) => (isNum(value) ? Math.max(0, Math.trunc(value)) : null);
  const polygons = count(cur.polygonsSent);
  const triangles = count(cur.trianglesSent);
  const textured = count(cur.texturedPolygons);
  const gouraud = count(cur.gouraudPolygons);
  const semi = count(cur.semiTransparentPolygons);
  const nclipCalls = count(cur.nclipCalls);
  const nclipKept = count(cur.nclipKept);
  const nclipZero = count(cur.nclipDegenerate);
  const nclipDiscarded = count(cur.nclipDiscarded);
  const frameNo = isNum(cur.frame) ? Math.trunc(cur.frame) : null;
  const live = g.sz3 && typeof g.sz3 === 'object' ? g.sz3 : {};
  const liveSz3 = isNum(live.live) ? Math.max(0, Math.min(0xffff, Math.trunc(live.live))) : null;
  const liveSlot = isNum(live.liveSlot) ? Math.trunc(live.liveSlot) : null;
  const projSz3 = isNum(live.lastProjected) ? Math.max(0, Math.min(0xffff, Math.trunc(live.lastProjected))) : null;
  const projSlot = isNum(live.lastProjectedSlot) ? Math.trunc(live.lastProjectedSlot) : null;

  const frameText = polygons === null && triangles === null
    ? na
    : `#${frameNo === null ? na : frameNo} · ${polygons === null ? na : polygons} polygon(s) · ${triangles === null ? na : triangles} triangle(s)`;
  const frameDesc = de
    ? 'Zähler je Emulator-Frame aus dem GP0-Port (auch DMA2-Schreibzugriffe); ein Quad zählt als zwei Dreiecke.'
    : 'Counters per emulator frame observed at the GP0 port (including DMA2 writes); a quad counts as two triangles.';
  const trianglesText = triangles === null ? na : String(triangles);
  const hasCore = coreDebugOf(g) !== null;
  const trianglesDesc = hasCore
    ? de
      ? 'In die GPU gesendete Dreiecke (GP0 20h–3Fh, Quads = 2 Dreiecke), beobachtet am GP0-Port; die Zähler-Tabelle unten zeigt zusätzlich die Kern-Zähler je Frame (Polygone, Dreiecke, Pixel, Clip).'
      : 'Triangles sent to the GPU (GP0 20h–3Fh, quads = 2 triangles), observed at the GP0 port; the counter table below also shows the core counters per frame (polygons, triangles, pixels, clip).'
    : de
      ? 'In die GPU gesendete Dreiecke (GP0 20h–3Fh, Quads = 2 Dreiecke), beobachtet am GP0-Port. Ohne Kern-Zähler ist das, was an die GPU ging, keine Zahl sichtbarer Pixel.'
      : 'Triangles sent to the GPU (GP0 20h–3Fh, quads = 2 triangles), observed at the GP0 port. Without core counters this is what went into the GPU, not a count of visible pixels.';
  const polygonsText = polygons === null ? na : String(polygons);
  const polygonsDesc = polygons === null
    ? `No GP0 polygon command has been observed yet (${na}).`
    : de
      ? `GP0-Polygonbefehle im aktuellen Frame: ${textured ?? na} texturiert, ${gouraud ?? na} Gouraud, ${semi ?? na} halbtransparent.`
      : `GP0 polygon commands in the current frame: ${textured ?? na} textured, ${gouraud ?? na} Gouraud, ${semi ?? na} semi-transparent.`;
  const nclipText = nclipDiscarded === null ? na : String(nclipDiscarded);
  const nclipDesc = de
    ? 'NCLIP-Ergebnisse aus der GTE (am Instanz-Aufruf beobachtet): negatives MAC0 = Backface/Fläche verworfen, 0 = degeneriert, positiv = behalten. Das Programm entscheidet selbst über den GP0-Schreibzugriff; das ist kein GPU-Zähler.'
    : 'NCLIP results from the GTE (observed on the instance call): negative MAC0 = backface/area discarded, 0 = degenerate, positive = kept. The program decides whether to write GP0; this is not a GPU counter.';
  const lastMac = isNum(cur.lastNclipMac0) ? `0x${hex8(cur.lastNclipMac0)}` : na;
  const nclipResultsText = nclipCalls === null
    ? na
    : `kept ${nclipKept ?? na} · zero ${nclipZero ?? na} · discarded ${nclipDiscarded ?? na} · calls ${nclipCalls} · last MAC0 ${lastMac}`;
  const nclipResultsDesc = de
    ? 'Summen seit Beginn des aktuellen Frames: positive, null und negative NCLIP-Ergebnisse (MAC0, GTE-Datenregister 24) und der letzte MAC0-Wert.'
    : 'Totals since the start of the current frame: positive, zero and negative NCLIP results (MAC0, GTE data register 24) and the last MAC0 value.';
  const core = coreDebugOf(g);
  const coreCounters = latestCoreCounters(core);
  const clipCount = coreCounters ? counterOf(coreCounters, 'clippedPrimitives') : null;
  const clipText = clipCount === null ? na : String(clipCount);
  const clipDesc = core
    ? de
      ? 'Vom GPU-Kern gezählte Primitive, die beim Clipping verworfen oder beschnitten wurden (eine pro Dreieck bzw. Quad-Hälfte; degenerierte und Grenzfälle zählen nicht).'
      : 'Primitives discarded or trimmed by GPU clipping, counted by the GPU core (one per triangle / quad half; degenerate and edge-limit cases do not count).'
    : de
      ? `Der Snapshot enthält keine Kern-Zähler (${na}); Programme wie dbg-clip.hex senden GP0-Polygone, die der Rasterizer clippt.`
      : `The snapshot has no core counters (${na}); programs such as dbg-clip.hex send GP0 polygons that the rasteriser clips.`;
  const slotText = liveSz3 === null || liveSlot === null ? na : `SZ3 ${liveSz3} → slot ${liveSlot}`;
  const slotDesc = de
    ? 'SZ3 aus dem GTE-Datenregister 19; Slot = 15 - min(15, SZ3>>5). Das ist die R45-Modellkonvention aus der PSX-README (grösseres SZ3 wird später gezeichnet), kein Hardware-Ordering-Table-Verhalten.'
    : 'SZ3 from GTE data register 19; slot = 15 - min(15, SZ3>>5). This is the Round 45 model convention from the PSX README (larger SZ3 draws later), not hardware ordering-table behaviour.';
  const projText = projSz3 === null || projSlot === null ? na : `SZ3 ${projSz3} → slot ${projSlot}`;
  const projDesc = de
    ? `Letzte nach RTPS/RTPT beobachtete Projektion (SZ3-FIFO-Ende) und ihr Modell-Slot.${g.programUsesGte === false ? ' Dieses Programm nutzt die GTE nicht.' : ''}`
    : `Last projection observed after RTPS/RTPT (end of the SZ3 FIFO) and its model slot.${g.programUsesGte === false ? ' This program does not use the GTE.' : ''}`;
  const ot = core ? (core.orderingTable || core.liveOrderingTable || null) : null;
  const otText = ot ? formatPsxOt(ot, na, de) : na;
  const otDesc = core
    ? de
      ? 'OT-Tracker des Kerns: Basis, Slot-Anzahl, belegte Slots und Quelle (cpu = CPU-Stores, dma6 = OTC/DMA6, dma2 = verlinkte Liste über DMA2). Seit Runde 47 werden auch CPU-Stores erkannt und mit Quelle cpu von dma6/dma2 unterschieden; ohne OT-Schreibzugriff bleibt der Tracker leer. Der Slot oben ist aus SZ3 gerechnet.'
      : 'Core OT tracker: base, slot count, used slots and source (cpu = CPU stores, dma6 = OTC/DMA6, dma2 = linked list via DMA2). Since round 47 CPU stores are tracked too and distinguished as source cpu from dma6/dma2; without an OT write the tracker stays empty. The slot above is computed from SZ3.'
    : de
      ? `Der Snapshot enthält keinen OT-Tracker (${na}); OTC/DMA6 baut die Liste im RAM, DMA2/DMA6-Register stehen im DMA-Tab. Der Slot oben ist aus SZ3 gerechnet, nicht aus dem RAM gelesen.`
      : `The snapshot has no OT tracker (${na}); OTC/DMA6 builds the list in RAM and the DMA2/DMA6 registers are shown in the DMA tab. The slot above is computed from SZ3, not read from RAM.`;
  const liveHash = core && typeof core.frameHash === 'string' && core.frameHash ? core.frameHash : null;
  const hashText = liveHash || na;
  const hashDesc = core
    ? de
      ? `SHA-256 des aktuellen 320×240-Framebuffers (RGB888, 230400 Bytes) aus dem Kern; ändert sich mit jedem gezeichneten Pixel.${core.open ? ' Der Core-Frame ist offen, der Hash wird live aktualisiert.' : ' Kein Core-Frame offen: das ist der zuletzt berechnete Stand.'}`
      : `SHA-256 of the current 320×240 framebuffer (RGB888, 230400 bytes) from the core; it changes with every drawn pixel.${core.open ? ' The core frame is open, the hash updates live.' : ' No core frame is open: this is the last computed state.'}`
    : de
      ? `Der Snapshot enthält keinen Frame-Hash (${na}). Der Kern berechnet SHA-256 über den 320×240-Framebuffer.`
      : `The snapshot has no frame hash (${na}). The core computes SHA-256 over the 320×240 framebuffer.`;
  const unavailableDesc = core
    ? de
      ? 'Alle R46-Werte kommen aus dem Kern (Frame-Hash, Zähler, OT-Tracker); nichts davon ist erfunden. Nicht erfasst werden OT-Schreibzugriffe der CPU, VBlank/GPU-IRQ-Zeitpunkte und mehr als die letzten 8 abgeschlossenen Frames (Historie im Adapter).'
      : 'All Round 46 values come from the core (frame hash, counters, OT tracker); none of it is invented. Not tracked: CPU writes to the OT, VBlank/GPU-IRQ timing, and more than the last 8 completed frames (history in the adapter).'
    : de
      ? `Der Snapshot enthält keine R46-Kern-Debugwerte (${na}). Beobachtet werden GP0-Polygone und NCLIP-Ergebnisse; nichts davon ist erfunden.`
      : `The snapshot has no Round 46 core debug values (${na}). Observed are GP0 polygons and NCLIP results; none of it is invented.`;
  return [
    ['Current frame', frameText, frameDesc],
    ['Triangles sent to GPU (GP0)', trianglesText, trianglesDesc],
    ['Polygons sent to GPU (GP0)', polygonsText, polygonsDesc],
    ['Discarded by NCLIP', nclipText, nclipDesc],
    ['NCLIP results (kept / zero / discarded)', nclipResultsText, nclipResultsDesc],
    ['Discarded by GPU clip', clipText, clipDesc],
    ['Depth slot (live SZ3 → OT slot)', slotText, slotDesc],
    ['Last projected SZ3 → slot', projText, projDesc],
    ['Ordering Table', otText, otDesc],
    ['Frame hash', hashText, hashDesc],
    ['Model values', 'ℹ info', PSX_3D_MODEL_NOTE],
    ['Unavailable', na, unavailableDesc],
  ];
}

/** Per-frame table of the 3D chain: frame, polygons, triangles, textured, NCLIP kept/discarded, clip discarded. */
export function psx3dFrameTable(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const columns = ['Frame', 'Polygons', 'Triangles', 'Textured', 'NCLIP kept', 'NCLIP discarded', 'Clip discarded'];
  const g = gpu3d && typeof gpu3d === 'object' ? gpu3d : null;
  if (!g) {
    return {
      columns,
      rows: null,
      missing: de
        ? `Die 3D-Frame-Tabelle ist ${na}. Lade ein 3D-Testprogramm (3d-*.hex) und starte es.`
        : `The 3D frame table is ${na}. Load and run a 3D test program (3d-*.hex).`,
    };
  }
  const history = Array.isArray(g.frames) ? g.frames.filter((f) => f && typeof f === 'object') : [];
  const all = [...history];
  if (g.current && typeof g.current === 'object') all.push(g.current);
  const limit = isNum(g.frameHistoryLimit) && g.frameHistoryLimit > 0 ? Math.trunc(g.frameHistoryLimit) : 8;
  const shown = all.slice(-limit);
  const cell = (value) => (isNum(value) ? String(Math.max(0, Math.trunc(value))) : na);
  const rows = shown.map((f) => ({
    cells: [
      isNum(f.frame) ? `#${Math.trunc(f.frame)}` : na,
      cell(f.polygonsSent),
      cell(f.trianglesSent),
      cell(f.texturedPolygons),
      cell(f.nclipKept),
      cell(f.nclipDiscarded),
      isNum(f.gpuClippedTriangles) ? cell(f.gpuClippedTriangles) : na,
    ],
  }));
  return { columns, rows, missing: null };
}

/** Table of the last 10 GP0 polygon commands with frame, word, name, vertex count, texture flag and semi flag. */
export function psx3dPolygonTable(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const columns = ['Frame', 'GP0 word', 'Command', 'Vertices', 'Textured', 'Semi'];
  const g = gpu3d && typeof gpu3d === 'object' ? gpu3d : null;
  if (!g) {
    return {
      columns,
      rows: null,
      missing: de
        ? `Die GP0-Polygonliste ist ${na}. Lade ein 3D-Testprogramm (3d-*.hex) und starte es.`
        : `The GP0 polygon list is ${na}. Load and run a 3D test program (3d-*.hex).`,
    };
  }
  const polygons = Array.isArray(g.polygons) ? g.polygons.filter((p) => p && typeof p === 'object') : [];
  if (!polygons.length) {
    return {
      columns,
      rows: null,
      missing: de
        ? `Noch kein GP0-Polygonbefehl beobachtet. Lade ein 3D-Testprogramm (3d-*.hex) und starte es; ein Programm ohne GP0-Polygone (z. B. 3d-backface.hex) lässt die Liste leer.`
        : `No GP0 polygon command observed yet. Load and run a 3D test program (3d-*.hex); a program without GP0 polygons (e.g. 3d-backface.hex) leaves the list empty.`,
    };
  }
  const rows = polygons.map((p) => ({
    cells: [
      isNum(p.frame) ? `#${Math.trunc(p.frame)}` : na,
      isNum(p.word) ? `0x${hex8(p.word)}` : na,
      typeof p.name === 'string' && p.name ? p.name : na,
      isNum(p.vertices) ? String(Math.trunc(p.vertices)) : na,
      typeof p.textured === 'boolean' ? (p.textured ? 'yes' : 'no') : na,
      typeof p.semiTransparent === 'boolean' ? (p.semiTransparent ? 'yes' : 'no') : na,
    ],
  }));
  return { columns, rows, missing: null };
}

/** Dynamic hint line for the 3D chain block: zero state without a 3d-*.hex program, live state while running. */
export function psx3dHint(gpu3d, lang = 'en') {
  const de = naFor(lang) !== NA;
  const na = naFor(lang);
  const g = gpu3d && typeof gpu3d === 'object' ? gpu3d : null;
  if (!g) {
    return de
      ? `3D-Kette ${na}: Lade ein 3D-Testprogramm (3d-*.hex) und starte es, um GP0-Polygone, NCLIP-Ergebnisse und SZ3→Slot live zu sehen.`
      : `3D chain ${na}: load and run a 3D test program (3d-*.hex) to see GP0 polygons, NCLIP results and SZ3→slot live.`;
  }
  const cur = g.current && typeof g.current === 'object' ? g.current : {};
  const core = coreDebugOf(g);
  const counters = latestCoreCounters(core);
  const coreCounters = core && counters ? Object.values(counters).some((value) => isNum(value) && value > 0) : false;
  const coreOt = core && (core.orderingTable || core.liveOrderingTable)
    ? (() => {
      const ot = core.orderingTable || core.liveOrderingTable;
      return isNum(ot.base) || (Array.isArray(ot.usedSlots) && ot.usedSlots.length > 0) || (typeof ot.source === 'string' && ot.source);
    })()
    : false;
  const active = (isNum(cur.polygonsSent) && cur.polygonsSent > 0)
    || (isNum(cur.nclipCalls) && cur.nclipCalls > 0)
    || isNum(cur.lastProjectedSz3)
    || coreCounters
    || coreOt;
  if (!active) {
    if (g.programUsesGte === true) {
      return de
        ? 'Hinweis: GTE-Programm geladen, aber noch keine Projektion, kein NCLIP und kein GP0-Polygon beobachtet – die Zähler sind 0. Starte das Programm, um Live-Werte zu sehen.'
        : 'Note: GTE program loaded, but no projection, NCLIP or GP0 polygon has been observed yet – the counters are 0. Run the program to see live values.';
    }
    return de
      ? `Hinweis: Lade ein 3D-Testprogramm (3d-*.hex oder dbg-*.hex) und starte es – ohne 3D-Programm bleiben die Zähler 0; Frame-Hash, GPU-Zähler und OT-Tracker kommen aus dem Kern, sobald ein Frame läuft.`
      : `Note: load and run a 3D test program (3d-*.hex or dbg-*.hex) – without a 3D program the counters stay 0; the frame hash, GPU counters and OT tracker come from the core once a frame runs.`;
  }
  const polys = isNum(cur.polygonsSent) ? cur.polygonsSent : 0;
  const tris = isNum(cur.trianglesSent) ? cur.trianglesSent : 0;
  const disc = isNum(cur.nclipDiscarded) ? cur.nclipDiscarded : 0;
  const calls = isNum(cur.nclipCalls) ? cur.nclipCalls : 0;
  const frame = isNum(cur.frame) ? cur.frame : na;
  if (!core) {
    return de
      ? `3D-Kette aktiv in Frame #${frame}: ${polys} GP0-Polygon(e) (${tris} Dreieck(e)) an die GPU, NCLIP ${calls} Aufruf(e) mit ${disc} verworfenem Backface; beobachtet an GP0-Schreibzugriffen und GTE-NCLIP-Aufrufen. Kern-Debugwerte (Frame-Hash, GPU-Zähler, OT-Tracker) sind in diesem Snapshot ${na}.`
      : `3D chain active in frame #${frame}: ${polys} GP0 polygon(s) (${tris} triangle(s)) sent to the GPU, NCLIP ${calls} call(s) with ${disc} discarded backface(s); observed at GP0 writes and GTE NCLIP calls. Core debug values (frame hash, GPU counters, OT tracker) are ${na} in this snapshot.`;
  }
  const hash = typeof core.frameHash === 'string' && core.frameHash ? core.frameHash : null;
  const hashShort = hash ? `${hash.slice(0, 12)}…` : na;
  const coreFrame = isNum(core.frame) ? core.frame : frame;
  const px = counters ? counterOf(counters, 'pixelsDrawn') : null;
  const clip = counters ? counterOf(counters, 'clippedPrimitives') : null;
  const dma = counters ? counterOf(counters, 'dmaBlocks') : null;
  const ot = core.orderingTable || core.liveOrderingTable || null;
  const otText = ot && ot.source
    ? ` · OT ${ot.source === 'cpu' ? (de ? 'cpu (CPU-Stores)' : 'cpu (CPU stores)') : ot.source}${Array.isArray(ot.usedSlots) && ot.usedSlots.length ? ` [${ot.usedSlots.join(', ')}]` : ''}`
    : '';
  return de
    ? `3D-Kette aktiv in Frame #${coreFrame}: ${polys} GP0-Polygon(e) (${tris} Dreieck(e)) an die GPU, NCLIP ${calls} Aufruf(e) mit ${disc} verworfenem Backface. Kern (R46/R47): SHA-256 ${hashShort} · ${px === null ? na : px} Pixel, ${clip === null ? na : clip} geclippt, ${dma === null ? na : dma} DMA-Blöcke${otText}.`
    : `3D chain active in frame #${coreFrame}: ${polys} GP0 polygon(s) (${tris} triangle(s)) sent to the GPU, NCLIP ${calls} call(s) with ${disc} discarded backface(s). Core (R46/R47): SHA-256 ${hashShort} · ${px === null ? na : px} pixels, ${clip === null ? na : clip} clipped, ${dma === null ? na : dma} DMA blocks${otText}.`;
}

/** Round 40: live frame-hash info rows (frame number, algorithm, last completed frame, history size). */
export function psxFrameHashRows(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const core = coreDebugOf(gpu3d);
  const rowNames = ['Frame', 'Algorithm', 'Last completed', 'History'];
  if (!core) {
    return rowNames.map((name) => [name, na, de
      ? `Der Snapshot enthält keine Frame-Hash-Daten (${na}). Lade ein 3D- oder Debug-Programm (3d-*.hex, dbg-*.hex) und starte es.`
      : `The snapshot has no frame-hash data (${na}). Load and run a 3D or debug program (3d-*.hex, dbg-*.hex).`]);
  }
  const frame = isNum(core.frame) ? core.frame : null;
  const frameText = frame === null ? na : `#${frame}${core.open === true ? (de ? ' (offen)' : ' (open)') : ''}`;
  const frameDesc = de
    ? 'Core-Frame-Nummer; beginFrame/endFrame rahmen jeden Emulator-Frame. Ein offener Frame wird beim Halt oder Frame-Ende geschlossen.'
    : 'Core frame number; beginFrame/endFrame bracket each emulator frame. An open frame is closed on halt or frame end.';
  const info = core.frameHashInfo && typeof core.frameHashInfo === 'object' ? core.frameHashInfo : null;
  const algo = info && typeof info.algorithm === 'string' ? info.algorithm : null;
  const width = info && isNum(info.width) ? Math.trunc(info.width) : null;
  const height = info && isNum(info.height) ? Math.trunc(info.height) : null;
  const bytes = info && isNum(info.bytes) ? Math.trunc(info.bytes) : null;
  const algoText = algo === null || width === null || height === null || bytes === null
    ? na
    : `${algo} · ${width}×${height} · ${bytes} bytes`;
  const algoDesc = de
    ? 'SHA-256 über den RGB888-Framebuffer des Kerns (320×240 Pixel, 230400 Bytes); der Live-Hash oben ändert sich mit jedem gezeichneten Pixel.'
    : 'SHA-256 over the core RGB888 framebuffer (320×240 pixels, 230400 bytes); the live hash above changes with every drawn pixel.';
  const last = core.lastFrame && typeof core.lastFrame === 'object' ? core.lastFrame : null;
  const lastHash = last && typeof last.frameHash === 'string' && last.frameHash ? last.frameHash : null;
  const lastText = lastHash ? `#${isNum(last.frame) ? last.frame : na} · ${lastHash}` : (de ? 'noch keiner' : 'none yet');
  const lastDesc = de
    ? 'Letzter durch endFrame abgeschlossener Frame; steht auch in der Historie und im Save-State (debug-Block).'
    : 'Last frame closed by endFrame; also kept in the history and in the save state (debug block).';
  const frames = Array.isArray(core.frames) ? core.frames.length : 0;
  const limit = isNum(core.historyLimit) && core.historyLimit > 0 ? Math.trunc(core.historyLimit) : 8;
  const histText = `${frames} / ${limit}`;
  const histDesc = de
    ? `Vom Adapter gesammelte Historie der letzten ${limit} abgeschlossenen Core-Frames; jeder Eintrag hält Frame, Hash, Zähler und OT-Tracker.`
    : `Adapter-collected history of the last ${limit} completed core frames; each entry keeps frame, hash, counters and OT tracker.`;
  return [
    ['Frame', frameText, frameDesc],
    ['Algorithm', algoText, algoDesc],
    ['Last completed', lastText, lastDesc],
    ['History', histText, histDesc],
  ];
}

/** Round 40: per-frame core counter table (current frame, last completed frame, totals). */
export function psx3dCounterTable(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const columns = ['Counter', 'Current frame', 'Last completed', 'Total'];
  const fields = [
    ['polygonsDrawn', 'Polygons'],
    ['trianglesDrawn', 'Triangles'],
    ['backfacesRejected', 'Backfaces rejected'],
    ['clippedPrimitives', 'Clipped primitives'],
    ['pixelsDrawn', 'Pixels'],
    ['dmaBlocks', 'DMA blocks'],
  ];
  const core = coreDebugOf(gpu3d);
  if (!core) {
    return {
      columns,
      rows: null,
      missing: de
        ? `Die GPU-Zähler sind ${na}. Lade ein PSX-Programm und starte es; der Kern liefert die Zähler ab Runde 46 mit dem Debug-Snapshot.`
        : `The GPU counters are ${na}. Load and run a PSX program; since Round 46 the core supplies the counters in the debug snapshot.`,
    };
  }
  const cur = core.counters && typeof core.counters === 'object' ? core.counters : null;
  const last = core.lastFrame && core.lastFrame.counters ? core.lastFrame.counters : null;
  const total = core.total && typeof core.total === 'object' ? core.total : null;
  const cell = (source, key) => {
    const value = source ? counterOf(source, key) : null;
    return value === null ? na : String(value);
  };
  const rows = fields.map(([key, label]) => ({
    cells: [label, cell(cur, key), cell(last, key), cell(total, key)],
  }));
  return { columns, rows, missing: null };
}

/** Round 40: frame history table with hash and core counters of each completed frame. */
export function psx3dHashHistoryTable(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const columns = ['Frame', 'Hash', 'Poly', 'Tri', 'Backface', 'Clip', 'Pixels', 'DMA'];
  const core = coreDebugOf(gpu3d);
  if (!core) {
    return {
      columns,
      rows: null,
      missing: de
        ? `Die Frame-Historie ist ${na}. Lade ein 3D- oder Debug-Programm (3d-*.hex, dbg-*.hex) und starte es.`
        : `The frame history is ${na}. Load and run a 3D or debug program (3d-*.hex, dbg-*.hex).`,
    };
  }
  const frames = Array.isArray(core.frames) ? core.frames.filter((entry) => entry && typeof entry === 'object') : [];
  if (!frames.length) {
    return {
      columns,
      rows: null,
      missing: de
        ? 'Noch kein abgeschlossener Core-Frame: der erste Eintrag entsteht, sobald endFrame den Frame schliesst (Halt oder Frame-Ende).'
        : 'No completed core frame yet: the first entry is recorded when endFrame closes the frame (halt or frame end).',
    };
  }
  const cell = (counters, key) => {
    const value = counters ? counterOf(counters, key) : null;
    return value === null ? na : String(value);
  };
  const rows = frames.map((entry) => {
    const hash = typeof entry.frameHash === 'string' && entry.frameHash ? entry.frameHash : null;
    const counters = entry.counters && typeof entry.counters === 'object' ? entry.counters : null;
    return {
      cells: [
        isNum(entry.frame) ? `#${Math.trunc(entry.frame)}` : na,
        hash ? `${hash.slice(0, 12)}…` : na,
        cell(counters, 'polygonsDrawn'),
        cell(counters, 'trianglesDrawn'),
        cell(counters, 'backfacesRejected'),
        cell(counters, 'clippedPrimitives'),
        cell(counters, 'pixelsDrawn'),
        cell(counters, 'dmaBlocks'),
      ],
    };
  });
  return { columns, rows, missing: null };
}

/** Round 40: OT tracker rows (base, slot count, used slots, source) from the core. */
export function psx3dOtRows(gpu3d, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const core = coreDebugOf(gpu3d);
  const rowNames = ['Base', 'Slot count', 'Used slots', 'Source'];
  if (!core) {
    return rowNames.map((name) => [name, na, de
      ? `Der Snapshot enthält keinen OT-Tracker (${na}). Lade ein Programm wie dbg-ot.hex (OTC/DMA6) und starte es.`
      : `The snapshot has no OT tracker (${na}). Load and run a program such as dbg-ot.hex (OTC/DMA6).`]);
  }
  const ot = core.orderingTable && typeof core.orderingTable === 'object'
    ? core.orderingTable
    : (core.liveOrderingTable && typeof core.liveOrderingTable === 'object' ? core.liveOrderingTable : null);
  const seen = ot !== null && (isNum(ot.base) || (Array.isArray(ot.usedSlots) && ot.usedSlots.length > 0) || (typeof ot.source === 'string' && ot.source));
  if (!seen) {
    const none = de ? 'keine OT beobachtet' : 'no OT observed';
    return [
      ['Base', none, de
        ? 'Der Kern hat noch keinen DMA6-/DMA2- oder CPU-Store auf eine Ordering Table gesehen. Seit Runde 47 werden auch CPU-Stores erkannt (Quelle cpu).'
        : 'The core has not seen a DMA6/DMA2 write or CPU store to an ordering table yet. Since round 47 CPU stores are tracked too (source cpu).'],
      ['Slot count', na, de
        ? `Ohne beobachtete OT ist die Slot-Anzahl ${na}.`
        : `Without an observed OT the slot count is ${na}.`],
      ['Used slots', de ? 'keine belegten Slots' : 'no used slots', de
        ? 'Belegte OT-Slots aus den Header-Adressen der DMA6-/DMA2-Einträge und CPU-Stores; ohne OT-Schreibzugriff leer.'
        : 'Used OT slots from the header addresses of the DMA6/DMA2 entries and CPU stores; empty without an OT write.'],
      ['Source', de ? 'keine Quelle' : 'no source', de
        ? 'Quelle der OT: cpu = CPU-Stores, dma6 = OTC/DMA6-Kanal, dma2 = verlinkte Liste über DMA2.'
        : 'Source of the OT: cpu = CPU stores, dma6 = OTC/DMA6 channel, dma2 = linked list via DMA2.'],
    ];
  }
  const base = isNum(ot.base) ? `0x${hex8(ot.base)}` : na;
  const slotCount = isNum(ot.slotCount) ? String(Math.max(0, Math.trunc(ot.slotCount))) : na;
  const used = Array.isArray(ot.usedSlots) ? ot.usedSlots.filter((slot) => Number.isInteger(slot) && slot >= 0) : [];
  const usedText = used.length ? `[${used.join(', ')}] · ${used.length}${isNum(ot.slotCount) ? ` / ${Math.trunc(ot.slotCount)}` : ''}` : (de ? 'keine belegten Slots' : 'no used slots');
  const rawSource = typeof ot.source === 'string' && ot.source ? ot.source : null;
  const source = rawSource === 'cpu'
    ? (de ? 'cpu (CPU-Stores)' : 'cpu (CPU stores)')
    : (rawSource || (de ? 'keine Quelle' : 'no source'));
  return [
    ['Base', base, de
      ? 'OT-Basisadresse des Kerns: bei DMA6/OTC die erste Kopier-Quelladresse ((MADR−(Wörter−1)×4) & FFFFFFh), bei DMA2 die kleinste Header-Adresse der verlinkten Liste, bei CPU-Stores die Basis der erkannten Slot-Adressen.'
      : 'OT base address from the core: for DMA6/OTC the first copy source address ((MADR−(words−1)×4) & FFFFFFh), for DMA2 the lowest header address of the linked list, for CPU stores the base of the detected slot addresses.'],
    ['Slot count', slotCount, de
      ? 'Anzahl der Slots in der beobachteten OT (DMA6: Kopierlänge, DMA2: Link-Bereich, CPU-Stores: erkannter Slot-Bereich).'
      : 'Number of slots in the observed OT (DMA6: copy length, DMA2: link span, CPU stores: detected slot range).'],
    ['Used slots', usedText, de
      ? 'Belegte Slots aus den OT-Headern; pro Slot bleibt der zuletzt geschriebene Eintrag sichtbar.'
      : 'Used slots from the OT headers; per slot the last written entry stays visible.'],
    ['Source', source, de
      ? 'Quelle der OT: cpu = CPU-Stores (z. B. dbg-cpuot.hex, sichtbar unterschieden von dma6/dma2), dma6 = OTC/DMA6-Kanal (z. B. dbg-ot.hex), dma2 = verlinkte Liste über DMA2.'
      : 'Source of the OT: cpu = CPU stores (e.g. dbg-cpuot.hex, visibly distinguished from dma6/dma2), dma6 = OTC/DMA6 channel (e.g. dbg-ot.hex), dma2 = linked list via DMA2.'],
  ];
}

/** Format a byte count with KiB/MB units (dot or German comma decimal). */
function formatPsxBytes(bytes, de) {
  if (!isNum(bytes) || bytes < 0) return NA;
  const sep = de ? ',' : '.';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', sep)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', sep)} MB`;
}

/**
 * Round 41: one-line rewind summary for the System tab (ring state, position,
 * back/forward frames, configured length, memory footprint, single-frame step).
 */
export function psxRewindSummary(rewind, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const r = rewind && typeof rewind === 'object' ? rewind : null;
  if (!r || r.available === false || (r.enabled === false && !(isNum(r.capacity) && r.capacity > 0))) {
    return de ? `Rewind ${na}.` : `Rewind ${na}.`;
  }
  const fps = isNum(r.fps) && r.fps > 0 ? r.fps : 60;
  const capacity = isNum(r.capacity) ? Math.max(0, Math.trunc(r.capacity)) : 0;
  const frames = isNum(r.frames) ? Math.max(0, Math.trunc(r.frames)) : 0;
  const position = isNum(r.position) ? Math.max(0, Math.trunc(r.position)) : 0;
  const entries = isNum(r.entries) ? Math.max(0, Math.trunc(r.entries)) : frames;
  const back = isNum(r.rewindable) ? Math.max(0, Math.trunc(r.rewindable)) : Math.max(0, position - 1);
  const forward = isNum(r.forwardable) ? Math.max(0, Math.trunc(r.forwardable)) : 0;
  const seconds = (capacity / fps).toFixed(1).replace('.', de ? ',' : '.');
  const memory = isNum(r.memoryBytes) ? formatPsxBytes(r.memoryBytes, de) : na;
  const active = r.enabled === true ? (de ? 'aktiv' : 'active') : (de ? 'aus' : 'off');
  if (de) {
    return `Rewind ${active} · Position ${position}/${entries} im Ring (${back} Frames zurück, ${forward} vor) · Länge ${capacity} Frames (${seconds} s) · Speicher ${memory} · Einzel-Frame-Schritt ${r.supportsSingleStep === true ? 'verfügbar' : na}`;
  }
  return `Rewind ${active} · position ${position}/${entries} in ring (${back} frames back, ${forward} forward) · length ${capacity} frames (${seconds} s) · memory ${memory} · single-frame step ${r.supportsSingleStep === true ? 'available' : na}`;
}

/** Round 41: rewind rows for the System tab (state, length, position, memory, single-frame step). */
export function psxRewindRows(rewind, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const r = rewind && typeof rewind === 'object' ? rewind : null;
  const unavailable = !r || r.available === false || (r.enabled === false && !(isNum(r.capacity) && r.capacity > 0));
  const rowNames = [
    'Rewind ring', 'Ring length', 'Ring position', 'Back / forward',
    'Memory', 'Single-frame step', 'Frame rate', 'Default / maximum',
  ];
  if (unavailable) {
    const off = r && r.enabled === false ? (de ? 'aus' : 'off') : na;
    return rowNames.map((name) => {
      if (name === 'Default / maximum') {
        return [name, `${isNum(r?.defaultFrames) ? r.defaultFrames : 300} / ${isNum(r?.maxFrames) ? r.maxFrames : 1800}`, de
          ? 'Standardlänge 300 Frames, einstellbar bis 1800 Frames.'
          : 'Default length 300 frames, adjustable up to 1800 frames.'];
      }
      if (name === 'Rewind ring') {
        return [name, off, de
          ? 'Der Snapshot enthält keinen Rewind-Ring (nicht verfügbar oder aus).'
          : 'The snapshot does not provide a rewind ring (not available or off).'];
      }
      return [name, na, de
        ? `Rewind-Daten sind ${na}.`
        : `Rewind data is ${na}.`];
    });
  }
  const fps = isNum(r.fps) && r.fps > 0 ? r.fps : 60;
  const capacity = isNum(r.capacity) ? Math.max(0, Math.trunc(r.capacity)) : 0;
  const frames = isNum(r.frames) ? Math.max(0, Math.trunc(r.frames)) : 0;
  const entries = isNum(r.entries) ? Math.max(0, Math.trunc(r.entries)) : frames;
  const position = isNum(r.position) ? Math.max(0, Math.trunc(r.position)) : 0;
  const back = isNum(r.rewindable) ? Math.max(0, Math.trunc(r.rewindable)) : Math.max(0, position - 1);
  const forward = isNum(r.forwardable) ? Math.max(0, Math.trunc(r.forwardable)) : 0;
  const seconds = (capacity / fps).toFixed(1).replace('.', de ? ',' : '.');
  const fixed = isNum(r.fixedFrames) ? Math.trunc(r.fixedFrames) : null;
  const memory = isNum(r.memoryBytes) ? formatPsxBytes(r.memoryBytes, de) : na;
  const status = r.enabled === true
    ? (de ? 'aktiv' : 'active')
    : (de ? 'aus' : 'off');
  return [
    ['Rewind ring', status, de
      ? `Rewind-Puffer des Kerns: ${entries} Einträge im Ring (aktueller Zustand + ${back} zurückspulbare Frames) bei ${fps} fps.`
      : `Core rewind buffer: ${entries} entries in the ring (current state + ${back} rewindable frames) at ${fps} fps.`],
    ['Ring length', `${capacity} frames · ${seconds} s${fixed !== null ? (de ? ' · fest' : ' · fixed') : ''}`, de
      ? `Eingestellte Ringlänge: ${capacity} Frames (Standard 300, Maximum 1800). Der Ring hält bis zu Länge + 1 Einträge (aktueller Zustand plus ${capacity} Frames zum Zurückspulen).`
      : `Configured ring length: ${capacity} frames (default 300, maximum 1800). The ring holds up to length + 1 entries (current state plus ${capacity} frames to rewind).`],
    ['Ring position', `${position} / ${entries}`, de
      ? `Position im Ring (Cursor ${isNum(r.cursor) ? r.cursor : na}): Eintrag ${position} von ${entries}, neuester Eintrag ist ${entries}. Nach einem Rewind bleiben spätere Einträge bis zum nächsten neuen Frame als Vorlauf erhalten.`
      : `Position in the ring (cursor ${isNum(r.cursor) ? r.cursor : na}): entry ${position} of ${entries}, newest entry is ${entries}. After a rewind, later entries stay available for stepping forward until a new frame is captured.`],
    ['Back / forward', `${back} back · ${forward} forward`, de
      ? `Von der aktuellen Position: ${back} Frames zurückspulen (Knopf 1 s = 60 Frames, Einzel-Frame-Schritt 1 Frame), ${forward} Frames im gespeicherten Ring vorlaufen (Redo).`
      : `From the current position: ${back} frames rewindable (button 1 s = 60 frames, single-frame step 1 frame), ${forward} frames forward through the stored ring (redo).`],
    ['Memory', memory, de
      ? `Geschätzter Speicherbedarf der gespeicherten Snapshots (geteilte VRAM-/SPU-RAM-Strings nur einmal gezählt); der Kern liefert den Wert in getRewindMemoryBytes().`
      : `Estimated memory footprint of the stored snapshots (shared VRAM/SPU RAM strings counted once); the core reports it in getRewindMemoryBytes().`],
    ['Single-frame step', r.supportsSingleStep === true ? (de ? 'verfügbar' : 'available') : na, de
      ? 'Der Kern bietet rewindFrames(1) an: ein Schritt zurück um genau ein Frame; die Tasten „1 Frame zurück“ nutzen das.'
      : 'The core provides rewindFrames(1): one step back of exactly one frame; the "1 frame back" button uses it.'],
    ['Frame rate', `${fps} fps`, de
      ? 'Modell-Bildrate des PSX-Rewind-Puffers (PSX_REWIND_FPS = 60).'
      : 'Model frame rate of the PSX rewind buffer (PSX_REWIND_FPS = 60).'],
    ['Default / maximum', `${isNum(r.defaultFrames) ? r.defaultFrames : 300} / ${isNum(r.maxFrames) ? r.maxFrames : 1800}`, de
      ? 'Standardlänge 300 Frames; die Eingabe klemmt Werte auf 1 bis 1800 Frames.'
      : 'Default length 300 frames; the input clamps values to 1 to 1800 frames.'],
  ];
}

/**
 * Round 40: compare two frame hashes. Returns { state, text } with state =
 * 'empty' | 'invalid' | 'equal' | 'different'. Input is trimmed and compared
 * case-insensitively; a frame hash is 64 hex characters (SHA-256).
 */
export function psxHashCompare(hashA, hashB, lang = 'en') {
  const de = naFor(lang) !== NA;
  const a = typeof hashA === 'string' ? hashA.trim().toLowerCase() : '';
  const b = typeof hashB === 'string' ? hashB.trim().toLowerCase() : '';
  if (!a || !b) {
    return {
      state: 'empty',
      text: de
        ? `Zwei Hashes eingeben (SHA-256, 64 Hex-Zeichen), um einen Lauf gegen einen anderen zu prüfen.`
        : `Enter two hashes (SHA-256, 64 hex characters) to check one run against another.`,
    };
  }
  const valid = /^[0-9a-f]{64}$/;
  if (!valid.test(a) || !valid.test(b)) {
    return {
      state: 'invalid',
      text: de
        ? `Ungültiger Hash: ein Frame-Hash besteht aus 64 Hex-Zeichen (0–9, a–f).`
        : `Invalid hash: a frame hash is 64 hex characters (0–9, a–f).`,
    };
  }
  if (a === b) {
    return {
      state: 'equal',
      text: de ? 'Gleich: beide Hashes stimmen überein.' : 'Equal: both hashes match.',
    };
  }
  return {
    state: 'different',
    text: de ? 'Unterschiedlich: die Hashes weichen ab.' : 'Different: the hashes do not match.',
  };
}

// ---- Round 44: MDEC and Memory Card (Round 50 core values) ------------------

/**
 * Round 44: decode the VRAM excerpt (default 24×16 halfwords at x=0, y=0) to
 * RGBA pixels in the same RGB555 mapping as the VRAM viewer. Returns null when
 * the VRAM snapshot or the region is missing; nothing is invented.
 */
export function psxMdecImage(vram, region = null) {
  if (!isPsxVram(vram)) return null;
  const raw = region && typeof region === 'object' ? region : {};
  const x = Math.max(0, Math.min(1023, isNum(raw.x) ? Math.trunc(raw.x) : 0));
  const y = Math.max(0, Math.min(511, isNum(raw.y) ? Math.trunc(raw.y) : 0));
  const width = Math.max(1, Math.min(1024 - x, isNum(raw.width) ? Math.trunc(raw.width) : 24));
  const height = Math.max(1, Math.min(512 - y, isNum(raw.height) ? Math.trunc(raw.height) : 16));
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const value = vram[(y + row) * 1024 + x + col] & 0xffff;
      const r = value & 31;
      const g = (value >>> 5) & 31;
      const b = (value >>> 10) & 31;
      const p = (row * width + col) * 4;
      pixels[p] = (r << 3) | (r >>> 2);
      pixels[p + 1] = (g << 3) | (g >>> 2);
      pixels[p + 2] = (b << 3) | (b >>> 2);
      pixels[p + 3] = 255;
    }
  }
  return { pixels, width, height, x, y, halfwords: width * height };
}

/** Round 44: MDEC status bits (Busy, DREQ0/1, depth, error flag), last error, counters and tables. */
export function psxMdecRows(mdec, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const m = mdec && typeof mdec === 'object' ? mdec : null;
  const yesNo = (value) => (value === null || value === undefined ? na : value ? (de ? 'ja' : 'yes') : (de ? 'nein' : 'no'));
  const numOrNa = (value) => (isNum(value) ? String(Math.trunc(value)) : na);
  const bitState = (value) => (value === null || value === undefined ? na : value ? (de ? 'gesetzt' : 'set') : (de ? 'gelöscht' : 'clear'));
  const hexOrNa = (value, digits = 8) => (isNum(value) ? `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, '0').slice(-digits)}` : na);
  if (!m) {
    const missing = de
      ? `MDEC ${na}: Statusbits, Fehlerflag und Tabellen sind erst mit einem MDEC-Programm (mdec-decode.hex) verfügbar.`
      : `MDEC ${na}: status bits, error flag and tables become available with an MDEC program (mdec-decode.hex).`;
    return [
      ['Status', na, missing], ['Busy', na, missing], ['DREQ0 (data-in)', na, missing],
      ['DREQ1 (data-out)', na, missing], ['Output depth', na, missing], ['Input FIFO', na, missing],
      ['Output FIFO', na, missing], ['Error flag', na, missing], ['Last error', na, missing],
      ['Block / remaining', na, missing], ['Commands / tables', na, missing],
      ['Counters', na, missing], ['Decode errors', na, missing], ['VRAM excerpt', na, missing],
    ];
  }
  const status = isNum(m.status) ? (m.status >>> 0) : null;
  const depthBits = isNum(m.depthBits) ? (m.depthBits & 3) : null;
  const depthNames = ['4bpp', '8bpp', '24bpp', '15bpp'];
  const depthText = depthBits === null
    ? na
    : `${depthNames[depthBits] || na} (bits 26-25 = ${depthBits.toString(2).padStart(2, '0')}) · signed ${yesNo(m.signed)} · bit15 ${yesNo(m.bit15)}`;
  const region = m.vramRegion && typeof m.vramRegion === 'object' ? m.vramRegion : null;
  const tableSizes = (value) => (Array.isArray(value) ? `${value.length} entries` : na);
  const counters = m.counters && typeof m.counters === 'object' ? m.counters : null;
  const count = (key) => (counters && isNum(counters[key]) ? counters[key] : null);
  const command = isNum(m.command) ? ({ 1: 'decode', 2: 'set quant', 3: 'set scale' }[m.command] || `#${m.command}`) : null;
  return [
    ['Status', hexOrNa(status), de
      ? `MDEC-Statusregister (1F801824h): Bit 31 OUT_EMPTY ${bitState(m.outEmpty)} · Bit 30 IN_FULL ${bitState(m.inFull)} · Bit 29 BUSY ${bitState(m.busy)} · Bit 28 DREQ0 (Data-In) ${bitState(m.dreqIn)} · Bit 27 DREQ1 (Data-Out) ${bitState(m.dreqOut)} · Bits 26-25 Tiefe ${depthBits === null ? na : depthBits} · Bit 24 signed ${bitState(m.signed)} · Bit 23 bit15 ${bitState(m.bit15)} · Bit 22 ERROR ${bitState(m.errorFlag)} · Bits 18-16 Block ${numOrNa(m.currentBlock)} · Bits 15-0 Restwörter ${numOrNa(m.remainingWords)}.`
      : `MDEC status register (1F801824h): bit 31 OUT_EMPTY ${bitState(m.outEmpty)} · bit 30 IN_FULL ${bitState(m.inFull)} · bit 29 BUSY ${bitState(m.busy)} · bit 28 DREQ0 (data-in) ${bitState(m.dreqIn)} · bit 27 DREQ1 (data-out) ${bitState(m.dreqOut)} · bits 26-25 depth ${depthBits === null ? na : depthBits} · bit 24 signed ${bitState(m.signed)} · bit 23 bit15 ${bitState(m.bit15)} · bit 22 ERROR ${bitState(m.errorFlag)} · bits 18-16 block ${numOrNa(m.currentBlock)} · bits 15-0 remaining words ${numOrNa(m.remainingWords)}.`],
    ['Busy', yesNo(m.busy), de
      ? `Statusbit 29 BUSY: ${bitState(m.busy)}; der Kern markiert laufende Dekodierbefehle als beschäftigt (busy=${yesNo(m.coreBusy)}).`
      : `Status bit 29 BUSY: ${bitState(m.busy)}; the core marks running decode commands busy (busy=${yesNo(m.coreBusy)}).`],
    ['DREQ0 (data-in)', yesNo(m.dreqIn), de
      ? `Statusbit 28 DREQ0: DMA-Kanal 0 (MDECin) darf Eingabewörter schreiben, solange DREQ0 ${bitState(m.dreqIn)} ist.`
      : `Status bit 28 DREQ0: DMA channel 0 (MDECin) may write input words while DREQ0 is ${bitState(m.dreqIn)}.`],
    ['DREQ1 (data-out)', yesNo(m.dreqOut), de
      ? `Statusbit 27 DREQ1: DMA-Kanal 1 (MDECout) darf Ausgabewörter lesen, solange DREQ1 ${bitState(m.dreqOut)} ist.`
      : `Status bit 27 DREQ1: DMA channel 1 (MDECout) may read output words while DREQ1 is ${bitState(m.dreqOut)}.`],
    ['Output depth', depthText, 'Bits 26-25 select the output depth (0 = 4bpp, 1 = 8bpp, 2 = 24bpp, 3 = 15bpp); bit 24 = signed, bit 23 = bit15 setting. The depth of the last decode command stays in the status register.'],
    ['Input FIFO', m.inFull === true ? (de ? 'voll' : 'full') : m.inFull === false ? (de ? 'nicht voll' : 'not full') : na, `Status bit 30 IN_FULL: ${bitState(m.inFull)} · parameter words ${numOrNa(m.paramWords)} · input enable ${yesNo(m.enableIn)} · last pending command ${command || (de ? 'keiner' : 'none')}.`],
    ['Output FIFO', m.outEmpty === true ? (de ? 'leer' : 'empty') : m.outEmpty === false ? (de ? `${numOrNa(m.outputWords)} Wörter warten` : `${numOrNa(m.outputWords)} words waiting`) : na, `Status bit 31 OUT_EMPTY: ${bitState(m.outEmpty)} · output words waiting ${numOrNa(m.outputWords)} · output enable ${yesNo(m.enableOut)}.`],
    ['Error flag', bitState(m.errorFlag), de
      ? `Statusbit 22 ERROR: ${bitState(m.errorFlag)}${m.errorFlag ? ' – ein kaputter/abgeschnittener Stream setzt das Modell-Fehlerbit; der Hinweis oben nennt die Ursache.' : ' – der letzte Strom wurde ohne Fehler dekodiert.'}`
      : `Status bit 22 ERROR: ${bitState(m.errorFlag)}${m.errorFlag ? ' – a corrupt/truncated stream sets the model error bit; the note above names the cause.' : ' – the last stream decoded without an error.'}`],
    ['Last error', m.lastError ? String(m.lastError) : (de ? 'keiner' : 'none'), 'Last error message recorded by the core MDEC (for example a truncated stream).'],
    ['Block / remaining', `block ${numOrNa(m.currentBlock)} · remaining ${numOrNa(m.remainingWords)}`, 'Status bits 18-16 hold the current block index, bits 15-0 the remaining words/count field. In the error state the core leaves the low bits at FFFFh.'],
    ['Commands / tables', `decode ${numOrNa(m.decodeCommands)} · quant ${numOrNa(m.quantCommands)} · scale ${numOrNa(m.scaleCommands)} · resets ${numOrNa(m.resets)} · QT Y ${tableSizes(m.qtY)} · QT UV ${tableSizes(m.qtUV)} · scale table ${tableSizes(m.scale)}`, 'Command counters and table fill from the core: MDEC(3) loads the scale table, MDEC(2) the quant tables (64 Y + 64 UV bytes), MDEC(1) decodes.'],
    ['Counters', `decode errors ${numOrNa(m.decodeErrors)} · truncated streams ${numOrNa(m.truncatedStreams)} · run-past-63 ${numOrNa(m.runPast63Errors)} · words in ${numOrNa(m.wordsIn)} · words out ${numOrNa(m.wordsOut)} · blocks ${numOrNa(m.blocksDecoded)} · macroblocks ${numOrNa(m.macroblocksDecoded)}`, 'Cumulative MDEC counters straight from the core.'],
    ['Decode errors', `${numOrNa(m.decodeErrors)} · truncated ${numOrNa(m.truncatedStreams)}`, 'Decode errors counted by the core; truncatedStreams counts streams that ended before the required block data was present (model error bit 22).'],
    ['VRAM excerpt', region ? `${numOrNa(region.width)}×${numOrNa(region.height)} halfwords at (${numOrNa(region.x)},${numOrNa(region.y)}) · ${numOrNa(region.halfwords)} halfwords` : na, 'VRAM excerpt drawn above: 24×16 halfwords at x=0, y=0 in RGB555 (bit 15 ignored), the golden picture of mdec-decode.hex. Missing region data reads not available.'],
    ['Model note', 'ℹ info', 'ℹ MDEC model (info, not errors): RLE/IDCT/YUV decode in software, 4/8/24/15-bit output, DMA0/DMA1 with 16×16 raster reorder inside the DMA controller, error bit 22 and message on truncated streams, no cycle timing or FIFO back-pressure. The last decode command is 8bpp mono from the intentionally truncated stream in mdec-decode.hex, so error bit 22 stays set while the 24bpp picture remains in VRAM.'],
  ];
}

/** Round 44: hint for the MDEC tab; names a corrupt stream when error flag 22 or a last error is present. */
export function psxMdecHint(mdec, lang = 'en') {
  const de = naFor(lang) !== NA;
  const na = naFor(lang);
  const m = mdec && typeof mdec === 'object' ? mdec : null;
  if (!m) {
    return de
      ? `MDEC ${na}: Lade mdec-decode.hex und starte das Programm, um das Bild und die Statusbits live zu sehen.`
      : `MDEC ${na}: load and run mdec-decode.hex to see the picture and status bits live.`;
  }
  const errors = isNum(m.decodeErrors) ? m.decodeErrors : null;
  const truncated = isNum(m.truncatedStreams) ? m.truncatedStreams : null;
  const decodes = isNum(m.decodeCommands) ? m.decodeCommands : null;
  if (m.errorFlag === true || m.lastError) {
    const cause = m.lastError ? String(m.lastError) : (de ? 'Stream abgeschnitten' : 'stream truncated');
    return de
      ? `Stream beschädigt: ${cause} – Statusbit 22 (Fehlerflag) ist gesetzt, Dekodierfehler ${errors ?? na}, abgeschnittene Streams ${truncated ?? na}. Das Bild im VRAM-Ausschnitt zeigt den zuletzt erfolgreich dekodierten Block; behebe den Stream oder nutze einen vollständigen Testblock.`
      : `Stream corrupt: ${cause} – status bit 22 (error flag) is set, decode errors ${errors ?? na}, truncated streams ${truncated ?? na}. The picture in the VRAM excerpt shows the last block decoded before the error; fix the stream or use a complete test block.`;
  }
  if (!decodes) {
    return de
      ? 'Noch kein MDEC-Befehl: Lade mdec-decode.hex und starte das Programm, um das Golden-Bild und die Statusbits zu sehen.'
      : 'No MDEC command yet: load and run mdec-decode.hex to see the golden picture and status bits.';
  }
  return de
    ? `Stream ok: Fehlerbit 22 gelöscht · Dekodierbefehle ${decodes} · Blöcke ${isNum(m.blocksDecoded) ? m.blocksDecoded : na} · Ausgabe ${m.depth || na}; kein beschädigter Stream erkannt.`
    : `Stream ok: error bit 22 clear · decode commands ${decodes} · blocks ${isNum(m.blocksDecoded) ? m.blocksDecoded : na} · output ${m.depth || na}; no corrupt stream detected.`;
}

/** Round 44: memory-card summary rows (content, checksums, last command, missing card). */
export function psxMemCardRows(mc, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const m = mc && typeof mc === 'object' ? mc : null;
  const yesNo = (value) => (value === null || value === undefined ? na : value ? (de ? 'ja' : 'yes') : (de ? 'nein' : 'no'));
  const num = (value) => (isNum(value) ? String(Math.trunc(value)) : na);
  const sizeText = (bytes) => {
    if (!isNum(bytes)) return na;
    const kib = bytes / 1024;
    return `${Math.trunc(bytes)} B (${Number.isInteger(kib) ? kib : kib.toFixed(1)} KiB)`;
  };
  if (!m) {
    const missing = de
      ? `Memory Card ${na}: der Snapshot liefert keine Kartenangaben (Karte fehlt oder Kern ohne Memory-Card-Unterstützung).`
      : `Memory card ${na}: the snapshot provides no card data (card missing or core without memory-card support).`;
    return [
      ['Card port 1', na, missing], ['Card port 2', na, missing], ['Card content', na, missing],
      ['Sector checksums', na, missing], ['Flag', na, missing], ['Last command', na, missing],
      ['Last exchange', na, missing], ['Missing card', na, missing], ['Counters', na, missing],
      ['Model note', na, missing], ['Unavailable', na, missing],
    ];
  }
  const port1 = m.port1 && typeof m.port1 === 'object' ? m.port1 : (Array.isArray(m.ports) && m.ports[0] ? m.ports[0] : null);
  const port2 = m.port2 && typeof m.port2 === 'object' ? m.port2 : (Array.isArray(m.ports) && m.ports[1] ? m.ports[1] : null);
  const used = port1 && Array.isArray(port1.usedSectors) ? port1.usedSectors : null;
  const usedCount = port1 && isNum(port1.usedSectorCount) ? port1.usedSectorCount : (used ? used.length : null);
  const cardText = (port) => (port
    ? `present · ${isNum(port.size) ? sizeText(port.size) : na} · ${isNum(port.sectorCount) ? port.sectorCount : na} sectors × ${isNum(port.sectorSize) ? port.sectorSize : na} B`
    : (de ? 'Karte fehlt' : 'missing'));
  const checksumText = used && used.length
    ? used.map((sector) => {
      const hex = sector.hex || (isNum(sector.index) ? sector.index.toString(16).padStart(4, '0') : '?');
      return `sector ${hex}: checksum 0x${isNum(sector.checksum) ? hex2(sector.checksum) : '??'}`;
    }).join(' · ')
    : (port1 ? (de ? 'keine benutzten Sektoren' : 'no used sectors') : na);
  const counters = port1 && port1.counters && typeof port1.counters === 'object' ? port1.counters : null;
  const c = (key) => (counters && isNum(counters[key]) ? counters[key] : null);
  const lastCmd = m.lastCommand && typeof m.lastCommand === 'object' ? m.lastCommand : null;
  const exchange = m.lastExchange && typeof m.lastExchange === 'object' ? m.lastExchange : null;
  const flag = port1 && isNum(port1.flag) ? (port1.flag & 0xff) : null;
  const exchangeText = exchange
    ? `port ${isNum(exchange.port) ? exchange.port + 1 : na}: sent 0x${isNum(exchange.sent) ? hex2(exchange.sent) : '??'} → 0x${isNum(exchange.response) ? hex2(exchange.response) : '??'} · ACK ${yesNo(exchange.ack)} · ${exchange.device || na}`
    : (de ? 'kein Austausch' : 'no exchange');
  const missingText = port2
    ? (de ? 'keine (Port 2 hat eine Karte)' : 'none (port 2 has a card)')
    : `${de ? 'Port 2 fehlt' : 'port 2 missing'} · cardMissing ${num(m.cardMissing)} · cardResponses ${num(m.cardResponses)}`;
  return [
    ['Card port 1', cardText(port1), de
      ? 'Memory Card auf SIO0-Port 1 (128 KiB, 1024 × 128-Byte-Sektoren, JOY-Byte-Protokoll). Standardmäßig steckt auf Port 1 eine Karte, Port 2 ist leer.'
      : 'Memory card on SIO0 port 1 (128 KiB, 1024 × 128-byte sectors, JOY byte protocol). Port 1 has a card by default, port 2 is empty.'],
    ['Card port 2', cardText(port2), de
      ? 'Port 2 hat standardmäßig keine Karte: 81h wird nicht adressiert, jede Antwort ist FFh ohne /ACK; der Kern zählt das in cardMissing.'
      : 'Port 2 has no card by default: 81h is not addressed, every response is FFh without /ACK; the core counts this in cardMissing.'],
    ['Card content', port1 ? (usedCount === null ? na : `${usedCount} used sector${usedCount === 1 ? '' : 's'} · ${num(port1.usedBytes)} used · ${num(port1.nonZeroBytes)} non-zero bytes · ${num(port1.freeBytes)} free`) : na, de
      ? 'Belegte Sektoren werden live aus den 128 KiB Karteninhalt gelesen (Sektoren mit von null verschiedenen Bytes).'
      : 'Used sectors are read live from the 128 KiB card content (sectors with non-zero bytes).'],
    ['Sector checksums', checksumText, de
      ? `Prüfsumme je benutztem Sektor: XOR aus Adress-MSByte, Adress-LSByte und den 128 Nutzbytes (PSX-SPX). Fehlerzähler: checksumErrors ${num(c('checksumErrors'))} · badSectors ${num(c('badSectors'))}.`
      : `Checksum per used sector: XOR of address MSB, address LSB and the 128 data bytes (PSX-SPX). Error counters: checksumErrors ${num(c('checksumErrors'))} · badSectors ${num(c('badSectors'))}.`],
    ['Flag', flag === null ? na : `0x${hex2(flag)} (${(flag & 0x08) !== 0 ? (de ? 'neue Karte, Bit 3 gesetzt' : 'new card, bit 3 set') : (de ? 'Bit 3 gelöscht (beschrieben)' : 'bit 3 clear (written)')})`, 'Card FLAG byte: power-up 08h (new card); the first successful write clears bit 3 to 00h (kept in the save state).'],
    ['Last command', lastCmd
      ? `${lastCmd.name || na} (0x${isNum(lastCmd.byte) ? hex2(lastCmd.byte) : '??'}) on port ${isNum(lastCmd.port) ? lastCmd.port : na}${lastCmd.port === 2 && !port2 ? (de ? ' – Karte fehlt' : ' – card missing') : ''}`
      : (de ? 'noch keiner' : 'none yet'), de
      ? 'Zuletzt beobachteter Memory-Card-Befehl auf dem SIO0-Bus (52h Read, 57h Write, 53h Get ID); der Kern leert card.command am Sitzungsende.'
      : 'Last memory-card command observed on the SIO0 bus (52h Read, 57h Write, 53h Get ID); the core clears card.command at session end.'],
    ['Last exchange', exchangeText, de
      ? 'Letzter SIO0-Byte-Austausch laut Kern (lastExchange): gesendetes Byte, Antwort, /ACK und Gerät (card, card-missing oder pad).'
      : 'Last SIO0 byte exchange from the core (lastExchange): sent byte, response, /ACK and device (card, card-missing or pad).'],
    ['Missing card', missingText, de
      ? 'Fehlende Karte auf Port 2: cardMissing zählt Bytes ohne /ACK, cardResponses zählt Kartenantworten auf Port 1; eine fehlende Karte erfindet keine Daten.'
      : 'Missing card on port 2: cardMissing counts bytes without /ACK, cardResponses counts card answers on port 1; a missing card never invents data.'],
    ['Counters', port1
      ? `bytes ${num(c('bytes'))} · reads ${num(c('reads'))} · writes ${num(c('writes'))} · GetIDs ${num(c('getIds'))} · sessions ${num(c('sessions'))} · checksum errors ${num(c('checksumErrors'))} · bad sectors ${num(c('badSectors'))} · invalid commands ${num(c('invalidCommands'))}`
      : na, 'Cumulative memory-card counters straight from the core (card.counters) plus cardMissing/cardResponses from SIO.'],
    ['Model note', 'ℹ info', 'ℹ Memory Card model (info, not errors): 128 KiB RAM card, 1024 × 128-byte sectors, JOY byte protocol with FLAG/Read/Write/Get ID and XOR checksums, 100-cycle SIO model byte delay. Data and checksums are live from the core; the card is part of save state v5 (sio block).'],
    ['Unavailable', na, `Not available in this model: ${na} for the Sony read extra delay (~31000 cycles after byte 7), write-protect tab, sector wear/flash write timing, hot-plug/insertion timing, multi-sector directory semantics (only raw 128-byte sectors), and raw card serial/region data beyond the fixed Sony Get ID bytes 5A 5D 5C 5D 04 00 00 80.`],
  ];
}

/** Round 44: memory-card sector table with the content bytes and checksum of every used sector. */
export function psxMemCardSectorTable(mc, lang = 'en') {
  const na = naFor(lang);
  const de = naFor(lang) !== NA;
  const columns = ['Port', 'Sector', 'Checksum', 'Non-zero bytes', 'Content (128 bytes, hex)'];
  const m = mc && typeof mc === 'object' ? mc : null;
  if (!m) {
    return {
      columns,
      rows: null,
      missing: de ? `Memory-Card-Sektoren ${na}: kein Karteninhalt im Snapshot.` : `Memory-card sectors ${na}: no card content in the snapshot.`,
    };
  }
  const cards = Array.isArray(m.ports) ? m.ports : [m.port1 ?? null, m.port2 ?? null];
  const rows = [];
  cards.forEach((card, index) => {
    const port = index + 1;
    if (!card || typeof card !== 'object') {
      rows.push({ cells: [`Port ${port}`, de ? 'Karte fehlt' : 'missing', na, na, de ? 'keine Karte auf diesem Port' : 'no card on this port'] });
      return;
    }
    const used = Array.isArray(card.usedSectors) ? card.usedSectors : [];
    if (!used.length) {
      rows.push({ cells: [`Port ${port}`, de ? 'keine' : 'none', na, '0/128', de ? 'Karte leer (0 benutzte Sektoren)' : 'card empty (0 used sectors)'] });
      return;
    }
    for (const sector of used) {
      const hex = sector.hex || (isNum(sector.index) ? sector.index.toString(16).padStart(4, '0') : '?');
      const bytes = Array.isArray(sector.bytes) ? sector.bytes : [];
      const content = bytes.map((byte) => hex2(byte & 0xff)).join(' ');
      rows.push({
        cells: [
          `Port ${port}`,
          `0x${hex}`,
          isNum(sector.checksum) ? `0x${hex2(sector.checksum)}` : na,
          `${isNum(sector.nonZeroBytes) ? Math.trunc(sector.nonZeroBytes) : '?'}/128`,
          content || na,
        ],
      });
    }
  });
  return { columns, rows, missing: null };
}
