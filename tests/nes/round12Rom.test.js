import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RomLoader } from '../../core/Cartridge.js';
import { Nes, registerNesRomFormat } from '../../systems/nes/index.js';
import { buildRound12Rom } from '../../scripts/make-test-rom.js';
import { bytesEqual } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-round12.nes');

function loadRom() {
  const bytes = new Uint8Array(readFileSync(ROM_PATH));
  const loader = new RomLoader();
  registerNesRomFormat(loader);
  const cartridge = loader.load(bytes, { title: 'PolyCore Round 12 Diagnostic' });
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 12 diagnostic ROM: generated iNES image and NTSC OAMADDR-write row corruption', () => {
  const { cartridge, bytes, sys } = loadRom();
  assert.equal(cartridge.header.mapper, 0);
  assert.equal(cartridge.header.format, 'iNES');
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);
  assert.equal(bytes.length, 16 + 16384 + 8192);
  assert.equal(bytesEqual(buildRound12Rom(), bytes), true, 'checked-in ROM matches generator');

  for (let i = 0; i < 2; i++) sys.runFrame();
  assert.equal(sys.ram[0x00], 0x00, 'OAM[$60] became $00 copied from row 0 via row 4');
  assert.equal(sys.ram[0x01], 1, 'ROM reports OAMADDR-write row corruption OK');
});
