import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vdp } from '../../systems/sms/Vdp.js';
import { createSmsSystem } from '../../systems/sms/Sms.js';
import { ROUND51_ROMS, ROUND51_ROM_FILES } from '../../scripts/round51-roms.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SMS_DIR = join(ROOT, 'tests', 'roms', 'sms');
const NES_DIR = join(ROOT, 'tests', 'roms');

function fnv1a(bytes) {
  let h = 2166136261 >>> 0;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function rgb(vdp, x, y) {
  const i = (y * vdp.width + x) * 4;
  const fb = vdp.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

// Golden framebuffer hashes (FNV-1a 32-bit) over the core framebuffer.
// SMS is 256x192; GG is the 160x144 cropped framebuffer.
const GOLDEN = Object.freeze({
  'polycore-r51-sms-graphics1.sms': '4f35a936',
  'polycore-r51-sms-text.sms': 'aeb79b90',
  'polycore-r51-sms-graphics2.sms': 'ffa1f607',
  'polycore-r51-sms-multicolor.sms': '8fa44845',
  'polycore-r51-sms-tms-sprites.sms': '97d69059',
  'polycore-r51-gg-graphics2.gg': '1bdd6291',
});

const SCROLL_GOLDEN_IMAGE = 'f70fcbc5';
const SCROLL_GOLDEN_BLANK = '9b741dc5';

test('Round 51 SMS/GG builders match the checked-in ROM files and catalog', () => {
  const smsEntries = ROUND51_ROMS.filter(([kind]) => kind === 'sms');
  assert.equal(smsEntries.length, 7);
  assert.equal(ROUND51_ROM_FILES.length, 10);
  const catalog = checkRomCatalog({ includeRound51: true });
  assert.equal(catalog.ok, true, JSON.stringify({ missing: catalog.missing, extra: catalog.extra }));
  assert.equal(catalog.counts.nes, 116);
  assert.equal(catalog.counts.sms, 30);
  assert.equal(catalog.counts.gb, 83);
  assert.equal(catalog.counts.psx, 96);
  assert.equal(catalog.files.length, 325);
  const full = checkRomCatalog({
    includeDebug: true, includeRound47Debug: true, includeRound48Audio: true,
    includeRound49: true, includeRound50: true, includeRound51: true,
  });
  assert.equal(full.ok, true);
  assert.equal(full.files.length, 341);
  assert.equal(full.listed.length, 341);
  assert.deepEqual(full.counts, { nes: 116, gb: 83, sms: 30, psx: 112 });
  for (const [, file, builder] of smsEntries) {
    assert.deepEqual(builder(), new Uint8Array(readFileSync(join(SMS_DIR, file))), file);
    assert.ok(catalog.files.includes(`sms/${file}`), `${file} is listed`);
  }
  for (const [, file, builder] of ROUND51_ROMS.filter(([kind]) => kind === 'nes')) {
    assert.deepEqual(builder(), new Uint8Array(readFileSync(join(NES_DIR, file))), file);
    assert.ok(catalog.files.includes(file), `${file} is listed`);
  }
});

test('Round 51 SMS/GG TMS9918 mode ROMs render full frames (golden framebuffer hashes)', () => {
  for (const [file, expected] of Object.entries(GOLDEN)) {
    const data = new Uint8Array(readFileSync(join(SMS_DIR, file)));
    const sys = createSmsSystem(data);
    const frames = [];
    for (let i = 0; i < 5; i++) {
      sys.runFrame();
      frames.push(fnv1a(sys.framebuffer));
    }
    assert.equal(frames[4], expected, `${file} golden hash at frame 5 (${frames.join(' ')})`);
    assert.equal(frames[3], expected, `${file} is stable from frame 4`);
    if (file.endsWith('.gg')) {
      assert.equal(sys.width, 160);
      assert.equal(sys.height, 144);
      assert.equal(sys.framebuffer.length, 160 * 144 * 4);
    } else {
      assert.equal(sys.framebuffer.length, 256 * 192 * 4);
    }
  }
});

test('Round 51 SMS mode ROMs set expected TMS state (overflow, mode bits, colours)', () => {
  const run = (file, frames = 3) => {
    const sys = createSmsSystem(new Uint8Array(readFileSync(join(SMS_DIR, file))));
    for (let i = 0; i < frames; i++) sys.runFrame();
    return sys;
  };

  const g1 = run('polycore-r51-sms-graphics1.sms');
  assert.equal(g1.vdp.regs[1] & 0x10, 0, 'Graphics I M1=0');
  assert.equal(g1.vdp.regs[0] & 0x02, 0, 'Graphics I M2=0');
  assert.equal(g1.vdp.regs[1] & 0x08, 0, 'Graphics I M3=0');
  assert.equal(g1.vdp.overflowFlag, true, '5th sprite on a line sets overflow');

  const text = run('polycore-r51-sms-text.sms');
  assert.equal(text.vdp.regs[1] & 0x10, 0x10, 'Text M1=1');
  // Text border is backdrop 16+0 = blue, interior uses R7 high nibble = 3 yellow.
  assert.equal(rgb(text.vdp, 0, 0), 0x0000ff);
  assert.equal(rgb(text.vdp, 248, 0), 0x0000ff);

  const g2 = run('polycore-r51-sms-graphics2.sms');
  assert.equal(g2.vdp.regs[0] & 0x02, 0x02, 'Graphics II M2=1');

  const multi = run('polycore-r51-sms-multicolor.sms');
  assert.equal(multi.vdp.regs[1] & 0x08, 0x08, 'Multicolor M3=1');
  assert.equal(multi.vdp.overflowFlag, true, 'Multicolor 4-sprite line limit');

  const tall = run('polycore-r51-sms-tms-sprites.sms');
  assert.equal(tall.vdp.regs[1] & 0x03, 0x03, '16x16 sprites + 2x zoom');
  assert.equal(tall.vdp.overflowFlag, true);
});

test('Round 51 SMS scroll/blank ROM: line scroll, vertical scroll, blank frame', () => {
  const sys = createSmsSystem(new Uint8Array(readFileSync(join(SMS_DIR, 'polycore-r51-sms-scroll-blank.sms'))));
  const hashes = [];
  let blankPixels = null;
  for (let i = 0; i < 8; i++) {
    sys.runFrame();
    hashes.push(fnv1a(sys.framebuffer));
    if (i === 3) {
      const fb = sys.framebuffer;
      let uniform = true;
      for (let p = 0; p < fb.length; p += 4) {
        if (fb[p] !== 0 || fb[p + 1] !== 0 || fb[p + 2] !== 255) { uniform = false; break; }
      }
      blankPixels = uniform;
    }
  }
  assert.equal(hashes[2], SCROLL_GOLDEN_IMAGE, `scrolled frame hash (${hashes.join(' ')})`);
  assert.equal(hashes[3], SCROLL_GOLDEN_BLANK, `blank frame hash (${hashes.join(' ')})`);
  assert.equal(blankPixels, true, 'display blank frame is all backdrop blue');
  assert.equal(hashes[5], SCROLL_GOLDEN_IMAGE, `scrolled frame repeats (${hashes.join(' ')})`);
  assert.equal(hashes[6], SCROLL_GOLDEN_IMAGE);
  assert.equal(sys.vdp.regs[9], 5, 'R9 vertical scroll value');
});

test('Round 51 TMS unit: text uses pattern bits 7..2, zoom/tall mapping, mode-3 sprites, R8/R9 ignored', () => {
  // Text glyph bit 7 -> first pixel; bits 1..0 are ignored.
  let v = new Vdp();
  v.regs[1] = 0x50; v.regs[2] = 0x0e; v.regs[7] = 0x30;
  v.cram[3] = 0x0f; v.cram[16] = 0x30;
  v.vram[0x3800] = 1;
  v.vram[8] = 0xfc; // bits 7..2 set, bits 1..0 ignored
  v.renderLine(0);
  for (let px = 0; px < 6; px++) assert.equal(rgb(v, 8 + px, 0), 0xffff00, `text pixel ${px}`);
  assert.equal(rgb(v, 14, 0), 0x0000ff);

  // Mode 0: 16x16 sprites with 2x zoom; quadrants map to tiles 4/5/6/7.
  v = new Vdp();
  v.regs[0] = 0x00; v.regs[1] = 0x43; // display on, tall, zoom
  v.regs[2] = 0x0e; v.regs[3] = 0x20; v.regs[4] = 0x00; v.regs[5] = 0x76; v.regs[6] = 0x00;
  v.cram[16] = 0x30; // backdrop blue
  v.cram[17] = 0x0f; // sprite colour 1 yellow
  v.vram[4 * 8] = 0xff; // top-left quadrant
  v.vram[7 * 8] = 0xff; // bottom-right quadrant
  v.vram[0x3b00] = 0; // Y=0 -> top line 1
  v.vram[0x3b01] = 10; // X=10
  v.vram[0x3b02] = 4; // base pattern tile 4
  v.vram[0x3b03] = 1; // colour 1
  v.renderLine(1);
  assert.equal(rgb(v, 10, 1), 0xffff00, 'top-left visible');
  assert.equal(rgb(v, 26, 1), 0x0000ff, 'top-right transparent');
  v.renderLine(17);
  assert.equal(rgb(v, 10, 17), 0x0000ff, 'bottom-left transparent');
  assert.equal(rgb(v, 26, 17), 0xffff00, 'bottom-right visible');
  v.renderLine(33);
  assert.equal(rgb(v, 10, 33), 0x0000ff, 'below 32-pixel sprite');

  // Mode 3: multicolor background row bytes + sprites (4 per line).
  v = new Vdp();
  v.regs[0] = 0x00; v.regs[1] = 0x48; v.regs[2] = 0x0e; v.regs[4] = 0x00; v.regs[5] = 0x76; v.regs[6] = 0x00;
  v.cram[16] = 0x30; v.cram[1] = 0x03; v.cram[2] = 0x0c; v.cram[17] = 0x0f;
  v.vram[0x3800] = 1;
  v.vram[0x3800 + 32] = 1; // tile row 1, col 0
  v.vram[0x3800 + 33] = 1; // tile row 1, col 1
  v.vram[1 * 8 + 0] = 0x12;
  v.vram[1 * 8 + 1] = 0x30;
  v.vram[1 * 8 + 2] = 0x12; // y=8..11 (tile row 1 uses pattern byte 2)
  for (let row = 0; row < 8; row++) v.vram[2 * 8 + row] = 0xff; // sprite pattern tile 2 solid
  v.vram[0x3b00] = 0; v.vram[0x3b01] = 0; v.vram[0x3b02] = 2; v.vram[0x3b03] = 1;
  v.renderLine(8);
  assert.equal(rgb(v, 0, 8), 0xffff00, 'sprite over multicolor background');
  assert.equal(rgb(v, 10, 8), 0xff0000, 'mode-3 block byte 2 high nibble red');
  assert.equal(rgb(v, 14, 8), 0x00ff00, 'mode-3 block byte 2 low nibble green');
  v.vram[0x3b01] = 40; // move sprite away
  v.renderLine(8);
  assert.equal(rgb(v, 8, 8), 0xff0000, 'multicolor pattern byte 2 at y=8 (row 4..7 of tile row 1)');

  // Scroll registers R8/R9 are not applied in TMS modes (SMS Power Modes).
  v = new Vdp();
  v.regs[0] = 0x00; v.regs[1] = 0x40; v.regs[2] = 0x0e; v.regs[3] = 0x20; v.regs[4] = 0x00;
  v.regs[8] = 0x77; v.regs[9] = 0x33; v.cram[16] = 0x30; v.cram[1] = 0x03; v.cram[2] = 0x0c;
  v.vram[0x3800] = 1; v.vram[8] = 0x80; v.vram[0x0800] = 0x20;
  v.renderLine(0);
  assert.equal(rgb(v, 0, 0), 0x00ff00, 'mode 0 ignores R8/R9');

  // Display blank in a TMS mode returns the R7 backdrop everywhere.
  v.regs[1] &= ~0x40;
  v.renderLine(0);
  assert.equal(rgb(v, 0, 0), 0x0000ff);
});
