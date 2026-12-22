/**
 * PolyCore – NES mapper 30 (UNROM 512).
 *
 * Clean-room implementation based on the NESdev wiki (UNROM 512):
 * - CPU $8000-$BFFF: 16 KiB switchable PRG ROM bank out of up to 512 KiB.
 * - CPU $C000-$FFFF: 16 KiB fixed to the last PRG bank.
 * - PPU $0000-$1FFF: 8 KiB switchable window into 32 KiB CHR RAM
 *   (four 8 KiB banks selected by register bits 5-6).
 * - Register `NCCP PPPP`:
 *     PPPPP  PRG bank at $8000-$BFFF
 *     CC     CHR RAM bank
 *     N      nametable page for header one-screen config, or H/V for
 *            NES 2.0 submapper 3
 *   Address range:
 *     $8000-$FFFF  submapper 0 without battery, and submapper 2 (bus conflicts)
 *     $C000-$FFFF  submapper 0 with battery, and submappers 1, 3, 4
 *   Bus conflicts are present for submapper 0 without battery and submapper 2;
 *   in that case the effective register value is `value & ROM[address]`.
 * - Nametable arrangement from iNES header byte 6 bits 3 and 0:
 *     0 horizontal, 1 vertical, 8 one-screen switchable (bit 7 selects lower or
 *     upper 1 KiB CIRAM page), 9 four-screen using the last 8 KiB of CHR RAM
 *     ($2000-$3EFF mapped to CHR RAM offsets $6000-$7EFF). Submapper 3
 *     ignores the header and selects horizontal ($80 clear) or vertical
 *     ($80 set) from the register.
 * - Flash save (battery bit set; submappers 0, 1 and 4):
 *     Writes to CPU $8000-$BFFF program the on-board SST39SF040-style flash at
 *     `((bankLatch & $1F) << 14) | (address & $3FFF)` using the standard
 *     JEDEC-style unlock sequences:
 *       byte program: $5555:$AA, $2AAA:$55, $5555:$A0, target:data
 *       sector erase: $5555:$AA, $2AAA:$55, $5555:$80, $5555:$AA,
 *                     $2AAA:$55, target:$30 (4 KiB sector)
 *       chip erase:   $5555:$AA, $2AAA:$55, $5555:$80, $5555:$AA,
 *                     $2AAA:$55, $5555:$10
 *       software ID:  $5555:$AA, $2AAA:$55, $5555:$90 (reads $8000=$BF,
 *                     $8001=$B7, other offsets $FF; exit with $F0)
 *     All erase/program operations complete immediately (reads return the
 *     final value, matching Mesen's flash model). The complete flash contents,
 *     command state, CHR RAM and register/mirroring state are JSON-serializable
 *     in saveState()/loadState(), so flash writes survive save-state roundtrips.
 * - Submapper 4 has an LED register at $8000-$BFFF (bits clear = LED lit); the
 *   last written value is stored in `ledState` and in the save state.
 * - No PRG RAM, no IRQ, no expansion audio.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const UNROM512_CHR_RAM_SIZE = 0x8000;
export const UNROM512_MAX_PRG_SIZE = 0x80000;
export const UNROM512_FLASH_BANK_SIZE = 0x4000;
export const UNROM512_FLASH_SECTOR_SIZE = 0x1000;
export const UNROM512_FLASH_MODES = Object.freeze({
  IDLE: 'idle',
  WRITE: 'write',
  ERASE: 'erase',
});

const MIRRORING_CONFIGS = Object.freeze({
  0: 'horizontal',
  1: 'vertical',
  8: 'single',
  9: 'four',
});

export class Mapper30 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'UNROM 512';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 0x8000 || prgLength % UNROM512_FLASH_BANK_SIZE !== 0) {
      throw new Error(
        `UNROM 512 needs PRG ROM in 16 KiB banks (at least 32 KiB), got ${prgLength} bytes`,
      );
    }
    if (prgLength > UNROM512_MAX_PRG_SIZE) {
      throw new Error(`UNROM 512 supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    this.prgBanks = prgLength / UNROM512_FLASH_BANK_SIZE;
    this.prgLength = prgLength;
    this.submapper = cartridge.format === 'NES 2.0' ? cartridge.submapper & 0x0f : 0;
    this.battery = !!cartridge.battery;
    // Header byte 6 bits 3 and 0 define the UNROM 512 nametable arrangement.
    // Fall back to the parsed mirroring when a synthetic cartridge has no raw
    // header bytes.
    const rawHeader = cartridge.header?.rawHeader;
    let flags6 = Array.isArray(rawHeader) ? rawHeader[6] : undefined;
    if (typeof flags6 !== 'number') {
      if (cartridge.header?.fourScreen) {
        flags6 = 0x08 | (cartridge.mirroring === 'vertical' ? 1 : 0);
      } else if (cartridge.mirroring === 'single' || cartridge.mirroring === 'single-high') {
        flags6 = 0x08;
      } else {
        flags6 = cartridge.mirroring === 'vertical' ? 1 : 0;
      }
    }
    this.headerConfig = flags6 & 0x09;
    this.enableMirroringBit = this.submapper === 3 || this.headerConfig === 8;
    this.fourScreenNametables = this.submapper !== 3 && this.headerConfig === 9;
    this.highRegisterOnly = !((this.submapper === 0 && !this.battery) || this.submapper === 2);
    this.hasBusConflicts = (this.submapper === 0 && !this.battery) || this.submapper === 2;
    this.flashSaveEnabled =
      this.battery && (this.submapper === 0 || this.submapper === 1 || this.submapper === 4);

    // The board has 512 KiB (or smaller) flash backed by the PRG ROM image.
    // Flash self-modification is visible through normal PRG reads.
    this.flash = new Uint8Array(cartridge.prgRom);
    this.flashSize = this.flash.length;
    // 32 KiB CHR RAM, four 8 KiB banks. If a synthetic ROM supplies CHR ROM,
    // use it as the initial CHR RAM contents for tolerance without changing
    // the writable banked-RAM behavior.
    this.chrRam = new Uint8Array(UNROM512_CHR_RAM_SIZE);
    if (cartridge.chrRom && cartridge.chrRom.length > 0) {
      const copyLength = Math.min(cartridge.chrRom.length, this.chrRam.length);
      this.chrRam.set(cartridge.chrRom.subarray(0, copyLength));
    }

    // Four-screen arrangement uses the last 8 KiB of CHR RAM for nametables
    // and scratch RAM ($2000-$3EFF -> $6000-$7EFF in CHR RAM).
    if (this.fourScreenNametables) {
      this.ppuReadNametable = (address) => this.chrRam[0x6000 + (address & 0x1fff)];
      this.ppuWriteNametable = (address, value) => {
        this.chrRam[0x6000 + (address & 0x1fff)] = value & 0xff;
      };
    }
    this.reset();
  }

  reset() {
    this.bankLatch = 0;
    this.prgBank = 0;
    this.chrBank = 0;
    this.ledState = 0xff; // all LEDs dark
    this.resetFlashState();
    this.restoreMirroring(this.defaultMirroring());
  }

  resetFlashState() {
    this.flashMode = UNROM512_FLASH_MODES.IDLE;
    this.flashCycle = 0;
    this.flashSoftwareId = false;
  }

  defaultMirroring() {
    if (this.submapper === 3) return 'horizontal'; // latch bit 7 clear
    return MIRRORING_CONFIGS[this.headerConfig] ?? 'horizontal';
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  // --- CPU memory -----------------------------------------------------------

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) return this.openBusByte();
    if (address < 0x8000) return 0;

    // Software ID mode is only reachable when flash save is available
    // (battery bit set on submappers 0, 1, 4).
    if (this.flashSaveEnabled && this.flashSoftwareId) {
      const idOffset = address & 0x1ff;
      if (idOffset === 0) return 0xbf;
      if (idOffset === 1) return 0xb7;
      return 0xff;
    }

    const bank = address < 0xc000 ? this.prgBank : this.prgBanks - 1;
    return this.flash[bank * UNROM512_FLASH_BANK_SIZE + (address & 0x3fff)] ?? 0xff;
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address < 0x8000) return; // no PRG RAM / no registers below $8000

    // Submapper 4 LED register lives in $8000-$BFFF. When the board also has
    // battery-backed flash, a write there still feeds the flash command state
    // machine as documented for submapper 4 flash saves.
    if (this.submapper === 4 && address < 0xc000) {
      this.ledState = value;
      if (this.flashSaveEnabled) {
        this.flashWrite(this.flashAddressForCpu(address), value);
      }
      return;
    }

    // With battery-backed flash the bank register is only at $C000-$FFFF and
    // $8000-$BFFF goes to the flash chip.
    if (this.highRegisterOnly) {
      if (address < 0xc000) {
        if (this.flashSaveEnabled) {
          this.flashWrite(this.flashAddressForCpu(address), value);
        }
        return;
      }
    } else if (this.hasBusConflicts) {
      // Discrete-logic boards without bus-conflict suppression: the ROM byte
      // at the write address is ANDed onto the written value.
      const bank = address < 0xc000 ? this.prgBank : this.prgBanks - 1;
      const romByte =
        this.flash[bank * UNROM512_FLASH_BANK_SIZE + (address & 0x3fff)] ?? 0xff;
      value &= romByte;
    }

    this.applyRegister(value);
  }

  flashAddressForCpu(address) {
    return ((this.bankLatch & 0x1f) << 14) | (address & 0x3fff);
  }

  applyRegister(value) {
    this.bankLatch = value & 0xff;
    this.prgBank = (value & 0x1f) % this.prgBanks;
    this.chrBank = (value >> 5) & 0x03;
    if (this.enableMirroringBit) {
      if (this.submapper === 3) {
        // 0 = horizontal mirroring (vertical arrangement), 1 = vertical
        // mirroring (horizontal arrangement).
        this.setMirroring(value & 0x80 ? 'vertical' : 'horizontal');
      } else {
        // Header one-screen config: bit 7 selects lower or upper CIRAM page.
        this.setMirroring(value & 0x80 ? 'single-high' : 'single');
      }
    }
  }

  // --- Flash memory ---------------------------------------------------------

  /** Program/erase state machine for the SST39SF040-style flash chip. */
  flashWrite(address, value) {
    address &= 0x7ffff;
    value &= 0xff;
    const cmd = address & 0x7fff;

    if (this.flashMode === UNROM512_FLASH_MODES.IDLE) {
      if (this.flashCycle === 0) {
        if (cmd === 0x5555 && value === 0xaa) {
          this.flashCycle = 1;
        } else if (value === 0xf0) {
          this.resetFlashState();
        }
      } else if (this.flashCycle === 1) {
        if (cmd === 0x2aaa && value === 0x55) {
          this.flashCycle = 2;
        } else {
          this.flashCycle = 0;
        }
      } else if (this.flashCycle === 2) {
        if (cmd === 0x5555) {
          if (value === 0x80) {
            this.flashMode = UNROM512_FLASH_MODES.ERASE;
            this.flashCycle = 3;
          } else if (value === 0x90) {
            this.resetFlashState();
            this.flashSoftwareId = true;
          } else if (value === 0xa0) {
            this.flashMode = UNROM512_FLASH_MODES.WRITE;
            this.flashCycle = 0;
          } else if (value === 0xf0) {
            this.resetFlashState();
          } else {
            this.resetFlashState();
          }
        } else {
          this.resetFlashState();
        }
      } else {
        this.resetFlashState();
      }
      return;
    }

    if (this.flashMode === UNROM512_FLASH_MODES.WRITE) {
      // SST flash programming can only clear bits (AND with old contents).
      if (address < this.flashSize) this.flash[address] &= value;
      this.resetFlashState();
      return;
    }

    // Erase command continuation: $5555:$AA, $2AAA:$55, then $30 (4 KiB
    // sector) or $5555:$10 (chip erase).
    if (this.flashMode === UNROM512_FLASH_MODES.ERASE) {
      if (this.flashCycle === 3) {
        if (cmd === 0x5555 && value === 0xaa) this.flashCycle = 4;
        else this.resetFlashState();
      } else if (this.flashCycle === 4) {
        if (cmd === 0x2aaa && value === 0x55) this.flashCycle = 5;
        else this.resetFlashState();
      } else if (this.flashCycle === 5) {
        if (cmd === 0x5555 && value === 0x10) {
          this.flash.fill(0xff);
        } else if (value === 0x30) {
          const sector = address & ~(UNROM512_FLASH_SECTOR_SIZE - 1);
          if (sector + UNROM512_FLASH_SECTOR_SIZE <= this.flashSize) {
            this.flash.fill(0xff, sector, sector + UNROM512_FLASH_SECTOR_SIZE);
          }
        }
        this.resetFlashState();
      } else {
        this.resetFlashState();
      }
    }
  }

  /** Return a copy of the complete flash memory. */
  getFlashData() {
    return this.flash.slice();
  }

  /** Replace the complete flash memory (padded/truncated to flash size). */
  setFlashData(bytes) {
    if (!bytes) return false;
    const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    this.flash.fill(0xff);
    const count = Math.min(input.length, this.flash.length);
    this.flash.set(input.subarray(0, count));
    return true;
  }

  getChrRamData() {
    return this.chrRam.slice();
  }

  setChrRamData(bytes) {
    if (!bytes) return false;
    const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    this.chrRam.fill(0);
    const count = Math.min(input.length, this.chrRam.length);
    this.chrRam.set(input.subarray(0, count));
    return true;
  }

  // --- CHR memory -----------------------------------------------------------

  ppuRead(address) {
    const offset = this.chrBank * 0x2000 + (address & 0x1fff);
    return this.chrRam[offset];
  }

  ppuWrite(address, value) {
    const offset = this.chrBank * 0x2000 + (address & 0x1fff);
    this.chrRam[offset] = value & 0xff;
  }

  // --- save states ----------------------------------------------------------

  saveState() {
    return {
      bankLatch: this.bankLatch,
      prgBank: this.prgBank,
      chrBank: this.chrBank,
      mirroring: this.mirroring,
      ledState: this.ledState,
      flashMode: this.flashMode,
      flashCycle: this.flashCycle,
      flashSoftwareId: this.flashSoftwareId,
      flash: Array.from(this.flash),
      chrRam: Array.from(this.chrRam),
    };
  }

  loadState(state) {
    if (!state) return;
    this.bankLatch = (state.bankLatch ?? 0) & 0xff;
    this.prgBank = (state.prgBank ?? this.bankLatch & 0x1f) % this.prgBanks;
    this.chrBank = (state.chrBank ?? (this.bankLatch >> 5)) & 0x03;
    this.ledState = (state.ledState ?? 0xff) & 0xff;
    this.flashMode =
      state.flashMode === UNROM512_FLASH_MODES.WRITE ||
      state.flashMode === UNROM512_FLASH_MODES.ERASE
        ? state.flashMode
        : UNROM512_FLASH_MODES.IDLE;
    this.flashCycle = (state.flashCycle ?? 0) & 0x07;
    this.flashSoftwareId = !!state.flashSoftwareId;
    if (state.flash) {
      const input = state.flash instanceof Uint8Array ? state.flash : Array.from(state.flash);
      this.flash.fill(0xff);
      const count = Math.min(input.length, this.flash.length);
      for (let i = 0; i < count; i++) this.flash[i] = input[i] & 0xff;
    }
    if (state.chrRam) {
      const input = state.chrRam instanceof Uint8Array ? state.chrRam : Array.from(state.chrRam);
      this.chrRam.fill(0);
      const count = Math.min(input.length, this.chrRam.length);
      for (let i = 0; i < count; i++) this.chrRam[i] = input[i] & 0xff;
    }
    const mirroring =
      state.mirroring && ['horizontal', 'vertical', 'single', 'single-high', 'four'].includes(state.mirroring)
        ? state.mirroring
        : this.defaultMirroring();
    this.restoreMirroring(mirroring);
  }
}

registerMapper(30, Mapper30);
