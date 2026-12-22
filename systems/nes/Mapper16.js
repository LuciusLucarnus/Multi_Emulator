/**
 * PolyCore – NES mappers 16 and 159 (Bandai FCG / LZ93D50).
 *
 * Mapper 16 covers Bandai FCG-1/FCG-2 boards and LZ93D50 boards without or
 * with a 24C02 serial EEPROM; mapper 159 is the LZ93D50 with the 128-byte
 * X24C01 serial EEPROM.
 *
 * Banking:
 * - CPU $8000-$BFFF: 16 KiB switchable PRG ROM bank ($8 register, 4 bits)
 * - CPU $C000-$FFFF: 16 KiB fixed to the last PRG ROM bank
 * - PPU $0000-$1FFF: eight 1 KiB CHR ROM/RAM banks ($0-$7 registers)
 * - $9 register bits 0-1 select mirroring: 0 vertical, 1 horizontal,
 *   2 single (lower), 3 single-high (upper)
 *
 * Register ranges:
 * - Mapper 16 submapper 4 (FCG-1/2): registers only at $6000-$7FFF (mask
 *   $E00F), IRQ counter writes go directly to the counter, no EEPROM.
 * - Mapper 16 submapper 5 (LZ93D50): registers only at $8000-$FFFF (mask
 *   $800F), IRQ reload latch is copied to the counter on $A writes, 24C02
 *   EEPROM if present.
 * - Mapper 16 submapper 0 / plain iNES: emulates both ranges. Writes to
 *   $6000-$7FFF use FCG direct-counter behavior; writes to $8000-$FFFF use
 *   LZ93D50 latched-counter behavior. A 256-byte 24C02 EEPROM is attached.
 * - Mapper 159: LZ93D50 behavior, registers at $8000-$FFFF, 128-byte X24C01.
 *
 * IRQ (CPU-cycle):
 * - $A bit 0 enables counting, acknowledges a pending IRQ and (on LZ93D50)
 *   copies the reload latch to the counter. Enabling with a zero counter
 *   raises an IRQ at once.
 * - $B/$C write the 16-bit counter/latch (little-endian).
 * - While enabled, each CPU cycle checks for zero (asserting the IRQ line)
 *   and then decrements the counter, matching Mesen's proven behavior.
 *
 * EEPROM:
 * - $D bit 5 = SCL, bit 6 = SDA, bit 7 = direction (enable read).
 * - Reading $6000-$7FFF returns CPU open bus with bit 4 replaced by the
 *   EEPROM SDA output.
 * - 24C02 (256 bytes): I2C device address 0xA0/0xA1 followed by word address
 *   and data, MSB first, with sequential read/write and wraparound.
 * - X24C01 (128 bytes, mapper 159): no device address; the first byte after
 *   START is a 7-bit word address plus R/W bit. Serialization is MSB first as
 *   on the real X24C01 (Bandai software sends LSB-first, which still works
 *   because it both writes and reads through the same bit reversal).
 *
 * The EEPROM array (256 bytes for mapper 16, 128 bytes for mapper 159) and
 * the serial protocol state are part of saveState()/loadState().
 */
import { Mapper, registerMapper } from './Mapper.js';

export const BANDAI_MIRRORING_MODES = Object.freeze([
  'vertical',
  'horizontal',
  'single',
  'single-high',
]);

const EEPROM_IDLE = 0;
const EEPROM_ADDRESS = 1;
const EEPROM_READ = 2;
const EEPROM_WRITE = 3;
const EEPROM_SEND_ACK = 4;
const EEPROM_WAIT_ACK = 5;
const EEPROM_CHIP_ADDRESS = 6;

/**
 * Small I2C serial EEPROM model (24C02 or X24C01).
 * Data is kept in a plain Uint8Array so save states are simple JSON arrays.
 */
export class BandaiSerialEeprom {
  constructor(size, kind = size === 128 ? 'x24c01' : '24c02') {
    this.size = size;
    this.kind = kind;
    this.data = new Uint8Array(size);
    this.resetProtocol();
  }

  resetProtocol() {
    this.mode = EEPROM_IDLE;
    this.nextMode = EEPROM_IDLE;
    this.chipAddress = 0;
    this.address = 0;
    this.dataByte = 0;
    this.counter = 0;
    this.output = 1;
    this.prevScl = 0;
    this.prevSda = 0;
  }

  read() {
    return this.output ? 1 : 0;
  }

  writeBitMsb(target, bit) {
    if (this.counter < 8) {
      const mask = 1 << (7 - this.counter);
      this[target] = ((this[target] & ~mask) | (bit ? mask : 0)) & 0xff;
      this.counter += 1;
    }
  }

  readBitMsb() {
    if (this.counter < 8) {
      this.output = (this.dataByte & (1 << (7 - this.counter))) !== 0 ? 1 : 0;
      this.counter += 1;
    }
  }

  writeAddressBitMsb(bit) {
    if (this.counter < 7) {
      const mask = 1 << (6 - this.counter);
      this.address = ((this.address & ~mask) | (bit ? mask : 0)) & 0x7f;
      this.counter += 1;
    } else if (this.counter === 7) {
      this.counter = 8;
      if (bit) {
        this.nextMode = EEPROM_READ;
        this.dataByte = this.data[this.address & 0x7f];
      } else {
        this.nextMode = EEPROM_WRITE;
        this.dataByte = 0;
      }
    }
  }

  write(scl, sda) {
    scl = scl ? 1 : 0;
    sda = sda ? 1 : 0;
    const startMode = this.kind === 'x24c01' ? EEPROM_ADDRESS : EEPROM_CHIP_ADDRESS;

    if (this.prevScl && scl && sda < this.prevSda) {
      // START: SDA falls while SCL is high.
      this.mode = startMode;
      this.counter = 0;
      this.output = 1;
      if (this.kind === 'x24c01') this.address = 0;
      if (this.kind !== 'x24c01') this.chipAddress = 0;
    } else if (this.prevScl && scl && sda > this.prevSda) {
      // STOP: SDA rises while SCL is high.
      this.mode = EEPROM_IDLE;
      this.output = 1;
    } else if (scl > this.prevScl) {
      // Rising clock edge: sample SDA.
      switch (this.mode) {
        case EEPROM_CHIP_ADDRESS:
          this.writeBitMsb('chipAddress', sda);
          break;
        case EEPROM_ADDRESS:
          if (this.kind === 'x24c01') this.writeAddressBitMsb(sda);
          else this.writeBitMsb('address', sda);
          break;
        case EEPROM_READ:
          this.readBitMsb();
          break;
        case EEPROM_WRITE:
          this.writeBitMsb('dataByte', sda);
          break;
        case EEPROM_SEND_ACK:
          this.output = 0;
          break;
        case EEPROM_WAIT_ACK:
          if (!sda) {
            this.nextMode = EEPROM_READ;
            this.dataByte = this.data[this.address & (this.size - 1)];
          } else if (this.kind === 'x24c01') {
            this.nextMode = EEPROM_IDLE;
          }
          break;
        default:
          break;
      }
    } else if (scl < this.prevScl) {
      // Falling clock edge: advance the byte-level state machine.
      switch (this.mode) {
        case EEPROM_CHIP_ADDRESS:
          if (this.counter === 8) {
            if ((this.chipAddress & 0xa0) === 0xa0) {
              this.mode = EEPROM_SEND_ACK;
              this.counter = 0;
              this.output = 1;
              if (this.chipAddress & 0x01) {
                this.nextMode = EEPROM_READ;
                this.dataByte = this.data[this.address & 0xff];
              } else {
                this.nextMode = EEPROM_ADDRESS;
              }
            } else {
              this.mode = EEPROM_IDLE;
              this.counter = 0;
              this.output = 1;
            }
          }
          break;
        case EEPROM_ADDRESS:
          if (this.counter === 8) {
            if (this.kind === 'x24c01') {
              this.mode = EEPROM_SEND_ACK;
              this.counter = 8;
            } else {
              this.mode = EEPROM_SEND_ACK;
              this.counter = 0;
              this.nextMode = EEPROM_WRITE;
              this.dataByte = 0;
            }
            this.output = 1;
          }
          break;
        case EEPROM_READ:
          if (this.counter === 8) {
            this.mode = EEPROM_WAIT_ACK;
            this.address = (this.address + 1) & (this.size - 1);
          }
          break;
        case EEPROM_WRITE:
          if (this.counter === 8) {
            this.mode = EEPROM_SEND_ACK;
            this.nextMode = EEPROM_WRITE;
            this.data[this.address & (this.size - 1)] = this.dataByte;
            this.address = (this.address + 1) & (this.size - 1);
            this.counter = 8;
            this.output = 1;
          }
          break;
        case EEPROM_SEND_ACK:
          this.mode = this.nextMode;
          this.counter = 0;
          this.output = 1;
          if (this.mode === EEPROM_WRITE) this.dataByte = 0;
          if (this.mode === EEPROM_READ) {
            this.dataByte = this.data[this.address & (this.size - 1)];
          }
          break;
        case EEPROM_WAIT_ACK:
          if (this.kind === 'x24c01') {
            this.mode = this.nextMode;
            this.counter = 0;
            this.output = 1;
          } else {
            this.mode = this.nextMode;
            this.counter = 0;
            this.output = 1;
          }
          break;
        default:
          break;
      }
    }

    this.prevScl = scl;
    this.prevSda = sda;
  }

  getProtocolState() {
    return {
      mode: this.mode,
      nextMode: this.nextMode,
      chipAddress: this.chipAddress,
      address: this.address,
      dataByte: this.dataByte,
      counter: this.counter,
      output: this.output,
      prevScl: this.prevScl,
      prevSda: this.prevSda,
    };
  }

  loadProtocolState(state) {
    if (!state || typeof state !== 'object') {
      this.resetProtocol();
      return;
    }
    this.mode = (state.mode ?? EEPROM_IDLE) & 7;
    this.nextMode = (state.nextMode ?? EEPROM_IDLE) & 7;
    this.chipAddress = (state.chipAddress ?? 0) & 0xff;
    this.address = (state.address ?? 0) & 0xff;
    this.dataByte = (state.dataByte ?? 0) & 0xff;
    this.counter = (state.counter ?? 0) & 0xff;
    this.output = state.output ? 1 : 0;
    this.prevScl = state.prevScl ? 1 : 0;
    this.prevSda = state.prevSda ? 1 : 0;
  }
}

class BandaiFcgBase extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Bandai FCG';
    const submapper = cartridge.format === 'NES 2.0' ? (cartridge.submapper ?? 0) : 0;
    const is159 = cartridge.mapperId === 159;
    if (!is159 && cartridge.mapperId !== 16) {
      throw new Error(`Bandai FCG supports mapper 16 or 159, got ${cartridge.mapperId}`);
    }
    this.variant = is159
      ? 'lz93d50-x24c01'
      : submapper === 4
        ? 'fcg1-2'
        : submapper === 5
          ? 'lz93d50-24c02'
          : 'fcg-lz93d50';
    this.submapper = is159 ? 5 : submapper;
    const fcgOnly = !is159 && submapper === 4;
    const lzOnly = is159 || (!fcgOnly && submapper === 5);
    this.registersAt6000 = fcgOnly || (!lzOnly && !is159);
    this.registersAt8000 = !fcgOnly;

    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 0x4000 !== 0) {
      throw new Error(`Bandai FCG needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x40000) {
      throw new Error(`Bandai FCG supports at most 256 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 1024 !== 0) {
        throw new Error(
          `Bandai FCG needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > 0x40000) {
        throw new Error(`Bandai FCG supports at most 256 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / 0x4000;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;

    // Mapper 16 (LZ93D50/iNES default) has the 256-byte 24C02. FCG-1/2
    // (submapper 4) has no EEPROM. Mapper 159 uses the 128-byte X24C01.
    if (this.variant === 'fcg1-2') {
      this.eeprom = null;
    } else if (is159) {
      this.eeprom = new BandaiSerialEeprom(128, 'x24c01');
    } else {
      this.eeprom = new BandaiSerialEeprom(256, '24c02');
    }
    this.eepromSize = this.eeprom ? this.eeprom.size : 0;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBankRegs = new Uint8Array(8);
    this.irqEnabled = false;
    this.irqCounter = 0;
    this.irqLatch = 0;
    this.irqPending = false;
    this.eepromControl = 0;
    const initialMirroring = this.cartridge.mirroring === 'four'
      ? 'vertical'
      : this.cartridge.mirroring;
    this.mirroringMode = BANDAI_MIRRORING_MODES.indexOf(initialMirroring);
    if (this.mirroringMode < 0) this.mirroringMode = 0;
    if (this.eeprom) this.eeprom.resetProtocol();
    this.restoreMirroring(initialMirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  /** Copy of the persistent serial EEPROM contents. */
  getEepromData() {
    return this.eeprom ? this.eeprom.data.slice() : new Uint8Array(0);
  }

  /** Replace persistent serial EEPROM contents (missing bytes become 0). */
  setEepromData(bytes) {
    if (!this.eeprom) return false;
    const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
    const count = Math.min(input.length, this.eeprom.size);
    this.eeprom.data.fill(0);
    this.eeprom.data.set(input.subarray(0, count));
    return true;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      let value = this.openBusByte();
      if (this.eeprom) {
        value = (value & ~0x10) | (this.eeprom.read() ? 0x10 : 0);
      }
      return value;
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = address < 0xc000 ? this.prgBank % this.prgBanks : this.prgBanks - 1;
    return this.cartridge.prgRom[bank * 0x4000 + (address & 0x3fff)];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address < 0x6000) return;
    if (address < 0x8000) {
      if (this.registersAt6000) this.writeRegister(address & 0x0f, value, false);
      return;
    }
    if (this.registersAt8000) this.writeRegister(address & 0x0f, value, true);
  }

  writeRegister(offset, value, highRange) {
    switch (offset) {
      case 0x0:
      case 0x1:
      case 0x2:
      case 0x3:
      case 0x4:
      case 0x5:
      case 0x6:
      case 0x7:
        this.chrBankRegs[offset] = value;
        break;
      case 0x8:
        this.prgBank = value & 0x0f;
        break;
      case 0x9:
        this.mirroringMode = value & 0x03;
        this.setMirroring(BANDAI_MIRRORING_MODES[this.mirroringMode]);
        break;
      case 0xa: {
        this.irqEnabled = (value & 0x01) !== 0;
        // LZ93D50 behavior: copy latch to counter; FCG-1/2 does not.
        if (this.variant !== 'fcg1-2' && (this.variant !== 'fcg-lz93d50' || highRange)) {
          this.irqCounter = this.irqLatch & 0xffff;
        }
        this.irqPending = false;
        if (this.irqEnabled && this.irqCounter === 0) this.irqPending = true;
        break;
      }
      case 0xb:
        if (this.variant !== 'fcg1-2' && (this.variant !== 'fcg-lz93d50' || highRange)) {
          this.irqLatch = (this.irqLatch & 0xff00) | value;
        } else {
          this.irqCounter = (this.irqCounter & 0xff00) | value;
        }
        break;
      case 0xc:
        if (this.variant !== 'fcg1-2' && (this.variant !== 'fcg-lz93d50' || highRange)) {
          this.irqLatch = (this.irqLatch & 0x00ff) | (value << 8);
        } else {
          this.irqCounter = (this.irqCounter & 0x00ff) | (value << 8);
        }
        break;
      case 0xd:
        this.eepromControl = value;
        if (this.eeprom && (this.variant !== 'fcg-lz93d50' || highRange)) {
          const scl = (value >> 5) & 1;
          const sda = (value >> 6) & 1;
          this.eeprom.write(scl, sda);
        }
        break;
      default:
        break;
    }
  }

  /** Advance the CPU-cycle IRQ counter by `cycles` cycles. */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) return;
    const steps = Math.trunc(cycles);
    if (!this.irqEnabled) return;
    for (let i = 0; i < steps; i++) {
      if (this.irqCounter === 0) this.irqPending = true;
      this.irqCounter = (this.irqCounter - 1) & 0xffff;
    }
  }

  chrBankFor(address) {
    const window = (address & 0x1fff) >> 10;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const index = bank * 1024 + (address & 0x3ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[index % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[index];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const index = bank * 1024 + (address & 0x3ff);
    this.cartridge.chrRam[index % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      variant: this.variant,
      prgBank: this.prgBank,
      chrBankRegs: Array.from(this.chrBankRegs),
      mirroring: this.mirroring,
      mirroringMode: this.mirroringMode,
      irqEnabled: this.irqEnabled,
      irqCounter: this.irqCounter,
      irqLatch: this.irqLatch,
      irqPending: this.irqPending,
      eepromControl: this.eepromControl,
      eeprom: this.eeprom ? Array.from(this.eeprom.data) : null,
      eepromState: this.eeprom ? this.eeprom.getProtocolState() : null,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) & 0x0f;
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < 8; i++) this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
    }
    this.irqCounter = (state.irqCounter ?? 0) & 0xffff;
    this.irqLatch = (state.irqLatch ?? 0) & 0xffff;
    this.irqEnabled = !!state.irqEnabled;
    this.irqPending = !!state.irqPending;
    this.eepromControl = (state.eepromControl ?? 0) & 0xff;
    if (this.eeprom) {
      if (Array.isArray(state.eeprom)) {
        this.eeprom.data.fill(0);
        const count = Math.min(state.eeprom.length, this.eeprom.size);
        for (let i = 0; i < count; i++) this.eeprom.data[i] = state.eeprom[i] & 0xff;
      }
      this.eeprom.loadProtocolState(state.eepromState);
    }
    const mirroring =
      state.mirroring ??
      (Number.isInteger(state.mirroringMode)
        ? BANDAI_MIRRORING_MODES[state.mirroringMode & 0x03]
        : undefined) ??
      this.cartridge.mirroring;
    this.mirroringMode = Number.isInteger(state.mirroringMode)
      ? state.mirroringMode & 0x03
      : Math.max(0, BANDAI_MIRRORING_MODES.indexOf(mirroring));
    this.restoreMirroring(mirroring);
  }
}

export class Mapper16 extends BandaiFcgBase {
  constructor(cartridge) {
    if (cartridge.mapperId !== 16) {
      throw new Error(`Mapper16 needs cartridge mapper 16, got ${cartridge.mapperId}`);
    }
    super(cartridge);
  }
}

export class Mapper159 extends BandaiFcgBase {
  constructor(cartridge) {
    if (cartridge.mapperId !== 159) {
      throw new Error(`Mapper159 needs cartridge mapper 159, got ${cartridge.mapperId}`);
    }
    super(cartridge);
  }
}

registerMapper(16, Mapper16);
registerMapper(159, Mapper159);
