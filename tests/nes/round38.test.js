import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import {
  Nes,
  ANE_MAGIC,
  MMC5_AUDIO_ANALOG,
  MIXER_DMC_FULL,
  MIXER_PCM_FULL_SWING,
  DMC_SHADOW_EVENT_CAPACITY,
  DmcShadowEventRing,
  mixChannels,
} from '../../systems/nes/index.js';
import { Apu } from '../../systems/nes/Apu.js';
import { FLAG } from '../../systems/nes/Cpu6502.js';
import { assembleAndLoad, makeInesRom } from '../helpers/fixtures.js';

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

function makeMmc5aMapper(rendering = true) {
  const { mapper } = makeMmc5Cart({ submapper: 1 });
  mapper.openBus = () => 0x34;
  mapper.ppu = {
    totalDots: 0,
    ctrl: 0,
    mask: rendering ? 0x18 : 0x00,
    readNametable: () => 0,
    renderingEnabled: () => rendering,
  };
  return mapper;
}

/* --- 1. MMC5 analog audio network: documented topology, digital-only model -- */

test('Round 38 MMC5 analog audio: NESdev board schematic recorded, digital path unchanged and analog network not modelled', () => {
  // NESdev MMC5_audio Hardware (HVC-ETROM-02): pin 2 DAC -> R2 15k + C3 100n
  // -> pin 1 inverting summing amp; pin 3 pulse -> R1 15k + C2 100n; 2A03
  // audio -> R3 15k + C4 100n; feedback R4 10k from pin 100 (output R9 10k on
  // NES-ExROM). NES-ExROM omits R3/C4; EKROM/EWROM use R1 6.8k (+6.9 dB).
  const net = MMC5_AUDIO_ANALOG;
  assert.equal(net.modelled, false, 'analog network stays an explicit model boundary');
  assert.equal(net.pinDac, 2);
  assert.equal(net.pinPulse, 3);
  assert.equal(net.pinAmplifierInput, 1);
  assert.equal(net.pinAmplifierOutput, 100);
  assert.equal(net.rDacSeriesOhms, 15000);
  assert.equal(net.cDacSeriesFarads, 100e-9);
  assert.equal(net.rPulseSeriesOhms, 15000);
  assert.equal(net.cPulseSeriesFarads, 100e-9);
  assert.equal(net.rApuSeriesOhms, 15000);
  assert.equal(net.cApuSeriesFarads, 100e-9);
  assert.equal(net.rFeedbackOhms, 10000);
  assert.equal(net.rOutputSeriesOhms, 10000);
  assert.equal(net.pulseVariantR1Ohms, 6800);
  assert.equal(net.pulseVariantGainDb, 6.9);

  // Pin 2 no-load DAC characteristic: (value/255)*(0.4*AVcc)+0.1*AVcc.
  // With AVcc = 5 V that is 0.5 V at code 0 and 2.5 V at code 255 (2 Vpp).
  const dacVolts = (code, avcc = 5) => (code / 255) * (net.dacSwingAvcc * avcc) + net.dacOffsetAvcc * avcc;
  assert.ok(Math.abs(dacVolts(0) - 0.5) < 1e-12);
  assert.ok(Math.abs(dacVolts(255) - 2.5) < 1e-12);
  assert.ok(Math.abs(dacVolts(128) - 1.503921568627453) < 1e-9);
  // AC-coupling corner of R2/C3 (not a low-pass) and nominal -R4/R2 gain.
  const cornerHz = 1 / (2 * Math.PI * net.rDacSeriesOhms * net.cDacSeriesFarads);
  assert.ok(Math.abs(cornerHz - 106.1032953945969) < 1e-9);
  assert.ok(Math.abs(-net.rFeedbackOhms / net.rDacSeriesOhms - -2 / 3) < 1e-12);

  // MesenCE Mmc5Audio.h and MAME mmc5.cpp are digital-only; the digital path
  // stays exact: equal pulse weights cancel, PCM is inverted with 2x DMC swing.
  assert.equal(mixChannels(10, 0, 0, 0, 0, 0, 10, 0), 0);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 255, 0, 0), -2 * MIXER_DMC_FULL);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 255, 0, 0), -MIXER_PCM_FULL_SWING);

  // Mapper audioMix exposes raw digital values only (no AVcc/voltage/RC state).
  const mapper = makeMmc5aMapper();
  mapper.cpuWrite(0x5011, 0xff);
  mapper.cpuWrite(0x5015, 0x01);
  mapper.cpuWrite(0x5000, 0x1f);
  mapper.cpuWrite(0x5002, 0x00);
  mapper.cpuWrite(0x5003, 0x08);
  mapper.advanceCpuCycles(2);
  assert.deepEqual(mapper.audioMix, { pcm: 255, pulse1: 15, pulse2: 0 });
  assert.equal(mapper.audioLevel, 255);
});

/* --- 2. ExRAM same-dot priority: source rules and deterministic model ------- */

test('Round 38 ExRAM: MesenCE/MAME access rules are tested; same-dot priority stays a deterministic documented model', () => {
  const openBus = 0x5a;
  // Source rule matrix (NESdev MMC5 $5104, MesenCE MMC5.h, MAME mmc5.cpp).
  for (const mode of [0, 1]) {
    const mapper = makeMmc5aMapper(false);
    mapper.openBus = () => openBus;
    mapper.cpuWrite(0x5104, mode);
    mapper.cpuWrite(0x5105, 0x02); // nametable page 0 from ExRAM
    mapper.cpuCycleProvider = () => 10;
    mapper.inFrame = false;
    mapper.exram[0] = 0xaa;
    assert.equal(mapper.cpuRead(0x5c00), openBus, `mode ${mode}: CPU read returns open bus`);
    mapper.cpuWrite(0x5c00, 0x55);
    assert.equal(mapper.exram[0], 0x00, `mode ${mode}: out-of-frame CPU write stores 0 (MesenCE/MAME)`);
    assert.equal(mapper.exramPendingWrites.length, 0);
    mapper.inFrame = true;
    mapper.cpuWrite(0x5c00, 0x55);
    assert.equal(mapper.exram[0], 0x55, `mode ${mode}: in-frame CPU write accepted`);
    assert.equal(mapper.exramPendingWrites.length, 1);
    mapper.exramPendingWrites.length = 0;
    // PPU write in modes 0/1 writes ExRAM; PPU nametable read returns ExRAM.
    mapper.ppuWriteNametable(0x2000, 0x77);
    assert.equal(mapper.exram[0], 0x77);
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }),
      0x77,
      `mode ${mode}: PPU nametable read comes from ExRAM`,
    );
  }
  for (const mode of [2, 3]) {
    const mapper = makeMmc5aMapper(true);
    mapper.openBus = () => openBus;
    mapper.cpuWrite(0x5104, mode);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.inFrame = true;
    mapper.exram[0] = 0x66; // mode 2 overwrites, mode 3 keeps the preloaded value
    mapper.cpuWrite(0x5c00, 0x66);
    assert.equal(mapper.cpuRead(0x5c00), 0x66, `mode ${mode}: CPU read sees ExRAM`);
    assert.equal(mapper.exram[0], 0x66);
    // MAME/MesenCE: modes 2/3 cannot supply PPU nametable data -> zero.
    assert.equal(
      mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }),
      0x00,
      `mode ${mode}: mapped PPU read returns 0`,
    );
    mapper.ppuWriteNametable(0x2000, 0x99);
    assert.equal(mapper.exram[0], 0x66, `mode ${mode}: PPU nametable write ignored`);
    mapper.cpuWrite(0x5c00, 0x11);
    assert.equal(mapper.exram[0], mode === 2 ? 0x11 : 0x66,
      mode === 2 ? 'mode 2: CPU write accepted anytime' : 'mode 3: CPU write ignored');
  }

  // Deterministic same-dot model, one fresh mapper per mode. A CPU write is
  // stamped at dot = cycle*3 + 2 (cycle 13 -> dot 41). No authentic source
  // defines same-dot priority; the model keeps modes 0/1 CPU-win and modes
  // 2/3 PPU-win (read 0, cancel the write and restore the previous chain).
  for (const mode of [0, 1, 2, 3]) {
    const mapper = makeMmc5aMapper(true);
    mapper.cpuWrite(0x5104, mode);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.inFrame = true;
    mapper.exram[0] = 0x11;
    mapper.ppu.totalDots = 41;
    mapper.cpuCycleProvider = () => 13;
    mapper.cpuWrite(0x5c00, 0x22);
    if (mode === 3) {
      assert.equal(mapper.exram[0], 0x11, 'mode 3: CPU write ignored before arbitration');
      assert.equal(mapper.exramPendingWrites.length, 0);
      assert.equal(
        mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }),
        0x00,
      );
      assert.deepEqual(mapper.exramArbitration, { cpuWins: 0, ppuWins: 0 });
      assert.equal(mapper.exramLastConflict, null);
      continue;
    }
    assert.equal(mapper.exramPendingWrites.length, 1);
    // Earlier PPU dot hides the pending write; same dot resolves the conflict.
    assert.equal(mapper.exramValueAt(0, 40), 0x11, `mode ${mode}: dot 40 sees pre-write value`);
    if (mode === 0) {
      assert.equal(
        mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }),
        0x22,
        'mode 0 same-dot: CPU wins',
      );
      assert.equal(mapper.exram[0], 0x22);
      assert.deepEqual(mapper.exramArbitration, { cpuWins: 1, ppuWins: 0 });
      assert.deepEqual(mapper.exramLastConflict, { dot: 41, address: 0, mode, winner: 'cpu' });
    } else if (mode === 1) {
      // Extended-attribute mode uses the same ExRAM arbitration path.
      assert.equal(
        mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }),
        0x22,
        'mode 1 extended attributes same-dot: CPU wins',
      );
      assert.deepEqual(mapper.exramArbitration, { cpuWins: 1, ppuWins: 0 });
    } else {
      assert.equal(
        mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }),
        0x00,
        'mode 2 same-dot: PPU wins and reads 0',
      );
      assert.equal(mapper.exram[0], 0x11, 'mode 2 same-dot: cancelled write restores previous byte');
      assert.deepEqual(mapper.exramArbitration, { cpuWins: 0, ppuWins: 1 });
      assert.deepEqual(mapper.exramLastConflict, { dot: 41, address: 0, mode, winner: 'ppu' });
    }
  }

  // A mode-2 cancellation keeps later pending writes (previous chain):
  // write A (0x11 -> 0x22) at dot 41 is cancelled by the PPU; a later write
  // at dot 44 to 0x33 must inherit previous = 0x11, not 0x22.
  {
    const mapper = makeMmc5aMapper(true);
    mapper.cpuWrite(0x5104, 2);
    mapper.cpuWrite(0x5105, 0x02);
    mapper.exram[0] = 0x11;
    mapper.cpuCycleProvider = () => 13; // dot 41
    mapper.cpuWrite(0x5c00, 0x22);
    mapper.cpuCycleProvider = () => 14; // dot 44
    mapper.cpuWrite(0x5c00, 0x33);
    mapper.ppu.totalDots = 41;
    assert.equal(mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }), 0x00);
    assert.equal(mapper.exramPendingWrites.length, 1);
    assert.equal(mapper.exramPendingWrites[0].previous, 0x11, 'later write inherits corrected previous');
    assert.equal(mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false }), 0x00);
  }

  // $5204 bit 0 stays 0 (undocumented M2/A0 latch; MesenCE/FCEUX return 0).
  {
    const mapper = makeMmc5aMapper(true);
    mapper.openBus = () => 0xff;
    mapper.inFrame = true;
    assert.equal(mapper.cpuRead(0x5204) & 0x01, 0);
    mapper.cpuWrite(0x5207, 0x03);
    mapper.cpuRead(0x5800);
    mapper.cpuWrite(0x5801, 0xaa);
    assert.equal(mapper.cpuRead(0x5204) & 0x01, 0);
  }
});

/* --- 3. MMC5A !(M2) strobes as cycle/dot events ----------------------------- */

test('Round 38 MMC5A !(M2) strobes: function-mode events with cycle/dot stamp, direction ignored, memoryless range', () => {
  const mapper = makeMmc5aMapper();
  assert.equal(mapper.cpuRead(0x5010) & 0x01, 1, 'MMC5A identified');

  // Reset state $5207 = $C0: both pins inputs, no function mode. External
  // input levels show in $5208 bits 7 (SL3) / 6 (CL3); lower bits open bus.
  mapper.openBus = () => 0x15;
  mapper.setMmc5aPinInputs(1, 0);
  assert.equal(mapper.cpuRead(0x5208), 0x55, 'CL3=1/SL3=0 plus open-bus lower bits');
  mapper.setMmc5aPinInputs(0, 1);
  assert.equal(mapper.cpuRead(0x5208), 0x95, 'SL3=1/CL3=0 plus open-bus lower bits');

  // Function bits off: accesses are memoryless but do not strobe.
  mapper.readCycleProvider = () => 50;
  mapper.cpuCycleProvider = () => 57;
  assert.equal(mapper.cpuRead(0x5800), 0x15, 'peripheral read returns open bus');
  mapper.cpuWrite(0x5801, 0xaa);
  assert.equal(mapper.mmc5aCl3Strobes, 0);
  assert.equal(mapper.mmc5aSl3Strobes, 0);
  assert.equal(mapper.mmc5aLastStrobe, null);

  // Function mode both pins ($5207 bits 0/1) ignores direction bits 6/7.
  // Function pins are driven high outside the access and read 1 in $5208.
  mapper.cpuWrite(0x5207, 0x03); // CL3+SL3 function, direction boxes cleared (outputs)
  assert.equal(mapper.cpuRead(0x5208) & 0xc0, 0xc0, 'function pins normally high');
  mapper.cpuWrite(0x5207, 0x43); // CL3 direction=input, still function mode
  assert.equal(mapper.cpuRead(0x5208) & 0xc0, 0xc0, 'direction bits ignored in function mode');
  mapper.cpuWrite(0x5207, 0xff); // all writable bits set (mask $C3)
  assert.equal(mapper.mmc5aPortControl, 0xc3);

  // Reads: one CL3 strobe per access across $5800-$5BFF, open-bus return.
  mapper.openBus = () => 0x34;
  mapper.readCycleProvider = () => 50;
  assert.equal(mapper.cpuRead(0x5800), 0x34);
  assert.deepEqual(mapper.mmc5aLastStrobe, {
    pin: 'CL3', kind: 'read', address: 0x5800, cycle: 50, dot: 152,
  });
  assert.equal(mapper.mmc5aCl3Strobes, 1);
  assert.equal(mapper.mmc5aSl3Strobes, 0);
  assert.equal(mapper.cpuRead(0x5a5a), 0x34);
  assert.equal(mapper.cpuRead(0x5bff), 0x34);
  assert.equal(mapper.mmc5aCl3Strobes, 3);
  assert.equal(mapper.mmc5aLastStrobe.address, 0x5bff);

  // Writes: one SL3 strobe per access, exact CPU cycle/dot, no storage.
  mapper.cpuCycleProvider = () => 57;
  const beforeExram = Array.from(mapper.exram);
  const beforeCiram = Array.from(mapper.ciram);
  mapper.cpuWrite(0x5900, 0xaa);
  assert.deepEqual(mapper.mmc5aLastStrobe, {
    pin: 'SL3', kind: 'write', address: 0x5900, cycle: 57, dot: 173,
  });
  assert.equal(mapper.mmc5aSl3Strobes, 1);
  mapper.cpuWrite(0x5bff, 0x55);
  assert.equal(mapper.mmc5aSl3Strobes, 2);
  assert.deepEqual(Array.from(mapper.exram), beforeExram, 'writes store no ExRAM');
  assert.deepEqual(Array.from(mapper.ciram), beforeCiram, 'writes store no CIRAM');

  // Cross-mode gating: only CL3 function let a read strobe; only SL3 function
  // lets a write strobe. A read with only SL3 function does not strobe.
  {
    const readOnly = makeMmc5aMapper();
    readOnly.cpuWrite(0x5207, 0x01);
    readOnly.readCycleProvider = () => 60;
    readOnly.cpuRead(0x5800);
    assert.equal(readOnly.mmc5aCl3Strobes, 1);
    readOnly.cpuRead(0x5800);
    readOnly.cpuWrite(0x5800, 0x11);
    assert.equal(readOnly.mmc5aCl3Strobes, 2);
    assert.equal(readOnly.mmc5aSl3Strobes, 0);
    assert.equal(readOnly.mmc5aLastStrobe.pin, 'CL3');

    const writeOnly = makeMmc5aMapper();
    writeOnly.cpuWrite(0x5207, 0x02);
    writeOnly.cpuCycleProvider = () => 61;
    writeOnly.cpuRead(0x5800);
    writeOnly.cpuWrite(0x5800, 0x22);
    assert.equal(writeOnly.mmc5aCl3Strobes, 0, 'SL3 function does not strobe reads');
    assert.equal(writeOnly.mmc5aSl3Strobes, 1);
    assert.equal(writeOnly.mmc5aLastStrobe.pin, 'SL3');
  }

  // Plain MMC5 (submapper 0) ignores MMC5A registers and the peripheral range.
  {
    const { mapper: plain } = makeMmc5Cart({ submapper: 0 });
    plain.openBus = () => 0x77;
    plain.ppu = { totalDots: 0, ctrl: 0, mask: 0x18, renderingEnabled: () => true };
    plain.cpuWrite(0x5207, 0x03);
    plain.cpuWrite(0x5208, 0xc0);
    plain.cpuWrite(0x5209, 0x05);
    plain.cpuWrite(0x520a, 0x12);
    plain.cpuWrite(0x5800, 0x99);
    plain.readCycleProvider = () => 70;
    assert.equal(plain.cpuRead(0x5208), 0x77, '$5208 is open bus on plain MMC5');
    assert.equal(plain.cpuRead(0x5209), 0x77, '$5209 is open bus on plain MMC5');
    assert.equal(plain.cpuRead(0x5800), 0x77);
    assert.equal(plain.cpuRead(0x5010) & 0x01, 0, 'plain MMC5 revision bit 0 is 0');
    assert.equal(plain.mmc5aCl3Strobes, 0);
    assert.equal(plain.mmc5aSl3Strobes, 0);
    assert.equal(plain.mmc5aLastStrobe, null);
    assert.equal(plain.mmc5aTimerRunning, false);
  }
});

/* --- 4. ANE magic and LXA assumption: explicit models, source divergence ---- */

test('Round 38 ANE/LXA assumptions: $EE magic and A=X=imm are documented models, pinned in tests', () => {
  // Assumption boundary: no source establishes $EE as the 2A03 magic value.
  // MesenCE uses $EE for ANE, MAME rp2a03 uses effective $00, and a NESdev
  // Famicom test reported $FF; LXA is MesenCE ATX / MAME lxa_imm (A=X=imm).
  assert.equal(ANE_MAGIC, 0xee);
  const inputs = [
    [0x00, 0xff, 0xff],
    [0xf0, 0xff, 0x0f],
    [0x12, 0x34, 0xff],
    [0xff, 0x00, 0xff],
    [0xaa, 0x55, 0x0f],
    [0x80, 0x80, 0x80],
  ];
  for (const [a, x, imm] of inputs) {
    const { cpu } = assembleAndLoad(`reset:\n  LDA #$${a.toString(16).padStart(2, '0')}\n  LDX #$${x.toString(16).padStart(2, '0')}\n  .byte $8b, $${imm.toString(16).padStart(2, '0')}\n`);
    cpu.step();
    cpu.step();
    cpu.step();
    const expected = (a | ANE_MAGIC) & x & imm;
    assert.equal(cpu.a, expected, `ANE with A=$${a.toString(16)} X=$${x.toString(16)} imm=$${imm.toString(16)}`);
    assert.equal(cpu.getFlag(FLAG.Z), expected === 0);
    assert.equal(cpu.getFlag(FLAG.N), (expected & 0x80) !== 0);
  }
  // Show the observable $EE assumption: A=0, X=FF, imm=FF gives $EE (MAME's
  // magic $00 would give $00). This is an intentional model, not a silicon fact.
  {
    const { cpu } = assembleAndLoad('reset:\n  LDA #$00\n  LDX #$ff\n  .byte $8b, $ff\n');
    cpu.step();
    cpu.step();
    cpu.step();
    assert.equal(cpu.a, 0xee);
  }
  // LXA $AB = A=X=imm (ORA #$FF -> & imm), independent of old A/X.
  for (const [a, x, imm] of inputs) {
    const { cpu } = assembleAndLoad(`reset:\n  LDA #$${a.toString(16).padStart(2, '0')}\n  LDX #$${x.toString(16).padStart(2, '0')}\n  .byte $ab, $${imm.toString(16).padStart(2, '0')}\n`);
    cpu.step();
    cpu.step();
    cpu.step();
    assert.equal(cpu.a, imm, 'LXA model result A');
    assert.equal(cpu.x, imm, 'LXA model result X');
    assert.equal(cpu.a, (a | 0xff) & imm, 'LXA equals ORA #$FF + AND #imm');
    assert.equal(cpu.getFlag(FLAG.Z), imm === 0);
    assert.equal(cpu.getFlag(FLAG.N), (imm & 0x80) !== 0);
  }
});

/* --- 5. DMC shadow: ring buffer replaces the 64-event cutoff ---------------- */

function setupLoopingDmc(apu) {
  apu.readMemory = () => 0xaa;
  apu.writeReg(0x4010, 0x4f); // loop, rate 15 (54 cycles per output bit)
  apu.writeReg(0x4012, 0x00);
  apu.writeReg(0x4013, 0xff); // 4096-byte sample
  apu.writeReg(0x4015, 0x10);
  return apu;
}

test('Round 38 DMC shadow ring buffer: more than 64 DMA events simulate to the exact target cycle', () => {
  assert.equal(DMC_SHADOW_EVENT_CAPACITY, 64);

  // Ring unit behavior: overwrite oldest, keep chronological order, count drops.
  const ring = new DmcShadowEventRing(4);
  for (let i = 1; i <= 10; i++) ring.push(i);
  assert.equal(ring.capacity, 4);
  assert.equal(ring.eventCount, 10);
  assert.equal(ring.length, 4);
  assert.equal(ring.droppedEvents, 6);
  assert.deepEqual(ring.toArray(), [7, 8, 9, 10]);
  assert.throws(() => new DmcShadowEventRing(0), /capacity must be a positive integer/);

  // Loop a fast DMC sample for 60,000 cycles: 140 DMA transactions occur, well
  // beyond the old 64-event cutoff. The shadow must still end at the target
  // cycle and match an identically configured live APU stepped to 60,000.
  const target = 60000;
  const previewApu = setupLoopingDmc(new Apu({ rcFilter: false }));
  const sim = previewApu.dmc.simulateTo(target);
  assert.equal(sim.endCycle, target, 'simulation reaches the exact target cycle');
  assert.equal(sim.eventCapacity, 64);
  assert.ok(sim.eventCount > 64, `expected >64 DMA events, got ${sim.eventCount}`);
  assert.equal(sim.events.length, 64, 'ring keeps the newest 64 events');
  assert.equal(sim.droppedEvents, sim.eventCount - sim.events.length);
  assert.ok(sim.droppedEvents > 0);
  for (let i = 1; i < sim.events.length; i++) {
    assert.ok(sim.events[i].at >= sim.events[i - 1].at, 'ring events are chronological');
  }
  assert.ok(sim.events[0].at > 0, 'oldest ring entry is not the first DMA event');

  const liveApu = setupLoopingDmc(new Apu({ rcFilter: false }));
  liveApu.step(target);
  const shadow = sim.shadow;
  const live = liveApu.dmc;
  assert.equal(shadow.bytesRemaining, live.bytesRemaining);
  assert.equal(shadow.currentAddress, live.currentAddress);
  assert.equal(shadow.lastFetchCount, live.lastFetchCount);
  assert.equal(shadow.lastFetchCount, sim.eventCount);
  assert.equal(shadow.outputLevel, live.outputLevel);
  assert.equal(shadow.bitsRemaining, live.bitsRemaining);
  assert.equal(shadow.bufferValid, live.bufferValid);
  assert.equal(shadow.irqFlag, live.irqFlag);
  assert.equal(shadow.timer.elapsed, live.timer.elapsed);
  assert.equal(shadow.timer.period, live.timer.period);
  assert.ok(shadow.bytesRemaining > 0 && shadow.bytesRemaining < 4081, 'sample progressed past the old cutoff');

  // A smaller ring capacity changes only stored history, never the shadow.
  const small = previewApu.dmc.simulateTo(target, { eventCapacity: 4 });
  assert.equal(small.events.length, 4);
  assert.equal(small.eventCount, sim.eventCount);
  assert.equal(small.droppedEvents, sim.eventCount - 4);
  assert.deepEqual(small.events, sim.events.slice(-4));
  assert.equal(small.shadow.bytesRemaining, shadow.bytesRemaining);
  assert.equal(small.shadow.currentAddress, shadow.currentAddress);
  assert.equal(small.shadow.lastFetchCount, shadow.lastFetchCount);

  // $4015 projection uses the full shadow, and dry-run leaves live DMC alone.
  const statusApu = setupLoopingDmc(new Apu({ rcFilter: false }));
  const status = statusApu.readStatusAt(target);
  const liveStatus = liveApu.peekStatus();
  assert.equal(status & 0x90, liveStatus & 0x90, '$4015 DMC active/IRQ bits match live at target');
  assert.equal(status & 0x10, 0x10, 'bytes remain after >64 fetches');
  assert.equal(statusApu.dmc.bytesRemaining, 4081, 'readStatusAt does not mutate live bytes');
  assert.equal(statusApu.dmc.currentAddress, 0xc000, 'readStatusAt does not mutate live address');
  assert.equal(statusApu.dmc.lastFetchCount, 0, 'readStatusAt does not mutate live fetch count');
});
