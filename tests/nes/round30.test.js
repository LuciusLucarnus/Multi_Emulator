import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import { Mapper19, NAMCO163_SAMPLE_PERIOD } from '../../systems/nes/Mapper19.js';
import {
  ROUND30_ROMS,
  buildMapper19AudioRom,
  buildFme7LargeRom,
  buildVrc7bRom,
  buildMmc5ScanlineRom,
} from '../../scripts/round30-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 30 test ROMs: builders match checked-in files, headers and self-test markers', () => {
  const builders = new Map(ROUND30_ROMS);
  assert.deepEqual([...builders.keys()], [
    'polycore-mapper19-audio.nes',
    'polycore-fme7-512k.nes',
    'polycore-vrc7b.nes',
    'polycore-mmc5-scanline.nes',
  ]);
  assert.equal(bytesEqual(builders.get('polycore-mapper19-audio.nes')(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mapper19-audio.nes')))), true);
  assert.equal(bytesEqual(builders.get('polycore-fme7-512k.nes')(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-fme7-512k.nes')))), true);
  assert.equal(bytesEqual(builders.get('polycore-vrc7b.nes')(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-vrc7b.nes')))), true);
  assert.equal(bytesEqual(builders.get('polycore-mmc5-scanline.nes')(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-scanline.nes')))), true);
  assert.equal(bytesEqual(buildMapper19AudioRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mapper19-audio.nes')))), true);
  assert.equal(bytesEqual(buildFme7LargeRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-fme7-512k.nes')))), true);
  assert.equal(bytesEqual(buildVrc7bRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-vrc7b.nes')))), true);
  assert.equal(bytesEqual(buildMmc5ScanlineRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-scanline.nes')))), true);

  const expectations = [
    ['polycore-mapper19-audio.nes', 'iNES', 19, 0, 128 * 1024, 64 * 1024, [0x5e, 1, 1, 1, 0xd0]],
    ['polycore-fme7-512k.nes', 'iNES', 69, 0, 512 * 1024, 8 * 1024, [0x5e, 1, 1, 1, 0xd0]],
    ['polycore-vrc7b.nes', 'NES 2.0', 85, 1, 128 * 1024, 64 * 1024, [0x5e, 1, 1, 1, 0xd0]],
    ['polycore-mmc5-scanline.nes', 'NES 2.0', 5, 0, 32 * 1024, 8 * 1024, [0x5e, 1, 1, 0xd0]],
  ];
  for (const [file, format, mapperId, submapper, prgSize, chrSize, markers] of expectations) {
    const { cartridge, bytes } = loadRom(file);
    assert.equal(cartridge.format, format, `${file} format`);
    assert.equal(cartridge.mapperId, mapperId, `${file} mapper`);
    assert.equal(cartridge.submapper, submapper, `${file} submapper`);
    assert.equal(cartridge.prgRom.length, prgSize, `${file} PRG size`);
    assert.equal(cartridge.chrRom.length, chrSize, `${file} CHR size`);
    assert.equal(bytes.length, 16 + prgSize + chrSize, `${file} file size`);
    const { sys } = loadRom(file);
    for (let i = 0; i < 12; i++) sys.runFrame();
    assert.deepEqual(Array.from(sys.ram.subarray(0, markers.length)), markers, `${file} markers`);
  }
});

test('Round 30 ROMs: mapper behaviour behind the self-tests', () => {
  const namco = loadRom('polycore-mapper19-audio.nes');
  for (let i = 0; i < 12; i++) namco.sys.runFrame();
  assert.equal(namco.sys.mapper.name, 'Namco 163');
  assert.equal(namco.cartridge.format, 'iNES');
  assert.equal(namco.sys.mapper.pin22Direction, 0);
  assert.equal(namco.sys.mapper.pin22Input, 0);
  assert.ok(Number.isFinite(namco.sys.mapper.audioMix.namcoSerial));

  const fme7 = loadRom('polycore-fme7-512k.nes');
  for (let i = 0; i < 12; i++) fme7.sys.runFrame();
  assert.equal(fme7.sys.mapper.audioSupported, false);
  assert.equal(fme7.sys.mapper.audio.registers[0], 0);
  assert.equal(fme7.sys.mapper.audioMix.sunsoftMix, 0);
  assert.equal(fme7.sys.mapper.irqLine, false, 'IRQ handler acknowledged and disabled the IRQ');

  const vrc7b = loadRom('polycore-vrc7b.nes');
  for (let i = 0; i < 12; i++) vrc7b.sys.runFrame();
  assert.equal(vrc7b.sys.mapper.variant, 'VRC7b');
  assert.equal(vrc7b.sys.mapper.audioSupported, false);
  assert.deepEqual(Array.from(vrc7b.sys.mapper.audio.patchBytes), [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(vrc7b.sys.mapper.audioMix.vrc7Channels, [0, 0, 0, 0, 0, 0]);
  assert.equal(vrc7b.sys.mapper.audioMix.vrc7Mix, 0);
  assert.equal(vrc7b.sys.mapper.irqLine, false, 'VRC IRQ acknowledged and disabled');

  const mmc5 = loadRom('polycore-mmc5-scanline.nes');
  for (let i = 0; i < 12; i++) mmc5.sys.runFrame();
  assert.equal(mmc5.sys.mapper.name, 'MMC5');
  assert.equal(mmc5.sys.mapper.submapper, 0);
  assert.equal(mmc5.sys.mapper.irqEnabled, false, 'IRQ output stayed disabled in pass 2');
  assert.equal(mmc5.sys.mapper.irqPending, false);
});

test('Round 30 MMC5: nametable-read snoop, idle clear, mask/vector resets and save state', () => {
  const prg = new Uint8Array(32 * 1024);
  const chr = new Uint8Array(8 * 1024);
  const rom = makeInesRom({ mapper: 5, nes2: true, submapper: 0, prg, chr, mirroring: 'horizontal' });
  const mapper = new Mapper5(new NesCartridge(parseInes(rom)));
  mapper.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => true, readNametable: () => 0 };
  assert.equal(mapper.hasPpuReadSnoop(), true);

  mapper.cpuWrite(0x5203, 4);
  mapper.cpuWrite(0x5204, 0x80);
  const nt = (address, extra = {}) => mapper.onPpuNametableRead(address, {
    rendering: true,
    sprite: false,
    ...extra,
  });
  const line = (tile = 0x2000, attr = 0x23c0) => {
    nt(tile);
    nt(tile);
    nt(tile);
    nt(attr);
  };

  // Three identical nametable reads + the following read detect scanline 0.
  nt(0x2000);
  nt(0x2000);
  nt(0x2000);
  assert.equal(mapper.inFrame, false, 'only two matching repeats before the fourth read');
  assert.equal(mapper.ntMatchCount, 2);
  nt(0x23c0);
  assert.equal(mapper.inFrame, true);
  assert.equal(mapper.scanlineCounter, 0);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.ntMatchCount, 0);
  assert.equal(mapper.lastPpuReadAddr, 0x23c0);

  // Sprite garbage nametable reads reset idle but do not detect scanlines.
  for (let i = 0; i < 8; i++) nt(0x2000, { sprite: true });
  assert.equal(mapper.scanlineCounter, 0);
  assert.equal(mapper.ntMatchCount, 0);

  // Four further detected scanlines reach target 4 and raise the pending flag.
  for (let i = 0; i < 4; i++) line();
  assert.equal(mapper.scanlineCounter, 4);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, true);
  assert.equal(mapper.cpuRead(0x5204), 0xc0);
  assert.equal(mapper.cpuRead(0x5204), 0x40, '$5204 read clears only pending');
  assert.equal(mapper.inFrame, true);

  // Off-frame clear: three quiet CPU cycles without a PPU read end the frame.
  mapper.advanceCpuIdleBeforePpu(2);
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.inFrame, true, 'two idle cycles keep in-frame');
  mapper.advanceCpuIdleBeforePpu(1);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.inFrame, false, 'third idle cycle clears in-frame');
  assert.equal(mapper.lastPpuReadAddr, 0xffff);
  assert.equal(mapper.ntMatchCount, 0);

  // A read inside a long CPU batch cancels the scheduled idle clear.
  line();
  assert.equal(mapper.inFrame, true);
  mapper.advanceCpuIdleBeforePpu(7);
  nt(0x2000);
  mapper.advanceCpuCycles(7);
  assert.equal(mapper.inFrame, true, 'read inside the batch cancels the pending idle clear');

  // $2001 rendering off clears in-frame; off->on resets; mirrors are ignored.
  mapper.onPpuMaskWrite(0x01, 0x2001);
  assert.equal(mapper.inFrame, false);
  line();
  assert.equal(mapper.inFrame, true);
  mapper.onPpuMaskWrite(0x08, 0x2009);
  assert.equal(mapper.inFrame, true, 'mirrored $2009 write does not affect snoop state');
  mapper.onPpuMaskWrite(0x08, 0x2001);
  assert.equal(mapper.inFrame, false, 'off->on rendering transition resets in-frame');
  mapper.cpuWrite(0x5204, 0x80);
  mapper.cpuWrite(0x5203, 1);
  line();
  line();
  assert.equal(mapper.irqPending, true);
  mapper.irqPending = true;
  mapper.cpuRead(0xfffa);
  assert.equal(mapper.inFrame, false);
  assert.equal(mapper.scanlineCounter, 0);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.lastPpuReadAddr, 0xffff);

  // Save state keeps the new snoop fields.
  mapper.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => true, readNametable: () => 0 };
  mapper.cpuWrite(0x5203, 6);
  line();
  line();
  nt(0x2000);
  nt(0x2000);
  nt(0x2000);
  assert.equal(mapper.ntMatchCount, 2);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  const fresh = new Mapper5(new NesCartridge(parseInes(rom)));
  fresh.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => true, readNametable: () => 0 };
  fresh.loadState(state);
  assert.equal(fresh.inFrame, state.inFrame);
  assert.equal(fresh.scanlineCounter, state.scanlineCounter);
  assert.equal(fresh.lastPpuReadAddr, state.lastPpuReadAddr);
  assert.equal(fresh.ntMatchCount, state.ntMatchCount);
  assert.equal(fresh.ppuIdleCounter, state.ppuIdleCounter);
  assert.equal(fresh.ppuMaskRendering, state.ppuMaskRendering);
});

test('Round 30 Namco 163: serial output hold, halt/disable and pin22/save state', () => {
  const prg = new Uint8Array(8 * 8192);
  const chr = new Uint8Array(8 * 1024);
  const cartridge = new NesCartridge(parseInes(makeInesRom({ mapper: 19, prg, chr, mirroring: 'vertical' })));
  const mapper = new Mapper19(cartridge);
  const writeSound = (address, value) => {
    mapper.cpuWrite(0xf800, address);
    mapper.cpuWrite(0x4800, value);
  };
  writeSound(0x00, 0xf0);
  writeSound(0x78, 0x00); // frequency low = 0
  writeSound(0x79, 0x00);
  writeSound(0x7a, 0x00);
  writeSound(0x7b, 0x00);
  writeSound(0x7c, 0x01); // length 256, frequency bit 16 = 1
  writeSound(0x7d, 0x00);
  writeSound(0x7e, 0x00);
  writeSound(0x7f, 0x0f);
  assert.equal(NAMCO163_SAMPLE_PERIOD, 15);
  mapper.advanceCpuCycles(15);
  assert.equal(mapper.getPhase(7), 0x10000);
  assert.equal(mapper.audioMix.namcoRaw[7], 105);
  assert.equal(mapper.audioMix.namcoSerial, 7, 'serial output holds raw/15 until next update');
  // Halting keeps the held output at 0 and freezes the phase.
  mapper.cpuWrite(0xe000, 0x40);
  mapper.advanceCpuCycles(30);
  assert.equal(mapper.getPhase(7), 0x10000);
  assert.equal(mapper.audioMix.namcoSerial, 0);
  assert.equal(mapper.audioMix.namcoMix, 0);
  // Pin 22 input is readable with $E000.7=0 and output direction returns 0.
  mapper.pin22Input = 1;
  mapper.cpuWrite(0xe000, 0x00);
  assert.equal(mapper.cpuRead(0x5800) & 0x80, 0x80);
  mapper.cpuWrite(0xe000, 0x80);
  assert.equal(mapper.cpuRead(0x5800) & 0x80, 0x00);
  mapper.cpuWrite(0xe000, 0x00);
  mapper.advanceCpuCycles(15);
  assert.equal(mapper.getPhase(7), 0x20000);
  assert.equal(mapper.audioMix.namcoRaw[7], -120);
  assert.equal(mapper.audioMix.namcoSerial, -8, 'resumed update sets the held output again');
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.pin22Input, 1);
  assert.equal(state.lastOutput, -120);
  const fresh = new Mapper19(cartridge);
  fresh.loadState(state);
  assert.deepEqual(JSON.parse(JSON.stringify(fresh.audioMix)), JSON.parse(JSON.stringify(mapper.audioMix)));
  assert.equal(fresh.audioMix.namcoSerial, -8);
});
