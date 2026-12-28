// @ts-check
// Pure helpers for the Game Boy / Game Boy Color graphics views in the
// debugger: tilemap with scroll/window overlay, pattern tables ($8000/$8800),
// OAM decode, palette colours and LCD register decode. No DOM access here so
// the logic runs under Node's test runner.

export const GB_TILEMAP_WIDTH = 256; // 32 x 32 tiles of 8x8 pixels
export const GB_TILEMAP_HEIGHT = 256;
export const GB_PATTERN_SIZE = 128; // 16 x 16 tiles = 256 tiles
export const GB_SCREEN_WIDTH = 160;
export const GB_SCREEN_HEIGHT = 144;

export const GB_VIEWPORT_COLOR = [0, 229, 255]; // cyan scroll/window outline
export const GB_VIEWPORT_SHADOW = [0, 0, 0];

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

/**
 * Rows for the debugger's GB Serial tab: [name, value, description].
 * `serial` is the side-effect-free block from getGraphicsSnapshot()
 * (sb, sc, bitsLeft, shiftOut, timer, transferring, internalClock,
 * externalClock, linked).
 */
export function gbSerialRows(serial) {
  if (!serial) return [['Serial', '—', 'no serial state']];
  const active = !!serial.transferring;
  const clock = serial.internalClock ? 'internal clock' : serial.externalClock ? 'external clock' : (serial.sc & 1 ? 'internal clock' : 'external clock');
  const transferText = active
    ? `${serial.bitsLeft} bits left · shift out $${hex2(serial.shiftOut ?? 0)} · next bit in ${serial.timer ?? 0} cycles`
    : 'no 8-bit transfer in progress';
  return [
    ['SB', `$${hex2(serial.sb ?? 0)}`, 'serial data: shift register / last received byte'],
    ['SC', `$${hex2(serial.sc ?? 0)}`, `bit 7 ${serial.sc & 0x80 ? 'set' : 'clear'} · ${clock} selected · ${(serial.scStored ?? 0) & 0x02 ? 'CGB fast clock' : 'normal 8192 Hz clock'}`],
    ['Transfer', active ? 'running' : 'idle', transferText],
    ['Link', serial.linked ? 'linked' : 'not linked', serial.linked ? 'partner core coupled (bit-for-bit full duplex)' : 'no partner core coupled'],
  ];
}

/**
 * Rows for the debugger's GB Audio tab: [name, value, description].
 * `audio` is the side-effect-free APU block from getGraphicsSnapshot()
 * (powered, nr52, nr50, nr51, channels[4]).
 */
/** Rows for the CGB PCM12/PCM34 taps and the audible output level. */
export function gbPcmRows(pcm, cgb, output) {
  const rows = [];
  if (cgb) {
    const pcm12 = (pcm && pcm.pcm12 !== undefined ? pcm.pcm12 : 0xff) & 0xff;
    const pcm34 = (pcm && pcm.pcm34 !== undefined ? pcm.pcm34 : 0xff) & 0xff;
    rows.push(['PCM12', `$${hex2(pcm12)}`, `FF76 read-only CGB direct taps: CH2 $${hex2(pcm12 >> 4)} / CH1 $${hex2(pcm12 & 0x0f)} · independent of NR50/NR51`]);
    rows.push(['PCM34', `$${hex2(pcm34)}`, `FF77 read-only CGB direct taps: CH4 $${hex2(pcm34 >> 4)} / CH3 $${hex2(pcm34 & 0x0f)} · independent of NR50/NR51`]);
  } else {
    rows.push(['PCM12/34', '$FF', 'DMG: the CGB PCM12/PCM34 taps are not present and read $FF']);
  }
  if (output && typeof output === 'object') {
    const peak = Math.max(0, Math.min(1, Number(output.lastPeak) || 0));
    const rms = Math.max(0, Math.min(1, Number(output.lastRms) || 0));
    const pending = Math.max(0, Math.floor(Number(output.pendingFrames) || 0));
    const peakPct = Math.round(peak * 100);
    const rmsPct = Math.round(rms * 100);
    rows.push([
      'Audio output',
      `Peak ${peakPct}% · RMS ${rmsPct}%`,
      `${peak > 0.001 ? 'audible signal' : 'silent'} · last drained host block · ${pending} sample frame(s) queued · CGB PCM/DAC mixed to the host output`,
    ]);
  }
  return rows;
}

export function gbAudioRows(audio, extra = null) {
  if (!audio) return [['Audio', '—', 'no APU state']];
  const active = Array.isArray(audio.channels) ? audio.channels : [false, false, false, false];
  const names = [0, 1, 2, 3].filter((i) => active[i]).map((i) => `CH${i + 1}`);
  const nr50 = audio.nr50 ?? 0;
  const nr51 = audio.nr51 ?? 0;
  const channels = [0, 1, 2, 3].map((i) => `CH${i + 1} ${active[i] ? 'on' : 'off'}`).join(' · ');
  const pan = [0, 1, 2, 3].map((i) => {
    const left = (nr51 >> (4 + i)) & 1;
    const right = (nr51 >> i) & 1;
    const route = left && right ? 'L+R' : left ? 'L' : right ? 'R' : 'off';
    return `CH${i + 1} ${route}`;
  }).join(' · ');
  const rows = [
    ['NR52', `$${hex2(audio.nr52 ?? 0)}`, `APU ${audio.powered ? 'on' : 'off'} · ${channels}`],
    ['Channels', names.length ? names.join(' ') : '—', names.length ? `${names.join(', ')} active` : 'no channel active'],
    ['NR50', `$${hex2(nr50)}`, `master volume left ${(nr50 >> 4) & 7} · right ${nr50 & 7}`],
    ['NR51', `$${hex2(nr51)}`, `panning: ${pan}`],
  ];
  if (extra && typeof extra === 'object' && ('pcm' in extra || 'audioOutput' in extra || 'cgb' in extra)) {
    rows.push(...gbPcmRows(extra.pcm, !!extra.cgb, extra.audioOutput));
  }
  return rows;
}

/**
 * Rows for the LCD tab's PPU pipeline section: [name, value, description].
 * `ppuTiming` comes from getGraphicsSnapshot() (round-7 BG/OBJ pixel FIFOs,
 * fetcher latches, mode 3 timing and LCD off/on quirk flags).
 */
export function gbPpuTimingRows(gfx) {
  const t = gfx && gfx.ppuTiming;
  if (!t) return [['PPU pipeline', '—', 'no PPU pipeline state']];
  const FETCH_STEPS = ['tile', 'low', 'high', 'sleep', 'push wait'];
  const fetch = FETCH_STEPS[t.bgFetcherStep] ?? `step ${t.bgFetcherStep}`;
  const quirks = [];
  if (t.lcdFirstFrame) quirks.push('first frame after LCD on');
  if (t.lcdOffGlitch) quirks.push('off glitch');
  if (t.lcdOffHeld) quirks.push('last frame held');
  if (t.dmgGlitchFrame) quirks.push('DMG glitch frame');
  if (t.dmgOffMidframe) quirks.push('off mid-frame');
  return [
    ['PPU FIFO', `${t.bgFifoCount} / ${t.objFifoCount}`, `BG FIFO ${t.bgFifoCount}/16 (head ${t.bgFifoHead}${t.bgDiscard ? `, discard ${t.bgDiscard}` : ''}) · OBJ FIFO ${t.objFifoCount}/16 · ${t.spritePendingValid} sprite(s) pending`],
    ['Fetcher', `step ${t.bgFetcherStep}`, `step ${t.bgFetcherStep} (${fetch}) · timer ${t.bgFetcherTimer} dots · tile $${hex2(t.fetchTile)} · attr $${hex2(t.fetchAttr)} · bank ${t.fetchBank} · pixel ${t.fetchOffset}${t.windowStarted ? ` · window started (pixel ${t.winFetchOffset})` : ''}`],
    ['Mode 3', `${t.mode3Length} dots`, `pixel x ${t.pixelX} · first dot ${t.firstPixelDot} · stall ${t.stallDots} dots · ${t.lineSpriteCount} sprite(s) this line · ${t.spriteFetchCount} fetched${t.lastSpriteFetchOam !== 0xff ? ` (last OAM #${t.lastSpriteFetchOam})` : ''} · window line ${t.windowLineCounted ? 'counted' : 'pending'}`],
    ['Quirks', quirks.length ? 'flagged' : 'none', `${quirks.length ? quirks.join(' · ') : 'no LCD quirk active'} · LCD off dots ${t.lcdOffDots} · LCD first frame ${t.lcdFirstFrame ? 'yes' : 'no'} · DMG glitch frame ${t.dmgGlitchFrame ? 'yes' : 'no'}`],
  ];
}

/**
 * Rows for the debugger's GB System tab: [name, value, description].
 * Combines ROM info (mapper incl. MBC1M/round-9/MBC6, save-state version,
 * rumble), KEY1 double-speed state, boot ROM (FF50), OAM/HDMA/GDMA registers
 * and the round-8/9/10 blocks (SGB PAL set/attributes/MASK_EN, GBC IR port
 * FF56, HuC1/HuC3 IR, MBC6 flash flags, MBC7 sensor/EEPROM, Camera
 * capture/registers/mock image) from getGraphicsSnapshot().
 */
export function gbSystemRows(gfx) {
  if (!gfx) return [['System', '—', 'no state']];
  const rom = gfx.rom || {};
  const mapper = rom.mapper || { id: 'unknown', name: 'Unknown' };
  const k = gfx.key1 || { value: 0xff, currentSpeed: false, prepare: false, cgb: !!gfx.cgb };
  const d = gfx.dma;
  const b = gfx.boot;
  const ramText = Number.isFinite(rom.ramSize)
    ? (rom.ramSize >= 1024 ? `${rom.ramSize / 1024} KiB` : `${rom.ramSize} B`)
    : '—';
  const flags = [];
  if (typeof rom.cartType === 'number') flags.push(`cart $${hex2(rom.cartType)}`);
  if (typeof rom.cgbFlag === 'number') flags.push(`CGB flag $${hex2(rom.cgbFlag)}`);
  flags.push(`${rom.romBanks ?? '?'} ROM banks`);
  flags.push(`${ramText} RAM`);
  if (rom.battery) flags.push('battery');
  if (rom.rtc) flags.push('RTC');
  if (rom.mbc1Multicart) flags.push('multicart (MBC1M layout)');

  const rum = gfx.rumble || null;
  const rumbleActive = rum ? !!rum.active : !!rom.rumbleActive;
  const rumbleMotor = rum && (rum.mbc5 || rum.mbc7)
    ? (rum.mbc7 ? 'MBC7 (0x4000 bit 3)' : 'MBC5 (RAM-bank bit 3)')
    : (mapper.id === 'mbc5' ? 'MBC5 (RAM-bank bit 3)' : mapper.id === 'mbc7' ? 'MBC7 (0x4000 bit 3)' : null);
  const hasRumble = !!(rom.rumble || rumbleMotor);
  const rumbleText = rumbleActive ? 'on' : (hasRumble ? 'off' : 'n/a');
  const rumbleDesc = `Rumble output · ${rumbleMotor ? `${rumbleMotor} · ` : ''}header rumble bit ${rom.rumble ? 'set' : 'clear'} · ${rumbleActive ? 'motor on' : hasRumble ? 'motor off' : 'cartridge has no rumble motor'}`;
  const keyDesc = k.cgb
    ? `${k.currentSpeed ? 'double speed (KEY1.7 = 1)' : 'normal speed (KEY1.7 = 0)'} · prepare ${k.prepare ? 'armed' : 'clear'}`
    : 'DMG: KEY1 reads $FF';
  const stateVersion = Number.isFinite(gfx.version) ? gfx.version : 5;
  const doubleSpeed = !!(k.currentSpeed || gfx.doubleSpeed);
  const colorCorrection = gfx.colorCorrection === true;
  const rows = [
    ['Mapper', mapper.name, `ROM info · id ${mapper.id} · ${flags.join(' · ')}`],
    ['Save state', `v${stateVersion} · PGB1`, `format ${gfx.format || 'pgb5'} · core blob version ${stateVersion} · JSON envelope v${stateVersion} · legacy v1–v4 blobs are converted on load`],
    ['Speed', doubleSpeed ? 'Double Speed' : 'Normal Speed', k.cgb
      ? `CGB double-speed mode ${doubleSpeed ? 'active (CGB 2×)' : 'inactive'} · KEY1.7 = ${doubleSpeed ? 1 : 0}`
      : 'DMG has no double-speed mode'],
    ['Color correction', colorCorrection ? 'on' : 'off', 'GBC LCD color correction (R\'=(26R+4G+2B)>>5, G\'=(24G+8B)>>5, B\'=(16G+16B)>>5) · host option, standard off, not part of save states'],
    ['Rumble', rumbleText, rumbleDesc],
    ['KEY1', `$${hex2(k.value)}`, keyDesc],
  ];
  if (b) {
    rows.push(['Boot ROM', b.mapped ? 'mapped' : 'unmapped', `FF50 $${hex2(b.ff50)} · ${b.mapped ? `${b.cgbActive ? 'CGB' : 'DMG'} boot ROM visible at $0000-$00FF` : 'boot ROM unmapped after FF50 write'}`]);
  }
  const mbc6 = gfx.mbc6;
  if (mbc6 && mbc6.present) {
    const MBC6_MODES = ['array', 'ID', 'status', 'hidden read', 'program', 'hidden program'];
    const modeText = MBC6_MODES[mbc6.mode & 7] ?? `$${hex2(mbc6.mode ?? 0)}`;
    rows.push(
      ['MBC6 flash',
        `flash ${mbc6.flashEnabled ? 'on' : 'off'} · write ${mbc6.flashWriteEnabled ? 'on' : 'off'} · sector 0 ${mbc6.sector0Protected ? 'protected' : 'unprotected'}`,
        'MBC6 flash windows (1 MiB, ROM/Flash select) · enable 0x0C00 · write /WP 0x1000 · sector 0 protect (debug word [10] bits 12–14)'],
      ['MBC6 flash op',
        `${mbc6.busy ? `busy · ${mbc6.remaining ?? 0} M-cycles left` : 'idle'} · timeout ${mbc6.timeout ? 'set' : 'clear'}`,
        `mode ${modeText} · pending op ${mbc6.pendingOp ?? 0} (0 none, 1 page, 2 sector, 3 chip, 4 hidden page, 5 hidden erase) · DQ6/DQ2 toggle phase ${mbc6.togglePhase ?? 0}`],
    );
  }

  const rtc = gfx.rtc;
  if (rtc && rtc.present) {
    const r = rtc.registers || [];
    const day = (((r[4] ?? 0) & 1) << 8) | (r[3] ?? 0);
    rows.push([
      'MBC3 RTC',
      `live ${rtc.liveSeconds ?? 0}s · day ${day}${rtc.halted ? ' · halted' : ''}${rtc.carry ? ' · carry' : ''}`,
      `latched S/M/H/DL/DH $${hex2(r[0] ?? 0)} $${hex2(r[1] ?? 0)} $${hex2(r[2] ?? 0)} $${hex2(r[3] ?? 0)} $${hex2(r[4] ?? 0)} · halt ${rtc.halted ? 'on' : 'off'} · carry ${rtc.carry ? 'on' : 'off'} · shadow updates on 0x6000 bit-0 rising edge`,
    ]);
  }

  const sgb = gfx.sgb;
  if (sgb && (sgb.hardware || sgb.active)) {
    const MASK_MODES = ['0 · colour mode', '1 · freeze', '2 · black', '3 · colour 0'];
    const palettes = Array.isArray(sgb.palettes) ? sgb.palettes : [];
    const attr = sgb.attributes || new Uint8Array(20 * 18);
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < attr.length; i++) counts[attr[i] & 3]++;
    const palText = palettes.map((p, i) => `P${i} ${p.map((c) => hex4(c)).join(' ')}`).join(' · ');
    const row0 = Array.from(attr.slice(0, 20)).join('');
    const commands = sgb.commandCount ?? 0;
    rows.push(
      ['SGB', sgb.active ? 'active' : 'standby', `hardware ${sgb.hardware ? 'on' : 'off'} · ${commands} command${commands === 1 ? '' : 's'} · last $${hex2(sgb.lastCommand ?? 0)} · sound $${hex4((sgb.sound ?? 0) >>> 16)}${hex4(sgb.sound ?? 0)}`],
      ['SGB PAL', `${palettes.length} × 4 colours`, `PAL set (BGR555) · ${palText || '—'}`],
      ['SGB ATTR', `20×18 · P0 ${counts[0]} P1 ${counts[1]} P2 ${counts[2]} P3 ${counts[3]}`, `tile attribute map (palette 0-3 per 8×8 tile) · row 0: ${row0}`],
      ['SGB MASK_EN', MASK_MODES[sgb.maskMode & 3] ?? `$${hex2(sgb.maskMode ?? 0)}`, 'MASK_EN 0 colour / 1 freeze last frame / 2 black / 3 colour 0'],
    );
  } else if (sgb) {
    rows.push(['SGB', 'off', 'hardware off · no SGB commands (adapter option sgb: true, DMG-based, requires a DMG boot ROM handshake)']);
  }

  const ir = gfx.ir;
  if (ir) {
    rows.push(['IR port (FF56)', `sender ${ir.ledOn ? 'on' : 'off'} · receiver ${ir.receivingLight ? 'light' : 'dark'}`, 'GBC infrared · sender = RP bit 0 (LED), receiver = latched incoming light (FF56 bit 1) · CGB only, $FF on DMG']);
    if (ir.huc1 && (mapper.id === 'huc1' || ir.huc1.mode || ir.huc1.led || ir.huc1.light)) {
      rows.push(['HuC1 IR', `mode ${ir.huc1.mode ? 'IR' : 'RAM'} · LED ${ir.huc1.led ? 'on' : 'off'} · light ${ir.huc1.light ? 'yes' : 'no'}`, 'HuC1 IR stub in the $A000-$BFFF window (low nibble $0E enables IR, $0A returns to RAM)']);
    }
    if (ir.huc3 && (mapper.id === 'huc3' || ir.huc3.mode || ir.huc3.led || ir.huc3.light)) {
      rows.push(['HuC3 IR', `mode ${ir.huc3.mode ? 'IR' : 'RAM'} · LED ${ir.huc3.led ? 'on' : 'off'} · light ${ir.huc3.light ? 'yes' : 'no'}`, 'HuC3 IR stub (mode register $0E, $C0 | light, write bit 0 = LED)']);
    }
  }

  if (gfx.mbc7 && gfx.mbc7.present) {
    const m = gfx.mbc7;
    const ee = m.eeprom || new Uint8Array(0);
    const words = [];
    for (let i = 0; i + 1 < ee.length; i += 2) {
      const word = ee[i] | (ee[i + 1] << 8);
      if (word !== 0) words.push(`w${i >> 1}=$${hex4(word)}`);
    }
    rows.push(
      ['MBC7 sensor', `X $${hex4(m.accelX ?? 0)} · Y $${hex4(m.accelY ?? 0)}`, `accelerometer X/Y (16-bit raw, neutral $81D0) · ${m.latched ? 'latched' : 'not latched'} · latch on register 1 = $AA, clear on $55`],
      ['MBC7 EEPROM', `${m.eepromSize ?? ee.length} bytes · EWEN ${m.eepromEwen ? 'on' : 'off'}`, `93C56 128×16 bit (256-byte view) · ${words.length ? `${words.length} non-zero word${words.length === 1 ? '' : 's'}: ${words.slice(0, 4).join(' ')}${words.length > 4 ? ' …' : ''}` : 'all words $0000'}`],
    );
  }

  if (gfx.camera && gfx.camera.present) {
    const cam = gfx.camera;
    const regs = cam.registers || new Uint8Array(0);
    const exposure = ((regs[2] ?? 0) << 8) | (regs[3] ?? 0);
    let imageDesc = 'no capture yet (mock image is taken when a capture finishes)';
    if (cam.image) {
      const hist = [0, 0, 0, 0];
      for (let i = 0; i < cam.image.length; i++) hist[cam.image[i] & 3]++;
      imageDesc = `last capture mock · 4 levels · histogram 0:${hist[0]} 1:${hist[1]} 2:${hist[2]} 3:${hist[3]}`;
    }
    rows.push(
      ['Camera', `capture ${cam.busy ? 'busy' : 'idle'} · ${cam.remaining ?? 0}/${cam.total ?? 0}`, `regs ${cam.regsSelected ? 'selected ($A000-$BFFF)' : 'deselected (SRAM)'} · frame #${cam.frameIndex ?? 0} · rejections ${cam.rejections ?? 0}${cam.lastRejected ? ` (last $${hex2(cam.lastRejected)})` : ''}`],
      ['Camera frame', `#${cam.frameIndex ?? 0}`, `per-frame noise seed counter · next capture uses frame #${cam.frameIndex ?? 0} · exposure-dependent dark current + read/dark noise`],
      ['Camera regs', `reg0 $${hex2(regs[0] ?? 0)} · exp $${hex4(exposure)}`, `reg1 $${hex2(regs[1] ?? 0)} (invert ${(regs[1] ?? 0) & 0x80 ? 'on' : 'off'}) · exposure $${hex4(exposure)} · capture ${(regs[0] ?? 0) & 1 ? 'start' : 'stop'} · invert ${(regs[0] ?? 0) & 2 ? 'on' : 'off'} · regs ${regs.length ? Array.from(regs.slice(0, 8)).map((v) => hex2(v)).join(' ') : '—'}`],
      ['Camera mock image', cam.image ? `${cam.imageWidth ?? 128}×${cam.imageHeight ?? 112} · 4 levels` : 'none', imageDesc],
    );
  }

  if (d) {
    rows.push(
      ['OAM DMA', d.oamActive ? 'running' : 'idle', `FF46 source $${hex2(d.oamSource)}00 · index ${d.oamIndex}/160 · ${d.oamRemaining} bytes left · start delay ${d.oamDelay}`],
      ['HDMA1-2', `$${hex2(d.hdma1)} $${hex2(d.hdma2)}`, `source $${hex4(d.hdmaSource)}`],
      ['HDMA3-4', `$${hex2(d.hdma3)} $${hex2(d.hdma4)}`, `dest $${hex4(d.hdmaDest)} (VRAM)`],
      ['HDMA5', `$${hex2(d.hdma5)}`, `${d.hdmaActive ? (d.hdmaGdma ? 'GDMA active' : 'HBlank HDMA active') : 'inactive'} · ${d.hdmaActive ? `${(d.hdmaBlocks & 0x7f) + 1} block(s) left` : 'bit 7 = 1 (ready)'} · busy ${d.hdmaBusy ? 'yes' : 'no'} · start delay ${d.hdmaStartDelay}`],
      ['GDMA', d.hdmaActive && d.hdmaGdma ? 'active' : 'idle', `block byte ${d.hdmaBlockPos}/16 · per-dot transfer · dot phase ${d.hdmaDotAccum} · pause ${d.hdmaPause}`],
    );
  }
  return rows;
}

/**
 * Convert a 128×112 Game Boy Camera mock image (pixel levels 0..3, row-major)
 * into RGBA pixels for the debugger preview: level 0 = lightest, 3 = darkest.
 */
export function gbCameraPixels(image, width = 128, height = 112) {
  const out = new Uint8ClampedArray(width * height * 4);
  const shades = [255, 170, 85, 0];
  const count = Math.min(image ? image.length : 0, width * height);
  for (let i = 0; i < count; i++) {
    const v = shades[(image[i] ?? 0) & 3];
    const o = i * 4;
    out[o] = v;
    out[o + 1] = v;
    out[o + 2] = v;
    out[o + 3] = 255;
  }
  return out;
}

/** RGB555 (two little-endian bytes) -> [r, g, b], matching the GB core. */
export function rgb555ToRgb(lo, hi) {
  const value = ((lo ?? 0) | ((hi ?? 0) << 8)) & 0x7fff;
  const r = value & 0x1f;
  const g = (value >> 5) & 0x1f;
  const b = (value >> 10) & 0x1f;
  return [(r << 3) | (r >> 2), (g << 3) | (g >> 2), (b << 3) | (b >> 2)];
}

/** VRAM offset (inside one 8 KB bank) of tile `tile` for a tile-data mode. */
export function gbTileDataOffset(lcdc, tile) {
  const index = tile & 0xff;
  if (lcdc & 0x10) return index * 16; // $8000: unsigned 0..255
  const signed = index < 128 ? index : index - 256; // $8800: signed -128..127
  return 0x1000 + signed * 16;
}

/** VRAM map base offset ($1800 or $1C00) for the BG or window map. */
export function gbMapBase(lcdc, map = 'bg') {
  const bit = map === 'win' ? 0x40 : 0x08;
  return lcdc & bit ? 0x1c00 : 0x1800;
}

/**
 * Four [r, g, b] colours for one palette, indexed by 2-bit pixel value.
 * DMG: BGP (background) or OBP0/OBP1 (sprites, palette 0/1) mapped to the
 * four DMG shades. CGB: BG palette 0..7 or OBJ palette 0..7 from palette RAM.
 */
export function gbPaletteColors(gfx, kind = 'bg', palette = 0) {
  const regs = gfx.registers ?? {};
  if (!gfx.cgb) {
    const reg = kind === 'obj' ? (palette ? regs.obp1 : regs.obp0) : regs.bgp;
    const value = reg ?? 0;
    return [0, 1, 2, 3].map((ci) => gfx.dmgColors[(value >> (ci * 2)) & 3] ?? [0, 0, 0]);
  }
  const cram = (kind === 'obj' ? gfx.objCram : gfx.bgCram) ?? new Uint8Array(64);
  const base = (palette & 7) * 8;
  return [0, 1, 2, 3].map((ci) => rgb555ToRgb(cram[base + ci * 2], cram[base + ci * 2 + 1]));
}

/** Decode LCDC into named display settings. */
export function decodeLcdc(lcdc) {
  return {
    lcdOn: (lcdc & 0x80) !== 0,
    windowMap: lcdc & 0x40 ? 0x9c00 : 0x9800,
    windowEnable: (lcdc & 0x20) !== 0,
    tileData: lcdc & 0x10 ? 0x8000 : 0x8800,
    bgMap: lcdc & 0x08 ? 0x9c00 : 0x9800,
    spriteHeight: lcdc & 0x04 ? 16 : 8,
    spritesOn: (lcdc & 0x02) !== 0,
    bgOn: (lcdc & 0x01) !== 0,
  };
}

/** Decode the STAT register (mode, LYC=LY and interrupt enable bits). */
export function decodeStat(stat) {
  return {
    mode: stat & 3,
    lycEqual: (stat & 0x04) !== 0,
    hblankIrq: (stat & 0x08) !== 0,
    vblankIrq: (stat & 0x10) !== 0,
    oamIrq: (stat & 0x20) !== 0,
    lycIrq: (stat & 0x40) !== 0,
  };
}

/** Decode the 160-byte OAM page into 40 sprite entries. */
export function decodeGbOam(oam, lcdc, cgb) {
  const size = lcdc & 0x04 ? 16 : 8;
  const sprites = [];
  for (let i = 0; i < 40; i++) {
    const base = i * 4;
    const y = oam[base] & 0xff;
    const x = oam[base + 1] & 0xff;
    const tile = oam[base + 2] & 0xff;
    const attr = oam[base + 3] & 0xff;
    const top = y - 16;
    const left = x - 8;
    sprites.push({
      index: i,
      y,
      x,
      tile,
      attr,
      palette: cgb ? attr & 7 : (attr >> 4) & 1,
      bank: cgb ? (attr >> 3) & 1 : 0,
      flipH: (attr & 0x20) !== 0, // bit 5
      flipV: (attr & 0x40) !== 0, // bit 6
      priority: (attr & 0x80) !== 0, // bit 7: behind BG/window
      size,
      visible: top < GB_SCREEN_HEIGHT && top + size > 0 && left < GB_SCREEN_WIDTH && left + size > 0,
    });
  }
  return sprites;
}

/** Compact flag label for an OAM list row: palette, bank, flips, priority. */
export function gbSpriteFlags(sprite, cgb) {
  const flags = [`P${sprite.palette}`];
  if (cgb) flags.push(`B${sprite.bank}`);
  if (sprite.flipH) flags.push('H');
  if (sprite.flipV) flags.push('V');
  if (sprite.priority) flags.push('BG');
  return flags.join(' ');
}

function writePixel(out, width, x, y, rgb) {
  const offset = (y * width + x) * 4;
  out[offset] = rgb[0];
  out[offset + 1] = rgb[1];
  out[offset + 2] = rgb[2];
  out[offset + 3] = 255;
}

function drawWrappedBorder(out, ox, oy, w, h) {
  const size = GB_TILEMAP_WIDTH;
  const inside = (x, y) => {
    const dx = (((x - ox) % size) + size) % size;
    const dy = (((y - oy) % size) + size) % size;
    return dx < w && dy < h;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!inside(x, y)) continue;
      let distance = 4;
      for (let d = 1; d <= 3; d++) {
        if (
          !inside(x - d, y) ||
          !inside(x + d, y) ||
          !inside(x, y - d) ||
          !inside(x, y + d)
        ) {
          distance = d;
          break;
        }
      }
      if (distance === 1 || distance === 2) writePixel(out, size, x, y, GB_VIEWPORT_COLOR);
      else if (distance === 3) writePixel(out, size, x, y, GB_VIEWPORT_SHADOW);
    }
  }
}

function drawRectBorder(out, ox, oy, w, h) {
  const size = GB_TILEMAP_WIDTH;
  const inside = (x, y) => x >= ox && x < ox + w && y >= oy && y < oy + h;
  for (let y = Math.max(0, oy - 3); y < Math.min(size, oy + h + 3); y++) {
    for (let x = Math.max(0, ox - 3); x < Math.min(size, ox + w + 3); x++) {
      if (!inside(x, y)) continue;
      let distance = 4;
      for (let d = 1; d <= 3; d++) {
        if (
          !inside(x - d, y) ||
          !inside(x + d, y) ||
          !inside(x, y - d) ||
          !inside(x, y + d)
        ) {
          distance = d;
          break;
        }
      }
      if (distance === 1 || distance === 2) writePixel(out, size, x, y, GB_VIEWPORT_COLOR);
      else if (distance === 3) writePixel(out, size, x, y, GB_VIEWPORT_SHADOW);
    }
  }
}

/**
 * Render one 32x32 game map (256x256 RGBA) from the live snapshot.
 * `map` is 'bg' (LCDC.3 map base) or 'win' (LCDC.6 map base). CGB attributes
 * come from VRAM bank 1 (palette, tile bank, H/V flip); DMG uses BGP.
 * With `overlay` (default true) the BG scroll viewport (SCX/SCY, 160x144,
 * wrapping like the PPU) or the window area (WX/WY) is outlined.
 */
export function renderGbTilemap(gfx, { map = 'bg', overlay = true } = {}) {
  const out = new Uint8ClampedArray(GB_TILEMAP_WIDTH * GB_TILEMAP_HEIGHT * 4);
  const regs = gfx.registers ?? {};
  const lcdc = regs.lcdc ?? 0;
  const vram = gfx.vram ?? new Uint8Array(0x4000);
  const base = gbMapBase(lcdc, map === 'win' ? 'win' : 'bg');
  const dmgColors = gfx.dmgColors ?? [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const bgp = regs.bgp ?? 0;
  const dmgShades = [0, 1, 2, 3].map((ci) => dmgColors[(bgp >> (ci * 2)) & 3] ?? [0, 0, 0]);
  const cgbPalettes = gfx.cgb
    ? Array.from({ length: 8 }, (_, p) => gbPaletteColors(gfx, 'bg', p))
    : null;

  for (let tileY = 0; tileY < 32; tileY++) {
    for (let tileX = 0; tileX < 32; tileX++) {
      const mapOffset = base + tileY * 32 + tileX;
      const tile = vram[mapOffset] ?? 0;
      const attr = gfx.cgb ? vram[0x2000 + mapOffset] ?? 0 : 0;
      const bank = gfx.cgb ? (attr >> 3) & 1 : 0;
      const palette = gfx.cgb ? attr & 7 : 0;
      const hflip = gfx.cgb && (attr & 0x20) !== 0;
      const vflip = gfx.cgb && (attr & 0x40) !== 0;
      const dataBase = bank * 0x2000 + gbTileDataOffset(lcdc, tile);
      const colors = gfx.cgb ? cgbPalettes[palette] : dmgShades;
      for (let row = 0; row < 8; row++) {
        const sourceRow = vflip ? 7 - row : row;
        const low = vram[dataBase + sourceRow * 2] ?? 0;
        const high = vram[dataBase + sourceRow * 2 + 1] ?? 0;
        for (let col = 0; col < 8; col++) {
          const bit = hflip ? col : 7 - col;
          const ci = ((low >> bit) & 1) | (((high >> bit) & 1) << 1);
          writePixel(out, GB_TILEMAP_WIDTH, tileX * 8 + col, tileY * 8 + row, colors[ci]);
        }
      }
    }
  }

  if (overlay) {
    if (map === 'win') {
      // Window area on its own map: screen x >= max(0, WX-7), y >= WY.
      const wy = regs.wy ?? 0;
      if ((lcdc & 0x20) !== 0 && wy < GB_SCREEN_HEIGHT) {
        const wx = regs.wx ?? 0;
        const left = Math.max(0, wx - 7);
        const width = GB_SCREEN_WIDTH - left;
        const mapLeft = wx < 7 ? 7 - wx : 0;
        if (width > 0) drawRectBorder(out, mapLeft, wy, width, GB_SCREEN_HEIGHT - wy);
      }
    } else {
      drawWrappedBorder(out, regs.scx ?? 0, regs.scy ?? 0, GB_SCREEN_WIDTH, GB_SCREEN_HEIGHT);
    }
  }
  return out;
}

/**
 * Render a pattern table as 128x128 RGBA (256 tiles, 16 per row) with BG
 * palette 0 colours. `table` is '8000' (unsigned tile indices at $8000) or
 * '8800' (signed indices relative to $8800: index 0 -> $9000, $FF -> $8800).
 */
export function renderGbPatterns(gfx, { table = '8000' } = {}) {
  const out = new Uint8ClampedArray(GB_PATTERN_SIZE * GB_PATTERN_SIZE * 4);
  const vram = gfx.vram ?? new Uint8Array(0x4000);
  const colors = gbPaletteColors(gfx, 'bg', 0);
  const lcdc = table === '8800' ? 0x00 : 0x10;
  for (let tile = 0; tile < 256; tile++) {
    const tileX = (tile % 16) * 8;
    const tileY = Math.floor(tile / 16) * 8;
    const base = gbTileDataOffset(lcdc, tile);
    for (let row = 0; row < 8; row++) {
      const low = vram[base + row * 2] ?? 0;
      const high = vram[base + row * 2 + 1] ?? 0;
      for (let col = 0; col < 8; col++) {
        const bit = 7 - col;
        const ci = ((low >> bit) & 1) | (((high >> bit) & 1) << 1);
        writePixel(out, GB_PATTERN_SIZE, tileX + col, tileY + row, colors[ci]);
      }
    }
  }
  return out;
}
