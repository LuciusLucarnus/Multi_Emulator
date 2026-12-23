// Pure helpers for the Master System / Game Gear debugger views: CRAM colour
// decode, sprite list from the SAT, VDP register/Line-IRQ/scroll rows, PSG
// channel rows and Z80 register/interrupt rows. No DOM access so the logic
// runs under Node's test runner.

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex3 = (value) => (value & 0xfff).toString(16).toUpperCase().padStart(3, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

// Same 16-step attenuation table as systems/sms/Psg.js (0 = full, 15 = mute).
const ATTENUATION_TABLE = [
  32767, 26028, 20675, 16422, 13045, 10362, 8231, 6568,
  5193, 4125, 3277, 2603, 2067, 1642, 1304, 0,
];

export const SMS_VRAM_SIZE = 16384;
export const SMS_CRAM_SIZE = 64;

/**
 * Decode one CRAM colour index (0-31) to [r, g, b] (0-255).
 * SMS: 6-bit %00BBGGRR in cram[index]; GG: 12-bit, even byte = GR, odd = B.
 */
export function smsColorRGB(cram, model, index) {
  const i = index & 31;
  if (model === 'gg') {
    const e = cram[(i * 2) & 63] ?? 0;
    const o = cram[(i * 2 + 1) & 63] ?? 0;
    return [(e & 0x0f) * 17, ((e >> 4) & 0x0f) * 17, (o & 0x0f) * 17];
  }
  const raw = (cram[i] ?? 0) & 0x3f;
  return [(raw & 3) * 85, ((raw >> 2) & 3) * 85, ((raw >> 4) & 3) * 85];
}

/** '#RRGGBB' for a decoded RGB triple. */
export function smsRgbHex(rgb) {
  return `#${hex2(rgb[0])}${hex2(rgb[1])}${hex2(rgb[2])}`;
}

/** VDP mode from R0/R1: 4 when M4 (R0.2) is set, else TMS mode 0-3. */
export function smsVdpMode(registers) {
  const r = registers || [];
  const r0 = r[0] ?? 0;
  const r1 = r[1] ?? 0;
  if (r0 & 0x04) return 4;
  if (r0 & 0x02) return 3;
  if (r1 & 0x08) return 2;
  if (r1 & 0x10) return 1;
  return 0;
}

/**
 * Decode the sprite attribute table into a list. Mode 4 uses the 64-entry
 * layout (Y bytes, then X/tile pairs, Y=$D0 terminates); TMS modes use 32
 * 4-byte entries (Y, X, pattern, colour+early-clock).
 */
export function decodeSmsSprites(gfx) {
  const regs = gfx?.registers ?? [];
  const vram = gfx?.vram ?? [];
  const r0 = regs[0] ?? 0;
  const r1 = regs[1] ?? 0;
  const mode = smsVdpMode(regs);
  const out = [];
  if (mode === 4) {
    const satBase = ((regs[5] ?? 0) & 0x7e) << 7;
    const zoom = (r1 & 0x01) ? 2 : 1;
    const baseHeight = (r1 & 0x02) ? 16 : 8;
    const height = baseHeight * zoom;
    const width = 8 * zoom;
    const early = (r0 & 0x08) ? 8 : 0;
    for (let i = 0; i < 64; i++) {
      const sy = vram[(satBase + i) & 0x3fff] ?? 0;
      if (sy === 0xd0) break;
      const x = vram[(satBase + 0x80 + i * 2) & 0x3fff] ?? 0;
      const tile = vram[(satBase + 0x81 + i * 2) & 0x3fff] ?? 0;
      const screenX = x - early;
      const top = sy + 1;
      const visible = sy < 192 && top + height > 0 && screenX < 256 && screenX + width > 0;
      out.push({
        index: i, mode, y: sy, top, x, screenX, tile: tile & 0xff, attr: tile,
        height, width, zoom, hflip: false, vflip: false,
        palette: 0, priority: false,
        color: null, earlyClock: false, visible,
      });
    }
    return out;
  }
  const satBase = ((regs[5] ?? 0) & 0x7f) << 7;
  const size16 = (r1 & 0x02) !== 0;
  const dim = size16 ? 16 : 8;
  for (let i = 0; i < 32; i++) {
    const base = (satBase + i * 4) & 0x3fff;
    const sy = vram[base] ?? 0;
    if (sy === 0xd0) break;
    const x = vram[(base + 1) & 0x3fff] ?? 0;
    const pattern = vram[(base + 2) & 0x3fff] ?? 0;
    const attr = vram[(base + 3) & 0x3fff] ?? 0;
    const earlyClock = (attr & 0x80) !== 0;
    const screenX = x - (earlyClock ? 32 : 0);
    const top = sy + 1;
    const visible = sy < 192 && top + dim > 0 && screenX < 256 && screenX + dim > 0;
    out.push({
      index: i, mode, y: sy, top, x, screenX, tile: pattern, attr,
      height: dim, width: dim, zoom: 1, hflip: false, vflip: false,
      palette: 0, priority: false, color: attr & 0x0f, earlyClock, visible,
    });
  }
  return out;
}

/** Human-readable flag list for one decoded sprite. */
export function smsSpriteFlags(sprite) {
  if (!sprite) return '';
  // Mode 4 SAT entries carry no per-sprite flags (palette 16-31, no flips);
  // TMS entries carry a colour and the early-clock bit.
  if (sprite.mode === 4) return '—';
  const parts = [`col ${sprite.color}`];
  if (sprite.earlyClock) parts.push('early clock');
  return parts.join(' · ');
}

/** Rows for the VDP Registers tab: [name, value, description]. */
export function smsRegisterRows(gfx) {
  if (!gfx || !gfx.registers) return [['VDP', '—', 'no VDP state']];
  const r = gfx.registers;
  const mode = smsVdpMode(r);
  const bit = (v, n) => ((v >> n) & 1);
  const r5 = r[5] ?? 0;
  const sat = mode === 4 ? ((r5 & 0x7e) << 7) : ((r5 & 0x7f) << 7);
  const sprPat = mode === 4 ? ((r[6] & 0x04) ? 0x2000 : 0) : ((r[6] & 0x07) << 11);
  return [
    ['Mode', `Mode ${mode}`, `${(r[1] & 0x40) ? 'display on' : 'display off'} · M4=${bit(r[0], 2)} M3=${bit(r[0], 1)} M2=${bit(r[1], 3)} M1=${bit(r[1], 4)} · ${(r[1] & 0x02) ? '16px' : '8px'} sprites${(r[1] & 0x01) ? ' · 2× zoom' : ''}`],
    ['R0', `$${hex2(r[0])}`, `mode/IRQ: M4=${bit(r[0], 2)} M3=${bit(r[0], 1)} · early clock ${(r[0] & 0x08) ? 'on' : 'off'} · line IRQ ${(r[0] & 0x10) ? 'enabled' : 'disabled'} · hide left 8 ${(r[0] & 0x20) ? 'on' : 'off'} · H-lock ${(r[0] & 0x40) ? 'on' : 'off'} · V-lock ${(r[0] & 0x80) ? 'on' : 'off'}`],
    ['R1', `$${hex2(r[1])}`, `display ${(r[1] & 0x40) ? 'on' : 'off'} · VBlank IRQ ${(r[1] & 0x20) ? 'enabled' : 'disabled'} · M1=${bit(r[1], 4)} M2=${bit(r[1], 3)} · sprite size ${(r[1] & 0x02) ? '16px' : '8px'} · zoom ${(r[1] & 0x01) ? '2×' : '1×'}`],
    ['R2', `$${hex2(r[2])}`, `name table base $${hex4((r[2] & 0x0e) << 10)}`],
    ['R3', `$${hex2(r[3])}`, `TMS colour table base $${hex4(((r[3] & 0xff) << 6) & 0x3fff)}`],
    ['R4', `$${hex2(r[4])}`, `TMS pattern base $${hex4((r[4] & 0x07) << 11)}`],
    ['R5', `$${hex2(r[5])}`, `sprite attribute table $${hex4(sat)}${mode === 4 ? ` · ${(r5 & 0x01) ? '256-entry SAT (8 KiB)' : '64-entry SAT (256 B)'}` : ''}`],
    ['R6', `$${hex2(r[6])}`, `sprite pattern base $${hex4(sprPat)}`],
    ['R7', `$${hex2(r[7])}`, `backdrop colour index ${16 + (r[7] & 0x0f)}`],
    ['R8', `$${hex2(r[8])}`, `horizontal scroll (${r[8]} px)`],
    ['R9', `$${hex2(r[9])}`, `vertical scroll (${r[9]} px)`],
    ['R10', `$${hex2(r[10])}`, `line IRQ reload (${r[10]} scanlines)`],
  ];
}

/** Rows for the Line IRQ tab: [name, value, description]. */
export function smsLineIrqRows(gfx) {
  if (!gfx || !gfx.lineIrq) return [['Line IRQ', '—', 'no VDP state']];
  const irq = gfx.lineIrq;
  const v = gfx.vdpState || {};
  return [
    ['Line IRQ', irq.enabled ? 'enabled' : 'disabled', `R0.4 = ${irq.enabled ? 1 : 0} · line pending ${irq.pending ? 'set' : 'clear'}${irq.pending && irq.enabled ? ' · IRQ requested' : ''}`],
    ['Line count', String(irq.lineCounter ?? 0), `down-counter ${irq.lineCounter ?? '—'} · reload R10 = ${irq.reload ?? 0}${v.line !== undefined ? ` · VDP line ${v.line}, dot ${v.dot ?? 0}` : ''}`],
    ['VBlank IRQ', irq.vblankEnabled ? 'enabled' : 'disabled', `R1.5 = ${irq.vblankEnabled ? 1 : 0} · frame pending ${irq.framePending ? 'set' : 'clear'}`],
    ['IRQ line', irq.irqLine ? 'asserted' : 'idle', `${irq.irqLine ? 'INT active (Z80 IRQ)' : 'no interrupt request'} · status: frame ${irq.framePending ? 1 : 0} · line ${irq.pending ? 1 : 0} · overflow ${v.overflowFlag ? 1 : 0} · collision ${v.collisionFlag ? 1 : 0}`],
  ];
}

/** Rows for the Scroll tab: [name, value, description]. */
export function smsScrollRows(gfx) {
  if (!gfx || !gfx.scroll) return [['Scroll', '—', 'no VDP state']];
  const s = gfx.scroll;
  return [
    ['Scroll X', String(s.x ?? 0), `R8 = $${hex2(s.x ?? 0)} · background shifted left by ${s.x ?? 0} px${s.hScrollLock ? ' · R0.6 locks top 16 lines to X = 0' : ''}`],
    ['Scroll Y', String(s.y ?? 0), `R9 = $${hex2(s.y ?? 0)} · latched at line 0 as ${s.yLatch ?? 0} (VDP uses the latched value)${s.vScrollLock ? ' · R0.7 locks columns 192-255 to Y = 0' : ''}`],
    ['H-scroll lock', s.hScrollLock ? 'on' : 'off', 'R0.6: top 16 lines use scroll X = 0'],
    ['V-scroll lock', s.vScrollLock ? 'on' : 'off', 'R0.7: columns 192-255 use scroll Y = 0'],
    ['Name table', `$${hex4(s.nameBase ?? 0)}`, 'R2 base · 32×28 tiles (32×24 visible) in Mode 4'],
  ];
}

/** Rows for the PSG tab: four SN76489 channels plus stereo/latch info. */
export function smsPsgRows(gfx) {
  if (!gfx || !gfx.psg) return [['PSG', '—', 'no PSG state']];
  const p = gfx.psg;
  const rows = [];
  const signed = (v) => {
    const n = Number.isFinite(v) ? v : 0;
    return `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(2)}`;
  };
  const stereo = p.stereo ?? 0xff;
  const levels = Array.isArray(p.channelLevels) ? p.channelLevels : null;
  const routeFor = (ch) => {
    if (gfx.model !== 'gg') return { left: true, right: true };
    return { left: ((stereo >> (ch + 4)) & 1) !== 0, right: ((stereo >> ch) & 1) !== 0 };
  };
  const sideText = (ch, actual) => {
    const route = routeFor(ch);
    const l = route.left ? actual : 0;
    const r = route.right ? actual : 0;
    return `L ${signed(l)} · R ${signed(r)}`;
  };
  for (let ch = 0; ch < 3; ch++) {
    const period = (p.tone?.[ch] ?? 0) & 0x3ff;
    const vol = (p.volume?.[ch] ?? 15) & 0x0f;
    const level = ATTENUATION_TABLE[vol] / 32767;
    const signRaw = (p.toneOutput?.[ch] ?? 1) >= 0 ? 1 : -1;
    const sign = signRaw > 0 ? '+' : '−';
    const actual = levels && Number.isFinite(levels[ch]) ? levels[ch] : signRaw * level;
    const att = vol === 15 ? 'mute' : vol === 0 ? '0 dB' : `-${vol * 2} dB`;
    rows.push([
      `CH${ch + 1} Tone`,
      `$${hex3(period)}`,
      `period ${period} · volume ${vol} (${att}) · output ${sign}${level.toFixed(2)} · ${vol < 15 ? 'on' : 'off'} · ${sideText(ch, actual)}`,
    ]);
  }
  const noise = (p.noise ?? 0) & 0x07;
  const vol4 = (p.volume?.[3] ?? 15) & 0x0f;
  const level4 = ATTENUATION_TABLE[vol4] / 32767;
  const sign4Raw = (p.noiseOutput ?? -1) >= 0 ? 1 : -1;
  const sign4 = sign4Raw > 0 ? '+' : '−';
  const actual4 = levels && Number.isFinite(levels[3]) ? levels[3] : sign4Raw * level4;
  const rate = ['$10', '$20', '$40', 'tone 2'][noise & 3];
  const mode = (noise & 4) ? 'white' : 'periodic';
  const att4 = vol4 === 15 ? 'mute' : vol4 === 0 ? '0 dB' : `-${vol4 * 2} dB`;
  rows.push([
    'CH4 Noise',
    `mode ${noise}`,
    `${mode} noise · shift rate ${rate} · LFSR $${hex4(p.lfsr ?? 0)} · volume ${vol4} (${att4}) · output ${sign4}${level4.toFixed(2)} · ${vol4 < 15 ? 'on' : 'off'} · ${sideText(3, actual4)}`,
  ]);
  const mix = p.mix && Number.isFinite(p.mix.left) && Number.isFinite(p.mix.right)
    ? p.mix : { left: 0, right: 0 };
  const dac = p.nonlinearDac === false ? 'linear DAC' : 'nonlinear DAC curve';
  const filter = `low-pass ${p.lowPassHz ?? 8000} Hz`;
  if (gfx.model === 'gg') {
    const route = [0, 1, 2, 3].map((ch) => {
      const right = (stereo >> ch) & 1;
      const left = (stereo >> (ch + 4)) & 1;
      return `CH${ch + 1} ${left && right ? 'L+R' : left ? 'L' : right ? 'R' : 'off'}`;
    }).join(' · ');
    rows.push(['Stereo', `$${hex2(p.stereo ?? 0)}`, `GG port $06: ${route} · mix L ${signed(mix.left)} · R ${signed(mix.right)} · ${dac} · ${filter}`]);
  } else {
    rows.push(['Stereo', 'mono', `Master System: all four channels mixed to mono · mix L ${signed(mix.left)} · R ${signed(mix.right)} · ${dac} · ${filter}`]);
  }
  rows.push(['Latch', `ch ${(p.latchedChannel ?? 0) + 1}`, `${p.latchedType ? 'volume/data' : 'tone/noise'} register selected · clock accumulator ${p.clockAcc ?? 0}`]);
  return rows;
}

/** Rows for the System tab: VDP lines/mode, PAL/NTSC, quirks, ghosting, link, lightgun, 3D glasses. */
export function smsSystemRows(gfx) {
  if (!gfx || (!gfx.vdpState && !gfx.registers && !gfx.psg)) return [['System', '—', 'no system state']];
  const v = gfx.vdpState || {};
  const activeLines = v.activeLines ?? gfx.height ?? 192;
  const region = gfx.region === 'pal' ? 'PAL' : 'NTSC';
  const linesPerFrame = v.linesPerFrame ?? (region === 'PAL' ? 313 : 262);
  const width = gfx.width ?? (gfx.model === 'gg' ? 160 : 256);
  const height = gfx.height ?? (gfx.model === 'gg' ? 144 : activeLines);
  const quirks = !!(v.sms1Quirks ?? v.quirkSms1);
  const ghost = Number(v.ghostStrength ?? 0) || 0;
  const ghostOn = ghost > 0 || !!v.lcdGhosting;
  const link = gfx.link || {};
  const lightgun = gfx.lightgun || null;
  const glasses = gfx.glasses3d || { connected: false, state: 0, leftOpen: false, rightOpen: false };
  const linkValue = link.connected
    ? (link.linked ? 'connected · peer linked' : 'connected · standalone')
    : 'disconnected';
  const linkDesc = [
    `Gear-to-Gear 8N1${link.model ? ` (${String(link.model).toUpperCase()})` : ''}`,
    `${link.baud ?? 4800} baud`,
    link.serialEnabled === false ? 'serial disabled' : 'serial enabled',
    `TX ${link.txCount ?? 0} · RX ${link.rxCount ?? 0}`,
    link.txBusy ? 'TX busy' : 'TX idle',
    link.peerPowered === false ? 'peer unpowered' : 'peer powered',
    `peer ${link.linked ? 'linked' : 'not linked'}`,
    link.lastTxByte !== undefined && link.lastTxByte !== null ? `last TX $${hex2(link.lastTxByte)}` : null,
    link.lastRxByte !== undefined && link.lastRxByte !== null ? `last RX $${hex2(link.lastRxByte)}` : null,
  ].filter(Boolean).join(' · ');
  const lgValue = lightgun ? `X ${lightgun.x} · Y ${lightgun.y} · P${lightgun.player}` : 'off';
  const lgDesc = lightgun
    ? `light gun at (${lightgun.x}, ${lightgun.y}) player ${lightgun.player} · TH pulse on hit`
    : 'no lightgun position set (setLightgun(x, y))';
  const shutter = glasses.connected
    ? (glasses.leftOpen ? 'left lens open' : glasses.rightOpen ? 'right lens open' : 'closed')
    : 'closed';
  const state = gfx.saveState || {};
  const coreVersion = state.coreVersion ?? 3;
  const envelopeVersion = state.envelopeVersion ?? 1;
  return [
    ['VDP mode', `${activeLines} lines`, `Mode ${gfx.mode ?? 4} · 192/224/240-line modes · ${linesPerFrame} lines per frame · framebuffer ${width}×${height}`],
    ['PAL / NTSC', region, `${region === 'PAL' ? 'PAL: 313 lines/frame, 3.546893 MHz CPU clock' : 'NTSC: 262 lines/frame, 3.579545 MHz CPU clock'} · VDP ${region}`],
    ['SMS1 quirks', quirks ? 'on' : 'off', 'SMS1 mode quirks: R2 bit-10 name-table mask, sprite zoom bug, no 224/240-line modes'],
    ['GG ghosting', ghostOn ? `on · strength ${ghost.toFixed(2)}` : 'off', ghostOn
      ? `LCD ghosting on · strength ${ghost.toFixed(2)} (temporal blend with previous frame)`
      : 'LCD ghosting off · strength 0.00 (no temporal blend)'],
    ['Link cable', linkValue, linkDesc],
    ['Lightgun', lgValue, lgDesc],
    ['3D glasses', glasses.connected ? 'on' : 'off', `SegaScope 3-D adapter ${glasses.connected ? 'connected' : 'disconnected'} · shutter state ${glasses.state ?? 0} · ${shutter} · $FFF8–$FFFB`],
    ['Save state', `v${coreVersion} · SMS/GG`, `format ${state.format || 'polycore-sms-state'} · JSON envelope v${envelopeVersion} · core blob version ${coreVersion} · SMS and GG states are not interchangeable`],
  ];
}

/** Rows for the Z80 tab: registers, alternate set, flags and interrupts. */
export function smsZ80Rows(gfx) {
  const z = gfx?.z80 || gfx;
  if (!z || !z.registers) return [['Z80', '—', 'no CPU state']];
  const r = z.registers;
  const pairs = z.pairs || {};
  const alt = z.alt || {};
  const i = z.interrupt || {};
  const flag = (on) => (on ? '1' : '0');
  const altPairs = `AF' $${hex4(pairs["AF'"] ?? 0)} · BC' $${hex4(pairs["BC'"] ?? 0)} · DE' $${hex4(pairs["DE'"] ?? 0)} · HL' $${hex4(pairs["HL'"] ?? 0)}`;
  return [
    ['Main regs', `A $${hex2(r.A ?? 0)} F $${hex2(r.F ?? 0)}`, `B $${hex2(r.B ?? 0)} C $${hex2(r.C ?? 0)} · D $${hex2(r.D ?? 0)} E $${hex2(r.E ?? 0)} · H $${hex2(r.H ?? 0)} L $${hex2(r.L ?? 0)}`],
    ['BC / DE', `$${hex4(pairs.BC ?? 0)} $${hex4(pairs.DE ?? 0)}`, `BC = $${hex4(pairs.BC ?? 0)} · DE = $${hex4(pairs.DE ?? 0)}`],
    ['HL / IX', `$${hex4(pairs.HL ?? 0)} $${hex4(pairs.IX ?? 0)}`, `HL = $${hex4(pairs.HL ?? 0)} · IX = $${hex4(pairs.IX ?? 0)}`],
    ['IY / PC', `$${hex4(pairs.IY ?? 0)} $${hex4(r.PC ?? 0)}`, `IY = $${hex4(pairs.IY ?? 0)} · SP = $${hex4(r.SP ?? 0)}`],
    ['Alternate', `AF' $${hex4(pairs["AF'"] ?? 0)}`, `${altPairs} · A'=${hex2(alt.A ?? 0)} F'=${hex2(alt.F ?? 0)}`],
    ['Flags', `S${flag(z.flags?.s)} Z${flag(z.flags?.z)} H${flag(z.flags?.h)}`, `S=${flag(z.flags?.s)} Z=${flag(z.flags?.z)} H=${flag(z.flags?.h)} P/V=${flag(z.flags?.pv)} N=${flag(z.flags?.n)} C=${flag(z.flags?.c)}`],
    ['Interrupts', `IM ${i.im ?? 0}`, `interrupt mode ${i.im ?? 0} · IFF1 ${i.iff1 ? 'on' : 'off'} · IFF2 ${i.iff2 ? 'on' : 'off'} · IRQ line ${i.irqLine ? 'asserted' : 'idle'}`],
    ['HALT', i.halted ? 'halted' : 'running', `${i.halted ? 'CPU is in HALT, waiting for IRQ/NMI' : 'CPU executing normally'} · EI delay ${i.eiDelay ? 'pending' : 'clear'} · NMI pending ${i.nmiPending ? 'yes' : 'no'}`],
    ['I / R', `$${hex2(r.I ?? 0)} / $${hex2(r.R ?? 0)}`, `interrupt vector I = $${hex2(r.I ?? 0)} · refresh register R = $${hex2(r.R ?? 0)} · cycles ${z.cycles ?? 0}`],
  ];
}

export const SMS_PATTERN_COLUMNS = 32;
export const SMS_PATTERN_ROWS = 16;
export const SMS_PATTERN_TILES = SMS_PATTERN_COLUMNS * SMS_PATTERN_ROWS;
export const SMS_PATTERN_WIDTH = SMS_PATTERN_COLUMNS * 8;
export const SMS_PATTERN_HEIGHT = SMS_PATTERN_ROWS * 8;

/**
 * Pattern view metadata for the SMS/GG debugger. The core snapshot only
 * carries raw VRAM, CRAM and registers, so only Mode 4 (4 bpp, 32 bytes per
 * tile) can be decoded here; TMS modes 0-3 use 1 bpp patterns and are reported
 * as not drawn instead of inventing pixels.
 */
export function smsPatternInfo(gfx) {
  const mode = gfx?.mode ?? smsVdpMode(gfx?.registers || []);
  const mode4 = gfx ? (gfx.mode4 ?? (mode === 4)) : false;
  const bytesPerTile = 32;
  return {
    mode,
    mode4: !!mode4,
    columns: SMS_PATTERN_COLUMNS,
    rows: SMS_PATTERN_ROWS,
    tiles: mode4 ? SMS_PATTERN_TILES : 0,
    bytesPerTile: mode4 ? bytesPerTile : 0,
    width: SMS_PATTERN_WIDTH,
    height: SMS_PATTERN_HEIGHT,
    message: mode4
      ? `Mode 4 · 4 bpp · ${SMS_PATTERN_TILES} tiles · 32×16 grid · ${bytesPerTile} bytes/tile`
      : `TMS mode ${mode} · 1 bpp patterns not drawn (Mode 4 view only)`,
  };
}

/**
 * Render all 512 Mode 4 pattern tiles (32 columns x 16 rows, 8x8 pixels each)
 * into a 256x128 RGBA buffer. Bit 7 is the leftmost pixel, planes 0-3 follow
 * each other per row, colour index 0-15 is used with the BG palette (CRAM
 * 0-15) or colour index 16-31 with the sprite palette (CRAM 16-31).
 * Returns null for TMS modes / missing snapshots.
 */
export function renderSmsPatterns(gfx, { palette = 'bg' } = {}) {
  const mode = gfx?.mode ?? smsVdpMode(gfx?.registers || []);
  const mode4 = gfx ? (gfx.mode4 ?? (mode === 4)) : false;
  if (!gfx || !mode4) return null;
  const vram = gfx.vram || [];
  const cram = gfx.cram || [];
  const base = palette === 'sprite' || palette === 'sprites' || palette === 16 ? 16 : 0;
  const colors = [];
  for (let i = 0; i < 32; i++) colors.push(smsColorRGB(cram, gfx.model, i));
  const out = new Uint8ClampedArray(SMS_PATTERN_WIDTH * SMS_PATTERN_HEIGHT * 4);
  for (let tile = 0; tile < SMS_PATTERN_TILES; tile++) {
    const tx = (tile % SMS_PATTERN_COLUMNS) * 8;
    const ty = Math.floor(tile / SMS_PATTERN_COLUMNS) * 8;
    for (let y = 0; y < 8; y++) {
      const p = (tile * 32 + y * 4) & 0x3fff;
      const b0 = vram[p] ?? 0;
      const b1 = vram[(p + 1) & 0x3fff] ?? 0;
      const b2 = vram[(p + 2) & 0x3fff] ?? 0;
      const b3 = vram[(p + 3) & 0x3fff] ?? 0;
      for (let x = 0; x < 8; x++) {
        const bit = 7 - x;
        const ci = ((b0 >> bit) & 1)
          | (((b1 >> bit) & 1) << 1)
          | (((b2 >> bit) & 1) << 2)
          | (((b3 >> bit) & 1) << 3);
        const color = colors[(base + ci) & 31];
        const off = ((ty + y) * SMS_PATTERN_WIDTH + tx + x) * 4;
        out[off] = color[0];
        out[off + 1] = color[1];
        out[off + 2] = color[2];
        out[off + 3] = 255;
      }
    }
  }
  return out;
}

/** Human-readable hex code of one CRAM colour entry (SMS 6-bit, GG 12-bit). */
export function smsColorRaw(cram, model, index) {
  const i = index & 31;
  if (model === 'gg') {
    const e = cram[(i * 2) & 63] ?? 0;
    const o = cram[(i * 2 + 1) & 63] ?? 0;
    const r = e & 0x0f;
    const g = (e >> 4) & 0x0f;
    const b = o & 0x0f;
    return `$${hex3((r << 8) | (g << 4) | b)}`;
  }
  return `$${hex2((cram[i] ?? 0) & 0x3f)}`;
}

/**
 * Palette groups for the SMS/GG "Palettes" tab: 16 background colours
 * (CRAM 0-15) and 16 sprite colours (CRAM 16-31) with RGB hex and raw code.
 */
export function smsPaletteGroups(gfx) {
  const cram = gfx?.cram || [];
  const model = gfx?.model;
  const groups = [
    { id: 'bg', label: 'Background palette', range: '$00-$0F', entries: [] },
    { id: 'sprite', label: 'Sprite palette', range: '$10-$1F', entries: [] },
  ];
  for (let i = 0; i < 32; i++) {
    const rgb = smsColorRGB(cram, model, i);
    const entry = {
      index: i,
      name: i < 16 ? `BG ${i}` : `Sprite ${i - 16}`,
      hex: smsRgbHex(rgb),
      raw: smsColorRaw(cram, model, i),
      rgb,
    };
    groups[i < 16 ? 0 : 1].entries.push(entry);
  }
  return groups;
}
