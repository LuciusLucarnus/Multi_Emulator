import test from 'node:test';
import assert from 'node:assert/strict';

import {
  smsColorRGB,
  smsRgbHex,
  smsVdpMode,
  SMS_VIDEO_MODE_NAMES,
  smsVideoModeName,
  smsSpriteLineLimit,
  smsPsgAnalogSummary,
  decodeSmsSprites,
  smsSpriteFlags,
  smsRegisterRows,
  smsVdpNamedRows,
  smsLineIrqRows,
  smsScrollRows,
  smsPsgRows,
  smsPsgStereoMeters,
  SMS_PSG_STEREO_NOTE,
  smsZ80Rows,
  smsSystemRows,
  smsPaletteGroups,
  smsColorRaw,
  smsPatternInfo,
  renderSmsPatterns,
  SMS_PATTERN_WIDTH,
  SMS_PATTERN_HEIGHT,
  SMS_PATTERN_TILES,
} from '../src/sms-graphics.js';

function mode4Fixture() {
  const vram = new Uint8Array(16384);
  vram[0x3f00] = 99; // sprite 0 Y
  vram[0x3f01] = 119; // sprite 1 Y
  vram[0x3f02] = 0xd0; // terminator
  vram[0x3f80] = 100; // sprite 0 X
  vram[0x3f81] = 0x5b; // tile $5B
  vram[0x3f82] = 60; // sprite 1 X
  vram[0x3f83] = 0x04; // tile 4
  const registers = new Uint8Array(16);
  registers[0] = 0x04; // mode 4
  registers[1] = 0x42; // display on, 16px sprites
  registers[2] = 0x0e; // name base $3800
  registers[5] = 0x7e; // SAT $3F00
  registers[6] = 0x04; // sprite patterns $2000
  registers[7] = 0x0f; // backdrop 31
  return { model: 'sms', registers, vram };
}

test('smsColorRGB decodes SMS 6-bit and GG 12-bit CRAM colours', () => {
  const cram = new Uint8Array(64);
  cram[0] = 0x00;
  cram[1] = 0x21; // %00 10 00 01: R=1, G=0, B=2
  cram[2] = 0x1f; // R=3, G=3, B=1
  assert.deepEqual(smsColorRGB(cram, 'sms', 0), [0, 0, 0]);
  assert.deepEqual(smsColorRGB(cram, 'sms', 1), [85, 0, 170]);
  assert.deepEqual(smsColorRGB(cram, 'sms', 2), [255, 255, 85]);
  assert.equal(smsRgbHex(smsColorRGB(cram, 'sms', 1)), '#5500AA');
  // Out-of-range indices wrap to 0-31.
  assert.deepEqual(smsColorRGB(cram, 'sms', 33), smsColorRGB(cram, 'sms', 1));

  const gg = new Uint8Array(64);
  gg[0] = 0x00; gg[1] = 0x00;
  gg[2] = 0x0f | (0x03 << 4); // index 1: R=F, G=3
  gg[3] = 0x07; // B=7
  assert.deepEqual(smsColorRGB(gg, 'gg', 1), [255, 51, 119]);
  assert.equal(smsRgbHex(smsColorRGB(gg, 'gg', 1)), '#FF3377');
  gg[4] = 0x21; gg[5] = 0x02; // index 2: R=1, G=2, B=2
  assert.deepEqual(smsColorRGB(gg, 'gg', 2), [17, 34, 34]);
  // Wrapping: index 32 reads colour 0.
  assert.deepEqual(smsColorRGB(gg, 'gg', 32), smsColorRGB(gg, 'gg', 0));
});

test('smsVdpMode decodes Mode 4 and the TMS modes from R0/R1', () => {
  assert.equal(smsVdpMode([0x04, 0x40]), 4);
  assert.equal(smsVdpMode([0x00, 0x08]), 3); // M3 = R1.3
  assert.equal(smsVdpMode([0x02, 0x00]), 2); // M2 = R0.1
  assert.equal(smsVdpMode([0x00, 0x10]), 1); // M1 = R1.4
  assert.equal(smsVdpMode([0x00, 0x00]), 0);
  assert.equal(smsVdpMode([0x04, 0x10]), 4, 'Mode 4 wins over M1');
  assert.equal(smsVdpMode([0x02, 0x08]), 3, 'M3 wins over M2 like systems/sms/Vdp.js');
});

test('decodeSmsSprites lists Mode 4 sprites with tile flags, zoom and early clock', () => {
  const gfx = mode4Fixture();
  const sprites = decodeSmsSprites(gfx);
  assert.equal(sprites.length, 2);
  const s0 = sprites[0];
  assert.equal(s0.index, 0);
  assert.equal(s0.mode, 4);
  assert.equal(s0.y, 99);
  assert.equal(s0.top, 100);
  assert.equal(s0.x, 100);
  assert.equal(s0.screenX, 100);
  assert.equal(s0.tile, 0x5b);
  assert.equal(s0.attr, 0x5b);
  assert.equal(s0.height, 16);
  assert.equal(s0.width, 8);
  assert.equal(s0.zoom, 1);
  assert.equal(s0.hflip, false);
  assert.equal(s0.vflip, false);
  assert.equal(s0.palette, 0);
  assert.equal(s0.priority, false);
  assert.equal(s0.color, null);
  assert.equal(s0.visible, true);
  assert.equal(smsSpriteFlags(s0), '—');
  const s1 = sprites[1];
  assert.equal(s1.index, 1);
  assert.equal(s1.y, 119);
  assert.equal(s1.x, 60);
  assert.equal(s1.tile, 4);
  assert.equal(s1.palette, 0);
  assert.equal(smsSpriteFlags(s1), '—');

  // R0.3 shifts sprites left by 8 pixels (early clock); R1.0 zooms 2x.
  const early = mode4Fixture();
  early.registers[0] |= 0x08;
  early.registers[1] |= 0x01;
  const zoomed = decodeSmsSprites(early);
  assert.equal(zoomed[0].screenX, 92);
  assert.equal(zoomed[0].zoom, 2);
  assert.equal(zoomed[0].width, 16);
  assert.equal(zoomed[0].height, 32);
  assert.equal(zoomed[0].tile, 0x5b, 'tile index is the full byte in Mode 4');
  assert.equal(smsSpriteFlags(zoomed[0]), '—');

  // Y=$D0 at index 0 means no sprites at all.
  const empty = mode4Fixture();
  empty.vram[0x3f00] = 0xd0;
  assert.deepEqual(decodeSmsSprites(empty), []);
});

test('decodeSmsSprites handles TMS modes with 32 entries, size 16 and early clock', () => {
  const vram = new Uint8Array(16384);
  const registers = new Uint8Array(16);
  registers[0] = 0x00; // Mode 0
  registers[1] = 0x42; // 16x16 sprites
  registers[5] = 0x40; // SAT at $2000
  vram[0x2000] = 50; // Y
  vram[0x2001] = 80; // X
  vram[0x2002] = 7; // pattern
  vram[0x2003] = 0x83; // early clock + colour 3
  vram[0x2004] = 0xd0; // terminator
  const sprites = decodeSmsSprites({ model: 'sms', registers, vram });
  assert.equal(sprites.length, 1);
  const s = sprites[0];
  assert.equal(s.mode, 0);
  assert.equal(s.y, 50);
  assert.equal(s.top, 51);
  assert.equal(s.x, 80);
  assert.equal(s.screenX, 48, 'early clock shifts 32 pixels left');
  assert.equal(s.tile, 7);
  assert.equal(s.color, 3);
  assert.equal(s.earlyClock, true);
  assert.equal(s.width, 16);
  assert.equal(s.height, 16);
  assert.equal(s.visible, true);
  assert.equal(smsSpriteFlags(s), 'col 3 · early clock');

  // 8x8 without early clock.
  registers[1] = 0x40;
  vram[0x2003] = 0x05;
  const small = decodeSmsSprites({ model: 'sms', registers, vram })[0];
  assert.equal(small.width, 8);
  assert.equal(small.height, 8);
  assert.equal(small.screenX, 80);
  assert.equal(small.earlyClock, false);
  assert.equal(smsSpriteFlags(small), 'col 5');
  assert.equal(smsSpriteFlags(null), '');
});

function rowsFixture() {
  const registers = new Uint8Array(16);
  registers[0] = 0x74; // Mode 4, line IRQ, hide left 8, H-scroll lock
  registers[1] = 0x60; // display on, VBlank IRQ
  registers[2] = 0x0e; // name table $3800
  registers[3] = 0x7f;
  registers[4] = 0x03;
  registers[5] = 0x7e; // SAT $3F00
  registers[6] = 0x04; // sprites $2000
  registers[7] = 0x0f; // backdrop 31
  registers[8] = 0x2a; // scroll X 42
  registers[9] = 0x10; // scroll Y 16
  registers[10] = 0x08; // line reload 8
  return {
    model: 'sms',
    vram: new Uint8Array(16384),
    cram: new Uint8Array(64),
    registers,
    mode: 4,
    satBase: 0x3f00,
    vdpState: { line: 120, dot: 50, linePending: true, framePending: false, overflowFlag: true, collisionFlag: false },
    scroll: { x: 42, y: 16, yLatch: 0, hScrollLock: true, vScrollLock: false, nameBase: 0x3800 },
    lineIrq: { enabled: true, pending: true, lineCounter: 3, reload: 8, framePending: false, vblankEnabled: true, irqLine: true },
    psg: {
      tone: [0x1f0, 0x1a3, 0x000],
      volume: [0, 2, 15, 9],
      noise: 5,
      stereo: 0x21,
      toneOutput: [1, -1, 1],
      noiseOutput: 1,
      lfsr: 0x8001,
      latchedChannel: 1,
      latchedType: 0,
      clockAcc: 7,
      lowPassHz: 8000,
      nonlinearDac: true,
      ggVolume: 0,
      analog: {
        mixing: { divisor: 4 },
        nonlinearDac: { enabled: true, curve: 'v*(1.5-0.5*v^3)' },
        lowPass: { hz: 8000, alpha: 0.6796 },
        ggVolume: { value: 0 },
      },
    },
    z80: {
      registers: {
        A: 0x12, F: 0xc7, B: 0x34, C: 0x56, D: 0x78, E: 0x9a,
        H: 0xbc, L: 0xde, PC: 0x01ca, SP: 0xdff0,
        IX: 0x1234, IY: 0x5678, I: 0x01, R: 0x7e,
      },
      flags: { s: true, z: true, h: false, pv: true, n: true, c: true },
      alt: { A: 0x01, F: 0x02, B: 0x03, C: 0x04, D: 0x05, E: 0x06, H: 0x07, L: 0x08 },
      pairs: {
        BC: 0x3456, DE: 0x789a, HL: 0xbcde, IX: 0x1234, IY: 0x5678,
        "AF'": 0x0102, "BC'": 0x0304, "DE'": 0x0506, "HL'": 0x0708,
      },
      interrupt: { im: 1, iff1: true, iff2: true, halted: true, eiDelay: false, irqLine: true, nmiPending: false },
      cycles: 418152,
    },
  };
}

test('smsRegisterRows decodes R0-R10 table bases, scroll, sprites and backdrop', () => {
  const rows = smsRegisterRows(rowsFixture());
  assert.deepEqual(rows.map((r) => r[0]), ['Mode', 'R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10', 'VRAM read latch', 'GG CRAM latch', 'Video mode', 'R1.6 blanking', 'Sprite line limit', 'PSG analog (info)']);
  assert.equal(rows[0][1], 'Mode 4');
  assert.match(rows[0][2], /display on · M4=1 M3=0 M2=0 M1=0 · 8px sprites/);
  assert.match(rows[1][2], /line IRQ enabled · hide left 8 on · H-lock on · V-lock off/);
  assert.match(rows[2][2], /display on · VBlank IRQ enabled · M1=0 M2=0 · sprite size 8px · zoom 1×/);
  assert.equal(rows[3][1], '$0E');
  assert.match(rows[3][2], /name table base \$3800/);
  assert.match(rows[4][2], /TMS colour table base \$1FC0/);
  assert.match(rows[5][2], /TMS pattern base \$1800/);
  assert.equal(rows[6][1], '$7E');
  assert.match(rows[6][2], /sprite attribute table \$3F00 · 64-entry SAT \(256 B\)/);
  assert.match(rows[7][2], /sprite pattern base \$2000/);
  assert.match(rows[8][2], /backdrop colour index 31/);
  assert.equal(rows[8][1], '$0F');
  assert.match(rows[9][2], /horizontal scroll \(42 px\)/);
  assert.match(rows[10][2], /vertical scroll \(16 px\)/);
  assert.match(rows[11][2], /line IRQ reload \(8 scanlines\)/);
  assert.equal(rows[12][1], 'not available');
  assert.match(rows[12][2], /VRAM read latch not available/);
  assert.equal(rows[13][1], 'not available');
  assert.match(rows[13][2], /GG CRAM latch not available/);
  // 16px sprites with zoom and display off.
  const r = new Uint8Array(16); r[0] = 0x04; r[1] = 0x03; r[5] = 0x7f;
  const alt = smsRegisterRows({ registers: r });
  assert.match(alt[0][2], /display off · .*16px sprites · 2× zoom/);
  assert.match(alt[6][2], /256-entry SAT \(8 KiB\)/);
  assert.deepEqual(smsRegisterRows(null), [['VDP', '—', 'no VDP state']]);
});

test('smsLineIrqRows and smsScrollRows describe IRQ sources, status and scroll locks', () => {
  const gfx = rowsFixture();
  const irq = smsLineIrqRows(gfx);
  assert.deepEqual(irq.map((r) => r[0]), ['Line IRQ', 'Line count', 'VBlank IRQ', 'IRQ line', 'IRQ delay', 'Sprite overflow', 'Sprite collision']);
  assert.equal(irq[0][1], 'enabled');
  assert.match(irq[0][2], /R0\.4 = 1 · line pending set · IRQ requested/);
  assert.equal(irq[1][1], '3');
  assert.match(irq[1][2], /down-counter 3 · reload R10 = 8 · VDP line 120, dot 50/);
  assert.equal(irq[2][1], 'enabled');
  assert.match(irq[2][2], /R1\.5 = 1 · frame pending clear/);
  assert.equal(irq[3][1], 'asserted');
  assert.match(irq[3][2], /INT active \(Z80 IRQ\) · status: frame 0 · line 1 · overflow 1 · collision 0/);
  assert.equal(irq[4][1], 'not available');
  assert.match(irq[4][2], /countdown not available · delay not available/);
  assert.equal(irq[5][1], 'set');
  assert.match(irq[5][2], /sprite overflow flag set · latched until status read/);
  assert.equal(irq[6][1], 'clear');
  assert.match(irq[6][2], /sprite collision flag clear · latched until status read/);
  gfx.lineIrq = { enabled: false, pending: false, lineCounter: 0, reload: 0, framePending: true, vblankEnabled: false, irqLine: false };
  const idle = smsLineIrqRows(gfx);
  assert.equal(idle[0][1], 'disabled');
  assert.doesNotMatch(idle[0][2], /IRQ requested/);
  assert.equal(idle[3][1], 'idle');
  assert.match(idle[3][2], /no interrupt request/);
  assert.deepEqual(smsLineIrqRows(null), [['Line IRQ', '—', 'no VDP state']]);

  const scroll = smsScrollRows(rowsFixture());
  assert.deepEqual(scroll.map((r) => r[0]), ['Scroll X', 'Scroll Y', 'H-scroll lock', 'V-scroll lock', 'Name table']);
  assert.equal(scroll[0][1], '42');
  assert.match(scroll[0][2], /R8 = \$2A · background shifted left by 42 px · R0\.6 locks top 16 lines to X = 0/);
  assert.equal(scroll[1][1], '16');
  assert.match(scroll[1][2], /R9 = \$10 · latched at line 0 as 0 \(VDP uses the latched value\)/);
  assert.equal(scroll[2][1], 'on');
  assert.equal(scroll[3][1], 'off');
  assert.equal(scroll[4][1], '$3800');
  const vlock = smsScrollRows({ scroll: { x: 1, y: 2, yLatch: 2, hScrollLock: false, vScrollLock: true, nameBase: 0x3c00 } });
  assert.match(vlock[1][2], /R0\.7 locks columns 192-255 to Y = 0/);
  assert.equal(vlock[4][1], '$3C00');
  assert.deepEqual(smsScrollRows(null), [['Scroll', '—', 'no VDP state']]);
});

test('smsPsgRows lists all four SN76489 channels, attenuation and GG stereo', () => {
  const rows = smsPsgRows(rowsFixture());
  assert.deepEqual(rows.map((r) => r[0]), ['CH1 Tone', 'CH2 Tone', 'CH3 Tone', 'CH4 Noise', 'Stereo', 'Latch', 'Analog model']);
  assert.equal(rows[0][1], '$1F0');
  assert.match(rows[0][2], /period 496 · volume 0 \(0 dB\) · output \+1\.00 · on/);
  assert.equal(rows[1][1], '$1A3');
  assert.match(rows[1][2], /period 419 · volume 2 \(-4 dB\) · output −0\.63 · on/);
  assert.equal(rows[2][1], '$000');
  assert.match(rows[2][2], /volume 15 \(mute\) · output \+0\.00 · off/);
  assert.equal(rows[3][1], 'mode 5');
  assert.match(rows[3][2], /white noise · shift rate \$20 · LFSR \$8001 · volume 9 \(-18 dB\) · output \+0\.13 · on/);
  assert.equal(rows[4][1], 'mono');
  assert.match(rows[4][2], /Master System: all four channels mixed to mono/);
  assert.equal(rows[5][1], 'ch 2');
  assert.match(rows[5][2], /tone\/noise register selected · clock accumulator 7/);

  const gg = rowsFixture();
  gg.model = 'gg';
  const ggRows = smsPsgRows(gg);
  assert.equal(ggRows[4][1], '$21');
  assert.match(ggRows[4][2], /GG port \$06: CH1 R · CH2 L · CH3 off · CH4 off/);
  // Periodic noise with tone-2 rate, full mute, volume latch selected.
  const p = gg.psg;
  p.noise = 0x03;
  p.volume = [15, 15, 15, 0];
  p.latchedChannel = 3;
  p.latchedType = 1;
  const alt = smsPsgRows(gg);
  assert.match(alt[3][2], /periodic noise · shift rate tone 2/);
  assert.match(alt[3][2], /volume 0 \(0 dB\)/);
  assert.match(alt[5][2], /volume\/data register selected/);
  assert.deepEqual(smsPsgRows(null), [['PSG', '—', 'no PSG state']]);

  // Per-channel levels and left/right routing from the adapter snapshot.
  const leveled = rowsFixture();
  leveled.model = 'gg';
  leveled.psg.stereo = 0x21; // CH1 right, CH2 left
  leveled.psg.channelLevels = [0.5, -0.4, 0, 0.2];
  leveled.psg.mix = { left: -0.2, right: 0.4 };
  leveled.psg.nonlinearDac = false;
  leveled.psg.lowPassHz = 4000;
  const lRows = smsPsgRows(leveled);
  assert.match(lRows[0][2], /L \+0\.00 · R \+0\.50/);
  assert.match(lRows[1][2], /L −0\.40 · R \+0\.00/);
  assert.match(lRows[2][2], /L \+0\.00 · R \+0\.00/);
  assert.match(lRows[3][2], /L \+0\.00 · R \+0\.00/);
  assert.match(lRows[4][2], /mix L −0\.20 · R \+0\.40 · linear DAC · low-pass 4000 Hz/);
});

test('smsSystemRows reports VDP mode, PAL/NTSC, quirks, ghosting, link, lightgun and 3D glasses', () => {
  const gfx = rowsFixture();
  gfx.region = 'pal';
  gfx.width = 256;
  gfx.height = 224;
  gfx.vdpState = { ...gfx.vdpState, activeLines: 224, linesPerFrame: 313, sms1Quirks: true, ghostStrength: 0.35, lcdGhosting: true };
  gfx.link = {
    model: 'gg', connected: true, linked: true, peerPowered: true, serialEnabled: true,
    baud: 4800, txCount: 3, rxCount: 2, txBusy: false, lastTxByte: 0xa5, lastRxByte: 0x3c,
  };
  gfx.lightgun = { x: 120, y: 80, player: 2, enabled: true };
  gfx.glasses3d = { connected: true, state: 1, leftOpen: true, rightOpen: false };
  const rows = smsSystemRows(gfx);
  assert.deepEqual(rows.map((r) => r[0]), ['VDP mode', 'PAL / NTSC', 'SMS1 quirks', 'GG ghosting', 'Link cable', 'Lightgun', '3D glasses', 'IO / BIOS', 'Save state', 'FM (YM2413)', 'Model limits']);
  assert.equal(rows[0][1], '224 lines');
  assert.match(rows[0][2], /Mode 4 · 192\/224\/240-line modes · 313 lines per frame · framebuffer 256×224/);
  assert.equal(rows[1][1], 'PAL');
  assert.match(rows[1][2], /PAL: 313 lines\/frame, 3\.546893 MHz CPU clock/);
  assert.equal(rows[2][1], 'on');
  assert.equal(rows[3][1], 'on · strength 0.35');
  assert.match(rows[3][2], /LCD ghosting on · strength 0\.35/);
  assert.equal(rows[4][1], 'connected · peer linked');
  assert.match(rows[4][2], /Gear-to-Gear 8N1 \(GG\) · 4800 baud · serial enabled · TX 3 · RX 2 · TX idle · peer powered · peer linked · last TX \$A5 · last RX \$3C/);
  assert.equal(rows[5][1], 'X 120 · Y 80 · P2');
  assert.match(rows[5][2], /light gun at \(120, 80\) player 2 · TH pulse on hit/);
  assert.equal(rows[6][1], 'on');
  assert.match(rows[6][2], /SegaScope 3-D adapter connected · shutter state 1 · left lens open/);
  assert.equal(rows[7][1], 'not available · BIOS not available');
  assert.match(rows[7][2], /BIOS writes not available\/not available\/not available/);
  assert.equal(rows[8][1], 'v3 · SMS/GG');
  assert.match(rows[8][2], /format polycore-sms-state · JSON envelope v1 · core blob version 3 · SMS and GG states are not interchangeable · state block not available/);
  assert.equal(rows[9][1], 'not available');
  assert.match(rows[9][2], /YM2413 FM state not available/);
  assert.equal(rows[10][1], 'ℹ 3 notes');
  assert.match(rows[10][2], /316-dot line IRQ delay is pinned exact \(R56\).*post-BIOS\/GG power-on registers are modelled.*PSG DAC and low-pass remain open/);

  const off = rowsFixture();
  const offRows = smsSystemRows(off);
  assert.equal(offRows[0][1], '192 lines');
  assert.equal(offRows[1][1], 'NTSC');
  assert.equal(offRows[2][1], 'off');
  assert.equal(offRows[3][1], 'off');
  assert.equal(offRows[4][1], 'disconnected');
  assert.equal(offRows[5][1], 'off');
  assert.equal(offRows[6][1], 'off');
  assert.equal(offRows[7][1], 'not available · BIOS not available');
  assert.equal(offRows[8][1], 'v3 · SMS/GG');
  assert.equal(offRows[9][1], 'not available');
  assert.equal(offRows[10][1], 'ℹ 3 notes');
  assert.deepEqual(smsSystemRows(null), [['System', '—', 'no system state']]);
});

test('round 29: SMS/GG rows show core values and say not available for missing fields', () => {
  const gfx = rowsFixture();
  gfx.model = 'gg';
  gfx.region = 'pal';
  gfx.vdpState = {
    ...gfx.vdpState,
    lineIrqCountdown: 171, lineIrqDelayDots: 316,
    lastOverflowLine: 88, ggCramLatch: 0x5a,
    readBuffer: 0x3c, address: 0x1234, code: 1, toggle: true,
  };
  gfx.lineIrq = { ...gfx.lineIrq, countdown: 171, delayDots: 316 };
  gfx.psg = {
    ...gfx.psg,
    noisePhase: 1, ggVolume: 4,
    channelLevels: [0.5, -0.4, 0, 0.2],
    channelStereo: [
      { left: false, right: true }, { left: true, right: false },
      { left: false, right: false }, { left: false, right: false },
    ],
    mix: { left: -0.2, right: 0.4 },
    nonlinearDac: false, lowPassHz: 4000,
  };
  gfx.io = {
    consoleRegion: 'jp', biosPresent: false, biosBanks: [3, 1, 2],
    biosWriteDetected: true, biosWrites: 4, biosSlotWrites: 5, biosMapperWrites: 6,
  };
  gfx.saveState = {
    format: 'polycore-sms-state', envelopeVersion: 1, coreVersion: 3,
  };
  gfx.sms35 = { format: 'SMS35', version: 1 };

  const registerRows = smsRegisterRows(gfx);
  assert.equal(registerRows[12][1], '$3C');
  assert.match(registerRows[12][2], /address \$1234 · code 1 · toggle on/);
  assert.equal(registerRows[13][1], '$5A');
  assert.match(registerRows[13][2], /CRAM latch holds the first \(even\) byte \$5A/);

  const irqRows = smsLineIrqRows(gfx);
  assert.equal(irqRows[4][1], '171 dots');
  assert.match(irqRows[4][2], /countdown 171 dots · delay 316 dots · R56: exactly 316 master dots/);
  assert.equal(irqRows[5][1], 'set');
  assert.match(irqRows[5][2], /last overflow line 88/);
  assert.equal(irqRows[6][1], 'clear');

  const scrollRows = smsScrollRows(gfx);
  assert.equal(scrollRows[2][1], 'on');
  assert.match(scrollRows[2][2], /R0\.6 \(bit 6\): top 16 lines use scroll X = 0/);
  assert.equal(scrollRows[3][1], 'off');
  assert.match(scrollRows[3][2], /R0\.7 \(bit 7\): columns 192-255 use scroll Y = 0/);

  const psgRows = smsPsgRows(gfx);
  assert.equal(psgRows[0][1], '$1F0');
  assert.match(psgRows[0][2], /period 496 · volume 0 \(0 dB\) · output \+1\.00 · on · L \+0\.00 · R \+0\.50 · divider 496/);
  assert.match(psgRows[3][2], /divider \$20 · noise phase 1/);
  assert.equal(psgRows[4][1], '$21');
  assert.match(psgRows[4][2], /mix L −0\.20 · R \+0\.40 · linear DAC · low-pass 4000 Hz · GG volume 4 \(extra attenuation, 0–15\)/);
  assert.match(psgRows[5][2], /clock accumulator 7 · noise phase 1/);

  const systemRows = smsSystemRows(gfx);
  assert.equal(systemRows[7][1], 'jp · BIOS no');
  assert.match(systemRows[7][2], /controller region jp · BIOS present no · BIOS banks 3\/1\/2 · BIOS writes 4\/5\/6 · write detected yes/);
  assert.equal(systemRows[8][1], 'v3 · SMS/GG');
  assert.match(systemRows[8][2], /state block SMS35 v1/);

  // Without those fields the helpers never invent defaults.
  const bare = rowsFixture();
  bare.model = 'gg';
  delete bare.psg.stereo;
  delete bare.psg.volume;
  delete bare.psg.tone;
  const barePsg = smsPsgRows(bare);
  assert.equal(barePsg[0][1], 'not available');
  assert.match(barePsg[0][2], /period not available · volume not available · output not available · not available/);
  assert.equal(barePsg[4][1], 'not available');
  assert.match(barePsg[4][2], /CH1 not available · CH2 not available/);
  const bareScroll = smsScrollRows({ scroll: { x: 1, y: 2, yLatch: 2, nameBase: 0x3c00 } });
  assert.equal(bareScroll[2][1], 'not available');
  assert.equal(bareScroll[3][1], 'not available');
  assert.match(bareScroll[2][2], /R0\.6 \(bit 6\) not available/);
  assert.match(bareScroll[3][2], /R0\.7 \(bit 7\) not available/);
  assert.match(bareScroll[0][2], /H-lock not available/);
});

test('smsZ80Rows shows main/alternate registers, flags and interrupt status', () => {
  const rows = smsZ80Rows(rowsFixture());
  assert.deepEqual(rows.map((r) => r[0]), ['Main regs', 'BC / DE', 'HL / IX', 'IY / PC', 'Alternate', 'Flags', 'Interrupts', 'HALT', 'I / R']);
  assert.equal(rows[0][1], 'A $12 F $C7');
  assert.match(rows[0][2], /B \$34 C \$56 · D \$78 E \$9A · H \$BC L \$DE/);
  assert.equal(rows[1][1], '$3456 $789A');
  assert.equal(rows[2][1], '$BCDE $1234');
  assert.equal(rows[3][1], '$5678 $01CA');
  assert.match(rows[3][2], /IY = \$5678 · SP = \$DFF0/);
  assert.equal(rows[4][1], "AF' $0102");
  assert.match(rows[4][2], /AF' \$0102 · BC' \$0304 · DE' \$0506 · HL' \$0708 · A'=01 F'=02/);
  assert.equal(rows[5][1], 'S1 Z1 H0');
  assert.match(rows[5][2], /S=1 Z=1 H=0 P\/V=1 N=1 C=1/);
  assert.equal(rows[6][1], 'IM 1');
  assert.match(rows[6][2], /interrupt mode 1 · IFF1 on · IFF2 on · IRQ line asserted/);
  assert.equal(rows[7][1], 'halted');
  assert.match(rows[7][2], /CPU is in HALT, waiting for IRQ\/NMI · EI delay clear · NMI pending no/);
  assert.equal(rows[8][1], '$01 / $7E');
  assert.match(rows[8][2], /interrupt vector I = \$01 · refresh register R = \$7E · cycles 418152/);

  const idle = rowsFixture();
  idle.z80.interrupt = { im: 2, iff1: false, iff2: false, halted: false, eiDelay: true, irqLine: false, nmiPending: true };
  const idleRows = smsZ80Rows(idle);
  assert.equal(idleRows[6][1], 'IM 2');
  assert.match(idleRows[6][2], /IFF1 off · IFF2 off · IRQ line idle/);
  assert.equal(idleRows[7][1], 'running');
  assert.match(idleRows[7][2], /CPU executing normally · EI delay pending · NMI pending yes/);
  assert.deepEqual(smsZ80Rows(null), [['Z80', '—', 'no CPU state']]);
  assert.equal(smsZ80Rows({ z80: null })[0][1], '—');
});

test('smsPatternInfo reports Mode 4 tiles and TMS modes as not drawn', () => {
  const info = smsPatternInfo(mode4Fixture());
  assert.equal(info.mode4, true);
  assert.equal(info.mode, 4);
  assert.equal(info.tiles, SMS_PATTERN_TILES);
  assert.equal(SMS_PATTERN_TILES, 512);
  assert.equal(info.columns, 32);
  assert.equal(info.rows, 16);
  assert.equal(info.width, SMS_PATTERN_WIDTH);
  assert.equal(info.height, SMS_PATTERN_HEIGHT);
  assert.equal(SMS_PATTERN_WIDTH, 256);
  assert.equal(SMS_PATTERN_HEIGHT, 128);
  assert.equal(info.bytesPerTile, 32);
  assert.match(info.message, /Mode 4/);

  const tms = mode4Fixture();
  tms.registers[0] = 0x00;
  tms.registers[1] = 0x10;
  const tmsInfo = smsPatternInfo(tms);
  assert.equal(tmsInfo.mode, 1);
  assert.equal(tmsInfo.mode4, false);
  assert.equal(tmsInfo.tiles, 0);
  assert.match(tmsInfo.message, /TMS mode 1/);
  assert.match(tmsInfo.message, /not drawn/);
  assert.equal(smsPatternInfo(null).mode4, false);
  assert.equal(smsPatternInfo(null).tiles, 0);
});

test('renderSmsPatterns decodes Mode 4 bitplanes, palette choice and 32x16 tile grid', () => {
  const gfx = mode4Fixture();
  const cram = new Uint8Array(64);
  cram[0] = 0x00; // black
  cram[1] = 0x03; // R=3 -> red
  cram[2] = 0x30; // B=3 -> blue
  cram[4] = 0x0c; // G=3 -> green
  cram[17] = 0x30; // sprite colour 1 -> blue
  gfx.cram = cram;
  const vram = gfx.vram;
  vram[0] = 0x80; // tile 0, row 0, plane 0: pixel x=0 colour 1
  vram[4 + 1] = 0x40; // tile 0, row 1, plane 1 bit 6 -> pixel x=1 colour 2
  vram[4 + 2] = 0x80; // tile 0, row 1, plane 2 bit 7 -> pixel x=0 colour 4
  const tile33 = 33 * 32; // grid row 1, column 1 -> pixels x=8..15, y=8..15
  vram[tile33] = 0x20; // plane 0 bit 5 -> pixel x=2 within the tile -> screen x=10

  const out = renderSmsPatterns(gfx);
  assert.ok(out instanceof Uint8ClampedArray);
  assert.equal(out.length, SMS_PATTERN_WIDTH * SMS_PATTERN_HEIGHT * 4);
  const px = (x, y) => Array.from(out.slice((y * SMS_PATTERN_WIDTH + x) * 4, (y * SMS_PATTERN_WIDTH + x) * 4 + 4));
  assert.deepEqual(px(0, 0), [255, 0, 0, 255]);
  assert.deepEqual(px(1, 0), [0, 0, 0, 255]);
  assert.deepEqual(px(0, 1), [0, 255, 0, 255]);
  assert.deepEqual(px(1, 1), [0, 0, 255, 255]);
  assert.deepEqual(px(10, 8), [255, 0, 0, 255]);
  assert.deepEqual(px(2, 8), [0, 0, 0, 255]);
  assert.deepEqual(px(255, 127), [0, 0, 0, 255]);

  const sprites = renderSmsPatterns(gfx, { palette: 'sprite' });
  const spx = (x, y) => Array.from(sprites.slice((y * SMS_PATTERN_WIDTH + x) * 4, (y * SMS_PATTERN_WIDTH + x) * 4 + 4));
  assert.deepEqual(spx(0, 0), [0, 0, 255, 255]); // cram[16 + 1]
  assert.deepEqual(spx(10, 8), [0, 0, 255, 255]);
  assert.deepEqual(spx(1, 0), [0, 0, 0, 255]); // cram[16] default black

  // TMS modes and missing snapshots return null instead of invented pixels.
  assert.equal(renderSmsPatterns({ ...gfx, mode4: false, mode: 2 }), null);
  const tms = mode4Fixture();
  tms.registers[0] = 0x00;
  tms.registers[1] = 0x08;
  assert.equal(renderSmsPatterns(tms), null);
  assert.equal(renderSmsPatterns(null), null);
});

test('smsPaletteGroups splits BG and sprite palettes with RGB hex and raw codes', () => {
  const cram = new Uint8Array(64);
  cram[0] = 0x00;
  cram[1] = 0x21; // R=1, G=2
  cram[16] = 0x03;
  cram[31] = 0x3f;
  const groups = smsPaletteGroups({ model: 'sms', cram });
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((group) => group.id), ['bg', 'sprite']);
  assert.equal(groups[0].entries.length, 16);
  assert.equal(groups[1].entries.length, 16);
  assert.match(groups[0].range, /\$00-\$0F/);
  assert.match(groups[1].range, /\$10-\$1F/);
  assert.equal(groups[0].entries[0].name, 'BG 0');
  assert.equal(groups[0].entries[0].hex, '#000000');
  assert.equal(groups[0].entries[0].raw, '$00');
  assert.equal(groups[0].entries[1].name, 'BG 1');
  assert.equal(groups[0].entries[1].index, 1);
  assert.equal(groups[0].entries[1].hex, '#5500AA');
  assert.equal(groups[0].entries[1].raw, '$21');
  assert.equal(groups[0].entries[15].index, 15);
  assert.equal(groups[1].entries[0].name, 'Sprite 0');
  assert.equal(groups[1].entries[0].index, 16);
  assert.equal(groups[1].entries[0].raw, '$03');
  assert.equal(groups[1].entries[15].name, 'Sprite 15');
  assert.equal(groups[1].entries[15].index, 31);
  assert.equal(groups[1].entries[15].raw, '$3F');

  const gg = new Uint8Array(64);
  gg[2] = 0x3f; // colour 1: R=F, G=3
  gg[3] = 0x07; // B=7
  const ggGroups = smsPaletteGroups({ model: 'gg', cram: gg });
  assert.equal(ggGroups[0].entries[1].hex, '#FF3377');
  assert.equal(ggGroups[0].entries[1].raw, '$F37');
  assert.equal(smsColorRaw(gg, 'gg', 1), '$F37');
  assert.equal(smsColorRaw(cram, 'sms', 1), '$21');
  assert.equal(smsColorRaw(cram, 'sms', 33), '$21');
  assert.deepEqual(smsPaletteGroups(null).map((group) => group.entries.length), [16, 16]);
});

test('round 51: VDP rows show video modes, R1.6 blanking, sprite line limits and PSG analog info', () => {
  assert.deepEqual(Object.keys(SMS_VIDEO_MODE_NAMES), ['0', '1', '2', '3', '4']);
  assert.equal(smsVideoModeName(0), 'Graphics I');
  assert.equal(smsVideoModeName(1), 'Text');
  assert.equal(smsVideoModeName(2), 'Graphics II');
  assert.equal(smsVideoModeName(3), 'Multicolor');
  assert.equal(smsVideoModeName(4), 'Mode 4');
  assert.equal(smsVideoModeName(9), 'not available');
  assert.equal(smsSpriteLineLimit(4).limit, 8);
  assert.equal(smsSpriteLineLimit(1).limit, 0);
  assert.equal(smsSpriteLineLimit(0).limit, 4);
  assert.equal(smsSpriteLineLimit(2).limit, 4);
  assert.equal(smsSpriteLineLimit(3).limit, 4);

  const rows = smsRegisterRows(rowsFixture());
  assert.equal(rows[14][1], 'Mode 4 (SMS/GG)');
  assert.match(rows[14][2], /M4=1 \(R0\.2\) · M3=0 \(R1\.3\) · M2=0 \(R0\.1\) · M1=0 \(R1\.4\) · SMS\/GG native/);
  assert.equal(rows[15][1], 'display on');
  assert.match(rows[15][2], /R1 bit 6 = 1 · display on: active pixels are drawn/);
  assert.equal(rows[16][1], '8 sprites per line');
  assert.match(rows[16][2], /up to 8 sprites per scanline drawn; the 9th and later set the sprite overflow flag · sprite overflow flag set/);
  assert.equal(rows[17][1], 'ℹ model values');
  assert.match(rows[17][2], /mixing = sum of four channels \/ 4/);
  assert.match(rows[17][2], /nonlinear DAC curve v\*\(1\.5-0\.5\*v\^3\) \(\|v\| ≤ 1\)/);
  assert.match(rows[17][2], /one-pole low-pass 8000 Hz \(alpha 0\.6796\)/);
  assert.match(rows[17][2], /GG extra volume 0 \(0–15\)/);
  const psgRows = smsPsgRows(rowsFixture());
  assert.equal(psgRows[6][0], 'Analog model');
  assert.equal(psgRows[6][1], 'ℹ model values');
  assert.match(psgRows[6][2], /mixing = sum of four channels \/ 4/);

  const makeRegs = (mode) => {
    const r = new Uint8Array(16);
    r[7] = 0x05;
    if (mode === 0) r[1] = 0x40;
    if (mode === 1) r[1] = 0x10;
    if (mode === 2) { r[0] = 0x02; r[1] = 0x40; }
    if (mode === 3) r[1] = 0x48;
    return r;
  };
  const modeRows = (mode) => smsRegisterRows({ registers: makeRegs(mode), vdpState: { overflowFlag: false } });
  const graphics1 = modeRows(0);
  assert.equal(graphics1[14][1], 'Graphics I (mode 0)');
  assert.match(graphics1[14][2], /TMS Graphics I: 32x24 name table/);
  assert.equal(graphics1[16][1], '4 sprites per line');
  assert.match(graphics1[16][2], /the 5th is dropped and sets the sprite overflow flag/);
  const text = modeRows(1);
  assert.equal(text[14][1], 'Text (mode 1)');
  assert.match(text[14][2], /TMS Text: 40x24 characters/);
  assert.equal(text[15][1], 'blanking');
  assert.match(text[15][2], /R1 bit 6 = 0 · blanking: every line outputs the backdrop colour \(index 21\)/);
  assert.equal(text[16][1], 'none (Text mode)');
  assert.match(text[16][2], /no sprites are drawn/);
  const graphics2 = modeRows(2);
  assert.equal(graphics2[14][1], 'Graphics II (mode 2)');
  assert.match(graphics2[14][2], /three pattern\/colour banks/);
  assert.match(graphics2[14][2], /M2=1 \(R0\.1\)/);
  assert.equal(graphics2[15][1], 'display on');
  assert.equal(graphics2[16][1], '4 sprites per line');
  const multicolor = modeRows(3);
  assert.equal(multicolor[14][1], 'Multicolor (mode 3)');
  assert.match(multicolor[14][2], /M3=1 \(R1\.3\)/);
  assert.match(multicolor[14][2], /4x4 colour blocks/);
  assert.equal(multicolor[16][1], '4 sprites per line');
  // Missing snapshot fields stay "not available" and never invent values.
  const bare = smsRegisterRows({ registers: makeRegs(0) });
  assert.match(bare[16][2], /sprite overflow flag not available/);
  assert.equal(bare[17][1], 'not available');
  assert.match(bare[17][2], /PSG analog model values not available/);
  const barePsg = smsPsgRows({ model: 'sms', psg: { tone: [0, 0, 0], volume: [0, 0, 0, 0] } });
  assert.equal(barePsg[6][1], 'not available');
  assert.match(barePsg[6][2], /PSG analog model values not available/);
  assert.equal(smsPsgAnalogSummary(null), null);
  assert.equal(smsPsgAnalogSummary({}), null);
  assert.match(smsPsgAnalogSummary({ lowPassHz: 4000, nonlinearDac: false }), /mixing = sum of four channels \/ 4 · linear DAC \(nonlinear curve off\) · one-pole low-pass 4000 Hz · GG extra volume not available/);
  assert.match(smsPsgAnalogSummary({ lowPassHz: 0, ggVolume: 4 }), /low-pass off \(0 Hz\) · GG extra volume 4 \(0–15\)/);
});

test('round 46: PSG stereo meters show L/R pairs per channel and System rows show the YM2413 FM switch', () => {
  // SMS: both sides carry the same level, even when the stale stereo byte is non-0xFF.
  const sms = rowsFixture();
  const smsInfo = smsPsgStereoMeters(sms);
  assert.equal(smsInfo.model, 'sms');
  assert.equal(smsInfo.stereo, 0x21);
  assert.equal(smsInfo.note, SMS_PSG_STEREO_NOTE);
  assert.match(smsInfo.note, /attenuation register/);
  assert.match(smsInfo.note, /\$06 only switches each side on\/off/);
  assert.equal(smsInfo.channels.length, 4);
  for (const ch of smsInfo.channels) {
    assert.equal(ch.left.route, true);
    assert.equal(ch.right.route, true);
    assert.equal(ch.left.level, ch.right.level);
    assert.equal(ch.left.percent, ch.right.percent);
    assert.equal(ch.left.text, ch.right.text);
  }
  assert.equal(smsInfo.channels[0].left.percent, 100);
  assert.equal(smsInfo.channels[0].left.active, true);
  assert.equal(smsInfo.channels[1].left.text, '−0.63');
  assert.equal(smsInfo.channels[2].left.percent, 0);
  assert.equal(smsInfo.channels[2].left.active, false);
  assert.equal(smsInfo.channels[3].right.percent, 13);

  // GG: port $06 routes each side independently; loudness still comes from the attenuation register.
  const gg = rowsFixture();
  gg.model = 'gg';
  const ggInfo = smsPsgStereoMeters(gg);
  assert.equal(ggInfo.model, 'gg');
  assert.equal(ggInfo.channels[0].left.route, false);
  assert.equal(ggInfo.channels[0].right.route, true);
  assert.equal(ggInfo.channels[0].left.percent, 0);
  assert.equal(ggInfo.channels[0].right.percent, 100);
  assert.equal(ggInfo.channels[1].left.route, true);
  assert.equal(ggInfo.channels[1].right.route, false);
  assert.equal(ggInfo.channels[1].left.percent, 63);
  assert.equal(ggInfo.channels[1].right.percent, 0);
  assert.equal(ggInfo.channels[2].left.route, false);
  assert.equal(ggInfo.channels[2].right.route, false);
  assert.equal(ggInfo.channels[3].left.percent, 0);
  assert.equal(ggInfo.channels[3].right.percent, 0);

  // Explicit core pairs win over the fallback (channel 1: left off, right +0.50).
  const engine = rowsFixture();
  engine.model = 'gg';
  engine.psg.channelStereoLevels = [{ left: 0.25, right: 0.25 }, { left: 0, right: 0.5 }, { left: 0, right: 0 }, { left: 0, right: 0 }];
  engine.psg.channelStereoGains = [{ left: 0.25, right: 0.25 }, { left: 0, right: 0.5 }, { left: 0, right: 0 }, { left: 0, right: 0 }];
  const engineInfo = smsPsgStereoMeters(engine);
  assert.equal(engineInfo.channels[0].left.percent, 25);
  assert.equal(engineInfo.channels[0].right.percent, 25);
  assert.equal(engineInfo.channels[1].left.percent, 0);
  assert.equal(engineInfo.channels[1].right.percent, 50);
  assert.equal(engineInfo.channels[1].right.text, '+0.50');

  // Missing fields stay "not available" and never invent values.
  const bare = smsPsgStereoMeters({ model: 'gg', psg: {} });
  assert.equal(bare.channels.length, 4);
  assert.equal(bare.channels[0].left.route, null);
  assert.equal(bare.channels[0].left.percent, null);
  assert.equal(bare.channels[0].left.text, 'not available');
  assert.deepEqual(smsPsgStereoMeters(null).channels, []);

  // PSG rows mention the attenuation register and port $06 switch.
  const psgRows = smsPsgRows(rowsFixture());
  assert.equal(psgRows[4][0], 'Stereo');
  assert.match(psgRows[4][2], /attenuation register/);
  assert.match(psgRows[4][2], /\$06 only switches each side on\/off/);

  // System FM row: off by default, model values called out when on, not available without fm state.
  const offGfx = rowsFixture();
  offGfx.fm = { enabled: false, present: false, model: { kind: 'model', analogKind: 'model', tStatesPerUpdate: 72, channels: 9, rhythmVoices: 5, mixGain: 1 } };
  const offRows = smsSystemRows(offGfx);
  assert.equal(offRows[9][0], 'FM (YM2413)');
  assert.equal(offRows[9][1], 'off');
  assert.match(offRows[9][2], /default, fmEnabled=false/);
  assert.match(offRows[9][2], /72 CPU T-states/);
  assert.match(offRows[9][2], /no analog DAC/);

  const onGfx = rowsFixture();
  onGfx.fm = {
    enabled: true, present: true, audioControl: 3, fmOn: true, psgMuted: false, rhythmMode: true,
    channels: [1, 2, 3, 0, 0, 0, 0, 0, 0, 4, 5, 6, 7, 8],
    model: { kind: 'model', analogKind: 'model', tStatesPerUpdate: 72, channels: 9, rhythmVoices: 5, mixGain: 1 },
  };
  const onRows = smsSystemRows(onGfx);
  assert.equal(onRows[9][1], 'on · FM on · rhythm mode');
  assert.match(onRows[9][2], /fmEnabled=true · audio control \$03 \(bit 0 FM on\)/);
  assert.match(onRows[9][2], /ℹ model values, not hardware measurements: 9 FM channels \(18 operators\), 5 rhythm voices/);
  assert.match(onRows[9][2], /one OPLL update per 72 CPU T-states/);
  assert.match(onRows[9][2], /output sum \/ 8192 clamped to ±1, FM\+PSG mix gain 1\.0/);
  assert.match(onRows[9][2], /no analog DAC, reconstruction filter or external FM\/PSG mixer network/);
});


test('round 48: smsVdpNamedRows names TMS9918/SMS VDP registers, backdrop RGB, interrupts and unused bits', () => {
  const regs = Uint8Array.from([0x14, 0x63, 0x0e, 0xff, 0xfb, 0x7e, 0x07, 0xaf, 0x00, 0x00, 8]);
  const cram = Uint8Array.from({ length: 64 }, (_, i) => i & 0x3f);
  const gfx = { registers: regs, cram, model: 'sms', vdpState: { linePending: true, framePending: false } };
  const rows = Object.fromEntries(smsVdpNamedRows(gfx).map((row) => [row[0], row]));
  assert.equal(rows['Video mode'][1], 'Mode 4 (SMS/GG)');
  assert.match(rows['Video mode'][2], /M4=1 \(R0\.2\) · M3=0 \(R1\.3\) · M2=0 \(R0\.1\) · M1=0 \(R1\.4\)/);
  assert.equal(rows['Display'][1], 'on');
  assert.equal(rows['Name table base (R2)'][1], '$3800');
  assert.equal(rows['Color table base (R3)'][1], '$3FC0');
  assert.match(rows['Color table base (R3)'][2], /R3 is unused in Mode 4/);
  assert.equal(rows['Pattern generator base (R4)'][1], '$1800');
  assert.equal(rows['Sprite attribute base (R5)'][1], '$3F00');
  assert.match(rows['Sprite attribute base (R5)'][2], /64\/256-entry SAT/);
  assert.equal(rows['Sprite pattern base (R6)'][1], '$2000');
  assert.match(rows['Backdrop color (R7)'][1], /^index 31 · #[0-9A-F]{6}$/);
  assert.match(rows['Backdrop color (R7)'][2], /CRAM index 31 · live CRAM #[0-9A-F]{6}/);
  assert.equal(rows['Sprite size (R1.1)'][1], '16 px');
  assert.equal(rows['Sprite zoom (R1.0)'][1], '2× (doubled)');
  assert.match(rows['VBlank interrupt (R1.5)'][1], /^enabled · pending clear$/);
  assert.match(rows['Line interrupt (R0.4)'][1], /^enabled · pending set · reload 8$/);
  assert.match(rows['Line interrupt (R0.4)'][2], /line pending set \(latched until status read\)/);
  assert.match(rows['Unused bits'][1], /R3 \$FF \(bit 0, bit 1, bit 2, bit 3, bit 4, bit 5, bit 6, bit 7\)/);
  assert.match(rows['Unused bits'][1], /R7 \$AF \(bit 5, bit 7\)/);
  assert.doesNotMatch(rows['Unused bits'][1], /R5 /);

  const noCram = Object.fromEntries(smsVdpNamedRows({ registers: regs }).map((row) => [row[0], row]));
  assert.match(noCram['Backdrop color (R7)'][1], /RGB not available/);
  const tms = Uint8Array.from([0x03, 0x60, 0x0e, 0x80, 0x03, 0x36, 0x07, 0xf5, 0, 0, 0]);
  const tmsRows = Object.fromEntries(smsVdpNamedRows({
    registers: tms, vdpState: { framePending: true, linePending: true },
  }).map((row) => [row[0], row]));
  assert.equal(tmsRows['Video mode'][1], 'Graphics II (TMS mode 2)');
  assert.equal(tmsRows['Display'][1], 'on');
  assert.equal(tmsRows['Name table base (R2)'][1], '$3800');
  assert.equal(tmsRows['Color table base (R3)'][1], '$2000');
  assert.equal(tmsRows['Pattern generator base (R4)'][1], '$1800');
  assert.equal(tmsRows['Sprite attribute base (R5)'][1], '$1B00');
  assert.equal(tmsRows['Sprite pattern base (R6)'][1], '$3800');
  assert.equal(tmsRows['Sprite size (R1.1)'][1], '8 px');
  assert.equal(tmsRows['Sprite zoom (R1.0)'][1], '1× (normal)');
  assert.match(tmsRows['VBlank interrupt (R1.5)'][1], /^enabled · pending set$/);
  assert.match(tmsRows['Line interrupt (R0.4)'][1], /^disabled · pending set/);
  assert.match(tmsRows['Unused bits'][1], /^R0 \$03 \(bit 0\) · /);
  assert.match(tmsRows['Unused bits'][1], /R7 \$F5 \(bit 4, bit 5, bit 6, bit 7\)/);
  assert.deepEqual(smsVdpNamedRows(null), [['VDP', '—', 'no VDP state']]);
});
