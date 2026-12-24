import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Gpu,
  GPU_RESET_STATUS,
  GPU_STATUS,
  GPU_NOT_MODELLED,
  GPU_DITHER_TABLE,
  GPU_VRAM_HALFWORDS,
  GPU_FRAMEBUFFER_WIDTH,
  GPU_FRAMEBUFFER_HEIGHT,
  GPU_FRAMEBUFFER_BYTES,
  GPU_VERSION,
  signExtend11,
  rgb888ToRgb555,
  unpackRgb555,
  ditherChannel,
  blendRgb555,
  decodeFillParams,
  decodeCopyParams,
  decodeVertex,
  triangleEdgesFit,
} from '../../systems/psx/Gpu.js';

function setupGpu() {
  const gpu = new Gpu();
  gpu.writeGp0(0xe3000000); // draw area TL (0,0)
  gpu.writeGp0(0xe403bd3f); // draw area BR (319,239)
  return gpu;
}

function gp0(gpu, ...words) {
  for (const word of words) gpu.writeGp0(word >>> 0);
}

function countVram(gpu, value, x0 = 0, y0 = 0, x1 = 1023, y1 = 511) {
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (gpu.readVram(x, y) === value) count++;
    }
  }
  return count;
}

function snapshotVram(gpu) {
  return new Uint16Array(gpu.vram);
}

function fbPixel(gpu, x, y) {
  const fb = gpu.getFramebuffer();
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

test('Round 39 PSX GPU: reset value, registers and GP1(00h) reset semantics', () => {
  const gpu = new Gpu();
  assert.equal(gpu.vram.length, GPU_VRAM_HALFWORDS);
  assert.equal(gpu.vram.length, 1024 * 512);
  assert.equal(gpu.framebuffer.length, GPU_FRAMEBUFFER_BYTES);
  assert.equal(GPU_FRAMEBUFFER_WIDTH, 320);
  assert.equal(GPU_FRAMEBUFFER_HEIGHT, 240);
  assert.equal(gpu.getStatus(), GPU_RESET_STATUS);
  assert.equal(GPU_RESET_STATUS, 0x14802000);
  assert.equal(GPU_VERSION, 2);
  assert.equal(gpu.read32(4), 0x14802000);

  // GPUSTAT.28 WFEP, .26 IDLE, .23 DMSK, .13 ODE2(always 1 with interlace off).
  assert.equal(gpu.displayDisabled, true);
  assert.equal(gpu.dmaDirection, 0);
  assert.equal(gpu.drawAreaX2, 0);
  assert.equal(gpu.displayX2, 0x200 + 256 * 10);
  assert.equal(gpu.displayY2, 0x010 + 240);
  assert.ok(GPU_NOT_MODELLED.length >= 8);
  assert.ok(GPU_NOT_MODELLED.some((item) => /2 MB|TBY2/i.test(item)));
  assert.ok(GPU_NOT_MODELLED.some((item) => /24-bit|LBS/i.test(item)));
  assert.ok(GPU_NOT_MODELLED.some((item) => /DDA|subpixel/i.test(item)));

  // GP1(07h) is Vertical Display Range, NOT reset; reset is GP1(00h).
  gpu.writeGp1(0x07040010);
  assert.equal(gpu.displayY1, 0x10);
  assert.equal(gpu.displayY2, 0x100);
  assert.equal(gpu.getStatus() & GPU_STATUS.WFEP, GPU_STATUS.WFEP, 'GP1(07h) does not reset the GPU');

  // Dirty state, VRAM content and check that GP1(00h) restores reset values
  // without clearing VRAM (reset is register/attribute only).
  gpu.writeVram(5, 5, 0x1234);
  gpu.writeGp0(0xe1000200); // dither on
  gpu.writeGp0(0xe5000005); // draw offset
  gpu.writeGp0(0xe6000003); // masks
  gpu.writeGp1(0x03000000); // display on
  gpu.writeGp1(0x04000002); // DMA direction WFEP
  gpu.writeGp1(0x08000021); // 320x240, interlace on
  gpu.writeGp0(0x1f000000); // IRQ
  assert.equal(gpu.getStatus() & 0x80000000, 0, 'GPUSTAT.31 ODE is not modelled and stays 0');
  gpu.writeGp1(0x00000000); // GP1(00h) reset
  assert.equal(gpu.getStatus(), GPU_RESET_STATUS);
  assert.equal(gpu.drawMode, 0);
  assert.equal(gpu.drawOffsetX, 0);
  assert.equal(gpu.drawOffsetY, 0);
  assert.equal(gpu.maskSettings, 0);
  assert.equal(gpu.displayDisabled, true);
  assert.equal(gpu.dmaDirection, 0);
  assert.equal(gpu.irq, false);
  assert.equal(gpu.readVram(5, 5), 0x1234, 'reset does not clear VRAM');
});

test('Round 39 PSX GPU: GPUSTAT ready, DMA-request, field and interlace bits', () => {
  const gpu = setupGpu();
  gpu.writeGp1(0x03000000); // display on: DMSK=0
  let status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.DMSK, 0);
  assert.equal(status & GPU_STATUS.WFEP, GPU_STATUS.WFEP);
  assert.equal(status & GPU_STATUS.IDLE, GPU_STATUS.IDLE);
  assert.equal(status & GPU_STATUS.RFFL, 0);
  assert.equal(status & GPU_STATUS.DREQ, 0, 'GP1(04h)=0 -> no DMA request');
  assert.equal((status >>> 29) & 3, 0);

  // GP1(04h)=1 (WFNF): DREQ=1 in the immediate model, DMD field = 1.
  gpu.writeGp1(0x04000001);
  status = gpu.getStatus();
  assert.equal((status >>> 29) & 3, 1);
  assert.equal(status & GPU_STATUS.DREQ, GPU_STATUS.DREQ);

  // GP1(04h)=2 (WFEP): multi-word command clears WFEP and IDLE.
  gpu.writeGp1(0x04000002);
  status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.WFEP, GPU_STATUS.WFEP);
  assert.equal(status & GPU_STATUS.DREQ, GPU_STATUS.DREQ);
  gp0(gpu, 0x020000ff); // fill command header only (needs 3 words)
  status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.WFEP, 0, 'parameter phase clears WFEP');
  assert.equal(status & GPU_STATUS.IDLE, 0, 'parameter phase clears IDLE');
  assert.equal(status & GPU_STATUS.DREQ, 0, 'WFEP mode has no DREQ while WFEP=0');
  gp0(gpu, 0x00000000, 0x00f00140);
  status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.WFEP, GPU_STATUS.WFEP);
  assert.equal(status & GPU_STATUS.IDLE, GPU_STATUS.IDLE);
  assert.equal(status & GPU_STATUS.DREQ, GPU_STATUS.DREQ);

  // CPU->VRAM upload waiting for data: WFEP=1 but IDLE=0 (PSX-SPX ready bits).
  gp0(gpu, 0xa0000000, 0, 0x00010002);
  status = gpu.getStatus();
  assert.equal(gpu.cpuWrite !== null, true);
  assert.equal(status & GPU_STATUS.WFEP, GPU_STATUS.WFEP);
  assert.equal(status & GPU_STATUS.IDLE, 0);
  assert.equal(status & GPU_STATUS.DREQ, GPU_STATUS.DREQ);
  gp0(gpu, 0x00000000);
  assert.equal(gpu.cpuWrite, null);
  assert.equal(gpu.getStatus() & GPU_STATUS.IDLE, GPU_STATUS.IDLE);

  // GP1(04h)=3 (RFFL): RFFL rises after GP0(C0h) parameters, DREQ follows RFFL.
  gpu.writeGp1(0x04000003);
  status = gpu.getStatus();
  assert.equal((status >>> 29) & 3, 3);
  assert.equal(status & GPU_STATUS.RFFL, 0);
  assert.equal(status & GPU_STATUS.DREQ, 0);
  assert.equal(status & GPU_STATUS.IDLE, GPU_STATUS.IDLE);
  gp0(gpu, 0xc0000000, 0, 0x00010002); // read 2 pixels = 1 word
  status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.RFFL, GPU_STATUS.RFFL);
  assert.equal(status & GPU_STATUS.DREQ, GPU_STATUS.DREQ);
  assert.equal(status & GPU_STATUS.WFEP, GPU_STATUS.WFEP);
  assert.equal(status & GPU_STATUS.IDLE, 0);
  gpu.read32(0); // GPUREAD completes the transfer
  status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.RFFL, 0);
  assert.equal(status & GPU_STATUS.DREQ, 0);
  assert.equal(status & GPU_STATUS.IDLE, GPU_STATUS.IDLE);
  // GP1(01h) aborts a readback.
  gp0(gpu, 0xc0000000, 0, 0x00010004);
  assert.equal(gpu.getStatus() & GPU_STATUS.RFFL, GPU_STATUS.RFFL);
  gpu.writeGp1(0x01000000);
  assert.equal(gpu.getStatus() & GPU_STATUS.RFFL, 0);

  // GP1(08h) fields: HDS2, HDS, VDS, NPB, LBS, IRS and the v2 interlace field bit.
  gpu.writeGp1(0x04000000);
  gpu.writeGp1(0x0800007d); // HDS2=1, HDS=1, VDS=1, NPB=1, LBS=1, IRS=1
  status = gpu.getStatus();
  assert.equal(status & GPU_STATUS.HDS2, GPU_STATUS.HDS2);
  assert.equal((status >>> 17) & 3, 1);
  assert.equal(status & GPU_STATUS.VDS, GPU_STATUS.VDS);
  assert.equal(status & GPU_STATUS.NPB, GPU_STATUS.NPB);
  assert.equal(status & GPU_STATUS.LBS, GPU_STATUS.LBS);
  assert.equal(status & GPU_STATUS.IRS, GPU_STATUS.IRS);
  assert.equal(gpu.interlaceField, true);
  assert.equal(status & GPU_STATUS.ODE2, GPU_STATUS.ODE2, 'reset field is long (1)');
  gpu.toggleField();
  assert.equal(gpu.getStatus() & GPU_STATUS.ODE2, 0, 'interlace on: bit 13 follows the field');
  gpu.toggleField();
  assert.equal(gpu.getStatus() & GPU_STATUS.ODE2, GPU_STATUS.ODE2);
  // With interlace off bit 13 is always 1, regardless of the stored field flag.
  gpu.writeGp1(0x08000001);
  gpu.interlaceField = false;
  assert.equal(gpu.getStatus() & GPU_STATUS.ODE2, GPU_STATUS.ODE2);
  assert.equal(gpu.getStatus() & GPU_STATUS.IRS, 0);

  // PBW/PBC status bits mirror GP0(E6h); IRQ bit is GP0(1Fh)/GP1(02h).
  gpu.writeGp0(0xe6000003);
  assert.equal(gpu.getStatus() & GPU_STATUS.PBW, GPU_STATUS.PBW);
  assert.equal(gpu.getStatus() & GPU_STATUS.PBC, GPU_STATUS.PBC);
  gpu.writeGp0(0x1f000000);
  assert.equal(gpu.getStatus() & GPU_STATUS.IRQ, GPU_STATUS.IRQ);
  gpu.writeGp1(0x02000000);
  assert.equal(gpu.getStatus() & GPU_STATUS.IRQ, 0);
  gpu.writeGp1(0x00000000);
  assert.equal(gpu.getStatus(), GPU_RESET_STATUS);
});

test('Round 39 PSX GPU: fill rect rounding, masking, wrapping, mask-bit clear and source bypass', () => {
  assert.deepEqual(decodeFillParams(0x01ff, 0x01ff, 17, 3), {
    x: 0x1f0, y: 0x1ff, width: 32, height: 3,
  });
  assert.deepEqual(decodeFillParams(0, 0, 0, 0), { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(decodeFillParams(0, 0, 1, 1), { x: 0, y: 0, width: 16, height: 1 });
  assert.deepEqual(decodeFillParams(0, 0, 0x3ff, 0x1ff), { x: 0, y: 0, width: 0x400, height: 0x1ff });

  const gpu = new Gpu();
  // Deliberately hostile state: tiny draw area, offset, dither, PBW+PBC and a
  // pre-set mask bit at the destination. Fill must ignore all of them.
  gpu.writeGp0(0xe3000000);
  gpu.writeGp0(0xe4000000);
  gpu.writeGp0(0xe50007ff);
  gpu.writeGp0(0xe1000200);
  gpu.writeGp0(0xe6000003);
  gpu.writeVram(0x1f0, 0x1ff, 0x8000);
  // colour 0xFF00F8 -> R=0xF8 (bit-replication after >>3 = 0x1F), G=0, B=0xFF;
  // low 3 bits are dropped, bit 15 is cleared.
  gp0(gpu, 0x02ff00f8, (0x01ff << 16) | 0x01ff, (2 << 16) | 17);
  // X is masked to 0x1F0, Y to 0x1FF; width 17 rounds up to 32; height 2.
  assert.equal(gpu.readVram(0x1f0, 0x1ff), rgb888ToRgb555(0xf8, 0x00, 0xff));
  assert.equal(gpu.readVram(0x1f0, 0x1ff) & 0x8000, 0, 'fill clears mask bit 15');
  assert.equal(gpu.readVram(0x20f, 0x1ff) & 0x7fff, 0x7c1f);
  assert.equal(gpu.readVram(0x210, 0x1ff), 0, 'width 17 rounded to 32 stops at x=0x20F');
  assert.equal(gpu.readVram(0x1f0, 0x00) & 0x7fff, 0x7c1f, 'y=0x1FF with height 2 wraps to row 0');
  assert.equal(gpu.readVram(0x210, 0x00), 0, 'wrapped row 0 also stops at x=0x20F');
  assert.equal(gpu.readVram(0x1f0, 0x1ff), 0x7c1f, 'fill ignores the PBC mask check and clears bit 15');
  // Zero-width/zero-height fill draws nothing.
  gp0(gpu, 0x0200ff00, 0, 0);
  gp0(gpu, 0x0200ff00, 0, (1 << 16) | 0);
  assert.equal(gpu.readVram(0, 0), 0);
  // Wrapping across the VRAM right/bottom edge.
  gp0(gpu, 0x020000ff, (0x1ff << 16) | 0x3f0, (1 << 16) | 32);
  assert.equal(gpu.readVram(0x3f0, 0x1ff) & 0x7fff, 0x001f);
  assert.equal(gpu.readVram(0x00, 0x1ff) & 0x7fff, 0x001f);
  assert.equal(gpu.readVram(0x0f, 0x1ff) & 0x7fff, 0x001f, '32 pixels from x=0x3F0 wrap to x=0..0x0F');
  assert.equal(gpu.readVram(0x10, 0x1ff), 0, 'wrapped fill stops at x=0x0F');
});

test('Round 39 PSX negative: fill without rounding would draw 17 pixels and a mask-respecting fill would keep masked pixels', () => {
  const gpu = setupGpu();
  gpu.writeGp0(0xe6000002); // PBC on
  gpu.writeVram(0, 0, 0x8000 | 0x1234); // masked destination pixel
  gp0(gpu, 0x020000ff, 0, (1 << 16) | 17); // width 17 rounds up to 32
  // Rejected variant without rounding: only x=0..16 would be filled.
  let filled = 0;
  for (let x = 0; x < 64; x++) if (gpu.readVram(x, 0) === 0x001f) filled++;
  assert.equal(filled, 32);
  assert.notEqual(filled, 17);
  assert.equal(gpu.readVram(31, 0), 0x001f, 'rounded width reaches x=31');
  assert.equal(gpu.readVram(32, 0), 0);
  // Rejected variant that checks PBC for fill would keep the masked value.
  assert.equal(gpu.readVram(0, 0), 0x001f);
  assert.notEqual(gpu.readVram(0, 0), 0x8000 | 0x1234);
});

test('Round 39 PSX GPU: CPU->VRAM blit halfword order, odd pixel count, VRAM copy and C0 readback', () => {
  const gpu = new Gpu();
  // A0h upload: 3 pixels wide, 1 high -> 2 words; the high half of the second
  // word is padding and must not be written.
  gpu.writeVram(3, 20, 0xeeee);
  gp0(gpu, 0xa0000000, 20 << 16, (1 << 16) | 3);
  gp0(gpu, 0xbbbbaaaa, 0xddddcccc);
  assert.equal(gpu.cpuWrite, null);
  assert.equal(gpu.readVram(0, 20), 0xaaaa, 'low halfword goes to the first pixel');
  assert.equal(gpu.readVram(1, 20), 0xbbbb, 'high halfword goes to the second pixel');
  assert.equal(gpu.readVram(2, 20), 0xcccc, 'low halfword of word 2 goes to pixel 3');
  assert.equal(gpu.readVram(3, 20), 0xeeee, 'padding halfword is not written');
  assert.equal(gpu.readVram(4, 20), 0, 'row width is not exceeded');

  // VRAM->VRAM copy 0x80h with overlap: each row piece is read before written.
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) gpu.writeVram(10 + x, 10 + y, 0x100 + y * 16 + x);
  }
  const before = snapshotVram(gpu);
  gp0(gpu, 0x80000000, (10 << 16) | 10, (10 << 16) | 12, (4 << 16) | 4);
  assert.equal(gpu.readVram(12, 10), before[(10 << 10) | 10], 'dest gets original source (read before write)');
  assert.equal(gpu.readVram(13, 10), before[(10 << 10) | 11]);
  assert.equal(gpu.readVram(15, 10), before[(10 << 10) | 13]);
  assert.equal(gpu.readVram(12, 11), before[(11 << 10) | 10]);
  assert.equal(gpu.readVram(15, 13), before[(13 << 10) | 13]);
  assert.equal(decodeCopyParams(0, 0, 0, 0).width, 1024, 'copy size 0 means 1024');
  assert.equal(decodeCopyParams(0, 0, 0, 0).height, 512);

  // Mask handling of copy: PBC skips masked destinations, PBW sets bit 15.
  gpu.maskSettings = 2;
  gpu.writeVram(12, 11, 0x8800);
  const keep = gpu.readVram(12, 11);
  gp0(gpu, 0x80000000, (10 << 16) | 11, (10 << 16) | 12, (1 << 16) | 1);
  assert.equal(gpu.readVram(12, 11), keep, 'PBC leaves a masked destination unchanged');
  gpu.maskSettings = 1;
  gp0(gpu, 0x80000000, (11 << 16) | 10, (11 << 16) | 13, (1 << 16) | 1);
  assert.equal(gpu.readVram(13, 11) & 0x8000, 0x8000, 'PBW sets bit 15 on copy destination');

  // C0h readback: GPUREAD returns packed halfwords; odd pixel count pads the
  // high half of the last word from X+Xsize on the last row (PSX-SPX).
  gpu.writeVram(0, 20, 0xaaaa);
  gpu.writeVram(1, 20, 0xbbbb);
  gpu.writeVram(2, 20, 0xcccc);
  gpu.writeVram(3, 20, 0xeeee);
  gp0(gpu, 0xc0000000, 20 << 16, (1 << 16) | 3);
  assert.ok(gpu.vramRead);
  assert.equal(gpu.read32(4) & GPU_STATUS.RFFL, GPU_STATUS.RFFL);
  assert.equal(gpu.read32(0), 0xbbbbaaaa);
  assert.equal(gpu.read32(0), ((0xeeee << 16) | 0xcccc) >>> 0, 'second word = CCCC + padding EEEE');
  assert.equal(gpu.read32(4) & GPU_STATUS.RFFL, 0);
  assert.equal(gpu.read32(4) & GPU_STATUS.IDLE, GPU_STATUS.IDLE);
  // GP1(10h+2) latches the texture window into GPUREAD when no readback runs.
  gpu.writeGp0(0xe2001234);
  gpu.writeGp1(0x10000002);
  assert.equal(gpu.read32(0) & 0xfffff, 0x1234);
  gpu.writeGp1(0x10000007);
  assert.equal(gpu.read32(0), GPU_VERSION);
});

test('Round 39 PSX GPU: texture pages, CLUT selection, STP and texture window sampling', () => {
  const gpu = new Gpu();
  // 4-bit texture page 0: u=0..7 on row 0 (indices 0..7).
  gpu.writeVram(0, 0, 0x3210);
  gpu.writeVram(1, 0, 0x7654);
  const clut = 1 | (8 << 6); // CLUT at (16, 8)
  const clutEntries = [0x0000, 0x001f, 0x83e0, 0x7c00, 0x03ff, 0x7c1f, 0x7fe0, 0x7fff];
  clutEntries.forEach((value, i) => gpu.writeVram(16 + i, 8, value));

  assert.equal(gpu.sampleTexture(0, clut, 0, 0, 0), null, 'CLUT entry 0000h is transparent');
  assert.deepEqual(gpu.sampleTexture(0, clut, 1, 0, 0), { color: 0x001f, stp: false });
  assert.deepEqual(gpu.sampleTexture(0, clut, 2, 0, 0), { color: 0x03e0, stp: true });
  assert.deepEqual(gpu.sampleTexture(0, clut, 3, 0, 0), { color: 0x7c00, stp: false });
  assert.deepEqual(gpu.sampleTexture(0, clut, 4, 0, 0), { color: 0x03ff, stp: false });
  assert.deepEqual(gpu.sampleTexture(0, clut, 5, 0, 0), { color: 0x7c1f, stp: false });
  assert.deepEqual(gpu.sampleTexture(0, clut, 7, 0, 0), { color: 0x7fff, stp: false });

  // 8-bit page: TBX=2 -> x=128, TPF=1; low byte is even u, high byte odd u.
  gpu.writeVram(128, 0, 0x0201);
  const tpage8 = 2 | (1 << 7);
  assert.deepEqual(gpu.sampleTexture(tpage8, clut, 0, 0, 0), { color: 0x001f, stp: false });
  assert.deepEqual(gpu.sampleTexture(tpage8, clut, 1, 0, 0), { color: 0x03e0, stp: true });

  // 15-bit page: TBX=3 -> x=192, TPF=2; TBY bit 4 adds 256 rows.
  gpu.writeVram(192, 0, 0x8000 | 0x7c1f);
  gpu.writeVram(192, 256, 0x03ff);
  const tpage15 = 3 | (2 << 7);
  assert.deepEqual(gpu.sampleTexture(tpage15, clut, 0, 0, 0), { color: 0x7c1f, stp: true });
  assert.deepEqual(gpu.sampleTexture(tpage15 | 0x10, clut, 0, 0, 0), { color: 0x03ff, stp: false });
  // Different CLUT X (CLX=2 -> x=32) reads other entries.
  gpu.writeVram(32, 8, 0x0000);
  gpu.writeVram(33, 8, 0x7fff);
  const otherClut = 2 | (8 << 6);
  assert.equal(gpu.sampleTexture(0, otherClut, 0, 0, 0), null);
  assert.equal(gpu.sampleTexture(0, otherClut, 1, 0, 0).color, 0x7fff);
  // CLUT Y is 9 bits (bits 6..14): entry 1 at (17,9).
  gpu.writeVram(17, 9, 0x1234);
  const lowClut = 1 | (9 << 6);
  assert.equal(gpu.sampleTexture(0, lowClut, 1, 0, 0).color, 0x1234, 'CLUT Y=9 selects row 9');
  assert.equal(gpu.sampleTexture(0, lowClut, 1, 0, 0).stp, false);

  // Texture window: maskX=1 (8 pixels), offsetX=1 shifts u=0..7 to u=8..15.
  gpu.writeVram(2, 0, 0x0005); // u=8 -> index 5
  const window = 1 | (1 << 10);
  const wu = gpu.sampleTexture(0, clut, 0, 0, window);
  assert.equal(wu.color, 0x7c1f, 'texture window masks u to 8..15');
  // maskY=1, offsetY=1 shifts row 0 to row 8; put index 4 there.
  gpu.writeVram(0, 8, 0x0004);
  const wy = 1 | (1 << 5) | (1 << 15);
  assert.equal(gpu.sampleTexture(0, clut, 0, 0, wy).color, 0x03ff);
});

test('Round 39 PSX negative: wrong halfword/nibble order, opaque texel 0 or missing flip/CLUT differ', () => {
  const gpu = new Gpu();
  gpu.writeVram(0, 0, 0x3210);
  gpu.writeVram(1, 0, 0x7654);
  const clut = 1 | (8 << 6);
  const entries = [0x0000, 0x001f, 0x03e0, 0x7c00, 0x03ff, 0x7c1f, 0x7fe0, 0x7fff];
  entries.forEach((v, i) => gpu.writeVram(16 + i, 8, v));

  // Rejected variant A: reversed nibble order inside the halfword (u=1 would
  // read nibble 2 instead of nibble 1: green instead of red).
  const actualU1 = gpu.sampleTexture(0, clut, 1, 0, 0).color;
  const rejectedIndex = (gpu.readVram(0, 0) >>> ((3 - (1 & 3)) * 4)) & 0xf;
  const rejectedU1 = gpu.readVram(16 + rejectedIndex, 8) & 0x7fff;
  assert.equal(actualU1, 0x001f);
  assert.equal(rejectedU1, 0x03e0);
  assert.notEqual(actualU1, rejectedU1);

  // Rejected variant B: treating entry 0000h as opaque black instead of transparent.
  assert.equal(gpu.sampleTexture(0, clut, 0, 0, 0), null);
  assert.notEqual(gpu.sampleTexture(0, clut, 0, 0, 0), { color: 0x0000, stp: false });

  // Rejected variant C: CLUT at wrong Y (e.g. ignoring CLY) reads 0000h.
  const wrongClut = 1 | (0 << 6);
  assert.equal(gpu.sampleTexture(0, wrongClut, 1, 0, 0), null);
  assert.notEqual(gpu.sampleTexture(0, clut, 1, 0, 0), null);

  // Rejected variant D: rectangle X flip ignored. Build a 2x2 raw sprite and
  // compare normal vs flipped vs the rejected unflipped output.
  const g2 = setupGpu();
  g2.writeVram(0, 0, 0x0021); // row 0: index 1, index 2
  g2.writeVram(0, 1, 0x0043); // row 1: index 3, index 4
  g2.writeVram(16, 8, 0x0000);
  g2.writeVram(17, 8, 0x001f);
  g2.writeVram(18, 8, 0x03e0);
  g2.writeVram(19, 8, 0x7c00);
  g2.writeVram(20, 8, 0x03ff);
  const drawSprite = (drawMode, u) => {
    const g = setupGpu();
    g.vram.set(g2.vram);
    g.writeGp0(0xe1000000 | drawMode);
    gp0(g, 0x65000000, (0 << 16) | 32, 0x02010000 | u, (2 << 16) | 2);
    return g;
  };
  // Sprite is drawn at (32,0), away from the texture page at (0,0)..(0,1).
  const normal = drawSprite(0, 0);
  const flipX = drawSprite(0x1000, 1); // U=1 with decrementing U for X flip
  assert.equal(normal.readVram(32, 0), 0x001f);
  assert.equal(normal.readVram(33, 0), 0x03e0);
  assert.equal(flipX.readVram(32, 0), 0x03e0);
  assert.equal(flipX.readVram(33, 0), 0x001f);
  assert.notEqual(flipX.readVram(32, 0), normal.readVram(32, 0), 'X flip uses E1 bit 12');
  const rejectedUnflipped = normal.readVram(32, 0);
  assert.notEqual(flipX.readVram(32, 0), rejectedUnflipped);
});

test('Round 39 PSX GPU: semi-transparency modes 0-3, clamping, STP gating and modulation', () => {
  const red = 0x001f;
  const blue = 0x7c00;
  assert.equal(blendRgb555(red, blue, 0), 15 | (15 << 10), 'mode 0: (B+F)/2 truncates');
  assert.equal(blendRgb555(red, blue, 1), 0x7c1f, 'mode 1: B+F');
  assert.equal(blendRgb555(red, blue, 2), 0x7c00, 'mode 2: B-F clamps at 0');
  assert.equal(blendRgb555(red, blue, 3), 7 | (31 << 10), 'mode 3: B+F/4 with F>>2');
  assert.equal(blendRgb555(0x7fff, 0x7fff, 1), 0x7fff, 'mode 1 clamps at 31');
  assert.equal(blendRgb555(0x7fff, 0, 2), 0, 'mode 2 clamps at 0');
  assert.equal(blendRgb555(0x7fff, 0x7fff, 3), 0x7fff, 'mode 3 clamps at 31');
  assert.equal(blendRgb555(0x7fff, 0, 0), 15 | (15 << 5) | (15 << 10));
  // Untextured red + blue average via an actual primitive (BBGGRR colors).
  const red24 = 0x0000ff;
  const blue24 = 0xff0000;
  for (let mode = 0; mode < 4; mode++) {
    const gpu = setupGpu();
    gp0(gpu, 0x02000000 | blue24, 0, (1 << 16) | 16); // fill blue row 0 16px
    assert.equal(gpu.readVram(0, 0), blue);
    gpu.writeGp0(0xe1000000 | (mode << 5)); // ABR=mode, dither off
    gp0(gpu, 0x62000000 | red24, 0, (1 << 16) | 16); // semi red rect over blue
    assert.equal(gpu.readVram(0, 0) & 0x7fff, blendRgb555(red, blue, mode), `mode ${mode}`);
  }
  // Textured semi uses STP from CLUT entry/texel; without STP it stays opaque.
  // Texture page TBX=1 (x=64) so drawing at (0,0) does not overwrite texels.
  const gpu = setupGpu();
  gp0(gpu, 0x02101010, 0, (1 << 16) | 16); // dark gray background
  gpu.writeVram(64, 0, 0x0021); // u=0 index1 (STP=0), u=1 index2 (STP=1)
  gpu.writeVram(17, 8, 0x001f); // CLUT entry 1: red, STP=0
  gpu.writeVram(18, 8, 0x801f); // CLUT entry 2: red, STP=1
  gpu.writeGp0(0xe1000001); // TBX=1, ABR=0 average
  gp0(gpu, 0x66808080, 0, 0x02010000, (1 << 16) | 2);
  assert.equal(gpu.readVram(0, 0), 0x001f, 'STP=0 texel is opaque red and its bit 15 stays 0');
  assert.equal(gpu.readVram(1, 0) & 0x8000, 0x8000, 'STP=1 texel sets mask bit 15 with PBW=0');
  assert.equal(gpu.readVram(1, 0) & 0x7fff, blendRgb555(0x001f, rgb888ToRgb555(0x10, 0x10, 0x10), 0));
  // Raw texture (TGE) ignores vertex colour; modulated neutral 80h = 100%.
  assert.equal(gpu._modulateRgb(0x7fff, 0x80, 0x80, 0x80, false, 0, 0), 0x7fff);
  assert.equal(gpu._modulateRgb(0x7fff, 0x40, 0x40, 0x40, false, 0, 0), 15 | (15 << 5) | (15 << 10));
  assert.equal(gpu._modulateRgb(0x7fff, 0xff, 0xff, 0xff, false, 0, 0), 0x7fff, 'modulation saturates to 31');
  // Hardware-tested formula min(31, floor(t*c/128)) with dither off.
  for (const t of [0, 1, 4, 15, 31]) {
    for (const c of [0, 63, 128, 200, 255]) {
      const expected = Math.min(31, Math.floor((t * c) / 128));
      const got = gpu._modulateRgb(t | (t << 5) | (t << 10), c, c, c, false, 0, 0);
      assert.equal(got & 31, expected);
      assert.equal((got >>> 5) & 31, expected);
      assert.equal((got >>> 10) & 31, expected);
    }
  }
});

test('Round 39 PSX GPU: dither table, channel conversion and 24-bit output expansion', () => {
  assert.deepEqual(GPU_DITHER_TABLE.map((row) => [...row]), [
    [-4, 0, -3, 1],
    [2, -2, 3, -1],
    [-3, 1, -4, 0],
    [3, -1, 2, -2],
  ]);
  assert.equal(ditherChannel(8, 0, 0), 0);
  assert.equal(ditherChannel(8, 1, 0), 1);
  assert.equal(ditherChannel(8, 2, 0), 0);
  assert.equal(ditherChannel(8, 3, 0), 1);
  assert.equal(ditherChannel(0, 0, 0), 0, 'clamps at 0');
  assert.equal(ditherChannel(255, 0, 0), 31, 'clamps at 255');
  assert.equal(ditherChannel(8, 0, 1), 1);

  assert.equal(signExtend11(0x7ff), -1);
  assert.equal(signExtend11(0x400), -1024);
  assert.equal(signExtend11(0x3ff), 1023);
  assert.deepEqual(decodeVertex((17 << 16) | 0xffe), { x: -2, y: 17 });
  assert.equal(rgb888ToRgb555(0xff, 0xff, 0xff), 0x7fff);
  assert.equal(rgb888ToRgb555(0xff, 0x00, 0x00), 0x001f);
  assert.equal(rgb888ToRgb555(0x00, 0xff, 0x00), 0x03e0);
  assert.equal(rgb888ToRgb555(0x00, 0x00, 0xff), 0x7c00);
  assert.equal(rgb888ToRgb555(0x08, 0x08, 0x08), 0x0421);
  assert.deepEqual(unpackRgb555(0x7c1f), { r: 31, g: 0, b: 31 });

  // 15-bit -> 24-bit expansion is bit replication (c<<3)|(c>>2) for every channel.
  const gpu = new Gpu();
  gpu.writeGp1(0x03000000);
  gpu.writeGp1(0x05000000);
  gpu.writeGp1(0x08000001);
  gpu.writeVram(0, 0, 0x0004); // r=4,g=0,b=0
  gpu.writeVram(1, 0, 4 << 5); // r=0,g=4,b=0
  gpu.writeVram(2, 0, 0x1000); // r=0,g=0,b=4
  const fb = gpu.getFramebuffer();
  assert.equal(fb[0], (4 << 3) | (4 >> 2));
  assert.equal(fb[4], (4 << 3) | (4 >> 2));
  assert.equal(fb[8], (4 << 3) | (4 >> 2));
  assert.equal(fb[1], 0);
  for (let c = 0; c < 32; c++) {
    gpu.writeVram(10 + c, 0, c);
    const out = gpu.getFramebuffer();
    assert.equal(out[(10 + c) * 3], (c << 3) | (c >> 2), `channel ${c}`);
  }
  // Display start shifts the source window; display off gives black.
  gpu.writeVram(20, 2, 0x001f);
  gpu.writeGp1(0x05000000 | (2 << 10) | 20);
  assert.equal(fbPixel(gpu, 0, 0), 0xff0000);
  gpu.writeGp1(0x03000001); // display off
  assert.equal(fbPixel(gpu, 0, 0), 0x000000);
});

test('Round 39 PSX GPU: top-left triangle fill rule, winding symmetry, quad Z-order and edge limit', () => {
  // Reference triangle (0,0)-(10,0)-(0,10) draws 55 pixels; row 0 has 10.
  for (const winding of [[0, 0x0000000a, 0x000a0000], [0, 0x000a0000, 0x0000000a]]) {
    const gpu = setupGpu();
    gpu.writeGp0(0xe1000000);
    gp0(gpu, 0x20ffffff, winding[0], winding[1], winding[2]);
    assert.equal(countVram(gpu, 0x7fff), 55, 'right triangle area with top-left rule');
    let row0 = 0;
    for (let x = 0; x < 20; x++) if (gpu.readVram(x, 0) === 0x7fff) row0++;
    assert.equal(row0, 10, 'top edge includes x=0..9, excludes right vertex x=10');
    assert.equal(gpu.readVram(0, 0), 0x7fff, 'top-left vertex included');
    assert.equal(gpu.readVram(10, 0), 0, 'right vertex excluded');
    assert.equal(gpu.readVram(0, 10), 0, 'bottom vertex excluded');
    assert.equal(gpu.readVram(9, 0), 0x7fff);
  }

  // Quad split Z order [v0,v1,v2] then [v1,v2,v3] covers a 10x10 square with
  // no gaps and no double-drawn shared diagonal.
  const gpu = setupGpu();
  gpu.writeGp0(0xe1000000);
  gp0(gpu, 0x2800ff00, 0, 0x0000000a, 0x000a0000, 0x000a000a);
  assert.equal(countVram(gpu, 0x03e0, 0, 0, 10, 10), 100);
  assert.equal(gpu.readVram(9, 9), 0x03e0);
  assert.equal(gpu.readVram(10, 0), 0);
  assert.equal(gpu.readVram(0, 10), 0);

  // Edge length limit: |dx| >= 1024 or |dy| >= 512 rejects the triangle.
  assert.equal(triangleEdgesFit({ x: 0, y: 0 }, { x: 1023, y: 0 }, { x: 0, y: 511 }), true);
  assert.equal(triangleEdgesFit({ x: 0, y: 0 }, { x: 1024, y: 0 }, { x: 0, y: 10 }), false);
  assert.equal(triangleEdgesFit({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 512 }), false);
  const big = setupGpu();
  gp0(big, 0x20ffffff, 0, 0x00000400, 0x000a0000); // vertex x=0x400 -> -1024 (dx>=1024)
  assert.equal(countVram(big, 0x7fff), 0, 'oversized edge is rejected');
});

test('Round 39 PSX negative: triangle without top-left exclusion would draw 66 pixels and ring-order quads double-cover', () => {
  // Rejected variant: inclusive edge test e>=0 on the same right triangle.
  let rejectedInclusive = 0;
  for (let y = 0; y <= 10; y++) {
    for (let x = 0; x <= 10; x++) {
      if (x + y <= 10) rejectedInclusive++;
    }
  }
  assert.equal(rejectedInclusive, 66);
  const gpu = setupGpu();
  gpu.writeGp0(0xe1000000);
  gp0(gpu, 0x20ffffff, 0, 0x0000000a, 0x000a0000);
  const actual = countVram(gpu, 0x7fff);
  assert.equal(actual, 55);
  assert.notEqual(actual, rejectedInclusive, 'top-left rule must exclude right/bottom edges');

  // Rejected variant: ring-order quad split [v0,v1,v2] + [v0,v2,v3] with
  // additive blend double-draws pixels on the v0-v2 diagonal. The GPU's
  // Z-order split must not double-draw any pixel.
  const zOrder = setupGpu();
  zOrder.writeGp0(0xe1000020); // ABR=1 additive, dither off
  gp0(zOrder, 0x2a000008, 0, 0x0000000a, 0x000a0000, 0x000a000a); // quad + ABE
  let zDouble = 0;
  for (let y = 0; y < 11; y++) {
    for (let x = 0; x < 11; x++) if ((zOrder.readVram(x, y) & 31) === 2) zDouble++;
  }
  assert.equal(zDouble, 0, 'Z-order split partitions the quad without overlap');

  const ring = setupGpu();
  ring.writeGp0(0xe1000020);
  // Two additive triangles in ring order: (0,0),(10,0),(0,10) and (0,0),(0,10),(10,10).
  gp0(ring, 0x22000008, 0, 0x0000000a, 0x000a0000);
  gp0(ring, 0x22000008, 0, 0x000a0000, 0x000a000a);
  let ringDouble = 0;
  for (let y = 0; y < 11; y++) {
    for (let x = 0; x < 11; x++) if ((ring.readVram(x, y) & 31) === 2) ringDouble++;
  }
  assert.ok(ringDouble > 0, 'ring order leaves double-drawn pixels (rejected variant)');
  assert.notEqual(zDouble, ringDouble);
});

test('Round 39 PSX GPU: lines are inclusive, endpoint-symmetric Bresenham; Gouraud line colours', () => {
  const drawLine = (gpu, cmd, ...words) => gp0(gpu, cmd, ...words);
  // Horizontal line (8,8)-(16,8) = 9 pixels including both endpoints.
  const a = setupGpu();
  a.writeGp0(0xe1000000);
  drawLine(a, 0x400000ff, (8 << 16) | 8, (8 << 16) | 16);
  assert.equal(countVram(a, 0x001f), 9);
  assert.equal(a.readVram(8, 8), 0x001f);
  assert.equal(a.readVram(16, 8), 0x001f);
  assert.equal(a.readVram(7, 8), 0);
  assert.equal(a.readVram(17, 8), 0);

  // Same line in reverse direction gives identical VRAM.
  const b = setupGpu();
  b.writeGp0(0xe1000000);
  drawLine(b, 0x400000ff, (8 << 16) | 16, (8 << 16) | 8);
  assert.deepEqual([...b.vram], [...a.vram]);

  // Diagonal lines are direction-symmetric as well (endpoint normalisation).
  const c = setupGpu();
  c.writeGp0(0xe1000000);
  drawLine(c, 0x400000ff, 0, (3 << 16) | 7);
  const d = setupGpu();
  d.writeGp0(0xe1000000);
  drawLine(d, 0x400000ff, (3 << 16) | 7, 0);
  assert.deepEqual([...d.vram], [...c.vram]);
  assert.equal(countVram(c, 0x001f), 8, 'dx=7 major steps -> 8 pixels');

  // Zero-length line draws exactly one pixel, not two.
  const dot = setupGpu();
  dot.writeGp0(0xe1000000);
  drawLine(dot, 0x400000ff, (4 << 16) | 5, (4 << 16) | 5);
  assert.equal(countVram(dot, 0x001f), 1);

  // Gouraud line: word order [cmd+color0][v0][color1][v1].
  const g = setupGpu();
  g.writeGp0(0xe1000000);
  gp0(g, 0x500000ff, 0x00040004, 0x0000ff00, 0x00040104);
  assert.equal(g.readVram(4, 4), 0x001f, 'start red');
  assert.equal(g.readVram(260, 4), 0x03e0, 'end green');
  const mid = g.readVram(130, 4);
  assert.ok((mid & 31) > 0 && ((mid >>> 5) & 31) > 0, 'midpoint mixes red and green');
  // Mask bits apply to lines.
  const m = setupGpu();
  m.writeGp0(0xe6000001);
  drawLine(m, 0x400000ff, (0 << 16) | 8, (0 << 16) | 12);
  assert.equal(m.readVram(8, 0) & 0x8000, 0x8000);
});

test('Round 39 PSX negative: line endpoint-exclusive or direction-asymmetric variants differ', () => {
  const gpu = setupGpu();
  gpu.writeGp0(0xe1000000);
  gp0(gpu, 0x400000ff, (8 << 16) | 8, (8 << 16) | 16);
  const pixels = countVram(gpu, 0x001f);
  assert.equal(pixels, 9);
  // Rejected variant: half-open line (last endpoint excluded) -> 8 pixels.
  assert.notEqual(pixels, 8);
  assert.equal(gpu.readVram(16, 8), 0x001f, 'the end vertex must be drawn');

  const forward = setupGpu();
  forward.writeGp0(0xe1000000);
  gp0(forward, 0x400000ff, 0, (3 << 16) | 7);
  const backward = setupGpu();
  backward.writeGp0(0xe1000000);
  gp0(backward, 0x400000ff, (3 << 16) | 7, 0);
  assert.deepEqual([...backward.vram], [...forward.vram], 'endpoint swap must not change the pixel set');

  // Rejected variant: non-normalised Bresenham stepping for the same pair.
  const rejected = new Set();
  {
    let x = 0;
    let y = 0;
    let err = 7 - 3;
    const sx = 1;
    const sy = 1;
    const dx = 7;
    const dy = 3;
    for (;;) {
      rejected.add(`${x},${y}`);
      if (x === 7 && y === 3) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
  }
  const actualSet = new Set();
  for (let i = 0; i < forward.vram.length; i++) {
    if (forward.vram[i] === 0x001f) actualSet.add(`${i & 1023},${i >>> 10}`);
  }
  assert.equal(actualSet.size, rejected.size);
  assert.ok(actualSet.has('0,0') && actualSet.has('7,3'));
});

test('Round 39 PSX GPU: rectangle sizes, draw area clipping, dither-off and draw offset wrap', () => {
  const gpu = setupGpu();
  gpu.writeGp0(0xe1000000);
  // 16x16 opcode 0x78 at (180,40)
  gp0(gpu, 0x78ff0000, (40 << 16) | 180);
  assert.equal(countVram(gpu, 0x7c00), 256);
  assert.equal(gpu.readVram(180, 40), 0x7c00);
  assert.equal(gpu.readVram(195, 55), 0x7c00);
  assert.equal(gpu.readVram(196, 55), 0);
  // 8x8 opcode 0x70 at (260,50)
  gp0(gpu, 0x700000ff, (50 << 16) | 260);
  assert.equal(countVram(gpu, 0x001f), 64);
  assert.equal(gpu.readVram(267, 57), 0x001f);
  assert.equal(gpu.readVram(268, 57), 0);
  // 1x1 opcode 0x68 at (250,50)
  gp0(gpu, 0x68ffffff, (50 << 16) | 250);
  assert.equal(gpu.readVram(250, 50), 0x7fff);
  assert.equal(gpu.readVram(251, 50), 0);
  // Variable size at (40,40) 100x60.
  gp0(gpu, 0x6000ffff, (40 << 16) | 40, (60 << 16) | 100);
  assert.equal(countVram(gpu, 0x03ff), 6000);
  assert.equal(gpu.readVram(139, 99), 0x03ff);
  assert.equal(gpu.readVram(140, 99), 0);

  // Draw area clipping: BR (15,15) clips a 100x100 rectangle starting at (10,10).
  const clipped = new Gpu();
  clipped.writeGp0(0xe3000000);
  clipped.writeGp0(0xe4000000 | (15 << 10) | 15);
  clipped.writeGp0(0xe1000000);
  gp0(clipped, 0x600000ff, (10 << 16) | 10, (100 << 16) | 100);
  assert.equal(countVram(clipped, 0x001f), 36);
  assert.equal(clipped.readVram(15, 15), 0x001f);
  assert.equal(clipped.readVram(16, 16), 0);

  // Rectangles are never dithered even with DTD=1: 0x101010 -> 0x0842 uniform.
  const dithered = setupGpu();
  dithered.writeGp0(0xe1000200); // dither on
  gp0(dithered, 0x60101010, 0, (8 << 16) | 8);
  const flat = rgb888ToRgb555(0x10, 0x10, 0x10);
  for (let x = 0; x < 4; x++) assert.equal(dithered.readVram(x, 0), flat, 'rect ignores dither');
  assert.notEqual(dithered.readVram(0, 0), 0x0421, 'wrong dithered variant would give 0x0421 at (0,0)');

  // Draw offset is added and wraps to signed 11-bit: 1020 + 10 = 1030 -> -1018.
  const wrapped = new Gpu();
  wrapped.writeGp0(0xe5000000 | 10); // offset X=10, Y=0
  const v = wrapped._vertexWithOffset(1020);
  assert.equal(v.x, -1018);
  assert.equal(v.y, 0);
  // Two's complement wrap of a negative vertex: -2 + 1 = -1.
  wrapped.writeGp0(0xe5000001);
  assert.equal(wrapped._vertexWithOffset(0xffe).x, -1);
});

test('Round 39 PSX negative: rectangle dithering or ignored 16x16 size-code would differ', () => {
  const gpu = setupGpu();
  gpu.writeGp0(0xe1000200); // DTD=1
  gp0(gpu, 0x60101010, 0, (8 << 16) | 8);
  // Rejected dithered variant at (0,0): 16-4=12 -> 1 (0x0421); GPU keeps 0x0842.
  assert.equal(gpu.readVram(0, 0), 0x0842);
  assert.notEqual(gpu.readVram(0, 0), 0x0421);

  const g2 = setupGpu();
  g2.writeGp0(0xe1000000);
  gp0(g2, 0x78ff0000, 0); // 16x16 size code
  assert.equal(countVram(g2, 0x7c00), 256);
  // Rejected variant: treating 0x78 as 1x1 would draw only one pixel.
  assert.notEqual(countVram(g2, 0x7c00), 1);
});

test('Round 39 PSX GPU: mask bit rules on write/read, fill ignores PBC and textured STP writes bit 15', () => {
  const gpu = setupGpu();
  gpu.writeGp0(0xe1000000);
  // Blue fill behind everything; fill ignores mask settings (E6=3), clears bit 15,
  // and masks X to 0x3F0 (16-pixel alignment): pos (16,4), 16x8 pixels.
  gpu.writeGp0(0xe6000003);
  gp0(gpu, 0x02ff0000, (4 << 16) | 16, (8 << 16) | 8);
  assert.equal(gpu.readVram(16, 4), 0x7c00);
  assert.equal(gpu.readVram(31, 11), 0x7c00);
  assert.equal(gpu.readVram(15, 4), 0);
  assert.equal(gpu.readVram(32, 4), 0);

  // PBW=1: red 4x4 at (16,4) writes mask bit 15.
  gpu.writeGp0(0xe6000001);
  gp0(gpu, 0x600000ff, (4 << 16) | 16, (4 << 16) | 4);
  for (let y = 4; y < 8; y++) for (let x = 16; x < 20; x++) assert.equal(gpu.readVram(x, y), 0x801f);
  assert.equal(gpu.readVram(16, 8) & 0x8000, 0);
  assert.equal(gpu.readVram(20, 4) & 0x8000, 0);

  // PBC=1: green 8x8 at (12,0) cannot overwrite masked red pixels.
  const g3 = setupGpu();
  g3.writeGp0(0xe1000000);
  g3.writeGp0(0xe6000003);
  gp0(g3, 0x02ff0000, (4 << 16) | 16, (8 << 16) | 8); // blue fill (16..31, 4..11)
  g3.writeGp0(0xe6000001);
  gp0(g3, 0x600000ff, (4 << 16) | 16, (4 << 16) | 4); // masked red (16..19, 4..7)
  g3.writeGp0(0xe6000002);
  gp0(g3, 0x6000ff00, (0 << 16) | 12, (8 << 16) | 8); // green (12..19, 0..7)
  assert.equal(g3.readVram(12, 0), 0x03e0);
  assert.equal(g3.readVram(15, 3), 0x03e0);
  assert.equal(g3.readVram(16, 0), 0x03e0);
  assert.equal(g3.readVram(16, 4), 0x801f, 'masked pixel protected from PBC');
  assert.equal(g3.readVram(19, 7), 0x801f);
  assert.equal(g3.readVram(20, 4), 0x7c00, 'blue outside green rect stays');
  assert.equal(g3.readVram(12, 4), 0x03e0, 'unmasked blue overwritten by green');
  // Fill ignores PBC and clears bit 15: overwrite masked red at (16..31, 4..11).
  gp0(g3, 0x02ff0000, (4 << 16) | 16, (8 << 16) | 8);
  assert.equal(g3.readVram(16, 4), 0x7c00, 'fill overwrites masked pixel (no PBC check)');
  assert.equal(g3.readVram(19, 7), 0x7c00, 'fill clears bit 15');
  assert.equal(g3.readVram(20, 4), 0x7c00);
  assert.equal(g3.readVram(12, 4), 0x03e0, 'fill x starts at 16, leaves x=12 alone');

  // Textured primitive with STP=1 writes bit 15 even when PBW=0.
  const tex = setupGpu();
  tex.writeGp0(0xe1000000);
  tex.writeVram(0, 0, 0x0002); // u=0 index 2
  tex.writeVram(18, 8, 0x8000 | 0x7c1f); // CLUT entry 2: magenta + STP
  gp0(tex, 0x65000000, 0, 0x02010000, (1 << 16) | 1);
  assert.equal(tex.readVram(0, 0), 0x8000 | 0x7c1f, 'STP sets mask bit while PBW=0');
});

test('Round 39 PSX negative: missing PBW/PBC mask or mask-respecting fill differs', () => {
  const gpu = setupGpu();
  gpu.writeGp0(0xe6000001);
  gp0(gpu, 0x600000ff, (4 << 16) | 4, (4 << 16) | 4); // masked red
  gpu.writeGp0(0xe6000002);
  gp0(gpu, 0x6000ff00, 0, (8 << 16) | 8); // green, checks mask
  assert.equal(gpu.readVram(4, 4), 0x801f);
  // Rejected variant without PBW writing the mask would let green overwrite red.
  const rejectedNoPbw = 0x03e0;
  assert.notEqual(gpu.readVram(4, 4) & 0x7fff, rejectedNoPbw);
  // Rejected variant where fill checks PBC would leave red at (4,4).
  gp0(gpu, 0x02ff0000, (4 << 16) | 4, (2 << 16) | 2);
  assert.equal(gpu.readVram(4, 4), 0x7c00);
  assert.notEqual(gpu.readVram(4, 4), 0x801f, 'fill must overwrite masked pixels ignoring PBC');
  // Rejected variant where fill does not clear bit 15 would leave 0x8000 set.
  assert.equal(gpu.readVram(4, 4) & 0x8000, 0);
});

test('Round 39 PSX GPU: Gouraud interpolation and dithering; flat polygons and raw textures are not dithered', () => {
  // Gouraud triangle with constant colour 0x080808 and dither on: row 0 follows
  // the 4x4 dither table (-4,0,-3,1): channels become 0,1,0,1 -> 000000/0421/...
  const d = setupGpu();
  d.writeGp0(0xe1000200); // DTD=1
  gp0(d, 0x30080808, 0, 0x080808, (16 << 0), 0x080808, (16 << 16));
  assert.equal(d.readVram(0, 0), 0x0000);
  assert.equal(d.readVram(1, 0), 0x0421);
  assert.equal(d.readVram(2, 0), 0x0000);
  assert.equal(d.readVram(3, 0), 0x0421);
  assert.equal(d.readVram(0, 1), 0x0421, 'row 1 offset is +2 -> channel value 10 >> 3 = 1');
  // Without dither the same triangle is uniformly 0x0421.
  const n = setupGpu();
  n.writeGp0(0xe1000000);
  gp0(n, 0x30080808, 0, 0x080808, (16 << 0), 0x080808, (16 << 16));
  for (let x = 0; x < 4; x++) assert.equal(n.readVram(x, 0), 0x0421);
  assert.notEqual(d.readVram(0, 0), n.readVram(0, 0), 'dither changes the dark Gouraud edge pixels');

  // Flat untextured polygons ignore DTD (PSX-SPX: dither only for Gouraud or modulated textures).
  const flatD = setupGpu();
  flatD.writeGp0(0xe1000200);
  gp0(flatD, 0x20080808, 0, 0x00000010, 0x00100000);
  assert.equal(flatD.readVram(0, 0), 0x0421);
  assert.equal(flatD.readVram(1, 0), 0x0421);
  // Raw textured polygon (TGE) ignores modulation and dither, takes texel as-is.
  const raw = setupGpu();
  raw.writeGp0(0xe1000200);
  raw.writeVram(1, 0, 0x8000 | 0x0013); // 15-bit page texel at u=1,v=0: R=19 + STP
  const tpage15 = (2 << 7); // TBX=0, TPF=2
  const ctx = { iip: false, tme: true, tge: true, abe: false, dtd: true, abr: 0, clut: 0, effectiveMode: tpage15, pbw: false, pbc: false };
  raw._drawTriangle(
    { x: 0, y: 0, color: 0x000000, u: 1, v: 0 },
    { x: 8, y: 0, color: 0x000000, u: 1, v: 0 },
    { x: 0, y: 8, color: 0x000000, u: 1, v: 0 },
    ctx,
  );
  assert.equal(raw.readVram(1, 1), 0x8000 | 0x0013, 'raw textured triangle is not dithered/modulated and keeps STP');

  // Gouraud colour interpolation with RGB vertices: red/green/blue weights are
  // interpolated per channel and all channels appear inside the triangle.
  const interp = setupGpu();
  interp.writeGp0(0xe1000000);
  gp0(interp, 0x300000ff, 0, 0x0000ff00, (16 << 0), 0x00ff0000, (16 << 16));
  assert.equal(interp.readVram(0, 0), 0x001f, 'v0 red at the top-left vertex');
  const inside = interp.readVram(5, 5);
  assert.ok((inside & 31) > 0 && ((inside >>> 5) & 31) > 0 && ((inside >>> 10) & 31) > 0);
});

test('Round 39 PSX negative: Gouraud without dither or with wrong channel order differs', () => {
  const dithered = setupGpu();
  dithered.writeGp0(0xe1000200);
  gp0(dithered, 0x30080808, 0, 0x080808, 16, 0x080808, 16 << 16);
  const plain = setupGpu();
  plain.writeGp0(0xe1000000);
  gp0(plain, 0x30080808, 0, 0x080808, 16, 0x080808, 16 << 16);
  // Rejected variant "dither bit stored but not applied": would match plain.
  assert.notEqual(dithered.readVram(0, 0), plain.readVram(0, 0));
  assert.equal(plain.readVram(0, 0), 0x0421);
  assert.equal(dithered.readVram(0, 0), 0x0000);

  // Rejected variant "BGR channel swap": with red vertex colour 0xFF0000
  // (which is blue in PSX BBGGRR ordering) the red channel would be lit.
  const blue = setupGpu();
  blue.writeGp0(0xe1000000);
  gp0(blue, 0x20ff0000, 0, 0x0000000a, 0x000a0000); // command colour 0xFF0000 = blue
  assert.equal(blue.readVram(0, 0), 0x7c00);
  assert.notEqual(blue.readVram(0, 0), 0x001f);
});

test('Round 39 PSX GPU: unsupported commands are flagged as not modelled instead of invented', () => {
  const gpu = new Gpu();
  gpu.writeGp1(0x09000001); // VRAM size switch v2
  gpu.writeGp1(0x20000001); // VRAM size switch v1
  assert.equal(gpu.unsupportedCommands.get('GP1(09h) VRAM size switching'), 1);
  assert.equal(gpu.unsupportedCommands.get('GP1(20h) VRAM size switching'), 1);
  gpu.writeGp0(0x03000000); // unknown command marked as NOP
  assert.equal(gpu.unsupportedCommands.get('GP0(03h) unknown command (modelled as NOP)'), 1);
  gpu.write8(0, 0, 0);
  gpu.write16(0, 0, 0);
  assert.equal(gpu.unsupportedCommands.get('8-bit GP0/GP1 port write'), 1);
  assert.equal(gpu.unsupportedCommands.get('16-bit GP0/GP1 port write'), 1);
  // GP1(50h/90h/D0h) are accepted as GP1(10h..1Fh) mirrors only in 0x10..0x1f
  // range; other commands are clearly flagged.
  gpu.writeGp1(0x33000000);
  assert.ok(gpu.unsupportedCommands.has('GP1(33h)'));
  assert.equal(gpu.getStatus() & 0x80000000, 0);
});
