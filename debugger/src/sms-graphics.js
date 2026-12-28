// @ts-check
// Pure helpers for the Master System / Game Gear debugger views: CRAM colour
// decode, sprite list from the SAT, VDP register/Line-IRQ/scroll rows, PSG
// channel rows and Z80 register/interrupt rows. No DOM access so the logic
// runs under Node's test runner.

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex3 = (value) => (value & 0xfff).toString(16).toUpperCase().padStart(3, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

// Values the core does not provide are shown as "not available", never invented.
const SMS_NA = 'not available';
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const isBool = (value) => typeof value === 'boolean';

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

/**
 * VDP mode from R0/R1: 4 when M4 (R0.2) is set, else TMS mode 0-3.
 * Same bit layout as systems/sms/Vdp.js: M3 = R1.3, M2 = R0.1, M1 = R1.4.
 */
export function smsVdpMode(registers) {
  const r = registers || [];
  const r0 = r[0] ?? 0;
  const r1 = r[1] ?? 0;
  if (r0 & 0x04) return 4;
  if (r1 & 0x08) return 3;
  if (r0 & 0x02) return 2;
  if (r1 & 0x10) return 1;
  return 0;
}

// Round 51: names of the active VDP video mode (TMS9918 modes 0-3 and Mode 4).
export const SMS_VIDEO_MODE_NAMES = Object.freeze({
  0: 'Graphics I',
  1: 'Text',
  2: 'Graphics II',
  3: 'Multicolor',
  4: 'Mode 4',
});

/** Human label for a VDP mode number (0-4), or "not available". */
export function smsVideoModeName(mode) {
  return SMS_VIDEO_MODE_NAMES[mode] ?? SMS_NA;
}

/**
 * Sprite rows drawn per scanline in each VDP mode (from systems/sms/Vdp.js):
 * Mode 4 = 8 per line, TMS modes 0/2/3 = 4 per line, Text mode = no sprites.
 */
export function smsSpriteLineLimit(mode) {
  if (mode === 4) {
    return {
      limit: 8,
      value: '8 sprites per line',
      desc: 'Mode 4 SAT: up to 8 sprites per scanline drawn; the 9th and later set the sprite overflow flag',
    };
  }
  if (mode === 1) {
    return {
      limit: 0,
      value: 'none (Text mode)',
      desc: 'Text mode (TMS M1): no sprites are drawn, the sprite attribute table is ignored',
    };
  }
  return {
    limit: 4,
    value: '4 sprites per line',
    desc: 'TMS modes 0/2/3: up to 4 sprites per scanline drawn; the 5th is dropped and sets the sprite overflow flag',
  };
}

/**
 * Round 51: info note with the model values of the PSG analog output path
 * (mixing /4, DAC curve, one-pole low-pass, GG extra volume). Only values
 * present in the snapshot are shown; missing fields read "not available".
 * Returns null when the snapshot has no analog data at all.
 */
export const SMS_PSG_STEREO_NOTE = 'GG stereo: channel loudness comes from the PSG attenuation register; port $06 only switches each side on/off (not a level control). SMS: both sides carry the same level.';

/**
 * Round 46: per-channel left/right stereo pairs for the PSG audio view.
 * Each side carries the route (port $06 on/off; SMS always both on), the
 * signed level after the DAC (or attenuation-table fallback) and a 0-100 %
 * bar width. SMS pairs are always equal; GG sides follow port $06. Missing
 * snapshot fields stay null / "not available" instead of invented values.
 */
export function smsPsgStereoMeters(gfx) {
  const model = gfx && gfx.model === 'gg' ? 'gg' : 'sms';
  const empty = { model, stereo: null, channels: [], note: SMS_PSG_STEREO_NOTE };
  if (!gfx || !gfx.psg) return empty;
  const p = gfx.psg;
  const isGg = model === 'gg';
  const stereo = isNum(p.stereo) ? p.stereo & 0xff : null;
  const stereoLevels = Array.isArray(p.channelStereoLevels) ? p.channelStereoLevels : null;
  const stereoGains = Array.isArray(p.channelStereoGains) ? p.channelStereoGains : null;
  const levels = Array.isArray(p.channelLevels) ? p.channelLevels : null;
  const routes = Array.isArray(p.channelStereo) ? p.channelStereo : null;
  const channels = [];
  for (let ch = 0; ch < 4; ch++) {
    let leftOn = true;
    let rightOn = true;
    if (isGg) {
      const route = routes && routes[ch] && typeof routes[ch] === 'object' ? routes[ch] : null;
      if (route) {
        leftOn = !!route.left;
        rightOn = !!route.right;
      } else if (stereo !== null) {
        leftOn = ((stereo >> (ch + 4)) & 1) !== 0;
        rightOn = ((stereo >> ch) & 1) !== 0;
      } else {
        leftOn = null;
        rightOn = null;
      }
    }
    const volIdx = ch < 3 ? ch : 3;
    const vol = p.volume && isNum(p.volume[volIdx]) ? p.volume[volIdx] & 0x0f : null;
    const signRaw = ch < 3
      ? (p.toneOutput && isNum(p.toneOutput[ch]) ? (p.toneOutput[ch] >= 0 ? 1 : -1) : null)
      : (isNum(p.noiseOutput) ? (p.noiseOutput >= 0 ? 1 : -1) : null);
    const gainFallback = vol === null ? null : ATTENUATION_TABLE[vol] / 32767;
    const levelFallback = signRaw !== null && gainFallback !== null ? signRaw * gainFallback : null;
    const levelValue = levels && isNum(levels[ch]) ? levels[ch] : levelFallback;
    const pairLevels = stereoLevels && stereoLevels[ch] && typeof stereoLevels[ch] === 'object' ? stereoLevels[ch] : null;
    const pairGains = stereoGains && stereoGains[ch] && typeof stereoGains[ch] === 'object' ? stereoGains[ch] : null;
    const side = (which, on) => {
      let level;
      if (pairLevels && isNum(pairLevels[which])) level = pairLevels[which];
      else if (on === null || levelValue === null) level = null;
      else level = on ? levelValue : 0;
      let gain;
      if (pairGains && isNum(pairGains[which])) gain = pairGains[which];
      else if (on === null) gain = null;
      else if (gainFallback !== null) gain = on ? gainFallback : 0;
      else if (levels && isNum(levels[ch])) gain = on ? Math.min(1, Math.abs(levels[ch])) : 0;
      else gain = null;
      const mag = level === null ? gain : Math.abs(level);
      const percent = mag === null ? null : Math.max(0, Math.min(100, Math.round(mag * 100)));
      return {
        route: on,
        level,
        gain: gain === null ? null : Math.max(0, Math.min(1, gain)),
        percent,
        active: !!(on === true && mag !== null && mag > 0.0005),
        text: level === null ? SMS_NA : `${level < 0 ? '−' : '+'}${Math.abs(level).toFixed(2)}`,
      };
    };
    channels.push({
      channel: ch,
      label: `CH${ch + 1}`,
      left: side('left', leftOn),
      right: side('right', rightOn),
    });
  }
  return { model, stereo, channels, note: SMS_PSG_STEREO_NOTE };
}

export function smsPsgAnalogSummary(psg) {
  if (!psg || typeof psg !== 'object') return null;
  const analog = psg.analog && typeof psg.analog === 'object' ? psg.analog : null;
  const lowPassHz = analog && isNum(analog.lowPass?.hz) ? analog.lowPass.hz
    : isNum(psg.lowPassHz) ? psg.lowPassHz : null;
  const dacEnabled = analog && isBool(analog.nonlinearDac?.enabled) ? analog.nonlinearDac.enabled
    : isBool(psg.nonlinearDac) ? psg.nonlinearDac : null;
  const ggVolume = analog && isNum(analog.ggVolume?.value) ? analog.ggVolume.value
    : isNum(psg.ggVolume) ? psg.ggVolume & 0x0f : null;
  const hasAnalog = (analog && Object.keys(analog).length > 0)
    || lowPassHz !== null || dacEnabled !== null || ggVolume !== null;
  if (!hasAnalog) return null;
  const alpha = analog && isNum(analog.lowPass?.alpha) ? analog.lowPass.alpha : null;
  const divisor = analog && isNum(analog.mixing?.divisor) ? analog.mixing.divisor : 4;
  const curve = analog && typeof analog.nonlinearDac?.curve === 'string' && analog.nonlinearDac.curve
    ? analog.nonlinearDac.curve
    : 'v*(1.5-0.5*v^3)';
  const dac = dacEnabled === null ? `DAC curve ${SMS_NA}`
    : dacEnabled ? `nonlinear DAC curve ${curve} (|v| ≤ 1)` : 'linear DAC (nonlinear curve off)';
  const filter = lowPassHz === null ? `low-pass ${SMS_NA}`
    : lowPassHz > 0 ? `one-pole low-pass ${lowPassHz} Hz${alpha === null ? '' : ` (alpha ${alpha.toFixed(4)})`}` : 'low-pass off (0 Hz)';
  const gg = ggVolume === null ? `GG extra volume ${SMS_NA}` : `GG extra volume ${ggVolume} (0–15)`;
  return `ℹ PSG analog model values (info, not hardware measurements): mixing = sum of four channels / ${divisor}`
    + ` · ${dac} · ${filter} · ${gg}`;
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
    ...smsLatchRows(gfx),
    ...smsModeInfoRows(gfx),
  ];
}

// Round 48: register bits the SMS/GG VDP model and the TMS9918 modes do not
// use. Shown as "Unused bits" so reserved/unknown bits stay visible instead of
// being silently dropped. Mode 4: R0.0, R1.7, R1.2, R2.7-4/0, R3 (unused),
// R4.7-3, R6.7-3/1/0, R7.7-4. TMS modes: R0.0/3/5/6/7, R1.7/2, R2.7-4/0,
// R5.7, R6.7-3, R7.7-4.
const SMS_UNUSED_MASKS_MODE4 = Object.freeze([0x01, 0x84, 0xf1, 0xff, 0xf8, 0x00, 0xfb, 0xf0, 0x00, 0x00, 0x00]);
const SMS_UNUSED_MASKS_TMS = Object.freeze([0xe9, 0x84, 0xf1, 0x00, 0x00, 0x80, 0xf8, 0xf0, 0x00, 0x00, 0x00]);

/** TMS9918/SMS VDP registers with names: live values from the core snapshot. */
export function smsVdpNamedRows(gfx) {
  if (!gfx || !gfx.registers) return [['VDP', '—', 'no VDP state']];
  const r = gfx.registers;
  const mode = smsVdpMode(r);
  const name = smsVideoModeName(mode);
  const mode4 = mode === 4;
  const r0 = r[0] ?? 0;
  const r1 = r[1] ?? 0;
  const r5 = r[5] ?? 0;
  const bit = (v, n) => ((v >> n) & 1);
  const sat = mode4 ? ((r5 & 0x7e) << 7) : ((r5 & 0x7f) << 7);
  const sprPat = mode4 ? ((r[6] & 0x04) ? 0x2000 : 0) : ((r[6] & 0x07) << 11);
  const v = gfx.vdpState && typeof gfx.vdpState === 'object' ? gfx.vdpState : {};
  const irq = gfx.lineIrq && typeof gfx.lineIrq === 'object' ? gfx.lineIrq : {};
  const framePending = isBool(irq.framePending) ? irq.framePending
    : isBool(v.framePending) ? v.framePending : null;
  const linePending = isBool(irq.pending) ? irq.pending
    : isBool(v.linePending) ? v.linePending : null;
  const flag = (value) => (value === null ? SMS_NA : value ? 'set' : 'clear');
  const enabled = (on) => (on ? 'enabled' : 'disabled');
  const backdropIndex = 16 + (r[7] & 0x0f);
  let backdropRgb = SMS_NA;
  const cram = gfx.cram;
  if (cram && (Array.isArray(cram) || ArrayBuffer.isView(cram)) && /** @type {any} */ (cram).length > 0) {
    backdropRgb = smsRgbHex(smsColorRGB(cram, gfx.model, backdropIndex));
  }
  const displayOn = (r1 & 0x40) !== 0;
  const masks = mode4 ? SMS_UNUSED_MASKS_MODE4 : SMS_UNUSED_MASKS_TMS;
  const unused = [];
  for (let i = 0; i < masks.length; i++) {
    const set = (r[i] ?? 0) & masks[i];
    if (!set) continue;
    const bits = [];
    for (let b = 0; b < 8; b++) if ((set >> b) & 1) bits.push(`bit ${b}`);
    unused.push(`R${i} $${hex2(r[i] ?? 0)} (${bits.join(', ')})`);
  }
  const unusedValue = unused.length ? unused.join(' · ') : 'none';
  return [
    ['Video mode', mode4 ? 'Mode 4 (SMS/GG)' : `${name} (TMS mode ${mode})`,
      `M4=${bit(r0, 2)} (R0.2) · M3=${bit(r1, 3)} (R1.3) · M2=${bit(r0, 1)} (R0.1) · M1=${bit(r1, 4)} (R1.4) · ${mode4 ? 'native SMS/GG mode; TMS9918 modes off' : `TMS9918 ${name}`}`],
    ['Display', displayOn ? 'on' : 'off (blanking)',
      `R1 bit 6 = ${bit(r1, 6)} · live R1 $${hex2(r1)}${isBool(gfx.displayOn) && gfx.displayOn !== displayOn ? ` · snapshot displayOn ${gfx.displayOn}` : ''}`],
    ['Name table base (R2)', `$${hex4((r[2] & 0x0e) << 10)}`,
      `R2 = $${hex2(r[2])} · bits 3-1 × $400 · 32×24 name table${mode4 ? ' (32×28 in Mode 4)' : ''}`],
    ['Color table base (R3)', `$${hex4(((r[3] & 0xff) << 6) & 0x3fff)}`,
      `R3 = $${hex2(r[3])} · 6-bit colour table base (TMS modes 0-3)${mode4 ? ' · R3 is unused in Mode 4' : ''}`],
    ['Pattern generator base (R4)', `$${hex4((r[4] & 0x07) << 11)}`,
      `R4 = $${hex2(r[4])} · bits 2-0 × $800 · TMS pattern table${mode4 ? ' · not used for Mode 4 background' : ''}`],
    ['Sprite attribute base (R5)', `$${hex4(sat)}`,
      `R5 = $${hex2(r5)} · ${mode4 ? 'bits 6-1 × $80, bit 0 selects 64/256-entry SAT' : 'bits 6-0 × $80, 32 TMS sprites'}`],
    ['Sprite pattern base (R6)', `$${hex4(sprPat)}`,
      `R6 = $${hex2(r[6])} · ${mode4 ? 'bit 2 selects $0000/$2000' : 'bits 2-0 × $800'}`],
    ['Backdrop color (R7)', `index ${backdropIndex} · ${backdropRgb === SMS_NA ? `RGB ${SMS_NA}` : backdropRgb}`,
      `R7 = $${hex2(r[7])} · bits 3-0 = ${r[7] & 0x0f} → CRAM index ${backdropIndex}${backdropRgb === SMS_NA ? ' · RGB not available (no CRAM in snapshot)' : ` · live CRAM ${backdropRgb}`}`],
    ['Sprite size (R1.1)', (r1 & 0x02) ? '16 px' : '8 px',
      `R1 = $${hex2(r1)} · bit 1 = ${bit(r1, 1)} · TMS 8×8/16×16, Mode 4 base height 8/16 px (× zoom)`],
    ['Sprite zoom (R1.0)', (r1 & 0x01) ? '2× (doubled)' : '1× (normal)',
      `R1 = $${hex2(r1)} · bit 0 = ${bit(r1, 0)} · doubles sprite pixels`],
    ['VBlank interrupt (R1.5)', `${enabled((r1 & 0x20) !== 0)} · pending ${flag(framePending)}`,
      `R1 = $${hex2(r1)} · bit 5 = ${bit(r1, 5)} · frame pending ${flag(framePending)} from the live VDP`],
    ['Line interrupt (R0.4)', `${enabled((r0 & 0x10) !== 0)} · pending ${flag(linePending)} · reload ${r[10] ?? SMS_NA}`,
      `R0 = $${hex2(r0)} · bit 4 = ${bit(r0, 4)} · line pending ${flag(linePending)} (latched until status read) · R10 reload ${r[10] ?? SMS_NA} scanlines${mode4 ? '' : ' · TMS mode'}`],
    ['Unused bits', unusedValue,
      `Live raw registers R0-R10 masked for ${mode4 ? 'Mode 4' : 'TMS modes'}: bits set in positions the VDP does not use stay visible here (reserved/unknown bits, never hidden)`],
  ];
}

/** Round 51 VDP info rows: active video mode, R1.6 blanking, sprite line limit, PSG analog note. */
function smsModeInfoRows(gfx) {
  const r = gfx.registers;
  const mode = smsVdpMode(r);
  const name = smsVideoModeName(mode);
  const modeValue = mode === 4 ? 'Mode 4 (SMS/GG)' : `${name} (mode ${mode})`;
  const modeNotes = {
    0: 'TMS Graphics I: 32x24 name table, pattern table, 64-byte colour table, 32 sprites',
    1: 'TMS Text: 40x24 characters of 6x8 pixels, no sprites',
    2: 'TMS Graphics II: name table, three pattern/colour banks ($800 each), per-row colour',
    3: 'TMS Multicolor: 4x4 colour blocks from the pattern nibbles, name table',
    4: 'SMS/GG native: sprite attribute table, R8/R9 scroll, line IRQ',
  };
  const modeDesc = `M4=${(r[0] & 0x04) ? 1 : 0} (R0.2) · M3=${(r[1] & 0x08) ? 1 : 0} (R1.3) · M2=${(r[0] & 0x02) ? 1 : 0} (R0.1) · M1=${(r[1] & 0x10) ? 1 : 0} (R1.4) · ${modeNotes[mode] ?? `mode ${mode} ${SMS_NA}`}`;
  const displayOn = isBool(gfx.displayOn) ? gfx.displayOn : (r[1] & 0x40) !== 0;
  const r16 = (r[1] & 0x40) !== 0;
  const blankDesc = `R1 bit 6 = ${r16 ? 1 : 0} · ${displayOn ? 'display on: active pixels are drawn' : `blanking: every line outputs the backdrop colour (index ${16 + (r[7] & 0x0f)})`}${r16 !== displayOn ? ` · snapshot displayOn ${displayOn}` : ''}`;
  const limit = smsSpriteLineLimit(mode);
  const v = gfx.vdpState && typeof gfx.vdpState === 'object' ? gfx.vdpState : {};
  const overflow = isBool(v.overflowFlag) ? v.overflowFlag : null;
  const lastLine = isNum(v.lastOverflowLine) && v.lastOverflowLine >= 0 ? v.lastOverflowLine : null;
  const overflowText = overflow === null
    ? 'sprite overflow flag not available'
    : `sprite overflow flag ${overflow ? 'set' : 'clear'}${lastLine !== null ? ` · last overflow line ${lastLine}` : ''}`;
  const analog = smsPsgAnalogSummary(gfx.psg);
  return [
    ['Video mode', modeValue, modeDesc],
    ['R1.6 blanking', displayOn ? 'display on' : 'blanking', blankDesc],
    ['Sprite line limit', limit.value, `${limit.desc} · ${overflowText}`],
    ['PSG analog (info)', analog ? 'ℹ model values' : SMS_NA, analog
      || `PSG analog model values ${SMS_NA}: the snapshot has no psg.analog or live lowPassHz/nonlinearDac/ggVolume fields`],
  ];
}

/** Round-35 VDP latch rows (VRAM read latch, GG CRAM latch), or not available. */
function smsLatchRows(gfx) {
  const v = gfx && gfx.vdpState && typeof gfx.vdpState === 'object' ? gfx.vdpState : {};
  const readBuffer = isNum(v.readBuffer) ? v.readBuffer & 0xff : null;
  const address = isNum(v.address) ? v.address & 0xffff : null;
  const code = isNum(v.code) ? v.code : null;
  const toggle = isBool(v.toggle) ? v.toggle : null;
  const readDesc = readBuffer === null
    ? 'VRAM read latch not available from the core snapshot'
    : `VRAM read buffer $${hex2(readBuffer)} · address ${address === null ? SMS_NA : `$${hex4(address)}`} · code ${code === null ? SMS_NA : code} · toggle ${toggle === null ? SMS_NA : toggle ? 'on' : 'off'}`;
  const cram = isNum(v.ggCramLatch) ? v.ggCramLatch & 0xff : null;
  const cramDesc = cram === null
    ? 'GG CRAM latch not available from the core snapshot'
    : `Game Gear CRAM latch holds the first (even) byte $${hex2(cram)} until the odd byte arrives`;
  return [
    ['VRAM read latch', readBuffer === null ? SMS_NA : `$${hex2(readBuffer)}`, readDesc],
    ['GG CRAM latch', cram === null ? SMS_NA : `$${hex2(cram)}`, cramDesc],
  ];
}

/** Rows for the Line IRQ tab: [name, value, description]. */
export function smsLineIrqRows(gfx) {
  if (!gfx || !gfx.lineIrq) return [['Line IRQ', '—', 'no VDP state']];
  const irq = gfx.lineIrq;
  const v = gfx.vdpState || {};
  const bit = (value) => (isBool(value) ? (value ? 1 : 0) : SMS_NA);
  const countdown = isNum(v.lineIrqCountdown) ? v.lineIrqCountdown
    : isNum(irq.countdown) ? irq.countdown : null;
  const delayDots = isNum(irq.delayDots) ? irq.delayDots
    : isNum(v.lineIrqDelayDots) ? v.lineIrqDelayDots : null;
  const overflow = isBool(v.overflowFlag) ? v.overflowFlag
    : isBool(irq.overflowFlag) ? irq.overflowFlag : null;
  const collision = isBool(v.collisionFlag) ? v.collisionFlag
    : isBool(irq.collisionFlag) ? irq.collisionFlag : null;
  const lastOverflow = isNum(v.lastOverflowLine) ? v.lastOverflowLine : null;
  const pairRaw = v.collisionPair || irq.collisionPair;
  const pair = pairRaw && typeof pairRaw === 'object' ? {
    first: isNum(pairRaw.first) ? pairRaw.first : null,
    second: isNum(pairRaw.second) ? pairRaw.second : null,
    line: isNum(pairRaw.line) ? pairRaw.line : null,
    dot: isNum(pairRaw.dot) ? pairRaw.dot : null,
  } : null;
  const pairText = pair && pair.first !== null && pair.second !== null
    ? `SAT ${pair.first} → ${pair.second} · line ${pair.line ?? SMS_NA} · dot ${pair.dot ?? SMS_NA}`
    : null;
  const flagValue = (value) => (value === null ? SMS_NA : value ? 'set' : 'clear');
  const collisionValue = collision === null ? SMS_NA : collision ? (pairText ? `set · ${pairText}` : 'set') : 'clear';
  const overflowDesc = overflow === null
    ? 'sprite overflow flag not available from the core snapshot'
    : `sprite overflow flag ${overflow ? 'set' : 'clear'} · latched until status read${lastOverflow !== null && lastOverflow >= 0 ? ` · last overflow line ${lastOverflow}` : ''}`;
  const collisionDesc = collision === null
    ? 'sprite collision flag not available from the core snapshot'
    : `sprite collision flag ${collision ? 'set' : 'clear'} · latched until status read${pairText ? ` · first colliding pair ${pairText} (first and second opaque sprites in SAT order, sampled on that line/dot)` : ''} · readStatus clears both flag and pair`;
  return [
    ['Line IRQ', irq.enabled ? 'enabled' : 'disabled', `R0.4 = ${irq.enabled ? 1 : 0} · line pending ${irq.pending ? 'set' : 'clear'}${irq.pending && irq.enabled ? ' · IRQ requested' : ''}`],
    ['Line count', String(irq.lineCounter ?? SMS_NA), `down-counter ${irq.lineCounter ?? SMS_NA} · reload R10 = ${irq.reload ?? SMS_NA}${v.line !== undefined ? ` · VDP line ${v.line}, dot ${v.dot ?? SMS_NA}` : ''}`],
    ['VBlank IRQ', irq.vblankEnabled ? 'enabled' : 'disabled', `R1.5 = ${irq.vblankEnabled ? 1 : 0} · frame pending ${irq.framePending ? 'set' : 'clear'}`],
    ['IRQ line', irq.irqLine ? 'asserted' : 'idle', `${irq.irqLine ? 'INT active (Z80 IRQ)' : 'no interrupt request'} · status: frame ${irq.framePending ? 1 : 0} · line ${irq.pending ? 1 : 0} · overflow ${bit(v.overflowFlag)} · collision ${bit(v.collisionFlag)}`],
    ['IRQ delay', countdown === null ? SMS_NA : `${countdown} dots`, `${countdown === null ? `countdown ${SMS_NA}` : `countdown ${countdown} dots`} · delay ${delayDots === null ? SMS_NA : `${delayDots} dots`}${delayDots === null ? '' : ' · R56: exactly 316 master dots after the line start to linePending/INT (pinned by test)'}`],
    ['Sprite overflow', flagValue(overflow), overflowDesc],
    ['Sprite collision', collisionValue, collisionDesc],
  ];
}

/** Rows for the Scroll tab: [name, value, description]. */
export function smsScrollRows(gfx) {
  if (!gfx || !gfx.scroll) return [['Scroll', '—', 'no VDP state']];
  const s = gfx.scroll;
  const x = isNum(s.x) ? s.x & 0xff : null;
  const y = isNum(s.y) ? s.y & 0xff : null;
  const yLatch = isNum(s.yLatch) ? s.yLatch & 0xff : null;
  const nameBase = isNum(s.nameBase) ? s.nameBase & 0x3fff : null;
  const hLock = isBool(s.hScrollLock) ? s.hScrollLock : null;
  const vLock = isBool(s.vScrollLock) ? s.vScrollLock : null;
  const lockValue = (value) => (value === null ? SMS_NA : value ? 'on' : 'off');
  return [
    ['Scroll X', x === null ? SMS_NA : String(x), x === null
      ? `R8 = ${SMS_NA}`
      : `R8 = $${hex2(x)} · background shifted left by ${x} px${hLock === true ? ' · R0.6 locks top 16 lines to X = 0' : hLock === null ? ` · H-lock ${SMS_NA}` : ''}`],
    ['Scroll Y', y === null ? SMS_NA : String(y), y === null
      ? `R9 = ${SMS_NA}`
      : `R9 = $${hex2(y)} · latched at line 0 as ${yLatch === null ? SMS_NA : yLatch} (VDP uses the latched value)${vLock === true ? ' · R0.7 locks columns 192-255 to Y = 0' : vLock === null ? ` · V-lock ${SMS_NA}` : ''}`],
    ['H-scroll lock', lockValue(hLock), hLock === null
      ? `R0.6 (bit 6) ${SMS_NA}: top 16 lines use scroll X = 0`
      : 'R0.6 (bit 6): top 16 lines use scroll X = 0'],
    ['V-scroll lock', lockValue(vLock), vLock === null
      ? `R0.7 (bit 7) ${SMS_NA}: columns 192-255 use scroll Y = 0`
      : 'R0.7 (bit 7): columns 192-255 use scroll Y = 0'],
    ['Name table', nameBase === null ? SMS_NA : `$${hex4(nameBase)}`, nameBase === null
      ? `R2 base ${SMS_NA}`
      : 'R2 base · 32×28 tiles (32×24 visible) in Mode 4'],
  ];
}

/** Rows for the PSG tab: four SN76489 channels plus stereo/latch info. */
export function smsPsgRows(gfx) {
  if (!gfx || !gfx.psg) return [['PSG', '—', 'no PSG state']];
  const p = gfx.psg;
  const rows = [];
  const NA = SMS_NA;
  const signed = (v) => {
    const n = Number.isFinite(v) ? v : 0;
    return `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(2)}`;
  };
  const stereo = isNum(p.stereo) ? p.stereo & 0xff : null;
  const levels = Array.isArray(p.channelLevels) ? p.channelLevels : null;
  const routeFor = (ch) => {
    if (gfx.model !== 'gg') return { left: true, right: true };
    if (stereo === null) return { left: null, right: null };
    return { left: ((stereo >> (ch + 4)) & 1) !== 0, right: ((stereo >> ch) & 1) !== 0 };
  };
  const sideText = (ch, actual) => {
    const route = routeFor(ch);
    const levelText = (on) => {
      if (on === null) return NA;
      if (!on) return signed(0);
      return isNum(actual) ? signed(actual) : NA;
    };
    return `L ${levelText(route.left)} · R ${levelText(route.right)}`;
  };
  const attenuation = (vol) => (vol === 15 ? 'mute' : vol === 0 ? '0 dB' : `-${vol * 2} dB`);
  for (let ch = 0; ch < 3; ch++) {
    const period = p.tone && isNum(p.tone[ch]) ? p.tone[ch] & 0x3ff : null;
    const vol = p.volume && isNum(p.volume[ch]) ? p.volume[ch] & 0x0f : null;
    const level = vol === null ? null : ATTENUATION_TABLE[vol] / 32767;
    const signRaw = p.toneOutput && isNum(p.toneOutput[ch]) ? (p.toneOutput[ch] >= 0 ? 1 : -1) : null;
    const sign = signRaw === null ? null : signRaw > 0 ? '+' : '−';
    const actual = levels && isNum(levels[ch]) ? levels[ch]
      : (level !== null && signRaw !== null ? signRaw * level : null);
    const output = sign !== null && level !== null ? `${sign}${level.toFixed(2)}` : NA;
    const state = vol === null ? NA : vol < 15 ? 'on' : 'off';
    rows.push([
      `CH${ch + 1} Tone`,
      period === null ? NA : `$${hex3(period)}`,
      `period ${period === null ? NA : period} · volume ${vol === null ? NA : vol}${vol === null ? '' : ` (${attenuation(vol)})`} · output ${output} · ${state} · ${sideText(ch, actual)} · divider ${period === null ? NA : period}`,
    ]);
  }
  const noise = isNum(p.noise) ? p.noise & 0x07 : null;
  const vol4 = p.volume && isNum(p.volume[3]) ? p.volume[3] & 0x0f : null;
  const level4 = vol4 === null ? null : ATTENUATION_TABLE[vol4] / 32767;
  const sign4Raw = isNum(p.noiseOutput) ? (p.noiseOutput >= 0 ? 1 : -1) : null;
  const sign4 = sign4Raw === null ? null : sign4Raw > 0 ? '+' : '−';
  const actual4 = levels && isNum(levels[3]) ? levels[3]
    : (level4 !== null && sign4Raw !== null ? sign4Raw * level4 : null);
  const rate = noise === null ? NA : ['$10', '$20', '$40', 'tone 2'][noise & 3];
  const mode = noise === null ? NA : (noise & 4) ? 'white' : 'periodic';
  const output4 = sign4 !== null && level4 !== null ? `${sign4}${level4.toFixed(2)}` : NA;
  const state4 = vol4 === null ? NA : vol4 < 15 ? 'on' : 'off';
  const noisePhase = isNum(p.noisePhase) ? p.noisePhase : null;
  rows.push([
    'CH4 Noise',
    noise === null ? NA : `mode ${noise}`,
    `${mode} noise · shift rate ${rate} · LFSR ${isNum(p.lfsr) ? `$${hex4(p.lfsr & 0xffff)}` : NA} · volume ${vol4 === null ? NA : vol4}${vol4 === null ? '' : ` (${attenuation(vol4)})`} · output ${output4} · ${state4} · ${sideText(3, actual4)} · divider ${rate} · noise phase ${noisePhase === null ? NA : noisePhase}`,
  ]);
  const mix = p.mix && isNum(p.mix.left) && isNum(p.mix.right) ? p.mix : null;
  const mixText = mix
    ? `mix L ${signed(mix.left)} · R ${signed(mix.right)}`
    : `mix L ${NA} · R ${NA}`;
  const dac = isBool(p.nonlinearDac)
    ? (p.nonlinearDac ? 'nonlinear DAC curve' : 'linear DAC')
    : `DAC ${NA}`;
  const filter = isNum(p.lowPassHz) ? `low-pass ${p.lowPassHz} Hz` : `low-pass ${NA}`;
  const ggVolume = isNum(p.ggVolume) ? p.ggVolume & 0x0f : null;
  const ggVolumeText = ggVolume === null ? NA : `${ggVolume} (extra attenuation, 0–15)`;
  if (gfx.model === 'gg') {
    const route = [0, 1, 2, 3].map((ch) => {
      if (stereo === null) return `CH${ch + 1} ${NA}`;
      const right = (stereo >> ch) & 1;
      const left = (stereo >> (ch + 4)) & 1;
      return `CH${ch + 1} ${left && right ? 'L+R' : left ? 'L' : right ? 'R' : 'off'}`;
    }).join(' · ');
    rows.push(['Stereo', stereo === null ? NA : `$${hex2(stereo)}`, `GG port $06: ${route} · ${mixText} · ${dac} · ${filter} · GG volume ${ggVolumeText} · loudness from PSG attenuation register, $06 only switches each side on/off`]);
  } else {
    rows.push(['Stereo', 'mono', `Master System: all four channels mixed to mono · both sides equal · ${mixText} · ${dac} · ${filter} · GG volume ${ggVolumeText} · loudness from PSG attenuation register, $06 only switches each side on/off`]);
  }
  const latchCh = isNum(p.latchedChannel) ? p.latchedChannel & 3 : null;
  const latchType = isNum(p.latchedType) ? (p.latchedType & 1) !== 0 : null;
  rows.push(['Latch', latchCh === null ? NA : `ch ${latchCh + 1}`, `${latchType === null ? `register ${NA}` : latchType ? 'volume/data register selected' : 'tone/noise register selected'} · clock accumulator ${isNum(p.clockAcc) ? p.clockAcc : NA} · noise phase ${noisePhase === null ? NA : noisePhase}`]);
  const analogText = smsPsgAnalogSummary(p);
  rows.push(['Analog model', analogText ? 'ℹ model values' : NA, analogText
    || `PSG analog model values ${NA} from the core snapshot (no psg.analog / lowPassHz / nonlinearDac / ggVolume fields)`]);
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
  const state = gfx.saveState && typeof gfx.saveState === 'object' ? gfx.saveState : {};
  const coreVersion = isNum(state.coreVersion) ? state.coreVersion : 3;
  const envelopeVersion = isNum(state.envelopeVersion) ? state.envelopeVersion : 1;
  const sms35State = gfx.sms35 && typeof gfx.sms35 === 'object' ? gfx.sms35 : state.sms35;
  const sms35 = sms35State && sms35State.format === 'SMS35' && isNum(sms35State.version)
    ? `${sms35State.format} v${sms35State.version}` : SMS_NA;
  const io = gfx.io && typeof gfx.io === 'object' ? gfx.io : {};
  const ioRegion = typeof io.consoleRegion === 'string' && io.consoleRegion ? io.consoleRegion : SMS_NA;
  const biosPresent = isBool(io.biosPresent) ? (io.biosPresent ? 'yes' : 'no') : SMS_NA;
  const biosBanks = Array.isArray(io.biosBanks) && io.biosBanks.length
    ? io.biosBanks.map((value) => (isNum(value) ? String(value) : SMS_NA)).join('/')
    : SMS_NA;
  const biosWrites = isNum(io.biosWrites) ? io.biosWrites : SMS_NA;
  const biosSlotWrites = isNum(io.biosSlotWrites) ? io.biosSlotWrites : SMS_NA;
  const biosMapperWrites = isNum(io.biosMapperWrites) ? io.biosMapperWrites : SMS_NA;
  const biosDetected = isBool(io.biosWriteDetected) ? (io.biosWriteDetected ? 'yes' : 'no') : SMS_NA;
  const fm = gfx.fm && typeof gfx.fm === 'object' ? gfx.fm : null;
  const fmModel = fm && fm.model && typeof fm.model === 'object' ? fm.model : {};
  const fmEnabled = fm && isBool(fm.enabled) ? fm.enabled : null;
  let fmValue;
  let fmDesc;
  if (!fm || fmEnabled === null) {
    fmValue = SMS_NA;
    fmDesc = `YM2413 FM state ${SMS_NA}`;
  } else {
    const tStates = isNum(fmModel.tStatesPerUpdate) ? fmModel.tStatesPerUpdate : 72;
    const fmChannels = isNum(fmModel.channels) ? fmModel.channels : 9;
    const rhythmVoices = isNum(fmModel.rhythmVoices) ? fmModel.rhythmVoices : 5;
    const mixGain = isNum(fmModel.mixGain) ? fmModel.mixGain.toFixed(1) : '1.0';
    const analogKind = typeof fmModel.analogKind === 'string' ? fmModel.analogKind : 'model';
    if (!fmEnabled) {
      fmValue = 'off';
      fmDesc = `YM2413 FM add-on off (default, fmEnabled=false) · no FM object, ports $F0–$F2 behave like an SMS without FM · when on: ℹ ${analogKind} values, not hardware measurements (${fmChannels} FM channels, ${rhythmVoices} rhythm voices, one OPLL update per ${tStates} CPU T-states, no analog DAC, reconstruction filter or external FM/PSG mixer network)`;
    } else {
      const fmOn = fm.fmOn === true;
      const rhythm = fm.rhythmMode === true;
      const control = isNum(fm.audioControl) ? `$${hex2(fm.audioControl)}` : SMS_NA;
      fmValue = `${fmOn ? 'on · FM on' : 'on · FM silent'}${rhythm ? ' · rhythm mode' : ''}`;
      fmDesc = `fmEnabled=true · audio control ${control} (bit 0 FM on${fm.psgMuted === true ? ', PSG muted on Japanese SMS' : ''}) · ℹ ${analogKind} values, not hardware measurements: ${fmChannels} FM channels (18 operators), ${rhythmVoices} rhythm voices (6 melodic in rhythm mode), one OPLL update per ${tStates} CPU T-states, output sum / 8192 clamped to ±1, FM+PSG mix gain ${mixGain}, no analog DAC, reconstruction filter or external FM/PSG mixer network`;
    }
  }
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
    ['IO / BIOS', `${ioRegion} · BIOS ${biosPresent}`, `controller region ${ioRegion} · BIOS present ${biosPresent} · BIOS banks ${biosBanks} · BIOS writes ${biosWrites}/${biosSlotWrites}/${biosMapperWrites} · write detected ${biosDetected}`],
    ['Save state', `v${coreVersion} · SMS/GG`, `format ${state.format || 'polycore-sms-state'} · JSON envelope v${envelopeVersion} · core blob version ${coreVersion} · SMS and GG states are not interchangeable · state block ${sms35}`],
    ['FM (YM2413)', fmValue, fmDesc],
    ['Model limits', 'ℹ 3 notes', 'ℹ 316-dot line IRQ delay is pinned exact (R56) · post-BIOS/GG power-on registers are modelled · PSG DAC and low-pass remain open (hints, not errors)'],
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
  const base = palette === 'sprite' || palette === 'sprites' || Number(palette) === 16 ? 16 : 0;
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
