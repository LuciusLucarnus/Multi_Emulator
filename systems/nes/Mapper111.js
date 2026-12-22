/**
 * PolyCore – NES mapper 111 (Cheapocabra / GTROM homebrew board).
 *
 * Clean-room implementation based on the NESdev wiki:
 * - One latch written at CPU $5000-$5FFF and $7000-$7FFF (A15 low, A14 high,
 *   A12 high; A13 ignored): bits 3-0 select the 32 KiB PRG flash bank at
 *   $8000-$FFFF, bit 4 selects the 8 KiB CHR-RAM page, bit 5 selects the
 *   8 KiB nametable page, bit 6 = red LED (0 on), bit 7 = green LED (0 on).
 *   Reads from the register ranges latch the current open-bus value (a read
 *   behaves like a write of open bus). There are no bus conflicts.
 * - PRG: 512 KiB flash (16 x 32 KiB pages), whole 32 KiB window switchable,
 *   no fixed bank. ROMs smaller than 512 KiB wrap modulo their bank count.
 * - PPU: 32 KiB PPU RAM always enabled, internal CIRAM disabled. The first
 *   two 8 KiB are CHR RAM pages (bit 4), the last two 8 KiB are nametable
 *   pages (bit 5). Each nametable page provides four independent screens
 *   (fixed four-screen mirroring) plus bonus RAM at PPU $3000-$3EFF. The
 *   palette at $3F00-$3FFF is handled by the PPU before reaching the mapper.
 * - No IRQ, no audio, no PRG RAM. The mapper owns the 32 KiB PPU RAM, so its
 *   complete contents are stored as save-state data.
 *
 * Limitations: this implements the GTROM board variant (CHR RAM). iNES mapper
 * 111 is also historically used by a CHR-ROM variant (non-serialized MMC1
 * translation); that undocumented variant is rejected with a clear error.
 * The SST39SF040 self-flash command protocol on the PRG chip is not modelled;
 * PRG writes are ignored.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const CHEAPOCABRA_PPU_RAM_SIZE = 0x8000;
export const CHEAPOCABRA_CHR_PAGE_SIZE = 0x2000;
export const CHEAPOCABRA_NAMETABLE_BASE = 0x4000;
export const CHEAPOCABRA_NAMETABLE_PAGE_SIZE = 0x2000;

export function isCheapocabraRegisterAddress(address) {
  const a = address & 0xffff;
  return (a & 0x8000) === 0 && (a & 0x4000) !== 0 && (a & 0x1000) !== 0;
}

export class Mapper111 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Cheapocabra';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 32768 !== 0) {
      throw new Error(`Cheapocabra needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x80000) {
      throw new Error(`Cheapocabra supports at most 512 KiB PRG flash, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      throw new Error(
        'Cheapocabra (GTROM) needs CHR RAM; the mapper-111 CHR-ROM (non-serialized MMC1) variant is not supported',
      );
    }
    this.prgBanks = prgLength / 32768;
    this.ppuRam = new Uint8Array(CHEAPOCABRA_PPU_RAM_SIZE);
    this.reset();
  }

  reset() {
    this.register = 0;
    this.restoreMirroring('four');
  }

  get prgBank() {
    return this.register & 0x0f;
  }

  get chrPage() {
    return (this.register >> 4) & 0x01;
  }

  get nametablePage() {
    return (this.register >> 5) & 0x01;
  }

  /** LEDs are active-low: bit clear = LED on. */
  get redLedOn() {
    return (this.register & 0x40) === 0;
  }

  get greenLedOn() {
    return (this.register & 0x80) === 0;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  selectRegister(value) {
    this.register = value & 0xff;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (isCheapocabraRegisterAddress(address)) {
      // A read with A15 low/A14/A12 high latches open bus into the register
      // and returns the open-bus value.
      const value = this.openBusByte();
      this.selectRegister(value);
      return value;
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * 0x8000 + (address & 0x7fff)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (isCheapocabraRegisterAddress(address)) {
      this.selectRegister(value);
      return;
    }
    // PRG flash writes ($8000-$FFFF) and unmapped areas are ignored; this
    // board has no PRG RAM.
  }

  /** Physical offset in the 32 KiB PPU RAM for a CHR pattern address. */
  chrOffset(address) {
    return (this.chrPage ? CHEAPOCABRA_CHR_PAGE_SIZE : 0) + (address & 0x1fff);
  }

  /** Physical offset in the 32 KiB PPU RAM for a nametable/bonus address. */
  nametableOffset(address) {
    return (
      CHEAPOCABRA_NAMETABLE_BASE +
      (this.nametablePage ? CHEAPOCABRA_NAMETABLE_PAGE_SIZE : 0) +
      (address & 0x1fff)
    );
  }

  ppuRead(address) {
    return this.ppuRam[this.chrOffset(address)];
  }

  ppuWrite(address, value) {
    this.ppuRam[this.chrOffset(address)] = value & 0xff;
  }

  ppuReadNametable(address) {
    return this.ppuRam[this.nametableOffset(address)];
  }

  ppuWriteNametable(address, value) {
    this.ppuRam[this.nametableOffset(address)] = value & 0xff;
  }

  saveState() {
    return {
      register: this.register,
      prgBank: this.prgBank,
      chrPage: this.chrPage,
      nametablePage: this.nametablePage,
      redLedOn: this.redLedOn,
      greenLedOn: this.greenLedOn,
      mirroring: this.mirroring,
      ppuRam: Array.from(this.ppuRam),
    };
  }

  loadState(state) {
    if (!state) return;
    this.register = (state.register ?? 0) & 0xff;
    if (Array.isArray(state.ppuRam)) {
      this.ppuRam.fill(0);
      const count = Math.min(state.ppuRam.length, this.ppuRam.length);
      for (let i = 0; i < count; i++) this.ppuRam[i] = state.ppuRam[i] & 0xff;
    }
    this.restoreMirroring('four');
  }
}

registerMapper(111, Mapper111);
