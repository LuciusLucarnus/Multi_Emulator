import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vdp, LINE_IRQ_DELAY_DOTS } from '../../systems/sms/Vdp.js';
import { Psg, ATTENUATION_TABLE, lfsrShift } from '../../systems/sms/Psg.js';
import {
  Sms, createSmsSystem, parseSmsRom, hashSmsState, SMS_BUTTONS
} from '../../systems/sms/index.js';
import { assembleZ80 } from '../../scripts/asmz80.js';
import { ROUND35_ROM_BUILDERS } from '../../scripts/round35-roms.js';
import { checkRomCatalog, CATALOG_SUPPLEMENT } from '../../scripts/check-rom-catalog.mjs';
import { ROM_CATALOG } from '../../frontend/src/rom-catalog.js';
import { listRomFiles, runCompatFolder, summarizeCompat } from '../../scripts/compat.js';
import {
  listStateRomEntries, checkRomState, runStateCheckFolder, summarizeStateCheck
} from '../../scripts/statecheck.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_ROOT = join(ROOT, 'tests', 'roms');
const ROM_DIR = join(ROM_ROOT, 'sms');

function loadRom(file) {
  return new Uint8Array(readFileSync(join(ROM_DIR, file)));
}

function rawRom(size = 0x8000) {
  const rom = new Uint8Array(size);
  rom.set([0x18, 0xfe], 0);
  return rom;
}

function headerRom({ regionCode = 4, sizeCode = 0x0c, productCode = 0x3501 } = {}) {
  const rom = rawRom();
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = 'TMR SEGA'.charCodeAt(i);
  rom[0x7ffc] = (productCode >> 8) & 0xff;
  rom[0x7ffd] = productCode & 0xff;
  rom[0x7fff] = ((regionCode & 0x0f) << 4) | (sizeCode & 0x0f);
  return rom;
}

function rgbAt(vdp, x, y) {
  const i = (y * vdp.width + x) * 4;
  const fb = vdp.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function rgbAtSys(sys, x, y) {
  const i = (y * sys.width + x) * 4;
  const fb = sys.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function mode4Vdp(options = {}) {
  const v = new Vdp({ region: 'ntsc', ...options });
  v.vram.fill(0);
  v.cram.fill(0);
  v.regs.fill(0);
  v.regs[0] = 0x04;
  v.regs[1] = 0x40;
  v.regs[2] = 0xff;
  v.regs[3] = 0xff;
  v.regs[4] = 0x00;
  v.regs[5] = 0xff;
  v.regs[6] = 0xfb;
  v.regs[7] = 0x00;
  v.regs[8] = 0x00;
  v.regs[9] = 0x00;
  v.regs[10] = 0xff;
  v.syncMode();
  return v;
}

function solidTile(vdp, tile, colour, base = 0) {
  for (let row = 0; row < 8; row++) {
    for (let p = 0; p < 4; p++) {
      vdp.vram[(base + tile * 32 + row * 4 + p) & 0x3fff] =
        ((colour >> p) & 1) ? 0xff : 0x00;
    }
  }
}

function setSat(vdp, i, y, x, tile, satBase = 0x3f00) {
  vdp.vram[satBase + i] = y;
  vdp.vram[satBase + 0x80 + i * 2] = x;
  vdp.vram[satBase + 0x81 + i * 2] = tile;
}

function makeSyntheticBios() {
  const { bytes } = assembleZ80(`
.org $0000
  jp $0200
.org $0100
  .db $cc
.org $0200
  di
  im 1
  ld sp, $dff0
  ld a, ($0100)
  ld ($c014), a
  ld a, $55
  ld ($0100), a
  ld a, ($0100)
  ld ($c015), a
  ld a, ($8000)
  ld ($c011), a
  ld a, 1
  ld ($c010), a
  ld a, 3
  ld ($fffd), a
  ld a, $a3
  out ($3e), a
  ld a, ($4100)
  ld ($c012), a
  ld hl, tramp
  ld de, $c100
  ld bc, 7
copy:
  ld a, (hl)
  ld (de), a
  inc hl
  inc de
  dec bc
  ld a, b
  or c
  jr nz, copy
  jp $c100
tramp:
  .db $3e, $ab, $d3, $3e, $c3, $00, $01
`);
  assert.ok(bytes.length < 0x3fff, 'synthetic BIOS code fits before $4000');
  const bios = new Uint8Array(0x8000).fill(0xff);
  bios.set(bytes, 0);
  bios[0x0100] = 0xcc;
  bios[0x4000] = 0x5a;
  return bios;
}

function applyInputs(sys, frame) {
  sys.setButtons(0, (frame & 8) ? (SMS_BUTTONS.UP | SMS_BUTTONS.BUTTON1) : 0);
  sys.setButtons(1, (frame & 4) ? (SMS_BUTTONS.LEFT | SMS_BUTTONS.BUTTON2) : 0);
}

/* ------------------------------------------------------------------ */
/* 1. VDP timing, flags, sprites, priority, latches, register timing  */
/* ------------------------------------------------------------------ */

test('Round 35 VDP: line IRQ counter/reload/delay and VBlank IRQ status latch', () => {
  assert.equal(LINE_IRQ_DELAY_DOTS, 316);
  const v = mode4Vdp();
  v.regs[0] = 0x14; // mode 4 + line IRQ enable (bit 4)
  v.regs[10] = 0x02; // reload value
  v.lineCounter = 0; // underflow at start of line 0

  v.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1);
  assert.equal(v.linePending, false, 'no line IRQ before the 316-dot delay');
  assert.equal(v.irqPending(), false);
  v.stepMasterDots(1);
  assert.equal(v.line, 0);
  assert.equal(v.linePending, true, 'line IRQ pending exactly after the delay');
  assert.equal(v.lineCounter, 0x02, 'counter reloaded from R10 on underflow');
  assert.equal(v.irqPending(), true);
  v.regs[0] = 0x04; // line IE off masks the pending line IRQ
  assert.equal(v.irqPending(), false);
  v.regs[0] = 0x14;

  // readStatus clears the line pending latch.
  const status = v.readStatus();
  assert.equal(status & 0x80, 0);
  assert.equal(v.linePending, false);
  assert.equal(v.irqPending(), false);

  // Counter counts down on lines 1 and 2, underflows again on line 3.
  v.stepMasterDots(3 * 342 - 1);
  assert.equal(v.linePending, false);
  v.stepMasterDots(1);
  assert.equal(v.line, 3);
  assert.equal(v.dot, LINE_IRQ_DELAY_DOTS);
  assert.equal(v.linePending, true);

  // VBlank: frame flag latches at line 192 and is cleared only by readStatus.
  const b = mode4Vdp();
  b.regs[1] = 0x60; // display + frame IRQ enable
  b.stepMasterDots(192 * 342 + 1);
  assert.equal(b.line, 192);
  assert.equal(b.framePending, true);
  assert.equal(b.irqPending(), true);
  const frameStatus = b.readStatus();
  assert.equal(frameStatus & 0x80, 0x80);
  assert.equal(b.framePending, false);
  assert.equal(b.readStatus() & 0x80, 0);
  assert.equal(b.irqPending(), false);
  b.stepMasterDots(262 * 342);
  assert.equal(b.framePending, true);
  b.regs[1] = 0x40; // frame IE disabled masks the pending IRQ
  assert.equal(b.irqPending(), false);
});

test('Round 35 VDP: overflow and collision flags set/latch and clear on readStatus', () => {
  const v = mode4Vdp();
  solidTile(v, 1, 1);
  v.cram[17] = 0x03;
  for (let i = 0; i < 9; i++) setSat(v, i, 50, 10, 1); // 9 opaque overlapping sprites
  v.renderLine(51);
  assert.equal(v.lineOverflow, true);
  assert.equal(v.overflowFlag, true);
  assert.equal(v.lineSprites.length, 8);
  assert.equal(v.collisionFlag, true, 'overlapping opaque sprites collide');
  const status = v.readStatus();
  assert.equal(status & 0x40, 0x40);
  assert.equal(status & 0x20, 0x20);
  assert.equal(v.overflowFlag, false);
  assert.equal(v.collisionFlag, false);
  assert.equal(v.readStatus() & 0x60, 0);

  // Overflow only sets the latched status; it never clears it by itself.
  v.renderLine(52);
  assert.equal(v.overflowFlag, true);
  v.renderLine(100);
  assert.equal(v.lineOverflow, false);
  assert.equal(v.overflowFlag, true, 'overflow latch survives lines without overflow');
  assert.equal(v.readStatus() & 0x40, 0x40);
  assert.equal(v.overflowFlag, false);
});

test('Round 35 VDP: 8-sprite limit with zoom draws 16px wide sprites and drops the 9th', () => {
  const v = mode4Vdp();
  v.regs[1] = 0x61; // display on + sprite zoom (bit 0)
  v.syncMode();
  solidTile(v, 1, 1);
  v.cram[17] = 0x03; // sprite colour 1 = red
  for (let i = 0; i < 8; i++) setSat(v, i, 40, 8 + i * 24, 1);
  setSat(v, 8, 40, 204, 1); // 9th sprite must be dropped
  v.renderLine(41);
  assert.equal(v.lineSprites.length, 8);
  assert.equal(v.lineOverflow, true);
  assert.equal(v.overflowFlag, true);
  for (let i = 0; i < 8; i++) {
    assert.equal(rgbAt(v, 8 + i * 24, 41), 0xff0000, `sprite ${i} left`);
    assert.equal(rgbAt(v, 23 + i * 24, 41), 0xff0000, `sprite ${i} right (zoomed)`);
  }
  assert.equal(rgbAt(v, 204, 41), 0x000000, '9th sprite dropped');
  assert.equal(rgbAt(v, 219, 41), 0x000000);
});

test('Round 35 VDP: Mode 4 overlap — Sprite 0 stays behind a priority background tile', () => {
  const v = mode4Vdp();
  v.cram[1] = 0x03; // BG colour 1 = red
  v.cram[16] = 0x00; // backdrop black
  v.cram[18] = 0x0c; // sprite colour 2 = green
  solidTile(v, 1, 1); // BG tile
  solidTile(v, 2, 2); // sprite tile
  v.vram[0x3800] = 1;
  v.vram[0x3801] = 0x10; // col 0: priority bit
  v.vram[0x3802] = 1;
  v.vram[0x3803] = 0x10; // col 1 (x=8): priority bit
  setSat(v, 0, 0, 8, 2); // sprite 0 at X=8, top line Y+1=1
  v.renderLine(1);
  assert.equal(rgbAt(v, 8, 1), 0xff0000, 'priority BG hides sprite 0');
  assert.equal(v.collisionFlag, false);
  v.vram[0x3803] = 0x00; // priority off
  v.renderLine(1);
  assert.equal(rgbAt(v, 8, 1), 0x00ff00, 'sprite 0 appears in front without priority');
});

test('Round 35 VDP: scroll locks R0 bit 6 (horizontal top 16) and bit 7 (vertical right 64)', () => {
  const v = mode4Vdp();
  v.regs[0] = 0xc4; // bit 6 + bit 7 + mode 4
  v.regs[8] = 8;
  v.regs[9] = 8;
  v.scrollXLatch = 8;
  v.scrollYLatch = 8;
  // BG names: rows 0-1: col<4 tile1 else tile2; row2 tile3; rows>=3 tile4.
  for (let row = 0; row < 28; row++) {
    for (let col = 0; col < 32; col++) {
      const tile = row <= 1 ? (col < 4 ? 1 : 2) : (row === 2 ? 3 : 4);
      const a = 0x3800 + (row * 32 + col) * 2;
      v.vram[a] = tile;
      v.vram[a + 1] = 0;
    }
  }
  solidTile(v, 1, 1); solidTile(v, 2, 2); solidTile(v, 3, 3); solidTile(v, 4, 4);
  v.cram[1] = 0x03; v.cram[2] = 0x0c; v.cram[3] = 0x30; v.cram[4] = 0x0f;
  v.renderLine(4);
  assert.equal(rgbAt(v, 28, 4), 0xff0000, 'top 16 lines ignore horizontal scroll');
  v.renderLine(12);
  assert.equal(rgbAt(v, 28, 12), 0x0000ff, 'vertical scroll still applies there');
  v.renderLine(4);
  assert.equal(rgbAt(v, 200, 4), 0x00ff00, 'right 64 columns ignore vertical scroll');
  v.renderLine(20);
  assert.equal(rgbAt(v, 28, 20), 0xffff00, 'horizontal scroll applies below line 16');
  assert.equal(rgbAt(v, 200, 20), 0x0000ff, 'vertical scroll locked on the right');
});

test('Round 35 VDP: VRAM read buffer/latch and GG CRAM write latch', () => {
  const v = new Vdp();
  v.writeControl(0x00); v.writeControl(0x40); // VRAM write $0000
  v.writeData(0x11); v.writeData(0x22); v.writeData(0x33);
  assert.equal(v.readBuffer, 0x33);
  v.writeControl(0x00); v.writeControl(0x00); // VRAM read $0000 preloads
  assert.equal(v.readBuffer, 0x11);
  assert.equal(v.readData(), 0x11);
  assert.equal(v.readData(), 0x22);
  assert.equal(v.readData(), 0x33);
  // Data writes also update the read buffer and auto-increment 14-bit.
  v.writeControl(0xff); v.writeControl(0x7f); // $3fff write
  v.writeData(0xaa); v.writeData(0xbb);
  assert.equal(v.vram[0x3fff], 0xaa);
  assert.equal(v.vram[0x0000], 0xbb);
  assert.equal(v.address, 0x0001);
  // Partial control latch is cleared by data accesses and status reads.
  v.writeControl(0x12);
  v.readStatus();
  v.writeControl(0x34); v.writeControl(0x85); // R5 = $34
  assert.equal(v.regs[5], 0x34);
  v.writeControl(0x00);
  v.readData();
  v.writeControl(0x56); v.writeControl(0x86); // R6 = $56
  assert.equal(v.regs[6], 0x56);

  // Game Gear CRAM: even write only latches, odd write commits the pair.
  const gg = new Vdp({ model: 'gg' });
  gg.writeControl(0x00); gg.writeControl(0xc0); // CRAM write addr 0
  gg.writeData(0x12);
  assert.equal(gg.ggCramLatch, 0x12);
  assert.equal(gg.cram[0], 0x00);
  gg.writeData(0x34);
  assert.equal(gg.cram[0], 0x12);
  assert.equal(gg.cram[1], 0x34);
  gg.writeData(0x56); // even -> pending only
  assert.equal(gg.ggCramLatch, 0x56);
  assert.equal(gg.cram[2], 0x00);
  assert.equal(gg.readBuffer, 0x56);
  gg.writeData(0x78);
  assert.equal(gg.cram[2], 0x56);
  assert.equal(gg.cram[3], 0x78);
  assert.equal(gg.address & 0x3fff, 4);
});

test('Round 35 VDP: register writes and VRAM accesses during active display (stall)', () => {
  const v = mode4Vdp({ vramStall: true, stallCycles: 26 });
  // Register writes take effect immediately while rendering is active.
  v.line = 50; v.dot = 40;
  v.writeControl(0x05); v.writeControl(0x87); // R7 backdrop = 5
  assert.equal(v.regs[7], 0x05);
  v.writeControl(0x00); v.writeControl(0x40); // VRAM write $0000
  v.writeData(0x5a, true);
  assert.equal(v.vram[0], 0x5a);
  assert.equal(v.address, 1);
  assert.equal(v.takeStall(), 26, 'active display CPU VRAM write stalls');
  v.writeControl(0x00); v.writeControl(0x00); // VRAM read $0000
  assert.equal(v.readData(true), 0x5a);
  assert.equal(v.takeStall(), 26, 'active display CPU VRAM read stalls');
  // Display off, VBlank, HBlank and direct (non-CPU) accesses do not stall.
  v.regs[1] = 0x00;
  v.writeData(0x11, true); assert.equal(v.takeStall(), 0);
  v.regs[1] = 0x40; v.line = 200; v.dot = 40;
  v.writeData(0x11, true); assert.equal(v.takeStall(), 0);
  v.line = 50; v.dot = 300;
  v.writeData(0x11, true); assert.equal(v.takeStall(), 0);
  v.dot = 40;
  v.writeData(0x11, false); assert.equal(v.takeStall(), 0);
  // Register write does not consume a VRAM stall.
  v.writeControl(0x44); v.writeControl(0x82);
  assert.equal(v.takeStall(), 0);
});

/* ------------------------------------------------------------------ */
/* 2. PSG                                                             */
/* ------------------------------------------------------------------ */

test('Round 35 PSG: 10-bit tone divider, volume latch/data, noise feedback and tone-2 mode', () => {
  const p = new Psg();
  p.write(0x8f); p.write(0x3f); // ch0 tone low 15, high 0x3f -> 0x3ff (10-bit max)
  assert.equal(p.tone[0], 0x3ff);
  p.write(0xa1); p.write(0x00);
  assert.equal(p.tone[1], 0x001);
  p.write(0xc2); p.write(0x02);
  assert.equal(p.tone[2], 0x022);

  // Volume latch: write selects channel/type; following data bytes change it.
  p.write(0x95); // ch0 volume = 5
  assert.equal(p.volume[0], 5);
  assert.equal(p.latchedChannel, 0);
  assert.equal(p.latchedType, 1);
  p.write(0x03); // data byte -> ch0 volume = 3
  assert.equal(p.volume[0], 3);
  p.write(0xbf); // latch ch1 volume
  p.write(0x02);
  assert.equal(p.volume[1], 2);

  // Tone 0 is DC high; tone 1 toggles every tick; divider reload matches N.
  p.reset();
  p.write(0x80); p.write(0x00); // ch0 period 0
  p.write(0xa1); p.write(0x00); // ch1 period 1
  p.write(0xb0); // ch1 full volume
  p.tick();
  assert.equal(p.tone[0], 0);
  assert.equal(p.toneOutput[0], 1, 'period 0 stays constant high');
  assert.equal(p.toneOutput[1], -1);
  assert.equal(p.toneCounter[1], 1);
  p.tick();
  assert.equal(p.toneOutput[1], 1);
  assert.equal(p.toneCounter[1], 1);

  // Noise channel: white feedback taps bit 0 and bit 3; periodic only bit 0.
  assert.equal(lfsrShift(0x8000, true), 0x4000);
  assert.equal(lfsrShift(0x0001, true), 0x8000);
  assert.equal(lfsrShift(0x0008, true), 0x8004);
  assert.equal(lfsrShift(0x0008, false), 0x0004);
  assert.equal(lfsrShift(0x0001, false), 0x8000);
  p.reset();
  p.write(0xe7); // channel 3 noise, data 7: white (bit 2), rate 3 (tone 2)
  assert.equal(p.noise & 7, 7);
  assert.equal(p.noisePeriod(), p.tone[2]);
  p.write(0xc0); p.write(0x00); // tone 2 low 0 high 0 -> tone-2 mode period 0
  assert.equal(p.noisePeriod(), 0);
  p.write(0xc1); p.write(0x00); // tone 2 = 1
  assert.equal(p.noisePeriod(), 1);
  p.stepTStates(16 * 4);
  assert.notEqual(p.lfsr, 0x8000);
  const lfsrBefore = p.lfsr;
  const phaseBefore = p.noisePhase;
  p.write(0xe6); // rewrite noise register resets LFSR only
  assert.equal(p.lfsr, 0x8000);
  assert.equal(p.noiseOutput, -1);
  assert.equal(p.noisePhase, phaseBefore, 'noise timer/phase keep running on register write');
  assert.notEqual(lfsrBefore, 0x8000);
});

test('Round 35 PSG: Game Gear stereo panning and host volume register', () => {
  const p = new Psg({ ggVolume: 4, nonlinearDac: false });
  p.write(0x90); // ch0 full volume
  p.write(0xbf); p.write(0xdf); p.write(0xff); // mute other channels
  assert.equal(p.channelOutput(0), ATTENUATION_TABLE[4] / 32767);
  assert.equal(p.channelLevel(0), ATTENUATION_TABLE[4] / 32767);
  p.setGgVolume(9);
  assert.equal(p.ggVolume, 9);
  assert.equal(p.channelLevel(0), ATTENUATION_TABLE[9] / 32767);
  p.setGgVolume(15);
  assert.equal(p.channelLevel(0), 0);
  p.setGgVolume(0);
  assert.equal(p.channelLevel(0), 1);
  p.setStereo(0x21); // ch0 right, ch1 left
  assert.deepEqual(p.channelStereo(0), { left: false, right: true });
  assert.deepEqual(p.channelStereo(1), { left: true, right: false });
  p.write(0xb0); // ch1 full volume
  assert.deepEqual(p.mixStereo(), { left: 0.25, right: 0.25 });
  p.setStereo(0x10); // ch0 left only
  assert.deepEqual(p.mixStereo(), { left: 0.25, right: 0 });
  const sys = createSmsSystem(headerRom({ regionCode: 6 }), { ggVolume: 6 });
  assert.equal(sys.psg.ggVolume, 6);
});

/* ------------------------------------------------------------------ */
/* 3. IO / system / BIOS / Game Gear boot                             */
/* ------------------------------------------------------------------ */

test('Round 35 IO: controller ports $DC/$DD, both players and TH directions', () => {
  const sys = new Sms(rawRom(), { model: 'sms', consoleRegion: 'export' });
  assert.equal(sys.ioControl, 0x0f, 'port $3F resets to TH inputs / TR outputs');
  sys.setButtons(0, SMS_BUTTONS.UP | SMS_BUTTONS.BUTTON1);
  sys.setButtons(1, SMS_BUTTONS.LEFT | SMS_BUTTONS.BUTTON2);
  assert.equal(sys.ioRead(0xdc), 0xee); // P1 up + button1, P2 none on $DC
  assert.equal(sys.ioRead(0xdd), 0xf6); // P2 left (bit0) + button2 (bit3)
  sys.ioWrite(0x3f, 0x00); // TH A/B outputs low
  assert.equal(sys.ioRead(0xdd) & 0xc0, 0x00);
  sys.ioWrite(0x3f, 0x20); // A high, B low
  assert.equal(sys.ioRead(0xdd) & 0xc0, 0x40);
  sys.ioWrite(0x3f, 0x80); // A low, B high
  assert.equal(sys.ioRead(0xdd) & 0xc0, 0x80);
  sys.ioWrite(0x3f, 0xa0); // both high
  assert.equal(sys.ioRead(0xdd) & 0xc0, 0xc0);
  // Japanese SMS: TH output levels read back as 0.
  const jp = new Sms(rawRom(), { model: 'sms', consoleRegion: 'jp' });
  jp.ioWrite(0x3f, 0xa0);
  assert.equal(jp.ioRead(0xdd) & 0xc0, 0x00);
  jp.ioWrite(0x3f, 0x0f); // both inputs -> pulled high
  assert.equal(jp.ioRead(0xdd) & 0xc0, 0xc0);
});

test('Round 35 IO: region detection from header and option override', () => {
  const cases = [
    [3, 'sms', 'jp'], [5, 'gg', 'jp'],
    [4, 'sms', 'export'], [6, 'gg', 'export'], [7, 'gg', 'export']
  ];
  for (const [regionCode, model, region] of cases) {
    const cart = parseSmsRom(headerRom({ regionCode }));
    assert.equal(cart.model, model, `model for region code ${regionCode}`);
    assert.equal(cart.consoleRegion, region, `console region for code ${regionCode}`);
    assert.equal(cart.header.region, region);
  }
  assert.equal(parseSmsRom(headerRom({ regionCode: 4 }), { consoleRegion: 'jp' }).consoleRegion, 'jp');
  assert.equal(parseSmsRom(headerRom({ regionCode: 3 }), { consoleRegion: 'export' }).consoleRegion, 'export');
  assert.equal(parseSmsRom(rawRom()).consoleRegion, 'export');
  // Game Gear port $00 exposes region/PAL bits.
  const jpGg = new Sms(rawRom(), { model: 'gg', consoleRegion: 'jp' });
  assert.equal(jpGg.ioRead(0x00) & 0x60, 0x00);
  const pal = new Sms(rawRom(), { model: 'gg', consoleRegion: 'export', region: 'pal' });
  assert.equal(pal.ioRead(0x00) & 0x60, 0x60);
});

test('Round 35 BIOS: SMS BIOS boot with write detection and handoff', () => {
  const data = loadRom('polycore-r35-bios-start.sms');
  const post = createSmsSystem(data);
  assert.equal(post.hasBios, false);
  assert.equal(post.memoryControl, 0xab);
  assert.equal(post.vdp.regs[0], 0x36);
  assert.equal(post.vdp.regs[1], 0x80);
  assert.equal(post.mapper.ram[0], 0xab);
  post.runFrame();
  assert.equal(post.read8(0xc000), 0x35, 'cartridge runs directly in post-BIOS state');

  const bios = makeSyntheticBios();
  const sys = createSmsSystem(data, { bios });
  assert.equal(sys.hasBios, true);
  assert.equal(sys.memoryControl, 0xe3);
  assert.equal(sys.biosEnabled(), true);
  assert.equal(sys.cartridgeDisabled(), true);
  assert.deepEqual(sys.biosBanks, [0, 0, 1]);
  assert.equal(sys.read8(0x0100), 0xcc);
  assert.equal(sys.read8(0x8000), 0x5a);
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.read8(0xc000), 0x35, 'BIOS handed control to the cartridge');
  assert.equal(sys.read8(0xc010), 1);
  assert.equal(sys.read8(0xc011), 0x5a, 'BIOS bank read at $8000');
  assert.equal(sys.read8(0xc012), 0xff);
  assert.equal(sys.read8(0xc014), 0xcc);
  assert.equal(sys.read8(0xc015), 0xcc, 'write to BIOS $0100 is ignored');
  assert.equal(sys.memoryControl, 0xab);
  assert.equal(sys.biosWriteDetected, true);
  assert.equal(sys.biosWrites, 1);
  assert.equal(sys.biosSlotWrites, 3);
  assert.equal(sys.biosMapperWrites, 1);
  assert.deepEqual(sys.biosBanks, [3, 0, 1]);
  const saved = JSON.parse(JSON.stringify(sys.saveState()));
  const restored = createSmsSystem(data, { bios });
  restored.loadState(saved);
  assert.equal(restored.biosWriteDetected, true);
  assert.equal(restored.biosWrites, 1);
  assert.equal(restored.biosSlotWrites, 3);
  assert.equal(restored.biosMapperWrites, 1);
  assert.deepEqual(restored.biosBanks, [3, 0, 1]);
});

test('Round 35 Game Gear: boot mode without BIOS uses GG power-on VDP/IO state', () => {
  const data = loadRom('polycore-r35-gg-boot.gg');
  const sys = createSmsSystem(data);
  assert.equal(sys.model, 'gg');
  assert.equal(sys.hasBios, false);
  assert.equal(sys.memoryControl, 0xa8);
  assert.equal(sys.mapper.ram[0], 0xa8);
  assert.deepEqual(Array.from(sys.vdp.regs.slice(0, 11)),
    [0x06, 0x80, 0xff, 0xff, 0xff, 0xff, 0xfb, 0xf0, 0x00, 0x00, 0xff]);
  sys.runFrame();
  assert.equal(sys.read8(0xc000), 0xc0, 'GG port $00: export NTSC, Start released');
  assert.equal(sys.read8(0xc001), 0xff);
  assert.equal(sys.read8(0xc002), 0x5a);
  assert.equal(sys.read8(0xc003), 0x77);
  assert.equal(sys.read8(0xc004), 0xa8, 'RAM[0] power-on value seen before clear');
  assert.equal(sys.read8(0xc005), 0xff);
  assert.equal(sys.read8(0xc006), 0x35);
  assert.equal(sys.memoryControl, 0x00);

  const jp = createSmsSystem(data, { consoleRegion: 'jp' });
  jp.runFrame();
  assert.equal(jp.read8(0xc000), 0x80);
  const pal = createSmsSystem(data, { region: 'pal' });
  pal.runFrame();
  assert.equal(pal.read8(0xc000), 0xe0);
});

/* ------------------------------------------------------------------ */
/* 4. Save-state block format and 300-frame round trips               */
/* ------------------------------------------------------------------ */

test('Round 35 save-state: SMS35 v1 block carries all new VDP/PSG/IO fields', () => {
  const rom = loadRom('polycore-r35-sms-savestate.sms');
  const sys = createSmsSystem(rom);
  sys.vdp.lineIrqCountdown = 123;
  sys.vdp.ggCramLatch = 0x5a;
  sys.psg.noisePhase = 1;
  sys.psg.ggVolume = 7;
  sys.consoleRegion = 'jp';
  sys.biosBanks = [3, 1, 2];
  sys.biosWriteDetected = true;
  sys.biosWrites = 4;
  sys.biosSlotWrites = 5;
  sys.biosMapperWrites = 6;
  const saved = JSON.parse(JSON.stringify(sys.saveState()));
  assert.equal(saved.version, 3);
  assert.equal(saved.stateBlocks.format, 'SMS35');
  assert.equal(saved.stateBlocks.version, 1);
  assert.deepEqual(saved.stateBlocks.vdp, { lineIrqCountdown: 123, ggCramLatch: 0x5a });
  assert.deepEqual(saved.stateBlocks.psg, { noisePhase: 1, ggVolume: 7 });
  assert.equal(saved.stateBlocks.io.consoleRegion, 'jp');
  assert.equal(saved.stateBlocks.io.biosPresent, false);
  assert.deepEqual(saved.stateBlocks.io.biosBanks, [3, 1, 2]);
  assert.equal(saved.stateBlocks.io.biosWriteDetected, true);
  assert.equal(saved.stateBlocks.io.biosWrites, 4);
  assert.equal(saved.stateBlocks.io.biosSlotWrites, 5);
  assert.equal(saved.stateBlocks.io.biosMapperWrites, 6);
  const restored = createSmsSystem(rom);
  restored.loadState(saved);
  assert.equal(restored.vdp.lineIrqCountdown, 123);
  assert.equal(restored.vdp.ggCramLatch, 0x5a);
  assert.equal(restored.psg.noisePhase, 1);
  assert.equal(restored.psg.ggVolume, 7);
  assert.equal(restored.consoleRegion, 'jp');
  assert.deepEqual(restored.biosBanks, [3, 1, 2]);
  assert.equal(restored.biosWriteDetected, true);
  assert.equal(restored.biosWrites, 4);
  assert.equal(restored.biosSlotWrites, 5);
  assert.equal(restored.biosMapperWrites, 6);
  assert.equal(hashSmsState(restored.saveState()), hashSmsState(saved));
});

test('Round 35 save-state: GG CRAM half-written latch survives a save/load', () => {
  const gg = new Sms(rawRom(), { model: 'gg' });
  gg.ioWrite(0xbf, 0x00); gg.ioWrite(0xbf, 0xc0); // CRAM write addr 0
  gg.ioWrite(0xbe, 0x12); // even write only latches
  assert.equal(gg.vdp.cram[0], 0);
  const saved = JSON.parse(JSON.stringify(gg.saveState()));
  assert.equal(saved.stateBlocks.vdp.ggCramLatch, 0x12);
  const restored = new Sms(rawRom(), { model: 'gg' });
  restored.loadState(saved);
  restored.ioWrite(0xbe, 0x34); // odd write completes the pair
  assert.equal(restored.vdp.cram[0], 0x12);
  assert.equal(restored.vdp.cram[1], 0x34);
});

test('Round 35 save-state: old v3 states without stateBlocks/new fields still load', () => {
  const rom = loadRom('polycore-r35-sms-savestate.sms');
  const sys = createSmsSystem(rom);
  for (let i = 0; i < 5; i++) sys.runFrame();
  const old = JSON.parse(JSON.stringify(sys.saveState()));
  delete old.stateBlocks;
  delete old.vdp.lineIrqCountdown;
  delete old.vdp.ggCramLatch;
  delete old.psg.noisePhase;
  delete old.psg.ggVolume;
  const restored = createSmsSystem(rom);
  restored.loadState(old);
  assert.equal(restored.frames, sys.frames);
  assert.equal(restored.vdp.lineIrqCountdown, 0);
  assert.equal(restored.vdp.ggCramLatch, 0);
  assert.equal(restored.psg.noisePhase, 0);
  assert.equal(restored.psg.ggVolume, 0);
  assert.deepEqual(restored.biosBanks, [0, 0, 1]);
  assert.equal(restored.biosWriteDetected, false);
  assert.equal(restored.biosWrites, 0);
  assert.equal(restored.consoleRegion, sys.consoleRegion);
  restored.runFrame();
  assert.equal(restored.frames, sys.frames + 1);
  assert.equal(restored.saveState().stateBlocks.format, 'SMS35');
  // Unknown block versions/formats are ignored, not fatal.
  const badBlock = JSON.parse(JSON.stringify(sys.saveState()));
  badBlock.stateBlocks.version = 99;
  badBlock.stateBlocks.vdp.lineIrqCountdown = 77;
  badBlock.stateBlocks.psg.ggVolume = 9;
  const fallback = createSmsSystem(rom);
  fallback.loadState(badBlock);
  assert.equal(fallback.vdp.lineIrqCountdown, 0);
  assert.equal(fallback.psg.ggVolume, 0);
  assert.equal(fallback.consoleRegion, sys.consoleRegion);
});

function compare300Frames(label, file) {
  const rom = loadRom(file);
  const a = createSmsSystem(rom);
  for (let frame = 0; frame < 300; frame++) {
    applyInputs(a, frame);
    a.runFrame();
    a.drainSamples();
  }
  const saved = JSON.parse(JSON.stringify(a.saveState()));
  const savedHash = hashSmsState(saved);
  assert.match(savedHash, /^[0-9a-f]{16}$/);
  assert.equal(saved.frames, 300);
  assert.equal(saved.stateBlocks.format, 'SMS35');
  assert.equal(saved.stateBlocks.version, 1);
  assert.equal(saved.version, 3);
  assert.ok(saved.stateBlocks.vdp.lineIrqCountdown >= 0 && saved.stateBlocks.vdp.lineIrqCountdown < LINE_IRQ_DELAY_DOTS);
  assert.ok(saved.stateBlocks.vdp.ggCramLatch >= 0 && saved.stateBlocks.vdp.ggCramLatch <= 0xff);
  assert.ok(saved.stateBlocks.psg.noisePhase === 0 || saved.stateBlocks.psg.noisePhase === 1);
  assert.ok(saved.stateBlocks.psg.ggVolume >= 0 && saved.stateBlocks.psg.ggVolume <= 15);
  assert.equal(saved.stateBlocks.io.consoleRegion, 'export');

  const b = createSmsSystem(rom);
  b.loadState(saved);
  assert.equal(hashSmsState(b.saveState()), savedHash, `${label}: reload matches saved state`);
  assert.deepEqual(b.saveState(), saved, `${label}: JSON reload is byte-identical`);
  assert.equal(b.read8(0xc0ff), 0x35, `${label}: workload ROM marker`);

  let samplesAfterA = 0;
  let samplesAfterB = 0;
  for (let frame = 0; frame < 300; frame++) {
    applyInputs(a, frame);
    applyInputs(b, frame);
    a.runFrame();
    b.runFrame();
    samplesAfterA += a.drainSamples().length;
    samplesAfterB += b.drainSamples().length;
    if (frame === 0 || (frame + 1) % 100 === 0) {
      assert.equal(hashSmsState(b.saveState()), hashSmsState(a.saveState()),
        `${label}: state lockstep at restored frame ${frame + 1}`);
    }
  }
  assert.equal(samplesAfterA, samplesAfterB, `${label}: audio output samples stay identical`);
  assert.ok(samplesAfterA > 100000, `${label}: audio samples produced (${samplesAfterA})`);
  assert.equal(a.frames, 600);
  assert.equal(b.frames, 600);
  const finalA = JSON.stringify(a.saveState());
  const finalB = JSON.stringify(b.saveState());
  assert.equal(finalB, finalA, `${label}: 300 frames after load are byte-identical`);
  assert.equal(hashSmsState(b.saveState()), hashSmsState(a.saveState()));
  assert.equal(a.framebuffer.length, b.framebuffer.length);
  for (let i = 0; i < a.framebuffer.length; i++) {
    if (a.framebuffer[i] !== b.framebuffer[i]) {
      assert.fail(`${label}: framebuffer differs at byte ${i}`);
    }
  }
}

test('Round 35 save-state: 300-frame round trip is exact for SMS and Game Gear', () => {
  compare300Frames('SMS', 'polycore-r35-sms-savestate.sms');
  compare300Frames('GG', 'polycore-r35-gg-savestate.gg');
});

/* ------------------------------------------------------------------ */
/* 5. 16 new test ROMs: files, headers and runtime behaviour          */
/* ------------------------------------------------------------------ */

test('Round 35 ROMs: 16 builders match checked-in files, headers and checksums', () => {
  assert.equal(ROUND35_ROM_BUILDERS.length, 16);
  const productCodes = [];
  for (let i = 0; i < ROUND35_ROM_BUILDERS.length; i++) {
    const { file, build } = ROUND35_ROM_BUILDERS[i];
    const expected = build();
    const disk = loadRom(file);
    assert.equal(disk.length, 0x8000, `${file} size`);
    assert.equal(Buffer.compare(Buffer.from(disk), Buffer.from(expected)), 0, `${file} matches builder`);
    assert.equal(Buffer.from(disk.subarray(0x7ff0, 0x7ff8)).toString('latin1'), 'TMR SEGA', `${file} header`);
    let sum = 0;
    for (let j = 0; j < 0x7ff0; j++) sum = (sum + disk[j]) & 0xffff;
    assert.equal(disk[0x7ffa] | (disk[0x7ffb] << 8), sum, `${file} checksum`);
    const cart = parseSmsRom(disk);
    assert.equal(cart.mapper, 'sega');
    assert.equal(cart.header.productCode, 3501 + i, `${file} product code`);
    assert.equal(cart.model, file.endsWith('.gg') ? 'gg' : 'sms', `${file} model`);
    productCodes.push(cart.header.productCode);
  }
  assert.deepEqual(productCodes, Array.from({ length: 16 }, (_, i) => 3501 + i));
});

test('Round 35 ROM: VDP line IRQ + VBlank IRQ counters', () => {
  const data = loadRom('polycore-r35-vdp-line-irq.sms');
  const runs = [3, 4].map((frames) => {
    const sys = createSmsSystem(data);
    for (let i = 0; i < frames; i++) sys.runFrame();
    assert.equal(sys.read8(0xc003), 0x35);
    assert.equal(sys.read8(0xc002), 0x80, 'last status was VBlank');
    return sys;
  });
  assert.equal(runs[0].read8(0xc001), 3);
  assert.equal(runs[1].read8(0xc001), 4);
  const lines3 = runs[0].read8(0xc000);
  const lines4 = runs[1].read8(0xc000);
  assert.ok(lines3 > 60, `line IRQs ${lines3}`);
  assert.equal(lines4 - lines3, 38, 'one full frame adds the periodic line IRQs');
});

test('Round 35 ROM: VDP flags, collision/overflow latch and priority overlap', () => {
  const data = loadRom('polycore-r35-vdp-flags.sms');
  const sys = createSmsSystem(data);
  for (let i = 0; i < 4; i++) sys.runFrame();
  assert.equal(sys.read8(0xc002), 0x35);
  assert.equal(sys.read8(0xc000), 0xe0, 'VBlank + overflow + collision latched in one read');
  assert.equal(sys.read8(0xc001), 2);
  assert.equal(rgbAtSys(sys, 10, 51), 0x00ff00, 'sprite 0 behind priority background');
  assert.equal(rgbAtSys(sys, 12, 51), 0x00ff00, 'sprite 1 behind priority background');
  assert.equal(rgbAtSys(sys, 41, 51), 0x0000ff, 'sprite in front of normal background');
  assert.equal(rgbAtSys(sys, 137, 51), 0x00ff00, '9th sprite dropped -> background');
});

test('Round 35 ROM: VDP 8-sprite zoom limit, transparent sprite counts', () => {
  const data = loadRom('polycore-r35-vdp-sprites.sms');
  const sys = createSmsSystem(data);
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.read8(0xc002), 0x35);
  assert.equal(sys.read8(0xc000) & 0x40, 0x40, 'sprite overflow flag set');
  assert.equal(sys.read8(0xc000) & 0x20, 0, 'no sprite collision');
  assert.equal(sys.read8(0xc001), 2);
  assert.equal(rgbAtSys(sys, 8, 51), 0x0000ff);
  assert.equal(rgbAtSys(sys, 23, 51), 0x0000ff, 'zoomed sprite spans 16 pixels');
  assert.equal(rgbAtSys(sys, 24, 51), 0x000000);
  assert.equal(rgbAtSys(sys, 8, 56), 0x0000ff);
  assert.equal(rgbAtSys(sys, 8, 57), 0x000000);
  assert.equal(rgbAtSys(sys, 184, 51), 0x000000, '8th transparent sprite uses a slot');
  assert.equal(rgbAtSys(sys, 204, 51), 0x000000, '9th sprite dropped');
});

test('Round 35 ROM: VDP scroll register locks (R0 bit 6/7)', () => {
  const data = loadRom('polycore-r35-vdp-scroll-lock.sms');
  const sys = createSmsSystem(data);
  for (let i = 0; i < 3; i++) sys.runFrame();
  assert.equal(sys.read8(0xc000), 0x35);
  assert.equal(sys.vdp.regs[0] & 0xc0, 0xc0);
  assert.equal(sys.vdp.regs[8], 8);
  assert.equal(sys.vdp.regs[9], 8);
  assert.equal(rgbAtSys(sys, 28, 4), 0xff0000);
  assert.equal(rgbAtSys(sys, 28, 12), 0x0000ff);
  assert.equal(rgbAtSys(sys, 200, 4), 0x00ff00);
  assert.equal(rgbAtSys(sys, 28, 20), 0xffff00);
  assert.equal(rgbAtSys(sys, 200, 20), 0x0000ff);
});

test('Round 35 ROM: VDP VRAM read-buffer/latch and auto-increment sequence', () => {
  const data = loadRom('polycore-r35-vdp-vram-latch.sms');
  const sys = createSmsSystem(data);
  for (let i = 0; i < 2; i++) sys.runFrame();
  const expected = [0x11, 0x22, 0x33, 0x99, 0x22, 0x33, 0xaa, 0xbb, 0xaa, 0xbb, 0x5a];
  assert.deepEqual(expected.map((_, i) => sys.read8(0xc000 + i)), expected);
  assert.equal(sys.read8(0xc00f), 0x35);
  assert.equal(sys.vdp.vram[0x0000], 0xbb, 'wrapped second write at $3fff+1');
  assert.equal(sys.vdp.vram[0x0001], 0x22);
  assert.equal(sys.vdp.vram[0x0002], 0x33);
  assert.equal(sys.vdp.vram[0x0100], 0xaa);
  assert.equal(sys.vdp.vram[0x0101], 0xbb);
  assert.equal(sys.vdp.vram[0x3fff], 0xaa);
  assert.equal(sys.vdp.vram[0x0200], 0x5a);
  assert.equal(sys.vdp.address, 0x0201);
  assert.equal(sys.vdp.readBuffer, 0x5a);
});

test('Round 35 ROM: VDP register timing writes all registers during active rendering', () => {
  const data = loadRom('polycore-r35-vdp-reg-timing.sms');
  const third = createSmsSystem(data);
  for (let i = 0; i < 3; i++) third.runFrame();
  const fourth = createSmsSystem(data);
  for (let i = 0; i < 4; i++) fourth.runFrame();
  assert.equal(fourth.read8(0xc004), 0x35);
  assert.equal(fourth.read8(0xc000), 4);
  assert.equal(fourth.read8(0xc001) - third.read8(0xc001), 0x24, 'line IRQs continue each frame');
  assert.deepEqual(Array.from(fourth.vdp.regs.slice(0, 11)),
    [0x14, 0x60, 0xff, 0xff, 0xff, 0xff, 0xfb, 0x04, 0xb4, 0x04, 0x00]);
});

test('Round 35 ROM: Game Gear CRAM even/odd write latch', () => {
  const data = loadRom('polycore-r35-gg-cram-latch.gg');
  const sys = createSmsSystem(data);
  sys.runFrame();
  assert.equal(sys.model, 'gg');
  assert.equal(sys.read8(0xc000), 0x35);
  assert.equal(sys.vdp.cram[0], 0x56);
  assert.equal(sys.vdp.cram[1], 0x78);
  assert.equal(sys.vdp.cram[32], 0xf0);
  assert.equal(sys.vdp.cram[62], 0x12);
  assert.equal(sys.vdp.cram[63], 0x34);
  assert.equal(sys.vdp.ggCramLatch, 0xf0, 'final even write stays pending');
  assert.equal(sys.vdp.address & 0x3fff, 0x21);
  assert.equal(sys.vdp.readBuffer, 0xf0);
  assert.equal(sys.vdp.regs[1] & 0x40, 0x40);
});

test('Round 35 ROM: PSG tones, 10-bit divider registers and volume latch', () => {
  const data = loadRom('polycore-r35-psg-tones.sms');
  const sys = createSmsSystem(data);
  sys.runFrame();
  assert.equal(sys.read8(0xc000), 0x35);
  assert.deepEqual(sys.psg.tone, [0x1fc, 0x150, 0x0a3]);
  assert.deepEqual(sys.psg.volume, [5, 0, 2, 15]);
  assert.equal(sys.psg.latchedChannel, 3);
  assert.equal(sys.psg.latchedType, 1);
});

test('Round 35 ROM: PSG noise with tone-2 clock and LFSR feedback', () => {
  const data = loadRom('polycore-r35-psg-noise.sms');
  const sys = createSmsSystem(data);
  sys.runFrame();
  assert.equal(sys.read8(0xc000), 0x35);
  assert.equal(sys.psg.tone[2], 0x135);
  assert.equal(sys.psg.noise, 7);
  assert.equal(sys.psg.noise & 3, 3, 'noise rate 3 clocks from tone channel 2');
  assert.equal(sys.psg.noisePeriod(), 0x135);
  assert.notEqual(sys.psg.lfsr, 0x8000, 'LFSR has shifted');
  assert.ok(sys.psg.noisePhase === 0 || sys.psg.noisePhase === 1);
});

test('Round 35 ROM: Game Gear PSG stereo port $06 readback and panning', () => {
  const data = loadRom('polycore-r35-gg-psg-stereo.gg');
  const sys = createSmsSystem(data);
  sys.runFrame();
  assert.equal(sys.model, 'gg');
  assert.equal(sys.read8(0xc001), 0x35);
  assert.equal(sys.read8(0xc000), 0x21);
  assert.equal(sys.psg.stereo, 0x21);
  assert.equal(sys.ioRead(0x06), 0x21);
  assert.deepEqual(sys.psg.channelStereo(0), { left: false, right: true });
  assert.deepEqual(sys.psg.channelStereo(1), { left: true, right: false });
});

test('Round 35 ROM: controller ports $DC/$DD and TH behaviour', () => {
  const data = loadRom('polycore-r35-io-controllers.sms');
  const sys = createSmsSystem(data);
  sys.setButtons(0, SMS_BUTTONS.UP | SMS_BUTTONS.BUTTON1);
  sys.setButtons(1, SMS_BUTTONS.LEFT | SMS_BUTTONS.BUTTON2);
  sys.runFrame();
  const actual = Array.from({ length: 8 }, (_, i) => sys.read8(0xc000 + i));
  assert.deepEqual(actual, [0xee, 0xf6, 0x36, 0xf6, 0xee, 0x36, 0xf6, 0x35]);
  assert.equal(sys.ioControl, 0xaf);
});

test('Round 35 ROM: region probe via port $3F/$DD', () => {
  const data = loadRom('polycore-r35-io-region.sms');
  const jp = createSmsSystem(data);
  jp.runFrame();
  assert.equal(jp.consoleRegion, 'jp');
  assert.equal(jp.read8(0xc000) & 0xc0, 0x00);
  assert.equal(jp.read8(0xc001) & 0xc0, 0x00);
  assert.equal(jp.read8(0xc002), 0x35);
  const exp = createSmsSystem(data, { consoleRegion: 'export' });
  exp.runFrame();
  assert.equal(exp.consoleRegion, 'export');
  assert.equal(exp.read8(0xc000) & 0xc0, 0xc0);
  assert.equal(exp.read8(0xc001) & 0xc0, 0x00);
});

test('Round 35 ROM: BIOS-start target runs after a synthetic BIOS', () => {
  const data = loadRom('polycore-r35-bios-start.sms');
  const sys = createSmsSystem(data, { bios: makeSyntheticBios() });
  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.read8(0xc000), 0x35);
  assert.equal(sys.read8(0xc010), 1);
  assert.equal(sys.read8(0xc011), 0x5a);
  assert.equal(sys.read8(0xc012), 0xff);
  assert.equal(sys.read8(0xc014), 0xcc);
  assert.equal(sys.read8(0xc015), 0xcc);
  assert.equal(sys.memoryControl, 0xab);
  assert.equal(sys.biosWriteDetected, true);
  assert.ok(sys.biosWrites > 0 && sys.biosSlotWrites > 0 && sys.biosMapperWrites > 0);
});

test('Round 35/36/37 catalog: 16 SMS/GG ROMs are in the full 315-entry frontend catalog (Round 32 adds 5 + Round 33 adds 9 + Round 34 adds 4 + Round 35 adds 4 + Round 42 adds 7 + Round 43 adds 26 + Round 44 adds 24 + Round 45 adds 17 PSX test programs)', () => {
  assert.equal(CATALOG_SUPPLEMENT.length, 16);
  assert.ok(CATALOG_SUPPLEMENT.every((entry) => entry.group === 'sms' && entry.path.startsWith('sms/')));
  const all = checkRomCatalog();
  assert.equal(all.ok, true, JSON.stringify({ missing: all.missing, extra: all.extra }));
  assert.equal(all.files.length, 315);
  assert.equal(all.listed.length, 315);
  assert.deepEqual(all.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.deepEqual(all.missing, []);
  assert.deepEqual(all.extra, []);
  const frontend = checkRomCatalog({ catalog: ROM_CATALOG });
  assert.equal(frontend.ok, true);
  assert.equal(frontend.files.length, 315);
  assert.equal(frontend.listed.length, 315);
  assert.deepEqual(frontend.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  for (const entry of CATALOG_SUPPLEMENT) {
    assert.ok(all.files.includes(entry.path), `${entry.path} exists`);
  }
});

test('Round 35 compat and statecheck count all 31 SMS/GG ROMs (Round 51 adds 7, Round 52 adds 1)', async () => {
  const allCompat = listRomFiles(ROM_ROOT);
  assert.equal(allCompat.length, 147, '116 NES + 31 SMS/GG files');
  assert.equal(allCompat.filter((path) => /\.(sms|gg)$/i.test(path)).length, 31);
  const allState = listStateRomEntries(ROM_ROOT);
  assert.equal(allState.length, 147, 'statecheck sees NES + SMS/GG by default');
  assert.equal(allState.filter((entry) => /\.(sms|gg)$/i.test(entry.relativePath)).length, 31);

  const smsFiles = readdirSync(ROM_DIR).filter((name) => /\.(sms|gg)$/i.test(name));
  assert.equal(smsFiles.length, 31);
  const compat = await runCompatFolder(ROM_DIR, { frames: 1, concurrency: 4 });
  assert.equal(compat.length, 31);
  assert.deepEqual(summarizeCompat(compat), { total: 31, ok: 31, fail: 0, unsupported: 0 });
  for (const result of compat) {
    assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    assert.equal(result.framesRun, 1);
    assert.match(result.mapper, /^Sega \((Master System|Game Gear)\)$/);
    assert.match(result.format, /^(Master System|Game Gear)$/);
  }

  const states = runStateCheckFolder(ROM_DIR, { frames: 1, movieFrames: 1 });
  assert.equal(states.length, 31);
  assert.deepEqual(summarizeStateCheck(states), { total: 31, ok: 31, fail: 0 });
  for (const result of states) {
    assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    assert.match(result.stateChecksum, /^[0-9a-f]{16}$/);
    assert.equal(result.stateChecksum, result.reloadedChecksum);
    assert.match(result.continuedChecksum, /^[0-9a-f]{16}$/);
    assert.match(result.rewindChecksum, /^[0-9a-f]{16}$/);
    assert.match(result.replayChecksum, /^[0-9a-f]{16}$/);
    assert.deepEqual(result.errors, []);
  }
  assert.equal(states.some((result) => result.rewindChecksum !== result.replayChecksum), true);
  const single = checkRomState(join(ROM_DIR, 'polycore-r35-gg-savestate.gg'), { frames: 5, movieFrames: 2 });
  assert.equal(single.result, 'OK', single.errors.join('; '));
});
