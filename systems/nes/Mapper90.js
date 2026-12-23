/**
 * PolyCore – NES iNES mapper 90 (J.Y. Company ASIC, JY-100/JY-120 etc.).
 *
 * Clean-room implementation following the NESdev wiki:
 * - PRG ROM up to 1024 KiB in 8 KiB banks. $8000-$8003 (mask $F803, A11
 *   clear) select the banks for the four 8 KiB windows; 16 KiB (PP=1) and
 *   32 KiB (PP=0) modes combine the registers into wider banks. $D000 bit 2
 *   enables the switchable upper bank; otherwise the upper bank is fixed to
 *   the last bank(s) inside the current 512 KiB outer bank.
 * - Outer PRG bank ($D003 bits 2-1, PP = PRG A19-A20) selects 512 KiB
 *   blocks. $D000 bit 7 maps PRG ROM (selected by $8003) at $6000-$7FFF
 *   instead of the 8 KiB PRG RAM.
 * - $D000 bits 3-4 select CHR mode 0=8K, 1=4K, 2=2K, 3=1K.
 * - $D003: 4.LcccPPC
 *     bit 5 L: 0 = 256 KiB outer CHR mode (C/cc supply CHR A18-A20, the
 *     $A000 high registers are ignored; register bits are masked per CHR
 *     mode), 1 = 512 KiB mode (chrLow | chrHigh << 8 masked to 9 bits, C
 *     ignored).
 *     bits 4-3 cc + bit 0 C: outer CHR block bits.
 *   $D002 bit 6 is the CHR RAM write enable.
 * - $D003 bit 7 enables MMC4-like CHR latches in 4 KiB CHR mode: reads at
 *   $0FD8-$0FDF / $1FD8-$1FDF select latch 0, $0FE8-$0FEF / $1FE8-$1FEF
 *   latch 1 for the lower/upper 4 KiB half (register pairs 0/2 and 4/6).
 * - Mirroring ($D001 bits 1-0): 0 horizontal, 1 vertical, 2 single low,
 *   3 single high. Extended mirroring and ROM nametables are suppressed on
 *   mapper 90 (the fixed JY ASIC jumper).
 * - IRQ unit ($C000-$C007, mask $F007): mode select $C001 (DD..EPSS),
 *   prescaler load $C004, counter load $C005, XOR value $C006, enable $C003
 *   bit 0 (does not clear a pending IRQ), disable/ack/reset prescaler $C002,
 *   and $C000 bit 0 (1 = enable, 0 = disable + clear + reset prescaler).
 *   Sources: CPU M2 (0), PPU A12 rising edges (1), PPU reads (2), CPU writes
 *   to $8000-$FFFF (3). Prescaler runs up or down with the DD direction.
 *   $C001 bit 3 (funky mode) and $C007 are stored and saved, but their
 *   hardware effect is undocumented and not modelled.
 *
 * Remaining limits: IRQ source 2 counts pattern-table PPU reads in the core
 * (nametable reads do not reach the mapper); $C007/funky-mode behaviour is
 * unknown on hardware and no commercial game uses it.
 *
 * Save states carry every register, PRG/CHR latch, mirroring, IRQ state and
 * the last PPU A12 level, and are plain JSON-serializable values.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER90_PRG_BANK_SIZE = 8192;
export const MAPPER90_CHR_BANK_SIZE = 1024;
export const MAPPER90_MAX_PRG_SIZE = 0x100000;
export const MAPPER90_MAX_CHR_SIZE = 0x100000;

const MIRRORING_MODES = Object.freeze(['horizontal', 'vertical', 'single', 'single-high']);
const CHR_LOW_MASKS = Object.freeze([0x1f, 0x3f, 0x7f, 0xff]);

function reverse7(value) {
  let result = 0;
  for (let bit = 0; bit < 7; bit++) {
    if ((value & (1 << bit)) !== 0) result |= 1 << (6 - bit);
  }
  return result;
}

export class Mapper90 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'J.Y. Company ASIC';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER90_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `J.Y. Company ASIC needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength < 0x8000) {
      throw new Error(
        `J.Y. Company ASIC needs at least 32 KiB of PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER90_MAX_PRG_SIZE) {
      throw new Error(
        `J.Y. Company ASIC supports at most 1024 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % MAPPER90_CHR_BANK_SIZE !== 0) {
        throw new Error(
          `J.Y. Company ASIC needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > MAPPER90_MAX_CHR_SIZE) {
        throw new Error(
          `J.Y. Company ASIC supports at most 1024 KiB CHR ROM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER90_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER90_CHR_BANK_SIZE))
      : cartridge.chrRom.length / MAPPER90_CHR_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.prgRegs = new Uint8Array(4);
    this.chrLow = new Uint8Array(8);
    this.chrHigh = new Uint8Array(8);
    this.prgMode = 0;
    this.chrMode = 0;
    this.switchableLast = false;
    this.prgAt6000 = false;
    this.chrWriteEnable = false;
    this.outerPrgBank = 0;
    this.outerChrBlock = 0;
    this.outerChr512 = false;
    this.mmc4ChrMode = false;
    this.chrLatch = [0, 1]; // MMC4 power-on: lower half FD (0), upper half FE (1)
    this.mirroringRegister = 0;
    this.irqControl = 0;
    this.irqMode = 0;
    this.irqFunkyMode = false;
    this.irqFunkyModeReg = 0;
    this.irqPrescaler = 0;
    this.irqCounter = 0;
    this.irqXor = 0;
    this.irqEnabled = false;
    this.irqPending = false;
    this.lastA12 = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  /** Physical 8 KiB PRG bank with the 512 KiB outer bank applied. */
  physicalPrgBank(bank) {
    const outerBase = (this.outerPrgBank & 0x03) * 64;
    return (outerBase + bank) % this.prgBanks;
  }

  readPrgBank(bank, offset) {
    const physical = this.physicalPrgBank(bank);
    return this.cartridge.prgRom[physical * MAPPER90_PRG_BANK_SIZE + (offset & 0x1fff)];
  }

  /** 8 KiB PRG bank index at a CPU address for the current PRG mode. */
  prgBankFor(address) {
    const prgMode = this.prgMode & 0x03;
    const regs = this.prgRegs;
    const lastBank = 63; // last 8 KiB bank inside a 512 KiB outer bank
    const slot = ((address - 0x8000) >> 13) & 3;
    let bank;
    if (prgMode === 2 || prgMode === 3) {
      if (slot < 3) {
        bank = regs[slot];
      } else if (this.switchableLast) {
        bank = regs[3];
      } else {
        bank = lastBank;
      }
      // Mode 3 reverses bits 0-6 of the bank register values only; the
      // hard-wired last bank stays bank 63.
      if (prgMode === 3 && (slot < 3 || this.switchableLast)) bank = reverse7(bank) & 0x3f;
      bank &= 0x3f;
    } else if (prgMode === 1) {
      const half = slot >> 1;
      let base;
      if (half === 0) base = (regs[1] & 0x1f) << 1;
      else if (this.switchableLast) base = (regs[3] & 0x1f) << 1;
      else base = 0x3e;
      bank = base + (slot & 1);
    } else {
      let base;
      if (this.switchableLast) base = (regs[3] & 0x0f) << 2;
      else base = 0x3c;
      bank = base + (slot & 3);
    }
    return bank;
  }

  /** PRG-ROM bank mapped at $6000-$7FFF when $D000 bit 7 is set. */
  prgBankAt6000() {
    const prgMode = this.prgMode & 0x03;
    const reg = this.prgRegs[3];
    if (prgMode === 0) return ((reg & 0x0f) << 2) | 3;
    if (prgMode === 1) return ((reg & 0x1f) << 1) | 1;
    if (prgMode === 3) return reverse7(reg) & 0x3f;
    return reg & 0x3f;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgAt6000) return this.readPrgBank(this.prgBankAt6000(), address - 0x6000);
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.readPrgBank(bank, address & 0x1fff);
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (!this.prgAt6000) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;

    // CPU-write-clocked IRQ source (mode SS=3).
    if (this.irqSource() === 3) this.clockIrqTick();

    const prgReg = address & 0xf803;
    if (prgReg >= 0x8000 && prgReg <= 0x8003) {
      this.prgRegs[prgReg - 0x8000] = value & 0x7f;
      return;
    }
    const dReg = address & 0xf803;
    if (dReg >= 0xd000 && dReg <= 0xd003) {
      switch (dReg & 3) {
        case 0:
          this.prgMode = value & 0x03;
          this.switchableLast = (value & 0x04) !== 0;
          this.chrMode = (value >> 3) & 0x03;
          this.prgAt6000 = (value & 0x80) !== 0;
          break;
        case 1:
          this.mirroringRegister = value;
          this.setMirroring(MIRRORING_MODES[value & 0x03] ?? 'vertical');
          break;
        case 2:
          this.chrWriteEnable = (value & 0x40) !== 0;
          break;
        case 3:
          this.outerPrgBank = (value >> 1) & 0x03;
          this.outerChrBlock = ((value & 0x18) >> 2) | (value & 0x01);
          this.outerChr512 = (value & 0x20) !== 0;
          this.mmc4ChrMode = (value & 0x80) !== 0;
          break;
      }
      return;
    }
    const chrReg = address & 0xf807;
    if (chrReg >= 0x9000 && chrReg <= 0x9007) {
      this.chrLow[chrReg - 0x9000] = value;
      return;
    }
    if (chrReg >= 0xa000 && chrReg <= 0xa007) {
      this.chrHigh[chrReg - 0xa000] = value;
      return;
    }
    const irqReg = address & 0xf007;
    if (irqReg >= 0xc000 && irqReg <= 0xc007) {
      switch (irqReg & 7) {
        case 0:
          this.irqControl = value;
          if ((value & 0x01) !== 0) {
            this.irqEnabled = true;
          } else {
            this.irqEnabled = false;
            this.irqPending = false;
            this.irqPrescaler = 0;
          }
          break;
        case 1:
          this.irqMode = value;
          this.irqFunkyMode = (value & 0x08) !== 0;
          break;
        case 2:
          this.irqEnabled = false;
          this.irqPending = false;
          this.irqPrescaler = 0;
          break;
        case 3:
          this.irqControl = value;
          // Writing bit 0 = 1 only enables; it does not clear a pending IRQ.
          this.irqEnabled = (value & 0x01) !== 0;
          break;
        case 4:
          this.irqPrescaler = (value ^ this.irqXor) & 0xff;
          break;
        case 5:
          this.irqCounter = (value ^ this.irqXor) & 0xff;
          break;
        case 6:
          this.irqXor = value;
          break;
        case 7:
          this.irqFunkyModeReg = value;
          break;
      }
    }
  }

  /** 1 KiB CHR bank index for one register pair. */
  chrBankFor(pair) {
    const p = pair & 7;
    if (this.outerChr512) {
      return (this.chrLow[p] | (this.chrHigh[p] << 8)) & 0x1ff;
    }
    const mode = this.chrMode & 0x03;
    const mask = CHR_LOW_MASKS[mode];
    return ((this.chrLow[p] & mask) << (3 - mode)) | ((this.outerChrBlock & 0x07) << 8);
  }

  /** Update MMC4-like CHR latches on the triggering PPU pattern reads. */
  updateChrLatch(address) {
    if (!this.mmc4ChrMode || (this.chrMode & 0x03) !== 1) return;
    const low = (address & 0x0ff8) === 0x0fd8;
    const high = (address & 0x0ff8) === 0x0fe8;
    if (!low && !high) return;
    const half = address < 0x1000 ? 0 : 1;
    this.chrLatch[half] = high ? 1 : 0;
  }

  /** Byte offset into CHR ROM/RAM for a PPU $0000-$1FFF address. */
  ppuOffset(address) {
    address &= 0x1fff;
    const mode = this.chrMode & 0x03;
    let pair;
    let within;
    let span;
    if (mode === 0) {
      pair = 0;
      within = address;
      span = 0x2000;
    } else if (mode === 1) {
      const half = address < 0x1000 ? 0 : 1;
      if (this.mmc4ChrMode) {
        pair = half === 0 ? (this.chrLatch[0] ? 2 : 0) : (this.chrLatch[1] ? 6 : 4);
      } else {
        pair = half === 0 ? 0 : 4;
      }
      within = address & 0x0fff;
      span = 0x1000;
    } else if (mode === 2) {
      pair = ((address >> 11) & 3) * 2;
      within = address & 0x07ff;
      span = 0x0800;
    } else {
      pair = (address >> 10) & 7;
      within = address & 0x03ff;
      span = 0x0400;
    }
    const bank = this.chrBankFor(pair);
    const length = this.cartridge.hasChrRam
      ? this.cartridge.chrRam.length
      : this.cartridge.chrRom.length;
    // chrBankFor returns a 1 KiB bank index; `within` addresses inside the
    // selected window (up to 8 KiB).
    return ((bank % this.chrBanks) * MAPPER90_CHR_BANK_SIZE + within) % length;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const a12 = (address & 0x1000) !== 0 ? 1 : 0;
    // PPU A12 rising-edge IRQ source (mode SS=1).
    if (a12 === 1 && this.lastA12 === 0 && this.irqSource() === 1) this.clockIrqTick();
    this.lastA12 = a12;
    // PPU-read IRQ source (mode SS=2).
    if (this.irqSource() === 2) this.clockIrqTick();
    this.updateChrLatch(address);
    const offset = this.ppuOffset(address);
    if (this.cartridge.hasChrRam) return this.cartridge.chrRam[offset];
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam || !this.chrWriteEnable) return;
    address &= 0x1fff;
    const offset = this.ppuOffset(address);
    this.cartridge.chrRam[offset] = value & 0xff;
  }

  irqSource() {
    return this.irqMode & 0x03;
  }

  irqDirection() {
    return (this.irqMode >> 6) & 0x03;
  }

  clockIrqTick() {
    if (!this.irqEnabled) return;
    const direction = this.irqDirection();
    if (direction !== 1 && direction !== 2) return;
    const mask = (this.irqMode & 0x04) !== 0 ? 0x07 : 0xff;
    if (direction === 1) {
      // Incrementing prescaler: wraps from mask to 0 and clocks the counter.
      this.irqPrescaler = (this.irqPrescaler + 1) & mask;
      if (this.irqPrescaler !== 0) return;
      if (this.irqCounter === 0xff) {
        this.irqCounter = 0;
        this.irqPending = true;
      } else {
        this.irqCounter = (this.irqCounter + 1) & 0xff;
      }
    } else {
      // Decrementing prescaler: underflows from 0 to mask and clocks.
      if (this.irqPrescaler === 0) {
        this.irqPrescaler = mask;
      } else {
        this.irqPrescaler = (this.irqPrescaler - 1) & mask;
        return;
      }
      if (this.irqCounter === 0x00) {
        this.irqCounter = 0xff;
        this.irqPending = true;
      } else {
        this.irqCounter = (this.irqCounter - 1) & 0xff;
      }
    }
  }

  /** Clock CPU-M2 IRQ source (mode SS=0). */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.floor(cycles));
    if (count === 0 || !this.irqEnabled || this.irqSource() !== 0) return;
    for (let i = 0; i < count; i++) this.clockIrqTick();
  }

  saveState() {
    return {
      prgRegs: Array.from(this.prgRegs),
      chrLow: Array.from(this.chrLow),
      chrHigh: Array.from(this.chrHigh),
      prgMode: this.prgMode,
      chrMode: this.chrMode,
      switchableLast: this.switchableLast,
      prgAt6000: this.prgAt6000,
      chrWriteEnable: this.chrWriteEnable,
      outerPrgBank: this.outerPrgBank,
      outerChrBlock: this.outerChrBlock,
      outerChr512: this.outerChr512,
      mmc4ChrMode: this.mmc4ChrMode,
      chrLatch: Array.from(this.chrLatch),
      mirroring: this.mirroring,
      mirroringRegister: this.mirroringRegister,
      irqControl: this.irqControl,
      irqMode: this.irqMode,
      irqFunkyMode: this.irqFunkyMode,
      irqFunkyModeReg: this.irqFunkyModeReg,
      irqPrescaler: this.irqPrescaler,
      irqCounter: this.irqCounter,
      irqXor: this.irqXor,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
      lastA12: this.lastA12,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgRegs)) {
      for (let i = 0; i < 4; i++) this.prgRegs[i] = (state.prgRegs[i] ?? 0) & 0x7f;
    }
    if (Array.isArray(state.chrLow)) {
      for (let i = 0; i < 8; i++) this.chrLow[i] = (state.chrLow[i] ?? 0) & 0xff;
    }
    if (Array.isArray(state.chrHigh)) {
      for (let i = 0; i < 8; i++) this.chrHigh[i] = (state.chrHigh[i] ?? 0) & 0xff;
    }
    this.prgMode = (state.prgMode ?? 0) & 0x03;
    this.chrMode = (state.chrMode ?? 0) & 0x03;
    this.switchableLast = state.switchableLast === true;
    this.prgAt6000 = state.prgAt6000 === true;
    this.chrWriteEnable = state.chrWriteEnable === true;
    this.outerPrgBank = (state.outerPrgBank ?? 0) & 0x03;
    this.outerChrBlock = (state.outerChrBlock ?? 0) & 0x07;
    this.outerChr512 = state.outerChr512 === true;
    this.mmc4ChrMode = state.mmc4ChrMode === true;
    this.chrLatch = Array.isArray(state.chrLatch)
      ? [(state.chrLatch[0] ?? 0) & 1, (state.chrLatch[1] ?? 1) & 1]
      : [0, 1];
    this.mirroringRegister = (state.mirroringRegister ?? 0) & 0xff;
    this.irqControl = (state.irqControl ?? 0) & 0xff;
    this.irqMode = (state.irqMode ?? 0) & 0xff;
    this.irqFunkyMode = state.irqFunkyMode === true;
    this.irqFunkyModeReg = (state.irqFunkyModeReg ?? 0) & 0xff;
    this.irqPrescaler = (state.irqPrescaler ?? 0) & 0xff;
    this.irqCounter = (state.irqCounter ?? 0) & 0xff;
    this.irqXor = (state.irqXor ?? 0) & 0xff;
    this.irqEnabled = state.irqEnabled === true;
    this.irqPending = state.irqPending === true;
    this.lastA12 = state.lastA12 ? 1 : 0;
    const mirroring = MIRRORING_MODES.includes(state.mirroring)
      ? state.mirroring
      : MIRRORING_MODES[this.mirroringRegister & 3] ?? this.cartridge.mirroring;
    this.restoreMirroring(mirroring);
  }
}

registerMapper(90, Mapper90);
