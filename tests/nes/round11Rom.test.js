import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RomLoader } from '../../core/Cartridge.js';
import { Nes, registerNesRomFormat } from '../../systems/nes/index.js';
import { buildRound11Rom } from '../../scripts/make-test-rom.js';
import { bytesEqual } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-round11.nes');

function loadRom() {
  const bytes = new Uint8Array(readFileSync(ROM_PATH));
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  const cartridge = loader.load(bytes, { title: 'PolyCore Round 11 Diagnostic' });
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 11 diagnostic ROM: generated iNES image, OAMADDR refresh copy and PPU open-bus decay', () => {
  const { cartridge, bytes, sys } = loadRom();
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(bytes.length, 16 + 16384 + 8192);
  assert.equal(bytesEqual(buildRound11Rom(), bytes), true, 'checked-in ROM matches generator');

  // OAM refresh copy is tested in the first two frames; open-bus decay needs
  // 18 + 40 NMI-counted frames, so run 70 frames in total.
  for (let i = 0; i < 70; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 20, 'OAM[0] copied Y from row $10');
  assert.equal(sys.ram[0x01], 3, 'OAM[1] copied tile from row $10');
  assert.equal(sys.ram[0x02], 0, 'OAM[2] copied attribute from row $10');
  assert.equal(sys.ram[0x03], 40, 'OAM[3] copied X from row $10');
  assert.equal(sys.ram[0x04], 1, 'ROM reports OAMADDR refresh-bug copy OK');
  assert.equal(sys.ram[0x05], 0xff, 'open-bus latch is still fresh after 18 frames');
  assert.equal(sys.ram[0x06], 0x00, 'open-bus latch decayed to 0 after 40 more frames');
  assert.equal(sys.ram[0x07], 1, 'ROM reports open-bus decay OK');
  // The diagnostic leaves rendering off and PPU open bus decayed.
  assert.equal(sys.ppu.mask & 0x18, 0, 'rendering disabled after self-test');
  assert.equal(sys.ppu.openBus, 0, 'PPU open bus decayed to 0');
});
