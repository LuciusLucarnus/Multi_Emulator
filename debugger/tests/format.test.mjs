import test from 'node:test';
import assert from 'node:assert/strict';

import {
  hex,
  hex8,
  hex16,
  addressDigits,
  formatBytes,
  parseAddress,
  asciiForByte,
  alignDown,
  clampMemoryBase,
  recenterBase,
  buildHexRows,
  formatCount,
} from '../src/format.js';

test('hex formats uppercase, zero-padded values', () => {
  assert.equal(hex(0, 2), '00');
  assert.equal(hex(0xab, 2), 'AB');
  assert.equal(hex(0x123, 2), '123'); // longer values are not truncated
  assert.equal(hex(0x142, 4), '0142');
  assert.equal(hex(0xffff, 4), 'FFFF');
  assert.equal(hex8(10), '0A');
  assert.equal(hex16(0xbeef), 'BEEF');
  assert.equal(hex(0x12345678, 8), '12345678');
  assert.equal(hex(-5, 2), '00');
  assert.equal(hex(Number.NaN, 2), '00');
  assert.equal(hex(12.9, 2), '0C');
});

test('addressDigits derives the width from memory size', () => {
  assert.equal(addressDigits(0x10000), 4);
  assert.equal(addressDigits(0x1000), 4); // minimum is 4
  assert.equal(addressDigits(0x2000000), 7);
  assert.equal(addressDigits(0x100000000), 8);
  assert.equal(addressDigits(), 4);
  assert.equal(addressDigits(0), 4);
});

test('formatBytes joins bytes as two-digit hex', () => {
  assert.equal(formatBytes([0x3e, 0x05]), '3E 05');
  assert.equal(formatBytes(new Uint8Array([0, 255, 16])), '00 FF 10');
  assert.equal(formatBytes([]), '');
});

test('parseAddress accepts plain, 0x, $ prefixes and trims whitespace', () => {
  assert.equal(parseAddress('0142'), 0x0142);
  assert.equal(parseAddress('0x0142'), 0x0142);
  assert.equal(parseAddress('0X1f40'), 0x1f40);
  assert.equal(parseAddress('$FF00'), 0xff00);
  assert.equal(parseAddress('  $ff  '), 0xff);
  assert.equal(parseAddress('ffff'), 0xffff);
  assert.equal(parseAddress('0'), 0);
  assert.equal(parseAddress('0x0000'), 0);
});

test('parseAddress rejects invalid text and out-of-range addresses', () => {
  for (const bad of ['', '   ', 'xyz', '0x', '$', '12g', '-1', '1.5', '0x-2', '123456789', '0x10000', 'FFFFF']) {
    assert.equal(parseAddress(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
  assert.equal(parseAddress(null), null);
  assert.equal(parseAddress(42), null);
  // Custom memory sizes change the upper bound.
  assert.equal(parseAddress('1FFF', { memorySize: 0x2000 }), 0x1fff);
  assert.equal(parseAddress('2000', { memorySize: 0x2000 }), null);
  assert.equal(parseAddress('200000', { memorySize: 0x200000 }), null);
  assert.equal(parseAddress('1FFFFF', { memorySize: 0x200000 }), 0x1fffff);
  assert.equal(parseAddress('1FFFF', { memorySize: 0x200000 }), 0x1ffff);
});

test('asciiForByte prints printable ASCII only', () => {
  assert.equal(asciiForByte(0x41), 'A');
  assert.equal(asciiForByte(0x7a), 'z');
  assert.equal(asciiForByte(0x20), ' ');
  assert.equal(asciiForByte(0x7e), '~');
  assert.equal(asciiForByte(0x00), '.');
  assert.equal(asciiForByte(0x1f), '.');
  assert.equal(asciiForByte(0x7f), '.');
  assert.equal(asciiForByte(0xff), '.');
});

test('alignDown, clampMemoryBase and recenterBase keep pages inside memory', () => {
  assert.equal(alignDown(0x1f3), 0x1f0);
  assert.equal(alignDown(0), 0);
  assert.equal(alignDown(-10), 0);

  assert.equal(clampMemoryBase(0x1f4, 128, 0x10000), 0x1f0);
  assert.equal(clampMemoryBase(-100, 128, 0x10000), 0);
  assert.equal(clampMemoryBase(0xffff, 128, 0x10000), 0xff80);
  assert.equal(clampMemoryBase(0x123456, 128, 0x10000), 0xff80);
  assert.equal(clampMemoryBase(0x20, 128, 0x10000), 0x20);

  // PC 0x0142 → 3 rows before: 0x0140 - 0x30 = 0x0110.
  assert.equal(recenterBase(0x0142, 128, 0x10000), 0x0110);
  // Small PC clamps to zero.
  assert.equal(recenterBase(0x0010, 128, 0x10000), 0);
  // PC near the end clamps to the last full page.
  assert.equal(recenterBase(0xfff0, 128, 0x10000), 0xff80);
  // A 256-byte memory holds two pages of 128 bytes: the base clamps to the last page.
  assert.equal(recenterBase(0x0200, 128, 0x100), 0x80);
  assert.equal(recenterBase(0x0010, 128, 0x100), 0);
});

test('buildHexRows builds 16-byte rows with ASCII and PC highlight', () => {
  const bytes = new Uint8Array(20);
  for (let i = 0; i < 20; i++) bytes[i] = i === 0 ? 0x41 : i === 1 ? 0x00 : 0x20 + i; // 'A', NUL, then printable
  const rows = buildHexRows(bytes, { baseAddress: 0x8000, pc: 0x8001 });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].address, 0x8000);
  assert.equal(rows[0].cells.length, 16);
  assert.equal(rows[0].cells[0].hex, '41');
  assert.equal(rows[0].cells[0].isPc, false);
  assert.equal(rows[0].cells[1].hex, '00');
  assert.equal(rows[0].cells[1].isPc, true);
  assert.equal(rows[0].cells[1].address, 0x8001);
  assert.equal(rows[0].cells[15].value, 0x20 + 15);
  assert.equal(rows[0].ascii.length, 16);
  assert.equal(rows[0].ascii[0], 'A');
  assert.equal(rows[0].ascii[1], '.');
  assert.equal(rows[1].address, 0x8010);
  assert.equal(rows[1].cells.length, 16);
  assert.equal(rows[1].cells[0].value, 0x20 + 16);
  assert.equal(rows[1].cells[3].value, 0x20 + 19);
  assert.equal(rows[1].cells[4], null);
  assert.equal(rows[1].ascii.length, 4);
  assert.equal(rows[1].ascii, '0123');

  // PC outside the window highlights nothing.
  const noPc = buildHexRows(new Uint8Array(4), { baseAddress: 0x100, pc: 0x999 });
  assert.equal(noPc[0].cells.some((c) => c && c.isPc), false);
  // Empty bytes → no rows.
  assert.deepEqual(buildHexRows(new Uint8Array(0)), []);
});

test('formatCount groups thousands without locale dependence', () => {
  assert.equal(formatCount(0), '0');
  assert.equal(formatCount(999), '999');
  assert.equal(formatCount(1000), '1,000');
  assert.equal(formatCount(29780), '29,780');
  assert.equal(formatCount(123456789), '123,456,789');
  assert.equal(formatCount(-5), '0');
  assert.equal(formatCount(12.9), '12');
});
