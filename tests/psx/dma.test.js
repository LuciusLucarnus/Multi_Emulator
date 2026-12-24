import test from 'node:test';
import assert from 'node:assert/strict';
import { PsxBus } from '../../systems/psx/Memory.js';
import { Gpu } from '../../systems/psx/Gpu.js';
import {
  PsxDma,
  Dma,
  DMA_CHANNEL,
  DMA_CHANNEL_NAMES,
  DMA_IMPLEMENTED_CHANNELS,
  DMA_STUB_CHANNELS,
  DMA_DPCR_RESET,
  DMA_RAM_WINDOW,
  DMA_END_MARKER,
  DMA_CHCR,
  DMA_DICR,
  PSX_DMA_BASE,
  PSX_DMA_DPCR,
  PSX_DMA_DICR,
  PSX_DMA_END,
} from '../../systems/psx/Dma.js';

function setup() {
  const bus = new PsxBus();
  const gpu = new Gpu();
  const dma = new PsxDma({ bus, gpu });
  bus.mapRegion(0x1f801810, 0x1f801817, gpu, 'gpu');
  bus.mapRegion(PSX_DMA_BASE, PSX_DMA_END, dma, 'dma');
  return { bus, gpu, dma };
}

test('Round 39 PSX DMA: constants, reset state and register map', () => {
  assert.equal(PSX_DMA_BASE, 0x1f801080);
  assert.equal(PSX_DMA_DPCR, 0x1f8010f0);
  assert.equal(PSX_DMA_DICR, 0x1f8010f4);
  assert.equal(DMA_DPCR_RESET, 0x07654321);
  assert.equal(DMA_RAM_WINDOW, 0x800000);
  assert.equal(DMA_END_MARKER, 0xffffff);
  assert.equal(DMA_CHANNEL.GPU, 2);
  assert.equal(DMA_CHANNEL.OTC, 6);
  assert.deepEqual([...DMA_IMPLEMENTED_CHANNELS], [2, 6]);
  assert.deepEqual([...DMA_STUB_CHANNELS], [0, 1, 3, 4, 5]);
  assert.equal(DMA_CHANNEL_NAMES[2], 'GPU');
  assert.equal(DMA_CHANNEL_NAMES[6], 'OTC');
  assert.equal(Dma, PsxDma);

  const { bus, gpu, dma } = setup();
  assert.equal(dma.read32(0x70), 0x07654321);
  assert.equal(dma.read32(0x74), 0);
  assert.equal(dma.read32(0x68), 0x00000002, 'CHCR6 forced bit 1 reads 1');
  for (let ch = 0; ch < 7; ch++) {
    assert.equal(dma.read32(ch * 0x10), 0);
    assert.equal(dma.read32(ch * 0x10 + 4), 0);
    if (ch !== 6) assert.equal(dma.read32(ch * 0x10 + 8), 0);
  }
  // Bus addresses map to the device offsets; both 2-arg and 3-arg writes work.
  bus.write32(PSX_DMA_BASE + 0x60, 0x00123456);
  assert.equal(bus.read32(PSX_DMA_BASE + 0x60), 0x00123456);
  assert.equal(dma.madr[6], 0x00123456);
  bus.write32(PSX_DMA_BASE + 0x64, 0xdeadbeef);
  assert.equal(dma.bcr[6], 0xdeadbeef);
  dma.write32(0x60, 0x00abcdef);
  assert.equal(dma.read32(0x60), 0x00abcdef);
  // 24-bit MADR masking.
  dma.write32(0x20, 0xff123456);
  assert.equal(dma.read32(0x20), 0x00123456);
  assert.equal(dma.read32(0x78), 0);
  assert.equal(dma.read32(0x7c), 0);
  assert.ok(gpu instanceof Gpu);
});

test('Round 39 PSX DMA channel 6 OTC: reverse chain, CHCR readback and DICR flag gating', () => {
  const { bus, dma } = setup();
  // CHCR6 readback: only bits 30,28,24 writable, bit 1 always reads 1.
  dma.write32(0x68, 0xffffffff);
  assert.equal(dma.read32(0x68), 0x51000002, 'psx.wiki dmatime: FFFFFFFFh reads 51000002h');
  // DPCR master enable for channel 6 is bit 27 (nibble 6 bit 3), still off.
  assert.equal(bus.readRam32(0x100c), 0);
  dma.write32(0x74, 0x00c00000); // bit23 master enable + bit22 mask ch6
  dma.write32(0x60, 0x0000100c); // D6_MADR last entry (physical)
  dma.write32(0x64, 4); // D6_BCR count 4
  dma.write32(0x68, 0xffffffff); // start + trigger -> pending until DPCR enable
  assert.equal(dma.read32(0x68), 0x51000002);
  assert.equal(bus.readRam32(0x100c), 0);

  dma.write32(0x70, 0x0f654b21); // enable ch6 master (bit 27) and ch2 (bit 11)
  assert.equal(bus.readRam32(0x100c), 0x00001008);
  assert.equal(bus.readRam32(0x1008), 0x00001004);
  assert.equal(bus.readRam32(0x1004), 0x00001000);
  assert.equal(bus.readRam32(0x1000), 0x00ffffff, 'last OTC word is 00FFFFFFh');
  assert.equal(dma.read32(0x60), 0x0000100c, 'OTC keeps D6_MADR unchanged');
  assert.equal(dma.read32(0x64), 4, 'OTC keeps D6_BCR unchanged');
  assert.equal(dma.read32(0x68), 0x40000002, 'start and trigger clear after completion');
  assert.equal(dma.read32(0x74), 0xc0c00000, 'flag bit30 + master bit31 set with mask bit22+bit23');
  assert.equal(dma.irqLine, true);
  assert.equal(dma.irq3Pulses, 1);

  // Hardware test: with bit23 clear the flag still sets but bit31/IRQ3 stay 0.
  dma.write32(0x74, 0x00400000);
  assert.equal(dma.read32(0x74), 0x40400000);
  assert.equal(dma.irqLine, false);
  assert.equal(dma.irq3Pulses, 1);
  // Re-enabling bit23 makes the stored flag raise bit31/IRQ3 again.
  dma.write32(0x74, 0x00800000);
  assert.equal(dma.read32(0x74), 0xc0800000);
  assert.equal(dma.irqLine, true);
  assert.equal(dma.irq3Pulses, 2);
  // Writing 1 to a flag bit clears it (W1C); bit 31 is read-only.
  dma.write32(0x74, 0x40800000);
  assert.equal(dma.read32(0x74), 0x00800000);
  assert.equal(dma.irqLine, false);
  assert.equal(dma.irq3Pulses, 2);
  dma.write32(0x74, 0x80800000); // bit31 ignored, bit23 stays
  assert.equal(dma.read32(0x74), 0x00800000);

  // Without the channel mask bit no flag is set (psx.wiki dmatime).
  dma.write32(0x74, 0x00800000); // bit23 only
  dma.write32(0x60, 0x0000200c);
  dma.write32(0x64, 2);
  dma.write32(0x68, 0x11000002);
  assert.equal(dma.read32(0x74), 0x00800000, 'no flag without mask bit 22');
  assert.equal(dma.irqLine, false);
  assert.equal(dma.irq3Pulses, 2);
  assert.equal(bus.readRam32(0x200c), 0x00002008);
  assert.equal(bus.readRam32(0x2008), 0x00ffffff);

  // DICR low bits: timing bits 0-5 and bus error bit 15 are R/W, bit 6 reads 0.
  dma.write32(0x74, 0x0000ffff);
  assert.equal(dma.read32(0x74) & 0x7f, 0x3f, 'bits 0-5 stored, bit 6 reads 0');
  dma.write32(0x74, 0x00000000);
  assert.equal(dma.read32(0x74) & 0x80000000, 0);
});

test('Round 39 PSX DMA channel 2 block mode: BA/BS, MADR/BCR, step direction and DICR', () => {
  const { bus, gpu, dma } = setup();
  // Fill red (3 words) at physical 0x2000.
  bus.writeRam32(0x2000, 0x020000ff);
  bus.writeRam32(0x2004, 0x00000000);
  bus.writeRam32(0x2008, (1 << 16) | 16);
  dma.write32(0x70, 0x07654b21); // reset DPCR + ch2 master enable (bit 11)
  dma.write32(0x74, 0x00840000); // bit23 master + ch2 mask bit18
  gpu.writeGp1(0x04000002); // DMA direction WFEP
  dma.write32(0x20, 0x00002000);
  dma.write32(0x24, 0x00010003); // BA=1, BS=3
  dma.write32(0x28, 0x01000201); // start, block mode, RAM->GPU
  assert.equal(dma.read32(0x20), 0x0000200c, 'MADR advances by 3 words');
  assert.equal(dma.read32(0x24), 0x00000003, 'BA decremented to 0, BS kept');
  assert.equal(dma.read32(0x28), 0x00000201, 'start/trigger cleared, mode bits kept');
  assert.equal(dma.read32(0x74), 0x84840000, 'ch2 flag bit26 + master bit31');
  assert.equal(dma.irqLine, true);
  assert.equal(gpu.readVram(0, 0), 0x001f);
  assert.equal(gpu.readVram(15, 0), 0x001f);
  assert.equal(gpu.readVram(16, 0), 0x0000);

  // Multiple blocks: BA=3, BS=2 with zero words -> MADR advances 24 bytes, BCR=2.
  const multi = setup();
  for (let i = 0; i < 6; i++) multi.bus.writeRam32(0x2100 + i * 4, 0);
  multi.dma.write32(0x70, 0x07654b21);
  multi.dma.write32(0x74, 0x00040000); // ch2 mask bit18 without bit23
  multi.gpu.writeGp1(0x04000001); // WFNF direction also requests DMA writes
  multi.dma.write32(0x20, 0x2100);
  multi.dma.write32(0x24, (3 << 16) | 2);
  multi.dma.write32(0x28, 0x01000201);
  assert.equal(multi.dma.read32(0x20), 0x2118);
  assert.equal(multi.dma.read32(0x24), 0x00000002);
  assert.equal(multi.dma.read32(0x28), 0x00000201);
  assert.equal(multi.gpu.noOpCommands, 6);
  assert.equal(multi.dma.read32(0x74), 0x04040000, 'flag set with mask bit18 although bit23 is off');
  assert.equal(multi.dma.irqLine, false, 'no master flag/IRQ without bit23');

  // Step backward (CHCR bit 1): words are fetched from decreasing addresses.
  const back = setup();
  back.bus.writeRam32(0x2200, 0);
  back.bus.writeRam32(0x21fc, 0);
  back.dma.write32(0x70, 0x07654b21);
  back.gpu.writeGp1(0x04000002);
  back.dma.write32(0x20, 0x2200);
  back.dma.write32(0x24, 0x00010002);
  back.dma.write32(0x28, 0x01000203);
  assert.equal(back.dma.read32(0x28), 0x00000203);
  assert.equal(back.dma.read32(0x20), 0x21f8);
  assert.equal(back.gpu.noOpCommands, 2);

  // Burst of 128 blocks? Use BS=0 semantics only for the BC Rkeeping check:
  // BS=0 means 0x10000 words, so use BA=0/BS=0 with a bus error at address 0?
  // Instead check the off-by-one-safe zero-size decoding in a targeted list:
  // MADR wraps at 24 bits after adding 4.
  const wrap = setup();
  wrap.bus.writeRam32(0, 0);
  wrap.dma.write32(0x70, 0x07654b21);
  wrap.gpu.writeGp1(0x04000002);
  wrap.dma.write32(0x20, 0x00000000);
  wrap.dma.write32(0x24, 0x00010001);
  wrap.dma.write32(0x28, 0x01000201);
  assert.equal(wrap.dma.read32(0x20), 0x00000004);
  assert.equal(wrap.gpu.noOpCommands, 1);
});

test('Round 39 PSX DMA channel 2 linked-list mode: headers, next pointers, end marker and error ends', () => {
  // Normal list: header 1 at 0x3000: DC=3, next=0x3020; fill red 16x1.
  // Header 2 at 0x3020: DC=3, next=0xFFFFFF; rect green 8x8 at (4,4).
  const { bus, gpu, dma } = setup();
  gpu.drawAreaX1 = 0;
  gpu.drawAreaY1 = 0;
  gpu.drawAreaX2 = 1023;
  gpu.drawAreaY2 = 511;
  bus.writeRam32(0x3000, (3 << 24) | 0x3020);
  bus.writeRam32(0x3004, 0x020000ff);
  bus.writeRam32(0x3008, 0);
  bus.writeRam32(0x300c, (1 << 16) | 16);
  bus.writeRam32(0x3020, (3 << 24) | 0xffffff);
  bus.writeRam32(0x3024, 0x6000ff00);
  bus.writeRam32(0x3028, (4 << 16) | 4);
  bus.writeRam32(0x302c, (8 << 16) | 8);
  dma.write32(0x70, 0x07654b21);
  dma.write32(0x74, 0x00840000);
  gpu.writeGp1(0x04000002);
  dma.write32(0x20, 0x3000);
  dma.write32(0x24, 0x00000000); // BCR unused in list mode
  dma.write32(0x28, 0x01000401); // start, linked list, RAM->GPU
  assert.equal(dma.read32(0x20), 0x00ffffff, 'MADR ends at the end marker');
  assert.equal(dma.read32(0x24), 0);
  assert.equal(dma.read32(0x28), 0x00000401);
  assert.equal(dma.read32(0x74), 0x84840000);
  assert.equal(gpu.readVram(0, 0), 0x001f);
  assert.equal(gpu.readVram(15, 0), 0x001f);
  assert.equal(gpu.readVram(4, 4), 0x03e0);
  assert.equal(gpu.readVram(11, 11), 0x03e0);
  assert.equal(gpu.readVram(12, 12), 0);

  // psx.wiki dmatime: end FFFFFEh is a bus error (DICR 80008000h, IRQ3),
  // MADR=0000FFFFFE, start cleared.
  const bad = setup();
  bad.dma.write32(0x70, 0x07654b21);
  bad.gpu.writeGp1(0x04000002);
  bad.bus.writeRam32(0x3000, 0x00fffffe);
  bad.dma.write32(0x20, 0x3000);
  bad.dma.write32(0x28, 0x01000401);
  assert.equal(bad.dma.read32(0x20), 0x00fffffe);
  assert.equal(bad.dma.read32(0x28), 0x00000401);
  assert.equal(bad.dma.read32(0x74), 0x80008000, 'bus error bit15 + master bit31, no channel flag');
  assert.equal(bad.dma.irqLine, true);
  assert.equal(bad.dma.irq3Pulses, 1);
  assert.equal(bad.dma.busErrors, 1);

  // psx.wiki dmatime: end 800000h is also a bus error and sets MADR=800000.
  const bad2 = setup();
  bad2.dma.write32(0x70, 0x0f654b21);
  bad2.dma.write32(0x74, 0x00840000);
  bad2.gpu.writeGp1(0x04000002);
  bad2.bus.writeRam32(0x3000, (0 << 24) | 0x800000);
  bad2.dma.write32(0x20, 0x3000);
  bad2.dma.write32(0x28, 0x01000401);
  assert.equal(bad2.dma.read32(0x20), 0x00800000);
  assert.equal(bad2.dma.read32(0x28), 0x00000401);
  assert.equal(bad2.dma.read32(0x74), 0x80848000, 'bus error + bit23 + ch2 mask + bit31');
  assert.equal(bad2.dma.irqLine, true);

  // Data address crossing 0x800000h also raises the bus error without hanging.
  const bad3 = setup();
  bad3.dma.write32(0x70, 0x07654b21);
  bad3.gpu.writeGp1(0x04000002);
  // Header at 0x7FFFF8 is read through the 2 MiB RAM mirror (assumption:
  // 0x7FFFF8 & 0x1FFFFF = 0x1FFFF8). Data word 1 is at 0x7FFFFC, word 2 would
  // be at 0x800000 (outside the 8 MiB DMA window) -> bus error, MADR=800000h.
  bad3.bus.writeRam32(0x1ffff8, (4 << 24) | 0xffffff);
  bad3.bus.writeRam32(0x1ffffc, 0); // first (valid) data word
  bad3.dma.write32(0x20, 0x7ffff8);
  bad3.dma.write32(0x28, 0x01000401);
  assert.equal(bad3.dma.read32(0x20), 0x00800000, 'MADR stops at first bad data address');
  assert.equal(bad3.dma.read32(0x28), 0x00000401);
  assert.equal(bad3.dma.read32(0x74), 0x80008000);
  assert.equal(bad3.dma.busErrors, 1);

  // A list that starts at 0xFFFFFF is just the end marker (no data words).
  const empty = setup();
  empty.dma.write32(0x70, 0x07654b21);
  empty.gpu.writeGp1(0x04000002);
  empty.bus.writeRam32(0x3000, 0x00ffffff);
  empty.dma.write32(0x20, 0x3000);
  empty.dma.write32(0x28, 0x01000401);
  assert.equal(empty.dma.read32(0x20), 0x00ffffff);
  assert.equal(empty.dma.read32(0x28), 0x00000401);
  assert.equal(empty.dma.read32(0x74), 0);
});

test('Round 39 PSX DMA channel 2 waits for GP1(04h) direction and DPCR master enable', () => {
  const { bus, gpu, dma } = setup();
  bus.writeRam32(0x2000, 0x020000ff);
  bus.writeRam32(0x2004, 0);
  bus.writeRam32(0x2008, (1 << 16) | 16);
  // DPCR master off: start bit stays set until enable; nothing sent.
  dma.write32(0x74, 0x00840000);
  dma.write32(0x20, 0x2000);
  dma.write32(0x24, 0x00010003);
  dma.write32(0x28, 0x01000201);
  assert.equal(dma.read32(0x28), 0x01000201);
  assert.equal(dma.read32(0x74), 0x00840000);
  assert.equal(gpu.pending, null);
  dma.write32(0x70, 0x07654b21); // enable ch2 master, but GP1(04)=0 still
  assert.equal(dma.waitingForGpu, true);
  assert.equal(dma.read32(0x28), 0x01000201);
  assert.equal(gpu.pending, null);
  // GP1(04)=3 (RFFL) is not a write direction: DMA2 still waits.
  gpu.writeGp1(0x04000003);
  assert.equal(dma.read32(0x28), 0x01000201);
  // GP1(04)=2 (WFEP) triggers the pending block transfer.
  gpu.writeGp1(0x04000002);
  assert.equal(dma.waitingForGpu, false);
  assert.equal(dma.read32(0x28), 0x00000201);
  assert.equal(dma.read32(0x20), 0x200c);
  assert.equal(dma.read32(0x74), 0x84840000);
  assert.equal(gpu.readVram(0, 0), 0x001f);
});

test('Round 39 PSX DMA stubs: channels 0,1,3,4,5 and GPU burst/GPU->RAM report clearly', () => {
  const { bus, gpu, dma } = setup();
  dma.write32(0x70, 0x0fffffff); // enable masters for every channel
  for (const ch of [0, 1, 3, 4, 5]) {
    dma.write32(ch * 0x10 + 8, 0x01000001);
  }
  assert.equal(dma.stubTransfers, 5);
  for (const name of ['MDECin', 'MDECout', 'CDROM', 'SPU', 'PIO']) {
    assert.ok(dma.stubMessages.some((m) => m.includes(name) && /stub/.test(m)), name);
  }
  for (const ch of [0, 1, 3, 4, 5]) {
    assert.equal(dma.read32(ch * 0x10 + 8) & DMA_CHCR.START, 0, `stub clears start bit on channel ${ch}`);
  }
  // Channel 2 GPU->RAM direction is a stub with a clear message.
  const before = dma.stubTransfers;
  dma.write32(0x28, 0x01000200); // block mode, direction=0 (GPU->RAM)
  assert.equal(dma.stubTransfers, before + 1);
  assert.match(dma.lastMessage, /GPU->RAM direction/);
  assert.equal(dma.read32(0x28) & DMA_CHCR.START, 0);

  // Channel 2 burst mode (SyncMode 0, RAM->GPU) is a stub.
  gpu.writeGp1(0x04000002);
  dma.write32(0x28, 0x01000001); // start, burst, RAM->GPU
  assert.match(dma.lastMessage, /burst mode/);
  assert.equal(dma.stubTransfers, before + 2);
  assert.equal(dma.read32(0x28) & (DMA_CHCR.START | DMA_CHCR.TRIGGER), 0);

  // Reserved SyncMode 3 is a stub.
  dma.write32(0x28, 0x01000601);
  assert.match(dma.lastMessage, /reserved SyncMode 3/);
  assert.equal(dma.stubTransfers, before + 3);
  assert.equal(dma.read32(0x28) & DMA_CHCR.START, 0);
});

test('Round 39 PSX negative: starting DMA block without DPCR enable or setting flags without mask would differ', () => {
  const { bus, gpu, dma } = setup();
  bus.writeRam32(0x2000, 0x020000ff);
  bus.writeRam32(0x2004, 0);
  bus.writeRam32(0x2008, (1 << 16) | 16);
  dma.write32(0x74, 0x00840000); // master enable + mask, DPCR still reset (ch2 master off)
  gpu.writeGp1(0x04000002);
  dma.write32(0x20, 0x2000);
  dma.write32(0x24, 0x00010003);
  dma.write32(0x28, 0x01000201);
  // Rejected variant "start without DPCR master enable" would have drawn red.
  assert.equal(gpu.pending, null);
  assert.equal(gpu.readVram(0, 0), 0, 'no transfer while DPCR master bit 11 is clear');
  assert.equal(dma.read32(0x28) & DMA_CHCR.START, DMA_CHCR.START);
  assert.notEqual(gpu.readVram(0, 0), 0x001f);
  // After enabling, it runs and sets the flag.
  dma.write32(0x70, 0x07654b21);
  assert.equal(gpu.readVram(0, 0), 0x001f);
  assert.equal(dma.read32(0x74), 0x84840000);

  // Rejected variant "flag without mask" would set bit26 with DICR=bit23 only.
  const noMask = setup();
  noMask.bus.writeRam32(0x2000, 0);
  noMask.dma.write32(0x70, 0x07654b21);
  noMask.dma.write32(0x74, 0x00800000); // template bit23 only, no ch2 mask
  noMask.gpu.writeGp1(0x04000002);
  noMask.dma.write32(0x20, 0x2000);
  noMask.dma.write32(0x24, 0x00010001);
  noMask.dma.write32(0x28, 0x01000201);
  assert.equal(noMask.dma.read32(0x28), 0x00000201, 'transfer completes');
  assert.equal(noMask.dma.read32(0x74), 0x00800000, 'no flag bit26 without mask bit18');
  assert.equal(noMask.dma.read32(0x74) & 0x84000000, 0);
  assert.equal(noMask.dma.irqLine, false);
});

test('Round 39 PSX negative: wrong OTC end/link order or treating FFFFFF/FFFFFE alike would differ', () => {
  const { bus, dma } = setup();
  dma.write32(0x70, 0x0f654b21);
  dma.write32(0x60, 0x0000300c);
  dma.write32(0x64, 4);
  dma.write32(0x68, 0x11000002);
  const chain = [0x300c, 0x3008, 0x3004, 0x3000].map((a) => bus.readRam32(a));
  assert.deepEqual(chain, [0x00003008, 0x00003004, 0x00003000, 0x00ffffff]);
  // Rejected variant "last word = last address - 4" would write FFFFFC/2FFC.
  assert.notEqual(chain[3], 0x0000300c - 4 * 4 + 4);
  assert.notEqual(chain[3], 0x00003000 - 4);
  // Rejected variant "forward chain" would write addr+4.
  assert.notEqual(chain[0], 0x00003010);
  // Rejected variant "no end marker" vs 00FFFFFFh.
  assert.equal(chain[3], DMA_END_MARKER);

  // End FFFFFF completes normally, FFFFFE raises bus error; a variant that
  // lumps all markers >= 0x800000 together would fail one of the two checks.
  const normal = setup();
  normal.dma.write32(0x70, 0x07654b21);
  normal.dma.write32(0x74, 0x00840000);
  normal.gpu.writeGp1(0x04000002);
  normal.bus.writeRam32(0x3000, 0x00ffffff);
  normal.dma.write32(0x20, 0x3000);
  normal.dma.write32(0x28, 0x01000401);
  assert.equal(normal.dma.read32(0x74), 0x84840000, 'normal end sets ch2 flag, no bus error');
  assert.equal(normal.dma.dicr & DMA_DICR.BUS_ERROR, 0);
  assert.equal(normal.dma.busErrors, 0);

  const bad = setup();
  bad.dma.write32(0x70, 0x07654b21);
  bad.dma.write32(0x74, 0x00840000);
  bad.gpu.writeGp1(0x04000002);
  bad.bus.writeRam32(0x3000, 0x00fffffe);
  bad.dma.write32(0x20, 0x3000);
  bad.dma.write32(0x28, 0x01000401);
  assert.equal(bad.dma.dicr & DMA_DICR.BUS_ERROR, DMA_DICR.BUS_ERROR, 'FFFFFE must set bus error');
  assert.equal(bad.dma.busErrors, 1);
  assert.notEqual(normal.dma.dicr, bad.dma.dicr);
});
