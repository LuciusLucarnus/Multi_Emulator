import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import {
  Nes,
  CPU_RESET_CYCLES,
  MIXER_DMC_FULL,
  MIXER_PCM_FULL_SWING,
  MIXER_PCM_UNITS,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  MIXER_MAX_TND_INDEX,
  NES_SAVE_STATE_BLOCK_VERSION,
  mixChannels,
  validateNesSaveStateBlock,
} from '../../systems/nes/index.js';
import { FLAG } from '../../systems/nes/Cpu6502.js';
import {
  Apu,
  TRIANGLE_SEQUENCE,
  NES_RC_HIGHPASS_HZ,
  NES_RC_HIGHPASS2_HZ,
  NES_RC_LOWPASS_HZ,
  NES_RC_LOWPASS2_HZ,
} from '../../systems/nes/Apu.js';
import { ROUND36_APU4015_SCHEDULE } from '../../scripts/round36-roms.js';
import { assembleAndLoad, assembleNesRom, createCpuFixture, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

function makeMmc5Cart({ submapper = 0, prgSize = 32 * 1024, chrSize = 8 * 1024 } = {}) {
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper,
    prgRamShift: 0,
    prg: new Uint8Array(prgSize),
    chr: new Uint8Array(chrSize),
    mirroring: 'horizontal',
  });
  const cartridge = new NesCartridge(parseInes(rom));
  return { cartridge, mapper: new Mapper5(cartridge) };
}

/* --- 1. CPU reset timeline: 7 bus cycles and PPU/APU/mapper alignment --- */

test('Round 37 CPU reset: 7-cycle bus trace, first opcode at absolute cycle 7 and system alignment', () => {
  assert.equal(CPU_RESET_CYCLES, 7);

  // Direct CPU reset sequence: 2 dummy PC reads, 3 stack reads with SP
  // decrement and no writes, then $FFFC/$FFFD. The debugger tick counter
  // restarts at 0; cycleBase records the 7 reset cycles for absolute time.
  {
    const { cpu, ram } = createCpuFixture();
    ram[0xfffc] = 0x34;
    ram[0xfffd] = 0x12;
    cpu.pc = 0x4321;
    const reads = [];
    const writes = [];
    const origRead = cpu.read8.bind(cpu);
    const origWrite = cpu.write8.bind(cpu);
    cpu.read8 = (address) => {
      reads.push(address & 0xffff);
      return origRead(address);
    };
    cpu.write8 = (address, value) => {
      writes.push([address & 0xffff, value]);
      return origWrite(address, value);
    };
    cpu.reset();
    assert.equal(cpu.cycles, 0, 'debugger tick counter restarts at zero');
    assert.equal(cpu.cycleBase, 7, 'reset base is 7 cycles');
    assert.equal(cpu.absoluteCycles, 7);
    assert.equal(cpu.instructions, 0);
    assert.equal(cpu.sp, 0xfd);
    assert.equal(cpu.p, FLAG.I | FLAG.U);
    assert.equal(cpu.pc, 0x1234);
    assert.equal(cpu.halted, false);
    assert.equal(cpu.nmiPending, false);
    assert.deepEqual(reads, [
      0x4321, 0x4321, 0x0100, 0x01ff, 0x01fe, 0xfffc, 0xfffd,
    ]);
    assert.deepEqual(writes, [], 'reset performs stack reads, never writes');
    assert.deepEqual(cpu.lastResetBusTrace, [
      { cycle: 0, address: 0x4321 },
      { cycle: 1, address: 0x4321 },
      { cycle: 2, address: 0x0100 },
      { cycle: 3, address: 0x01ff },
      { cycle: 4, address: 0x01fe },
      { cycle: 5, address: 0xfffc },
      { cycle: 6, address: 0xfffd },
    ]);
  }

  // First instruction starts at absolute cycle 7; its bus trace and write
  // cycle timestamp use the absolute timeline.
  {
    const { cpu, ram } = assembleAndLoad('reset:\n  LDA #$01\n  STA $4015\nloop:\n  JMP loop\n');
    assert.equal(cpu.cycleBase, 7);
    assert.equal(cpu.busCycleAt(6), undefined, 'no instruction history before reset ends');
    assert.equal(cpu.step(), 2);
    assert.deepEqual([7, 8].map((cycle) => cpu.busCycleAt(cycle)), ['read', 'read']);
    assert.equal(cpu.cycles, 2);
    assert.equal(cpu.absoluteCycles, 9);
    assert.equal(cpu.step(), 4);
    assert.deepEqual(
      [9, 10, 11, 12].map((cycle) => cpu.busCycleAt(cycle)),
      ['read', 'read', 'read', 'write'],
    );
    assert.equal(cpu.lastWriteCycle, 12, 'STA write cycle is absolute (7 reset + 2 LDA + 3)');
    assert.equal(ram[0x4015], 0x01);
  }

  // Full system reset advances PPU/APU/mapper timing by the same 7 cycles.
  {
    const { rom } = assembleNesRom('reset:\n  LDA #$01\n  STA $4015\nloop:\n  JMP loop\n');
    const sys = new Nes(new NesCartridge(parseInes(rom)), { headless: true, rewind: false });
    assert.equal(sys.cpu.cycleBase, 7);
    assert.equal(sys.cpu.cycles, 0);
    assert.equal(sys.cpu.absoluteCycles, 7);
    assert.equal(sys.apu.clock.cycles, 7);
    assert.equal(sys.ppu.totalDots, 21, 'PPU advanced 3 dots per reset CPU cycle');
    assert.equal(sys.ppu.scanline, 0);
    assert.equal(sys.ppu.dot, 21);
    assert.equal(sys.ppu.frame, 0);

    assert.equal(sys.step(), 2);
    assert.equal(sys.cpu.cycles, 2);
    assert.equal(sys.cpu.absoluteCycles, 9);
    assert.equal(sys.apu.clock.cycles, 9);
    assert.equal(sys.ppu.totalDots, 27);
    assert.equal(sys.step(), 4);
    assert.equal(sys.cpu.lastWriteCycle, 12);
    assert.equal(sys.cpu.cycles, 6);
    assert.equal(sys.cpu.absoluteCycles, 13);
    assert.equal(sys.apu.clock.cycles, 13);
    assert.equal(sys.ppu.totalDots, 39);
    assert.equal(sys.apu.clock.cycles, sys.cpu.absoluteCycles);
    assert.equal(sys.ppu.totalDots, sys.apu.clock.cycles * 3);

    // Mid-run reset repeats the sequence from the old PC.
    const oldPc = sys.cpu.pc;
    sys.reset();
    assert.equal(sys.cpu.cycleBase, 7);
    assert.equal(sys.cpu.cycles, 0);
    assert.equal(sys.cpu.absoluteCycles, 7);
    assert.equal(sys.apu.clock.cycles, 7);
    assert.equal(sys.ppu.totalDots, 21);
    assert.deepEqual(sys.cpu.lastResetBusTrace, [
      { cycle: 0, address: oldPc },
      { cycle: 1, address: oldPc },
      { cycle: 2, address: 0x0100 },
      { cycle: 3, address: 0x01ff },
      { cycle: 4, address: 0x01fe },
      { cycle: 5, address: 0xfffc },
      { cycle: 6, address: 0xfffd },
    ]);
  }
});

/* --- 2. CPU illegal opcodes: documented stable/magic semantics ------------- */

test('Round 37 CPU illegal opcodes: LXA/ANE/ARR/SBC $EB, SHA/TAS page-cross substitution and ROM markers', () => {
  // LXA $AB follows the 2A03 report (ORA #$FF): A = X = imm.
  {
    const { cpu } = assembleAndLoad('reset:\n  LDA #$12\n  LDX #$34\n  .byte $ab, $6b\n');
    cpu.step();
    cpu.step();
    cpu.step();
    assert.equal(cpu.a, 0x6b);
    assert.equal(cpu.x, 0x6b);
    assert.equal(cpu.getFlag(FLAG.Z), false);
    assert.equal(cpu.getFlag(FLAG.N), false);
  }

  // ANE $8B uses the documented emulator magic constant $EE.
  {
    const { cpu } = assembleAndLoad('reset:\n  LDA #$f0\n  LDX #$ff\n  .byte $8b, $0f\n');
    cpu.step();
    cpu.step();
    cpu.step();
    assert.equal(cpu.a, (0xf0 | 0xee) & 0xff & 0x0f);
    assert.equal(cpu.a, 0x0e);
  }

  // ARR deterministic 2A03 flags: bit 6 -> C, bit 6 xor bit 5 -> V.
  {
    const { cpu } = assembleAndLoad('reset:\n  LDA #$ff\n  CLC\n  .byte $6b, $55\n');
    cpu.step();
    cpu.step();
    cpu.step();
    assert.equal(cpu.a, 0x2a);
    assert.equal(cpu.getFlag(FLAG.C), false);
    assert.equal(cpu.getFlag(FLAG.V), true);
    assert.equal(cpu.getFlag(FLAG.Z), false);
    assert.equal(cpu.getFlag(FLAG.N), false);
  }
  {
    const arr2 = assembleAndLoad('reset:\n  LDA #$ff\n  SEC\n  .byte $6b, $ff\n');
    arr2.cpu.step();
    arr2.cpu.step();
    arr2.cpu.step();
    assert.equal(arr2.cpu.a, 0xff);
    assert.equal(arr2.cpu.getFlag(FLAG.C), true);
    assert.equal(arr2.cpu.getFlag(FLAG.V), false);
    assert.equal(arr2.cpu.getFlag(FLAG.N), true);
  }

  // SBC $EB duplicates SBC #$20 on the 2A03.
  {
    const eb = assembleAndLoad('reset:\n  LDA #$50\n  SEC\n  .byte $eb, $20\n');
    const e9 = assembleAndLoad('reset:\n  LDA #$50\n  SEC\n  SBC #$20\n');
    for (let i = 0; i < 3; i++) {
      assert.equal(eb.cpu.step(), e9.cpu.step());
    }
    assert.equal(eb.cpu.a, 0x30);
    assert.equal(eb.cpu.a, e9.cpu.a);
    assert.equal(eb.cpu.p, e9.cpu.p);
  }

  // SHA abs,Y page crossing substitutes the target high byte with the value
  // and leaves the unsubstituted page untouched.
  {
    const { cpu, ram } = createCpuFixture();
    ram.set([0x9f, 0xf0, 0x02], 0x8000);
    ram[0x0310] = 0xee;
    cpu.pc = 0x8000;
    cpu.a = 0x02;
    cpu.x = 0xff;
    cpu.y = 0x20;
    cpu.step();
    assert.equal(ram[0x0210], 0x02, 'crossing target high byte = value');
    assert.equal(ram[0x0310], 0xee, 'unsubstituted page unchanged');
  }

  // SHA abs,Y without page crossing writes the normal address.
  {
    const { cpu, ram } = createCpuFixture();
    ram.set([0x9f, 0xf0, 0x02], 0x8000);
    cpu.pc = 0x8000;
    cpu.a = 0x02;
    cpu.x = 0xff;
    cpu.y = 0x00;
    cpu.step();
    assert.equal(ram[0x02f0], 0x02);
  }

  // TAS abs,Y sets SP and substitutes the crossing target high byte.
  {
    const { cpu, ram } = createCpuFixture();
    ram.set([0x9b, 0xf0, 0x0a], 0x8000);
    ram[0x0b20] = 0xee;
    cpu.pc = 0x8000;
    cpu.a = 0x01;
    cpu.x = 0x01;
    cpu.y = 0x30;
    cpu.step();
    assert.equal(cpu.sp, 0x01);
    assert.equal(ram[0x0120], 0x01);
    assert.equal(ram[0x0b20], 0xee);
  }

  // JAM halts with PC on the opcode and reset clears the halt.
  {
    const { cpu } = assembleAndLoad('reset:\n  .byte $02\n');
    const opcodePc = cpu.pc;
    assert.equal(cpu.step(), 2);
    assert.equal(cpu.halted, true);
    assert.equal(cpu.pc, opcodePc);
    cpu.reset();
    assert.equal(cpu.halted, false);
    assert.equal(cpu.cycleBase, 7);
  }

  // CPU ROM proves all page-crossing SHx/TAS paths plus the stable/magic
  // illegal opcodes in one self-test.
  {
    const { sys } = loadRom('polycore-cpu-interrupts.nes', { headless: true });
    for (let i = 0; i < 10; i++) sys.runFrame();
    assert.equal(sys.ram[0x00], 0xfd, 'reset SP');
    assert.equal(sys.ram[0x01], 0xb4, 'reset I/P bits');
    assert.equal(sys.ram[0x02], 0x01, 'combined RMW + LAX/SAX/Round-37 illegal checks');
    assert.equal(sys.ram[0x03], 0x42, 'branch taken/not-taken checks');
    assert.equal(sys.ram[0x0a], 0x5e, 'magic');
    assert.equal(sys.ram[0xfe], 0x00, 'no fail code');
    assert.equal(sys.ram[0x0f], 0xd0, 'final marker');
    assert.equal(sys.lastOamDmaCycles, 513, 'OAM DMA base length on this ROM alignment after the 7-cycle reset');
    assert.deepEqual(Array.from(sys.ram.subarray(0x20, 0x30)), [
      0x6b, 0x6b, 0x0e, 0x2a, 0x40, 0xff, 0x81, 0x30,
      0x01, 0x30, 0x01, 0x00, 0x00, 0x01, 0x00, 0xa5,
    ]);
  }
});

/* --- 3. MMC5 audio digital path, ExRAM/$5204 model and MMC5A reset -------- */

test('Round 37 MMC5 audio digital path: inverted pulse/PCM weights, linear high bit and mapper wiring', () => {
  // Golden-audio hash rationale: the 7-cycle reset advance shifts the APU/PPU
  // phase at the start of every ROM, so the three 30-frame hashes in
  // round33 change (apu-timing 1072d98a->539ab963, mmc5 a3454fef->4f61f2c2,
  // mmc5a 372a3033->3a61dd57), while total samples stay 22013. The digital
  // mixer weights below are unchanged and verified directly.
  assert.equal(MIXER_PCM_UNITS, 254);
  assert.equal(MIXER_PCM_FULL_SWING, 2 * MIXER_DMC_FULL);
  assert.equal(MIXER_PCM_FULL_SWING, 2 * MIXER_TND_TABLE[127]);

  // MMC5 pulse output is subtracted with the same pulse LUT weight as APU
  // pulse output: identical levels cancel exactly.
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 0, 0), 0);
  assert.equal(mixChannels(10, 0, 0, 0, 0), MIXER_PULSE_TABLE[10]);
  assert.equal(mixChannels(10, 0, 0, 0, 0, 0, 10, 0), 0);
  assert.equal(mixChannels(15, 15, 15, 15, 127, 0, 0, 0), MIXER_PULSE_TABLE[30] + MIXER_TND_TABLE[202]);
  assert.equal(MIXER_MAX_TND_INDEX, 202);
  // Both MMC5 pulses share the APU pulse sum clamp/LUT, then invert.
  assert.equal(
    mixChannels(0, 0, 0, 0, 0, 0, 9, 9),
    -MIXER_PULSE_TABLE[18],
    'two MMC5 pulse channels add into the same 0..30 LUT index',
  );

  // PCM is linear with twice the full DMC swing: value 255 = -2*DMC full,
  // value 128 is about one DMC full; the high bit extends range continuously
  // instead of switching an extra gain.
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 0, 0), 0);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 255, 0, 0), -2 * MIXER_DMC_FULL);
  const pcm64 = mixChannels(0, 0, 0, 0, 0, 64, 0, 0);
  const pcm128 = mixChannels(0, 0, 0, 0, 0, 128, 0, 0);
  const pcm255 = mixChannels(0, 0, 0, 0, 0, 255, 0, 0);
  assert.ok(pcm128 < -MIXER_DMC_FULL && pcm128 > -1.01 * MIXER_DMC_FULL,
    '128/255 of the 2x swing is about one DMC full scale');
  assert.ok(Math.abs(pcm64 - pcm128 / 2) < 1e-12, 'PCM weight is linear');
  const step127to128 = pcm128 - mixChannels(0, 0, 0, 0, 0, 127, 0, 0);
  const step254to255 = pcm255 - mixChannels(0, 0, 0, 0, 0, 254, 0, 0);
  assert.ok(Math.abs(step127to128 - step254to255) < 1e-12,
    'high-bit transition has the same code step as every other bit');
  assert.ok(Math.abs(step127to128 + (2 * MIXER_DMC_FULL) / 255) < 1e-12);

  // Mapper wiring: $5011 feeds PCM 255, the pulse path feeds 15, and Apu.mix
  // applies the documented inverted sum on top of the APU triangle baseline.
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper: 1,
    prg: new Uint8Array(32 * 1024),
    chr: new Uint8Array(8 * 1024),
    mirroring: 'horizontal',
  });
  const sys = new Nes(new NesCartridge(parseInes(rom)), { headless: true, rewind: false });
  sys.bus.write8(0x5015, 1);
  sys.bus.write8(0x5000, 0x1f);
  sys.bus.write8(0x5002, 0x00);
  sys.bus.write8(0x5003, 0x08);
  sys.bus.write8(0x5011, 0xff);
  sys.advanceTiming(2);
  assert.deepEqual(sys.mapper.audioMix, { pcm: 255, pulse1: 15, pulse2: 0 });
  assert.equal(
    sys.apu.mix(),
    mixChannels(0, 0, 15, 0, 0, 255, 15, 0),
    'APU mix subtracts inverted MMC5 pulse LUT and 2x PCM swing',
  );
  assert.ok(sys.apu.mix() < 0, 'active MMC5 pulse+PCM pulls below the triangle baseline');
});

test('Round 37 ExRAM/$5204 models: documented source rules and deterministic same-dot model', () => {
  // $5204 bit 0 is always 0: no abnormal M2/A0 sequence is generated. Reading
  // $5204 clears only bit 7, and open-bus input must not leak into bit 0.
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.openBus = () => 0xff;
    mapper.ppu = { totalDots: 20, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 2);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.inFrame = true;
    mapper.cpuWrite(0x5c00, 0x33);
    assert.equal(mapper.cpuRead(0x5204) & 0x01, 0, 'bit 0 stays clear with open bus $FF');
    assert.equal(mapper.cpuRead(0x5204) & 0x01, 0, 'repeated read stays clear');
    mapper.inFrame = false;
    assert.equal(mapper.cpuRead(0x5204) & 0x41, 0, 'bit 6 in-frame and bit 0 both clear');
    mapper.cpuWrite(0x5207, 0x03);
    mapper.cpuRead(0x5800);
    mapper.cpuWrite(0x5801, 0xaa);
    assert.equal(mapper.cpuRead(0x5204) & 0x01, 0, 'MMC5A strobes do not set bit 0');
  }

  // Modes 0/1: a CPU ExRAM write outside rendering stores 0; inside the frame
  // the value is accepted. Modes 2/3: PPU nametable reads return 0 while
  // still passing through the arbitration hook.
  for (const mode of [0, 1]) {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = {
      totalDots: 20,
      ctrl: 0,
      mask: 0x18,
      readNametable: () => 0,
      renderingEnabled: () => false,
    };
    mapper.cpuWrite(0x5104, mode);
    mapper.cpuCycleProvider = () => 10;
    mapper.inFrame = false;
    mapper.exram[0] = 0xaa;
    mapper.cpuWrite(0x5c00, 0x55);
    assert.equal(mapper.exram[0], 0x00, `mode ${mode}: outside rendering write stores 0`);
    assert.equal(mapper.exramPendingWrites.length, 0);
    mapper.inFrame = true;
    mapper.cpuWrite(0x5c00, 0x55);
    assert.equal(mapper.exram[0], 0x55, `mode ${mode}: in-frame write is accepted`);
    assert.equal(mapper.exramPendingWrites.length, 1);
  }
  for (const mode of [2, 3]) {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 20, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, mode);
    mapper.cpuWrite(0x5105, 0x02); // nametable page 0 from ExRAM
    mapper.exram[0] = 0x77;
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x00,
      `mode ${mode}: mapped PPU ExRAM nametable read returns 0`,
    );
    if (mode === 3) {
      assert.equal(mapper.cpuRead(0x5c00), 0x77, 'mode 3 CPU read sees ExRAM');
      mapper.cpuWrite(0x5c00, 0x11);
      assert.equal(mapper.exram[0], 0x77, 'mode 3 ignores CPU writes');
    }
  }
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 20, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 0);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.exram[0] = 0x77;
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x77,
      'mode 0 mapped PPU nametable read uses ExRAM',
    );
  }

  // Deterministic same-dot model: a CPU write is hidden from earlier PPU
  // dots; at the exact write dot mode 0 gives CPU priority and mode 2 gives
  // PPU priority (with write cancellation). NESdev/MesenCE/MAME/FCEUX define
  // no same-dot arbitration, so this remains a documented model.
  {
    const { mapper } = makeMmc5Cart({ submapper: 1 });
    mapper.ppu = { totalDots: 31, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper.cpuWrite(0x5104, 0);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.inFrame = true;
    mapper.exram[0] = 0x11;
    mapper.cpuCycleProvider = () => 10; // dot 32
    mapper.cpuWrite(0x5c00, 0x22);
    assert.equal(mapper.exramValueAt(0, 31), 0x11, 'earlier PPU dot sees pre-write value');
    mapper.ppu.totalDots = 32;
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x22,
      'mode 0 same-dot: CPU wins',
    );
    assert.deepEqual(mapper.exramArbitration, { cpuWins: 1, ppuWins: 0 });

    const { mapper: mapper2 } = makeMmc5Cart({ submapper: 1 });
    mapper2.ppu = { totalDots: 32, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    mapper2.cpuWrite(0x5104, 2);
    mapper2.cpuWrite(0x5105, 0x02);
    mapper2.exram[0] = 0x11;
    mapper2.cpuCycleProvider = () => 10; // dot 32
    mapper2.cpuWrite(0x5c00, 0x22);
    assert.equal(
      mapper2.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }),
      0x00,
      'mode 2 same-dot: PPU wins, reads 0',
    );
    assert.equal(mapper2.exram[0], 0x11, 'mode 2 same-dot: CPU write cancelled');
    assert.deepEqual(mapper2.exramArbitration, { cpuWins: 0, ppuWins: 1 });
  }
});

test('Round 37 MMC5A: reset detection clears timer/PCM trip and v3 state keeps timer, pins and strobes', () => {
  const { mapper } = makeMmc5Cart({ submapper: 1 });
  mapper.openBus = () => 0x34;
  mapper.ppu = { totalDots: 20, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
  assert.equal(mapper.cpuRead(0x5010) & 0x01, 0x01, 'MMC5A revision bit');
  assert.equal(mapper.isMmc5a, true);

  // Trip the PCM IRQ and run the 16-bit timer to expiry (IRQ flag set).
  mapper.cpuWrite(0x5010, 0x80);
  mapper.cpuWrite(0x5011, 0x00);
  assert.equal(mapper.pcmIrqTripped, true);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0x520A, 0x00);
  mapper.cpuWrite(0x5209, 0x05);
  assert.equal(mapper.mmc5aTimerRunning, true);
  mapper.advanceCpuCycles(5);
  assert.equal(mapper.mmc5aTimerValue, 0);
  assert.equal(mapper.mmc5aTimerRunning, false);
  assert.equal(mapper.mmc5aTimerIrqFlag, true);
  assert.equal(mapper.irqLine, true);

  // Load a second running timer plus pins/strobes and save v3.
  mapper.cpuWrite(0x520A, 0x12);
  mapper.cpuWrite(0x5209, 0x34);
  assert.equal(mapper.mmc5aTimerValue, 0x1234);
  assert.equal(mapper.mmc5aTimerRunning, true);
  mapper.cpuWrite(0x5207, 0x03);
  mapper.cpuWrite(0x5208, 0xc0);
  mapper.setMmc5aPinInputs(1, 0);
  mapper.readCycleProvider = () => 41;
  assert.equal(mapper.cpuRead(0x5800), 0x34);
  mapper.cpuWrite(0x5801, 0xaa);
  assert.equal(mapper.mmc5aCl3Strobes, 1);
  assert.equal(mapper.mmc5aSl3Strobes, 1);
  assert.equal(mapper.mmc5aLastStrobe.pin, 'SL3');

  const v3 = JSON.parse(JSON.stringify(mapper.saveStateV2()));
  assert.equal(v3.name, 'MMC5');
  assert.equal(v3.version, 3);
  assert.equal(v3.state.mmc5aTimerValue, 0x1234);
  assert.equal(v3.state.mmc5aTimerRunning, true);
  assert.equal(v3.state.mmc5aTimerIrqFlag, true);
  assert.equal(v3.state.pcmIrqTripped, true);
  assert.equal(v3.state.mmc5aPinInputCl3, 1);
  assert.equal(v3.state.mmc5aPinInputSl3, 0);
  assert.equal(v3.state.mmc5aCl3Strobes, 1);
  assert.equal(v3.state.mmc5aSl3Strobes, 1);
  assert.deepEqual(v3.state.mmc5aLastStrobe, mapper.mmc5aLastStrobe);

  const { mapper: fresh3 } = makeMmc5Cart({ submapper: 1 });
  fresh3.loadStateV2(v3);
  assert.equal(fresh3.mmc5aTimerValue, 0x1234);
  assert.equal(fresh3.mmc5aTimerRunning, true);
  assert.equal(fresh3.mmc5aTimerIrqFlag, true);
  assert.equal(fresh3.pcmIrqTripped, true);
  assert.equal(fresh3.mmc5aPinInputCl3, 1);
  assert.equal(fresh3.mmc5aPinInputSl3, 0);
  assert.equal(fresh3.mmc5aCl3Strobes, 1);
  assert.equal(fresh3.mmc5aSl3Strobes, 1);
  assert.deepEqual(fresh3.mmc5aLastStrobe, mapper.mmc5aLastStrobe);
  assert.equal(fresh3.irqLine, true);

  // Reset detection (NESdev: >= ~11.2 us M2 gap or AVcc loss) clears timer,
  // timer IRQ flag and PCM IRQ trip.
  fresh3.detectReset();
  assert.equal(fresh3.mmc5aTimerValue, 0);
  assert.equal(fresh3.mmc5aTimerRunning, false);
  assert.equal(fresh3.mmc5aTimerIrqFlag, false);
  assert.equal(fresh3.pcmIrqTripped, false);
  assert.equal(fresh3.irqLine, false);
  assert.equal(fresh3.cpuRead(0x5209) & 0x80, 0, '$5209 timer IRQ flag clear after reset detection');

  // Old mapper v2 block (no MMC5A v3 pin/strobe fields, no timerRunning) still
  // loads with defaults; v1 additionally defaults the ExRAM v2 fields.
  const v2 = { name: 'MMC5', version: 2, state: { ...v3.state } };
  for (const key of [
    'mmc5aPinInputCl3', 'mmc5aPinInputSl3', 'mmc5aCl3Strobes',
    'mmc5aSl3Strobes', 'mmc5aLastStrobe', 'mmc5aTimerRunning',
  ]) delete v2.state[key];
  const { mapper: fresh2 } = makeMmc5Cart({ submapper: 1 });
  fresh2.loadStateV2(v2);
  assert.equal(fresh2.mmc5aTimerValue, 0x1234);
  assert.equal(fresh2.mmc5aTimerRunning, false);
  assert.equal(fresh2.mmc5aPinInputCl3, 0);
  assert.equal(fresh2.mmc5aPinInputSl3, 0);
  assert.equal(fresh2.mmc5aCl3Strobes, 0);
  assert.equal(fresh2.mmc5aSl3Strobes, 0);
  assert.equal(fresh2.mmc5aLastStrobe, null);

  const v1 = { name: 'MMC5', version: 1, state: { ...v2.state } };
  delete v1.state.exramArbitration;
  delete v1.state.exramPendingWrites;
  delete v1.state.exramLastConflict;
  const { mapper: fresh1 } = makeMmc5Cart({ submapper: 1 });
  fresh1.loadStateV2(v1);
  assert.deepEqual(fresh1.exramArbitration, { cpuWins: 0, ppuWins: 0 });
  assert.deepEqual(fresh1.exramPendingWrites, []);
  assert.equal(fresh1.exramLastConflict, null);
  assert.throws(() => fresh1.loadStateV2({ ...v3, version: 4 }), /unsupported MMC5 mapper state version 4/);
});

/* --- 4. APU $4015 non-frame bits, triangle hold and RC quiescent baseline --- */

test('Round 37 APU $4015: non-frame status bits project to the read cycle and ROM sees length expiry', () => {
  // Length counters: half-frame clocks at 14913 and 29829 (power-on 4-step).
  // A counter of 2 is 1 after 14913 and expires exactly at 29829; status at
  // 29829 must already read 0 (instruction-start sampling would read 1).
  {
    const apu = new Apu({ rcFilter: false });
    for (const channel of [apu.pulse1, apu.pulse2, apu.triangle, apu.noise]) {
      channel.enabled = true;
      channel.length.halt = false;
      channel.length.value = 2;
    }
    apu.frameStatusReads = [];
    assert.equal(apu.readStatusAt(14912) & 0x0f, 0x0f, 'before first half-frame');
    assert.equal(apu.readStatusAt(14913) & 0x0f, 0x0f, 'first clock: 2 -> 1 for all four');
    assert.equal(apu.readStatusAt(29828) & 0x0f, 0x0f, 'before second half-frame');
    assert.equal(apu.readStatusAt(29829) & 0x0f, 0x00, 'second clock: 1 -> 0 at read cycle');
    assert.equal(apu.readStatusAt(29830) & 0x0f, 0x00);
    assert.deepEqual(apu.frameStatusReads.map((entry) => entry.cycle), [14912, 14913, 29828, 29829, 29830]);

    for (const channel of [apu.pulse1, apu.pulse2, apu.triangle, apu.noise]) {
      channel.length.halt = true;
      channel.length.value = 1;
    }
    assert.equal(apu.readStatusAt(29829) & 0x0f, 0x0f, 'halted length counters do not decrement');
    for (const channel of [apu.pulse1, apu.pulse2, apu.triangle, apu.noise]) channel.length.halt = false;
    apu.pulse1.length.value = 1;
    apu.pulse2.length.value = 0;
    apu.triangle.length.value = 0;
    apu.noise.length.value = 0;
    assert.equal(apu.readStatusAt(29829) & 0x0f, 0x00, 'single length-1 pulse expires at the read cycle');
  }

  // DMC bytes-remaining/IRQ come from read-only simulateTo shadow: status at
  // cycle 5 still has $10; at cycle 6 the 1-byte sample fetch has completed
  // and raised the non-looping IRQ ($80). Live DMC state is unchanged.
  {
    const apu = new Apu({ rcFilter: false });
    apu.writeReg(0x4010, 0x8f); // IRQ enable, no loop, rate 15
    apu.writeReg(0x4012, 0x00);
    apu.writeReg(0x4013, 0x00); // one-byte sample
    apu.writeReg(0x4015, 0x10);
    assert.equal(apu.dmc.enabled, true);
    assert.equal(apu.dmc.bytesRemaining, 1);
    apu.frameStatusReads = [];
    const beforeFetch = apu.readStatusAt(5);
    const afterFetch = apu.readStatusAt(6);
    assert.equal(beforeFetch & 0x90, 0x10, 'cycle 5: DMC bytes remaining');
    assert.equal(afterFetch & 0x90, 0x80, 'cycle 6: bytes done, DMC IRQ flag set');
    assert.equal(apu.dmc.bytesRemaining, 1, 'shadow fetch does not mutate live DMC bytes');
    assert.equal(apu.dmc.irqFlag, false, 'shadow IRQ does not mutate live DMC flag');
    assert.deepEqual(apu.frameStatusReads.map((entry) => entry.cycle), [5, 6]);
  }

  // Test-ROM: pulse1 length 2 is enabled before the delay loop. The first
  // $4015 read at CPU cycle 29829 must return $40 (frame IRQ only), proving
  // the non-frame length bit was projected to the read cycle rather than
  // sampled at the instruction start 3 cycles earlier (which would give $41).
  {
    const { sys } = loadRom('polycore-apu-4015.nes', { headless: true });
    const readCycles = [];
    const originalRead8 = sys.cpu.read8.bind(sys.cpu);
    sys.cpu.read8 = (address) => {
      if ((address & 0xffff) === 0x4015) readCycles.push(sys.cpu.currentReadCycle);
      return originalRead8(address);
    };
    for (let i = 0; i < 10; i++) sys.runFrame();
    assert.deepEqual(readCycles, [29829, 29835, 29847]);
    assert.equal(sys.ram[0x0400], 0x40, 'first read has frame bit but no expired pulse1 bit');
    assert.equal(sys.ram[0x0401], 0x40);
    assert.equal(sys.ram[0x0402], 0x00);
    assert.equal(sys.ram[0x00], 0x5e, 'magic');
    assert.equal(sys.ram[0x01], 0x01, 'pass');
    assert.equal(sys.ram[0x0f], 0xd0, 'final marker');
    assert.equal(sys.apu.pulse1.length.value, 0);
    assert.equal(ROUND36_APU4015_SCHEDULE.nops > 0, true);
  }
});

test('Round 37 APU triangle hold and RC quiescent baseline: documented start-state model', () => {
  assert.equal(TRIANGLE_SEQUENCE[0], 15);
  assert.equal(NES_RC_HIGHPASS_HZ, 90);
  assert.equal(NES_RC_HIGHPASS2_HZ, 440);
  assert.equal(NES_RC_LOWPASS_HZ, 14000);
  assert.equal(NES_RC_LOWPASS2_HZ, 243000);

  const apu = new Apu();
  assert.equal(apu.triangle.enabled, false);
  assert.equal(apu.triangle.output, 15, 'power-on triangle sequencer position 0 holds 15');
  assert.equal(apu.mix(), mixChannels(0, 0, 15, 0, 0));
  assert.equal(apu.analogFilter.hpPrevInput, apu.mix(), 'RC high-pass starts at idle mixer DC');
  assert.equal(apu.analogFilter.hpPrevOutput, 0);
  assert.equal(apu.analogFilter.lpPrevOutput, 0);
  assert.equal(apu.analogFilter.lp2PrevOutput, 0);
  assert.equal(apu.sample(), 0, 'idle quiescent baseline yields exact zero sample');
  apu.step(5000);
  assert.equal(apu.triangle.output, 15, 'disabled triangle keeps its DAC value');

  apu.triangle.sequenceIndex = 8;
  assert.equal(apu.triangle.output, 7);
  apu.step(5000);
  assert.equal(apu.triangle.output, 7, 'held last sequence value after silencing');
  apu.analogFilter.reset(apu.mix());
  assert.equal(apu.sample(), 0, 're-quiescing at another held DC level also starts at zero');

  // Switching the held DAC away from the quiescent point produces a filter
  // step; the baseline is a start-state model, not a silicon DC measurement.
  apu.triangle.sequenceIndex = 0;
  const stepSample = apu.sample();
  assert.notEqual(stepSample, 0);
  assert.ok(Number.isFinite(stepSample));
});

/* --- 5. Save-state versioning: CPU v2 cycleBase and legacy blocks ---------- */

test('Round 37 save-state: CPU v2 cycleBase versioning, legacy defaults, NES2 validation and old blocks', () => {
  // Save-state reason: the 7-cycle reset adds the absolute cycleBase=7 to
  // bus timestamps; old payloads had only zero-based CPU cycles/traces, so
  // the CPU extras sub-block becomes version 2 and legacy blocks default
  // cycleBase to 0 (outer NES2 block version stays 1).
  const { cpu } = assembleAndLoad('reset:\n  NOP\nloop:\n  JMP loop\n');
  cpu.step();
  const v2 = cpu.saveStateV2();
  assert.equal(v2.version, 2);
  assert.equal(v2.cycleBase, 7);
  assert.equal(cpu.saveState().cycleBase, 7, 'legacy CPU state also carries cycleBase for direct roundtrip');

  const fresh = createCpuFixture();
  fresh.cpu.loadState(cpu.saveState());
  fresh.cpu.loadStateV2(v2);
  assert.equal(fresh.cpu.cycleBase, 7);
  assert.equal(fresh.cpu.busTraceStartCycle, 7);
  assert.equal(fresh.cpu.busTraceEndCycle, 7 + 2);

  // Old CPU-v2 payloads without version/cycleBase load with 0-based default.
  const legacyExtras = { ...v2 };
  delete legacyExtras.version;
  delete legacyExtras.cycleBase;
  fresh.cpu.cycleBase = 99;
  fresh.cpu.loadStateV2(legacyExtras);
  assert.equal(fresh.cpu.cycleBase, 0, 'legacy CPU extras default cycleBase to 0');
  fresh.cpu.cycleBase = 99;
  fresh.cpu.loadStateV2({ version: 1 });
  assert.equal(fresh.cpu.cycleBase, 0, 'version 1 extras default cycleBase to 0');
  fresh.cpu.loadStateV2(null);
  assert.equal(fresh.cpu.cycleBase, 0);
  assert.throws(
    () => fresh.cpu.loadStateV2({ ...v2, version: 3 }),
    /unsupported CPU state version 3/,
  );

  // Full NES2 block: CPU extras are version 2 with cycleBase; old payload
  // without the new field loads with cycleBase 0, new bad fields are rejected.
  const { sys, cartridge } = loadRom('polycore-demo.nes', { headless: true });
  for (let i = 0; i < 2; i++) sys.runFrame();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.version, 2);
  assert.equal(state.block.tag, 'NES2');
  assert.equal(state.block.version, NES_SAVE_STATE_BLOCK_VERSION);
  assert.equal(state.block.version, 1);
  assert.equal(state.block.payload.cpu.version, 2);
  assert.equal(state.block.payload.cpu.cycleBase, 7);
  assert.equal(state.cpu.cycleBase, 7);
  assert.equal(state.block.payload.cpu.busTraceBits.length, 1024);
  assert.equal(state.block.length, Buffer.byteLength(JSON.stringify(state.block.payload), 'utf8'));

  const legacyPayload = JSON.parse(JSON.stringify(state.block.payload));
  delete legacyPayload.cpu.version;
  delete legacyPayload.cpu.cycleBase;
  // Emulate a pre-round-37 payload: top-level cpu.cycles was already the
  // zero-based tick counter, but CPU bus timestamps were zero-based too.
  legacyPayload.cpu.busTraceStartCycle -= 7;
  legacyPayload.cpu.busTraceEndCycle -= 7;
  const legacyBlock = { ...state.block, payload: legacyPayload };
  legacyBlock.length = Buffer.byteLength(JSON.stringify(legacyPayload), 'utf8');
  validateNesSaveStateBlock(legacyBlock);
  const legacyState = JSON.parse(JSON.stringify(state));
  legacyState.block = legacyBlock;
  delete legacyState.cpu.cycleBase;
  const restoredLegacy = new Nes(new NesCartridge(parseInes(new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-demo.nes'))))), {
    headless: true,
    rewind: false,
  });
  restoredLegacy.deserializeState(legacyState);
  assert.equal(restoredLegacy.cpu.cycleBase, 0, 'legacy NES2 CPU payload loads zero-based default');
  assert.equal(restoredLegacy.cpu.busTraceStartCycle, legacyPayload.cpu.busTraceStartCycle);
  assert.equal(restoredLegacy.cpu.busTraceEndCycle, legacyPayload.cpu.busTraceEndCycle);
  assert.equal(restoredLegacy.cpu.busTraceEndCycle, restoredLegacy.cpu.cycles);

  const badVersionPayload = JSON.parse(JSON.stringify(state.block.payload));
  badVersionPayload.cpu.version = 3;
  const badVersionBlock = { ...state.block, payload: badVersionPayload };
  badVersionBlock.length = Buffer.byteLength(JSON.stringify(badVersionPayload), 'utf8');
  assert.throws(
    () => validateNesSaveStateBlock(badVersionBlock),
    /unsupported CPU state version 3/,
  );

  const badCycleBasePayload = JSON.parse(JSON.stringify(state.block.payload));
  badCycleBasePayload.cpu.cycleBase = -1;
  const badCycleBaseBlock = { ...state.block, payload: badCycleBasePayload };
  badCycleBaseBlock.length = Buffer.byteLength(JSON.stringify(badCycleBasePayload), 'utf8');
  assert.throws(
    () => validateNesSaveStateBlock(badCycleBaseBlock),
    /cpu\.cycleBase must be a non-negative integer/,
  );

  const missingCycleBasePayload = JSON.parse(JSON.stringify(state.block.payload));
  delete missingCycleBasePayload.cpu.cycleBase;
  const missingCycleBaseBlock = { ...state.block, payload: missingCycleBasePayload };
  missingCycleBaseBlock.length = Buffer.byteLength(JSON.stringify(missingCycleBasePayload), 'utf8');
  assert.throws(
    () => validateNesSaveStateBlock(missingCycleBaseBlock),
    /CPU state version 2 requires cpu\.cycleBase/,
  );

  // Round-trip of the new state stays exact, including cycleBase.
  const restored = new Nes(new NesCartridge(parseInes(new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-demo.nes'))))), {
    headless: true,
    rewind: false,
  });
  restored.deserializeState(state);
  assert.equal(restored.cpu.cycleBase, 7);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.serializeState())), state);
  void cartridge;
});
