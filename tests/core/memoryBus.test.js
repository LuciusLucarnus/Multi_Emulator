import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBus } from '../../core/MemoryBus.js';

test('MemoryBus maps reads and writes with offsets', () => {
  const bus = new MemoryBus(0x10000);
  const ram = new Uint8Array(0x800);
  bus.map(0x0000, 0x1fff, {
    read: (offset) => ram[offset & 0x7ff],
    write: (offset, _address, value) => {
      ram[offset & 0x7ff] = value;
    },
  });
  bus.write8(0x0005, 0xab);
  assert.equal(ram[5], 0xab);
  assert.equal(bus.read8(0x0805), 0xab, 'mirrored read');
  assert.equal(bus.read8(0x1005), 0xab, 'mirrored read 2');
  bus.write8(0x1805, 0x11);
  assert.equal(bus.read8(0x0005), 0x11);
});

test('MemoryBus returns open bus value for unmapped addresses', () => {
  const bus = new MemoryBus(0x10000);
  bus.openBusValue = 0x42;
  assert.equal(bus.read8(0x1234), 0x42);
  bus.write8(0x1234, 0xff); // ignored, does not throw
});

test('MemoryBus supports little-endian 16-bit access and block access', () => {
  const bus = new MemoryBus(0x10000);
  const ram = new Uint8Array(0x10000);
  bus.map(0, 0xffff, {
    read: (offset) => ram[offset],
    write: (offset, _address, value) => {
      ram[offset] = value;
    },
  });
  bus.write16(0x0100, 0xbeef);
  assert.equal(ram[0x0100], 0xef);
  assert.equal(ram[0x0101], 0xbe);
  assert.equal(bus.read16(0x0100), 0xbeef);
  bus.writeBlock(0x0200, [1, 2, 3, 4]);
  assert.deepEqual(Array.from(bus.readBlock(0x0200, 4)), [1, 2, 3, 4]);
});

test('MemoryBus unmap removes a region and reset calls device.reset once', () => {
  const bus = new MemoryBus(0x100);
  let resets = 0;
  const device = {
    read: () => 7,
    write: () => {},
    reset: () => {
      resets++;
    },
  };
  const regionA = bus.map(0x00, 0x0f, device, 'a');
  bus.map(0x10, 0x1f, device, 'b');
  assert.equal(bus.read8(0x05), 7);
  bus.reset();
  assert.equal(resets, 1, 'shared device reset only once');
  assert.equal(bus.unmap(regionA), true);
  assert.equal(bus.read8(0x05), 7, 'unmapped reads return the last byte on the bus');
  assert.equal(bus.read8(0x15), 7);
  assert.equal(bus.unmap(regionA), false);
});

test('MemoryBus validates ranges and devices', () => {
  const bus = new MemoryBus(0x1000);
  assert.throws(() => bus.map(0x100, 0x50, { read: () => 0 }), RangeError);
  assert.throws(() => bus.map(0, 0x1fff, { read: () => 0 }), RangeError);
  assert.throws(() => bus.map(0, 0x10, {}), TypeError);
  assert.throws(() => new MemoryBus(0), RangeError);
});
