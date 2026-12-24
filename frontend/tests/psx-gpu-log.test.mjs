import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PSX_GP0_PORT,
  PSX_GP1_PORT,
  psxGp0CommandName,
  psxGp1CommandName,
  psxGpuCommandName,
} from '../src/psx-gpu-log.js';

test('round 33 PSX: GP0 command names cover fill, polygons, lines, rectangles, transfers and environment commands', () => {
  assert.equal(PSX_GP0_PORT, 0x1f801810);
  assert.equal(PSX_GP1_PORT, 0x1f801814);
  assert.equal(psxGp0CommandName(0x00000000), 'NOP');
  assert.equal(psxGp0CommandName(0x01ff0000), 'Clear Texture Cache');
  assert.equal(psxGp0CommandName(0x02ff0000), 'Fill Rectangle');
  assert.equal(psxGp0CommandName(0x1f000000), 'IRQ Request');
  assert.equal(psxGp0CommandName(0x04ff0000), 'NOP (04h)');
  assert.equal(psxGp0CommandName(0x20ff0000), 'Polygon (triangle, flat)');
  assert.equal(psxGp0CommandName(0x28ff0000), 'Polygon (quad, flat)');
  assert.equal(psxGp0CommandName(0x30ff0000), 'Polygon (triangle, Gouraud)');
  assert.equal(psxGp0CommandName(0x34ff0000), 'Polygon (triangle, Gouraud, textured)');
  assert.equal(psxGp0CommandName(0x3fffff00), 'Polygon (quad, Gouraud, textured, semi-transparent, raw)');
  assert.equal(psxGp0CommandName(0x40ff0000), 'Line (flat)');
  assert.equal(psxGp0CommandName(0x50ff0000), 'Line (Gouraud)');
  assert.equal(psxGp0CommandName(0x48ff0000), 'Polyline (flat)');
  assert.equal(psxGp0CommandName(0x42ff0000), 'Line (flat, semi-transparent)');
  assert.equal(psxGp0CommandName(0x52ff0000), 'Line (Gouraud, semi-transparent)');
  assert.equal(psxGp0CommandName(0x60ff0000), 'Rectangle (variable size)');
  assert.equal(psxGp0CommandName(0x68ff0000), 'Rectangle (1x1)');
  assert.equal(psxGp0CommandName(0x70ff0000), 'Rectangle (8x8)');
  assert.equal(psxGp0CommandName(0x78ff0000), 'Rectangle (16x16)');
  assert.equal(psxGp0CommandName(0x7cff0000), 'Rectangle (16x16, textured)');
  assert.equal(psxGp0CommandName(0x7fff0000), 'Rectangle (16x16, textured, semi-transparent, raw)');
  assert.equal(psxGp0CommandName(0x80ff0000), 'VRAM Copy');
  assert.equal(psxGp0CommandName(0xa0ff0000), 'CPU-to-VRAM Upload');
  assert.equal(psxGp0CommandName(0xc0ff0000), 'VRAM-to-CPU Readback');
  assert.equal(psxGp0CommandName(0xe1000400), 'Draw Mode');
  assert.equal(psxGp0CommandName(0xe2000000), 'Texture Window');
  assert.equal(psxGp0CommandName(0xe3000000), 'Draw Area Top Left');
  assert.equal(psxGp0CommandName(0xe4000000), 'Draw Area Bottom Right');
  assert.equal(psxGp0CommandName(0xe5000000), 'Draw Offset');
  assert.equal(psxGp0CommandName(0xe6000000), 'Mask Settings');
  assert.equal(psxGp0CommandName(0xe0ffffff), 'NOP (E0h)');
});

test('round 33 PSX: GP1 command names cover reset, display, DMA direction and info requests', () => {
  assert.equal(psxGp1CommandName(0x00000000), 'Reset GPU');
  assert.equal(psxGp1CommandName(0x01000000), 'Reset Command Buffer');
  assert.equal(psxGp1CommandName(0x02000000), 'Acknowledge IRQ');
  assert.equal(psxGp1CommandName(0x03000000), 'Display Enable');
  assert.equal(psxGp1CommandName(0x04000002), 'DMA Direction');
  assert.equal(psxGp1CommandName(0x05000000), 'Display Start');
  assert.equal(psxGp1CommandName(0x06000000), 'Horizontal Display Range');
  assert.equal(psxGp1CommandName(0x07000000), 'Vertical Display Range');
  assert.equal(psxGp1CommandName(0x08000001), 'Display Mode');
  assert.equal(psxGp1CommandName(0x09000000), 'VRAM Size (v2)');
  assert.equal(psxGp1CommandName(0x10000007), 'Get GPU Info (7)');
  assert.equal(psxGp1CommandName(0x1f000005), 'Get GPU Info (5)');
  assert.equal(psxGp1CommandName(0x20000000), 'VRAM Size (v1)');
  assert.equal(psxGp1CommandName(0x99000000), 'GP1(99h)');
  assert.equal(psxGpuCommandName('gp0', 0x02ff0000), 'Fill Rectangle');
  assert.equal(psxGpuCommandName('gp1', 0x03000000), 'Display Enable');
  assert.equal(psxGpuCommandName(PSX_GP0_PORT, 0xa0ff0000), 'CPU-to-VRAM Upload');
  assert.equal(psxGpuCommandName(PSX_GP1_PORT, 0x04000000), 'DMA Direction');
  assert.equal(psxGpuCommandName(0x1234, 0), 'GPU(1234)');
});
