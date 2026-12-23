/**
 * PolyCore – NES mapper 252 (Waixing VRC4e clone, 1 KiB CHR-RAM pages 6/7).
 *
 * VRC4e wiring (chip A0 <- CPU A2, A1 <- CPU A3), 8 KiB PRG RAM at
 * $6000-$7FFF (enabled/swapped through $9002 as on VRC4), standard VRC4 PRG,
 * CHR ROM banking, mirroring and cycle IRQ from Vrc2Base. PPU 1 KiB pages 6
 * and 7 ($1800-$1BFF and $1C00-$1FFF) are internal CHR RAM instead of CHR ROM.
 */
import { registerMapper } from './Mapper.js';
import { Vrc2Base } from './Vrc2.js';

export const MAPPER252_CHR_RAM_WINDOWS = Object.freeze([6, 7]);
export const MAPPER253_CHR_RAM_WINDOWS = Object.freeze([4, 5]);

export class WaixingVrc4Base extends Vrc2Base {
  constructor(cartridge, name, ramWindows) {
    super(cartridge, {
      name,
      isVrc2: false,
      wirings: ['VRC4e'],
      maxPrg: 0x40000,
      maxChr: 0x80000,
    });
    this.ramWindows = ramWindows;
    this.chrRamPages = [new Uint8Array(1024), new Uint8Array(1024)];
  }

  ramPageIndex(window) {
    return this.ramWindows.indexOf(window);
  }

  ppuRead(address) {
    address &= 0x1fff;
    const window = address >> 10;
    const index = this.ramPageIndex(window);
    if (index !== -1) return this.chrRamPages[index][address & 0x3ff];
    return super.ppuRead(address);
  }

  ppuWrite(address, value) {
    address &= 0x1fff;
    const window = address >> 10;
    const index = this.ramPageIndex(window);
    if (index !== -1) {
      this.chrRamPages[index][address & 0x3ff] = value & 0xff;
      return;
    }
    super.ppuWrite(address, value);
  }

  saveState() {
    return {
      ...super.saveState(),
      version: 1,
      chrRamPages: this.chrRamPages.map((page) => Array.from(page)),
    };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    if (Array.isArray(state.chrRamPages)) {
      for (let pageIndex = 0; pageIndex < this.chrRamPages.length; pageIndex++) {
        const page = this.chrRamPages[pageIndex];
        const saved = state.chrRamPages[pageIndex];
        page.fill(0);
        if (Array.isArray(saved)) {
          const count = Math.min(saved.length, page.length);
          for (let i = 0; i < count; i++) page[i] = saved[i] & 0xff;
        }
      }
    }
  }
}

export class Mapper252 extends WaixingVrc4Base {
  constructor(cartridge) {
    super(cartridge, 'VRC4e (Waixing 252)', MAPPER252_CHR_RAM_WINDOWS);
  }
}

registerMapper(252, Mapper252);
