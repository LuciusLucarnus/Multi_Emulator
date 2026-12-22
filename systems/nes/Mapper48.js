/**
 * PolyCore – NES mapper 48 (Taito TC0690 / TC0190 + PAL16R4).
 *
 * Mapper 48 shares the TC0190 PRG/CHR banking with mapper 33 but decodes
 * registers across the full CPU $8000-$FFFF range through addr & $E003
 * (A12-A2 ignored):
 * - $8000: [..PP PPPP] 8 KiB PRG bank at $8000 (no mirroring bit)
 * - $8001: [..PP PPPP] 8 KiB PRG bank at $A000
 * - $8002/$8003: 2 KiB CHR banks at PPU $0000/$0800 (value in 2 KiB units)
 * - $A000-$A003: four 1 KiB CHR banks at PPU $1000-$1C00
 * - $C000: IRQ reload latch (value is inverted, XOR $FF), also acknowledges
 * - $C001: IRQ counter clear + reload flag, also acknowledges
 * - $C002: IRQ enable
 * - $C003: IRQ acknowledge + disable
 * - $E000: bit 6 selects mirroring (0 = vertical, 1 = horizontal)
 *
 * PRG layout: $8000 = reg 0, $A000 = reg 1, $C000 = second-last 8 KiB bank,
 * $E000 = last 8 KiB bank. PRG RAM works at $6000-$7FFF when declared.
 *
 * The scanline IRQ is clocked by rising edges of PPU A12 and follows the MMC3
 * counter (counter === 0 or reload flag loads the latch, otherwise decrement;
 * zero asserts IRQ when enabled). NESdev notes a small delay compared with
 * MMC3; TC0690_IRQ_DELAY_CYCLES models it as 4 CPU cycles via
 * advanceCpuCycles(), during which irqLine stays low. IRQ state, the delay,
 * A12 edge state, all bank registers and mirroring are in save states.
 */
import { registerMapper } from './Mapper.js';
import { TaitoBankingBase } from './Mapper33.js';

export const TC0690_IRQ_DELAY_CYCLES = 4;

export class Mapper48 extends TaitoBankingBase {
  constructor(cartridge) {
    super(cartridge, 'Taito TC0690');
  }

  reset() {
    super.reset();
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqReload = false;
    this.irqEnabled = false;
    this.irqPending = false;
    this.irqDelay = 0;
    this.lastA12 = 0;
  }

  get irqLine() {
    return this.irqPending;
  }

  acknowledgeIrq() {
    this.irqPending = false;
    this.irqDelay = 0;
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    switch (address & 0xe003) {
      case 0x8000:
        this.prgBankRegs[0] = value & 0x3f;
        break;
      case 0x8001:
        this.prgBankRegs[1] = value & 0x3f;
        break;
      case 0x8002:
        this.chrBankRegs[0] = value;
        break;
      case 0x8003:
        this.chrBankRegs[1] = value;
        break;
      case 0xa000:
      case 0xa001:
      case 0xa002:
      case 0xa003:
        this.chrBankRegs[2 + (address & 0x03)] = value;
        break;
      case 0xc000:
        this.irqLatch = value ^ 0xff;
        this.acknowledgeIrq();
        break;
      case 0xc001:
        this.irqCounter = 0;
        this.irqReload = true;
        this.acknowledgeIrq();
        break;
      case 0xc002:
        this.irqEnabled = true;
        break;
      case 0xc003:
        this.irqEnabled = false;
        this.acknowledgeIrq();
        break;
      case 0xe000:
        this.setMirroring((value & 0x40) !== 0 ? 'horizontal' : 'vertical');
        break;
      default:
        break;
    }
  }

  onPpuRead(address) {
    this.clockA12(address);
  }

  clockA12(address) {
    const a12 = (address & 0x1000) !== 0 ? 1 : 0;
    if (a12 && this.lastA12 === 0) this.clockIrqCounter();
    this.lastA12 = a12;
  }

  clockIrqCounter() {
    if (this.irqCounter === 0 || this.irqReload) {
      this.irqCounter = this.irqLatch;
      this.irqReload = false;
    } else {
      this.irqCounter = (this.irqCounter - 1) & 0xff;
    }
    if (this.irqCounter === 0 && this.irqEnabled) {
      if (TC0690_IRQ_DELAY_CYCLES > 0) this.irqDelay = TC0690_IRQ_DELAY_CYCLES;
      else this.irqPending = true;
    }
  }

  /** Decrement the post-trigger CPU-cycle delay and assert IRQ when it ends. */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) return;
    const steps = Math.trunc(cycles);
    if (!(steps > 0) || this.irqDelay <= 0) return;
    if (steps < this.irqDelay) {
      this.irqDelay -= steps;
      return;
    }
    this.irqDelay = 0;
    if (this.irqEnabled) this.irqPending = true;
  }

  saveState() {
    return {
      ...super.saveState(),
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqReload: this.irqReload,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
      irqDelay: this.irqDelay,
      lastA12: this.lastA12,
    };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.irqLatch = (state.irqLatch ?? 0) & 0xff;
    this.irqCounter = (state.irqCounter ?? 0) & 0xff;
    this.irqReload = !!state.irqReload;
    this.irqEnabled = !!state.irqEnabled;
    this.irqPending = !!state.irqPending;
    this.irqDelay = (state.irqDelay ?? 0) & 0xff;
    this.lastA12 = state.lastA12 ? 1 : 0;
  }
}

registerMapper(48, Mapper48);
