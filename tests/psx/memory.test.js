import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PsxBus,
  PsxMemoryMap,
  PSX_RAM_SIZE,
  PSX_PHYSICAL_MASK,
  PSX_PHYSICAL_SPACE,
  PSX_REGION,
  PSX_REGION_RANGES,
  psxAddressRegion,
} from '../../systems/psx/Memory.js';
import { R3000A } from '../../systems/psx/R3000A.js';
import { assembleMips } from '../../systems/psx/tools/asm-mips.js';

test('Round 38 PSX memory map: KUSEG/KSEG0/KSEG1/KSEG2 regions and translation stub', () => {
  assert.equal(PSX_RAM_SIZE, 2 * 1024 * 1024);
  assert.equal(PSX_PHYSICAL_MASK, 0x1fffffff);
  assert.equal(PSX_PHYSICAL_SPACE, 0x20000000);
  assert.deepEqual(PSX_REGION_RANGES.KUSEG, { start: 0x00000000, end: 0x7fffffff });
  assert.deepEqual(PSX_REGION_RANGES.KSEG0, { start: 0x80000000, end: 0x9fffffff });
  assert.deepEqual(PSX_REGION_RANGES.KSEG1, { start: 0xa0000000, end: 0xbfffffff });
  assert.deepEqual(PSX_REGION_RANGES.KSEG2, { start: 0xc0000000, end: 0xffffffff });

  assert.deepEqual(psxAddressRegion(0x00000000), { name: PSX_REGION.KUSEG, cached: true });
  assert.deepEqual(psxAddressRegion(0x7fffffff), { name: PSX_REGION.KUSEG, cached: true });
  assert.deepEqual(psxAddressRegion(0x80000000), { name: PSX_REGION.KSEG0, cached: true });
  assert.deepEqual(psxAddressRegion(0x9fffffff), { name: PSX_REGION.KSEG0, cached: true });
  assert.deepEqual(psxAddressRegion(0xa0000000), { name: PSX_REGION.KSEG1, cached: false });
  assert.deepEqual(psxAddressRegion(0xbfffffff), { name: PSX_REGION.KSEG1, cached: false });
  assert.deepEqual(psxAddressRegion(0xc0000000), { name: PSX_REGION.KSEG2, cached: true });
  assert.deepEqual(psxAddressRegion(0xffffffff), { name: PSX_REGION.KSEG2, cached: true });

  const map = new PsxMemoryMap();
  assert.deepEqual(map.translate(0x80010400), {
    name: PSX_REGION.KSEG0, cached: true, mapped: true, physical: 0x00010400,
  });
  assert.equal(map.translate(0xa0010400).physical, 0x00010400);
  assert.equal(map.translate(0x20010400).physical, 0x00010400);
  assert.equal(map.translate(0x00010400).name, PSX_REGION.KUSEG);
  assert.deepEqual(map.translate(0xc0000000), {
    name: PSX_REGION.KSEG2, cached: true, mapped: false, physical: null,
  });
  assert.equal(map.translate(0xffffffff).mapped, false);
});

test('Round 38 PSX bus: 2 MiB RAM, little-endian accesses and KUSEG/KSEG0/KSEG1 mirrors', () => {
  const bus = new PsxBus();
  bus.write32(0x80010400, 0x44332211);
  assert.equal(bus.read32(0x80010400), 0x44332211);
  assert.equal(bus.read32(0xa0010400), 0x44332211, 'KSEG1 mirror');
  assert.equal(bus.read32(0x20010400), 0x44332211, 'KUSEG masked mirror');
  assert.equal(bus.read8(0x80010400), 0x11);
  assert.equal(bus.read8(0x80010401), 0x22);
  assert.equal(bus.read8(0xa0010402), 0x33);
  assert.equal(bus.read8(0x00010403), 0x44);
  assert.equal(bus.read16(0x80010400), 0x2211);
  assert.equal(bus.read16(0xa0010402), 0x4433);
  bus.write16(0x00010404, 0xbeef);
  bus.write8(0xa0010406, 0x7f);
  assert.equal(bus.read32(0x80010404), 0x007fbeef);
  assert.equal(bus.unmappedReads, 0);
  assert.equal(bus.unmappedWrites, 0);
  assert.equal(bus.lastMappedRegion, 'main-ram');
  // Last RAM word and RAM mirror inside the first 8 MiB.
  bus.write32(PSX_RAM_SIZE - 4, 0x12345678);
  assert.equal(bus.read32(PSX_RAM_SIZE - 4), 0x12345678);
  assert.equal(bus.read32(0x80210400), 0x44332211, '2 MiB mirror at 4 MiB');
  assert.equal(bus.read32(0x80610400), 0x44332211, '2 MiB mirror at 6 MiB');
});

test('Round 38 PSX bus: unmapped reads/writes return 0, count once per access, KSEG2 unmapped', () => {
  const bus = new PsxBus();
  const unmappedDeviceAddress = 0x1f801810;
  assert.equal(bus.read8(unmappedDeviceAddress), 0);
  assert.equal(bus.unmappedReads, 1);
  assert.equal(bus.read16(unmappedDeviceAddress), 0);
  assert.equal(bus.unmappedReads, 2);
  assert.equal(bus.read32(unmappedDeviceAddress), 0);
  assert.equal(bus.unmappedReads, 3);
  bus.write8(unmappedDeviceAddress, 1);
  assert.equal(bus.unmappedWrites, 1);
  bus.write16(unmappedDeviceAddress, 2);
  assert.equal(bus.unmappedWrites, 2);
  bus.write32(unmappedDeviceAddress, 3);
  assert.equal(bus.unmappedWrites, 3);

  assert.equal(bus.read32(0xc0000000), 0, 'KSEG2 is unmapped without a TLB');
  assert.equal(bus.unmappedReads, 4);
  bus.write32(0xffff0000, 0x55);
  assert.equal(bus.unmappedWrites, 4);
  assert.equal(bus.read32(0x00800000), 0, 'just past the 8 MiB RAM mirror window is unmapped');
  assert.equal(bus.unmappedReads, 5);
  assert.equal(bus.read32(0xffffffff), 0);
  assert.equal(bus.unmappedReads, 6);
});

test('Round 38 PSX bus: mapRegion typed device interface, byte fallback, overlap checks and unmap', () => {
  const bus = new PsxBus();
  const typedCalls = [];
  const typed = {
    regs: new Map(),
    read8(offset, address) {
      typedCalls.push(['r8', offset, address]);
      return (this.regs.get(offset & ~3) >>> ((offset & 3) * 8)) & 0xff;
    },
    write8(offset, address, value) {
      typedCalls.push(['w8', offset, address, value]);
      const base = offset & ~3;
      const shift = (offset & 3) * 8;
      const old = this.regs.get(base) ?? 0;
      this.regs.set(base, ((old & ~(0xff << shift)) | (value << shift)) >>> 0);
    },
    read16(offset, address) {
      typedCalls.push(['r16', offset, address]);
      return (this.regs.get(offset) ?? 0) & 0xffff;
    },
    write16(offset, address, value) {
      typedCalls.push(['w16', offset, address, value]);
      this.regs.set(offset, value & 0xffff);
    },
    read32(offset, address) {
      typedCalls.push(['r32', offset, address]);
      return (this.regs.get(offset) ?? 0) >>> 0;
    },
    write32(offset, address, value) {
      typedCalls.push(['w32', offset, address, value]);
      this.regs.set(offset, value >>> 0);
    },
  };
  const region = bus.mapRegion(0x1f801000, 0x1f8010ff, typed, 'timer-like');
  assert.equal(region.name, 'timer-like');
  // KSEG1 alias 0xA0000000 + 0x1F801000 = 0xBF801000.
  bus.write32(0xbf801010, 0x44332211);
  assert.deepEqual(typedCalls.at(-1), ['w32', 0x10, 0x1f801010, 0x44332211]);
  assert.equal(bus.read32(0xbf801010), 0x44332211);
  assert.deepEqual(typedCalls.at(-1), ['r32', 0x10, 0x1f801010]);
  bus.write16(0xbf801020, 0xbeef);
  assert.equal(bus.read16(0xbf801020), 0xbeef);
  assert.equal(bus.lastMappedRegion, 'timer-like');
  bus.write8(0xbf801021, 0x7f);
  assert.equal(bus.read8(0xbf801021), 0x7f);
  assert.equal(bus.unmappedReads, 0);
  assert.equal(bus.unmappedWrites, 0);

  assert.throws(() => bus.mapRegion(0x1f801080, 0x1f8010ff, typed), /overlaps/);
  assert.throws(() => bus.mapRegion(0x00000000, 0xfff, typed), /overlaps main RAM/);
  assert.throws(() => bus.mapRegion(0x20000000, 0x20000003, typed), /Invalid PSX bus range/);
  assert.throws(() => bus.mapRegion(0x1f802000, 0x1f802003, null), /device must be an object/);

  // Device with only typed 8-bit methods: 16/32-bit accesses use the byte path.
  const byteDevice = {
    bytes: new Array(8).fill(0),
    read8(offset) { return this.bytes[offset]; },
    write8(offset, address, value) { this.bytes[offset] = value & 0xff; },
  };
  bus.mapRegion(0x1f802000, 0x1f802007, byteDevice, 'byte-device');
  bus.write32(0xa0000000 | 0x1f802000, 0x44332211);
  assert.deepEqual(byteDevice.bytes.slice(0, 4), [0x11, 0x22, 0x33, 0x44]);
  assert.equal(bus.read32(0xa0000000 | 0x1f802000), 0x44332211);
  bus.write16(0xa0000000 | 0x1f802004, 0xbeef);
  assert.equal(bus.read16(0xa0000000 | 0x1f802004), 0xbeef);
  assert.equal(bus.lastMappedRegion, 'byte-device');

  // Generic read/write fallback device.
  const genericDevice = {
    bytes: new Array(4).fill(0),
    read(offset) { return this.bytes[offset]; },
    write(offset, address, value) { this.bytes[offset] = value & 0xff; },
  };
  bus.mapRegion(0x1f803000, 0x1f803003, genericDevice, 'generic');
  bus.write16(0xbf803000, 0x1234);
  assert.deepEqual(genericDevice.bytes, [0x34, 0x12, 0, 0]);
  assert.equal(bus.read16(0xbf803000), 0x1234);
  assert.equal(bus.read32(0xbf803000), 0x00001234);

  assert.equal(bus.unmapRegion(region), true);
  assert.equal(bus.unmapRegion(region), false);
  bus.write32(0xbf801010, 0x99);
  assert.equal(bus.unmappedWrites, 1, 'unmapped region write is ignored and counted');
  assert.equal(bus.read32(0xbf801010), 0);
  assert.equal(bus.unmappedReads, 1);
});

test('Round 38 PSX cpu/bus: load/store via KSEG0 and KSEG1 mirrors reach the same RAM', () => {
  const bin = assembleMips(`
_start:
  li $t0, 0x80010400
  li $t1, 0xa0010400
  li $t2, 0xdeadbeef
  sw $t2, 0($t0)
  lw $t3, 0($t1)
  nop
  li $t4, 0x89abcdef
  sw $t4, 0($t1)
  lw $t5, 0($t0)
  nop
_halt:
  j _halt
  nop
`, { origin: 0x80010000 });
  const bus = new PsxBus();
  bus.loadWords(bin.origin, bin.words);
  const cpu = new R3000A(bus);
  cpu.pc = bin.entry;
  while ((cpu.pc >>> 0) !== bin.symbols._halt) cpu.step();
  assert.equal(cpu.regs[11], 0xdeadbeef, '$t3 loaded via KSEG1 mirror');
  assert.equal(cpu.regs[13], 0x89abcdef, '$t5 loaded via KSEG0 after KSEG1 store');
  assert.equal(bus.read32(0x00010400), 0x89abcdef);
  assert.equal(bus.read32(0x80010400), 0x89abcdef);
  assert.equal(cpu.lastException, null);
});
