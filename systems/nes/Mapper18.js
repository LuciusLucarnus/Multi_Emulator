/**
 * PolyCore – NES mapper 18 (Jaleco SS88006).
 *
 * The SS88006 is a scrambled VRC4-like ASIC with nibble-written registers:
 * only CPU A12-A14 and A0-A1 reach the mapper, so every register pair lives
 * at `addr & $F003` (A2-A11 ignored).
 *
 * PRG ROM (8 KiB banks, up to 512 KiB):
 * - $8000 low/high nibbles -> register 0 at CPU $8000-$9FFF
 * - $A000 low/high nibbles -> register 1 at CPU $A000-$BFFF
 * - $C000 low/high nibbles -> register 2 at CPU $C000-$DFFF
 * - $E000-$FFFF is fixed to the last 8 KiB PRG bank.
 * Each bank uses 6 bits: low four bits at the even address, high two bits at
 * the following odd address.
 *
 * CHR ROM/RAM (1 KiB banks, up to 256 KiB):
 * - Eight 8-bit registers with full low/high nibble pairs at $A000/$A001
 *   through $D002/$D003, covering PPU $0000-$1FFF in 1 KiB windows.
 *
 * Mirroring ($F002, bits 0-1): 0 horizontal, 1 vertical, 2 single (lower),
 * 3 single-high (upper). The iNES header mirroring is the reset default.
 *
 * PRG RAM ($6000-$7FFF, 8 KiB):
 * - $9002 bit 0: chip enable (0 = disabled, reads return CPU open bus)
 * - $9002 bit 1: write enable (1 = writes allowed; opposite of MMC3)
 * The register resets to 0 (RAM disabled) on power-up.
 *
 * IRQ (CPU-cycle countdown):
 * - $E000-$E003 write four nibbles of the 16-bit reload value, LSB first.
 * - $F000 reloads the counter from the reload value and acknowledges IRQ.
 * - $F001 bits: bit 0 enable counting, bit 1 12-bit counter, bit 2 8-bit
 *   counter, bit 3 4-bit counter (bit 3 overrides bit 2 overrides bit 1;
 *   none = 16-bit). Writes always acknowledge IRQ.
 * - While enabled, the counter decrements every CPU cycle. Only the low
 *   4/8/12/16 bits count; the upper bits are preserved. When the low part
 *   borrows from 0 to all ones, the IRQ line is asserted and the counter
 *   keeps running until acknowledged. `advanceCpuCycles()` is called by Nes.
 *
 * $F003 controls an optional external uPD7755C/uPD7756C ADPCM chip. No
 * sample ROM is present on the cartridge, so the register value is stored for
 * save-state/debugging but no ADPCM audio is generated.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const SS88006_PRG_MASK = 0x3f;
export const SS88006_IRQ_MASKS = Object.freeze([0xffff, 0x0fff, 0x00ff, 0x000f]);

const MIRRORING_MODES = Object.freeze(['horizontal', 'vertical', 'single', 'single-high']);

export class Mapper18 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Jaleco SS88006';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`Jaleco SS88006 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x80000) {
      throw new Error(`Jaleco SS88006 supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 1024 !== 0) {
        throw new Error(
          `Jaleco SS88006 needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > 0x40000) {
        throw new Error(`Jaleco SS88006 supports at most 256 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(3);
    this.chrBankRegs = new Uint8Array(8);
    this.irqReloadNibbles = new Uint8Array(4);
    this.irqReloadValue = 0;
    this.irqCounter = 0;
    this.irqControl = 0;
    this.irqEnabled = false;
    this.irqMask = 0xffff;
    this.irqPending = false;
    this.wramProtect = 0;
    this.mirroringMode = MIRRORING_MODES.indexOf(this.cartridge.mirroring);
    if (this.mirroringMode < 0) this.mirroringMode = 0;
    this.soundRegister = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if ((this.wramProtect & 1) === 0) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return 0;
    let bank;
    if (address < 0xa000) bank = this.prgBankRegs[0];
    else if (address < 0xc000) bank = this.prgBankRegs[1];
    else if (address < 0xe000) bank = this.prgBankRegs[2];
    else bank = this.prgBanks - 1;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[bank * 0x2000 + (address & 0x1fff)];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.wramProtect === 0x03) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const nibble = value & 0x0f;
    const high = (address & 0x01) !== 0;
    switch (address & 0xf003) {
      case 0x8000:
      case 0x8001:
        this.updatePrgBank(0, nibble, high);
        break;
      case 0x8002:
      case 0x8003:
        this.updatePrgBank(1, nibble, high);
        break;
      case 0x9000:
      case 0x9001:
        this.updatePrgBank(2, nibble, high);
        break;
      case 0x9002:
        this.wramProtect = value & 0x03;
        break;
      case 0xa000:
      case 0xa001:
        this.updateChrBank(0, nibble, high);
        break;
      case 0xa002:
      case 0xa003:
        this.updateChrBank(1, nibble, high);
        break;
      case 0xb000:
      case 0xb001:
        this.updateChrBank(2, nibble, high);
        break;
      case 0xb002:
      case 0xb003:
        this.updateChrBank(3, nibble, high);
        break;
      case 0xc000:
      case 0xc001:
        this.updateChrBank(4, nibble, high);
        break;
      case 0xc002:
      case 0xc003:
        this.updateChrBank(5, nibble, high);
        break;
      case 0xd000:
      case 0xd001:
        this.updateChrBank(6, nibble, high);
        break;
      case 0xd002:
      case 0xd003:
        this.updateChrBank(7, nibble, high);
        break;
      case 0xe000:
      case 0xe001:
      case 0xe002:
      case 0xe003:
        this.irqReloadNibbles[address & 3] = nibble;
        this.recomputeIrqReload();
        break;
      case 0xf000:
        this.irqCounter = this.irqReloadValue;
        this.irqPending = false;
        break;
      case 0xf001:
        this.irqControl = nibble;
        this.irqEnabled = (nibble & 0x01) !== 0;
        this.irqMask = SS88006_IRQ_MASKS[
          (nibble & 0x08) !== 0 ? 3 : (nibble & 0x04) !== 0 ? 2 : (nibble & 0x02) !== 0 ? 1 : 0
        ];
        this.irqPending = false;
        break;
      case 0xf002:
        this.mirroringMode = value & 0x03;
        this.setMirroring(MIRRORING_MODES[this.mirroringMode]);
        break;
      case 0xf003:
        this.soundRegister = value;
        break;
      default:
        break;
    }
  }

  updatePrgBank(bankNumber, nibble, high) {
    if (high) {
      this.prgBankRegs[bankNumber] =
        ((this.prgBankRegs[bankNumber] & 0x0f) | ((nibble & 0x03) << 4)) & SS88006_PRG_MASK;
    } else {
      this.prgBankRegs[bankNumber] =
        ((this.prgBankRegs[bankNumber] & 0x30) | nibble) & SS88006_PRG_MASK;
    }
  }

  updateChrBank(bankNumber, nibble, high) {
    if (high) {
      this.chrBankRegs[bankNumber] = (this.chrBankRegs[bankNumber] & 0x0f) | ((nibble & 0x0f) << 4);
    } else {
      this.chrBankRegs[bankNumber] = (this.chrBankRegs[bankNumber] & 0xf0) | nibble;
    }
  }

  recomputeIrqReload() {
    this.irqReloadValue =
      this.irqReloadNibbles[0] |
      (this.irqReloadNibbles[1] << 4) |
      (this.irqReloadNibbles[2] << 8) |
      (this.irqReloadNibbles[3] << 12);
  }

  /** Advance the CPU-cycle IRQ countdown by `cycles` cycles. */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) return;
    const steps = Math.trunc(cycles);
    if (!this.irqEnabled) return;
    const mask = this.irqMask & 0xffff;
    const upperMask = (~mask) & 0xffff;
    for (let i = 0; i < steps; i++) {
      const low = this.irqCounter & mask;
      const next = (low - 1) & mask;
      this.irqCounter = (this.irqCounter & upperMask) | next;
      if (low === 0) this.irqPending = true;
    }
  }

  /** Map a PPU pattern address to its 1 KiB CHR bank register. */
  chrBankFor(address) {
    const window = (address & 0x1fff) >> 10;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    if (this.cartridge.hasChrRam) return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBankRegs: Array.from(this.prgBankRegs),
      chrBankRegs: Array.from(this.chrBankRegs),
      mirroring: this.mirroring,
      mirroringMode: this.mirroringMode,
      wramProtect: this.wramProtect,
      irqReloadNibbles: Array.from(this.irqReloadNibbles),
      irqReloadValue: this.irqReloadValue,
      irqCounter: this.irqCounter,
      irqControl: this.irqControl,
      irqEnabled: this.irqEnabled,
      irqMask: this.irqMask,
      irqPending: this.irqPending,
      soundRegister: this.soundRegister,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < 3; i++) this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & SS88006_PRG_MASK;
    }
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < 8; i++) this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
    }
    if (Array.isArray(state.irqReloadNibbles)) {
      for (let i = 0; i < 4; i++) this.irqReloadNibbles[i] = (state.irqReloadNibbles[i] ?? 0) & 0x0f;
      this.recomputeIrqReload();
    } else if (Number.isFinite(state.irqReloadValue)) {
      const reload = state.irqReloadValue & 0xffff;
      for (let i = 0; i < 4; i++) this.irqReloadNibbles[i] = (reload >> (i * 4)) & 0x0f;
      this.irqReloadValue = reload;
    }
    this.irqCounter = (state.irqCounter ?? 0) & 0xffff;
    this.irqControl = (state.irqControl ?? 0) & 0x0f;
    this.irqEnabled = !!state.irqEnabled;
    const control = this.irqControl;
    this.irqMask = SS88006_IRQ_MASKS[
      (control & 0x08) !== 0 ? 3 : (control & 0x04) !== 0 ? 2 : (control & 0x02) !== 0 ? 1 : 0
    ];
    this.irqPending = !!state.irqPending;
    this.wramProtect = (state.wramProtect ?? 0) & 0x03;
    this.soundRegister = (state.soundRegister ?? 0) & 0xff;
    const mirroring =
      state.mirroring ??
      (Number.isInteger(state.mirroringMode) ? MIRRORING_MODES[state.mirroringMode & 0x03] : undefined) ??
      this.cartridge.mirroring;
    this.mirroringMode = Number.isInteger(state.mirroringMode)
      ? state.mirroringMode & 0x03
      : Math.max(0, MIRRORING_MODES.indexOf(mirroring));
    this.restoreMirroring(mirroring);
  }
}

registerMapper(18, Mapper18);
