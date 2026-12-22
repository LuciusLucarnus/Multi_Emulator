/**
 * PolyCore – NES mapper 5 (MMC5 / ExROM).
 *
 * PRG:
 * - $5100 bits 0-1 select modes 0 (32 KiB), 1 (2x16 KiB), 2 (16+8+8 KiB)
 *   and 3 (4x8 KiB); registers $5114-$5117 hold the bank values.
 * - $5113 selects the 8 KiB PRG-RAM bank at $6000-$7FFF. In modes 1-3 the
 *   registers $5114-$5116 with bit 7 clear map PRG-RAM into $8000-$DFFF;
 *   $5117 always maps ROM. Writes to PRG-RAM are enabled only when $5102 is
 *   set to %10 and $5103 to %01.
 * - NES 2.0 submapper 0 is MMC5, submapper 1 is MMC5A (reported by $5010
 *   bit 0); other submapper values fall back to MMC5. PRG-RAM size comes from
 *   the NES 2.0 header (8 KiB default for iNES).
 *
 * CHR:
 * - $5101 bits 0-1 select 8 KiB, 4 KiB, 2 KiB or 1 KiB CHR banks. Registers
 *   $5120-$512B are 10-bit registers laid out according to the mode at write
 *   time (NESdev table); $5130 supplies the upper bank bits. $5120-$5127
 *   serve sprites and (normally) background, $5128-$512B background when
 *   8x16 sprites are active. CHR-RAM writes go through the same mapping.
 * - Extended attribute mode and vertical split use a 4 KiB CHR bank from
 *   ExRAM bits 0-5 + $5130 (extended attributes) or $5202 (vertical split).
 *
 * ExRAM and nametables:
 * - 1 KiB ExRAM at CPU $5C00-$5FFF and as a PPU nametable source. $5104
 *   modes 0-3 select extra nametable (CPU access during rendering only),
 *   extended attributes, CPU read/write, and CPU read-only. $5105 maps each
 *   PPU nametable page to CIRAM page 0/1, ExRAM, or fill mode ($5106/$5107).
 * - Extended Attribute Mode uses each ExRAM byte at the same nametable offset
 *   for palette bits 7-6 and 4 KiB CHR bank bits 0-5; attribute fetches return
 *   the palette replicated across all four attribute fields.
 * - Vertical split ($5200-$5202) substitutes ExRAM as nametable for the left
 *   or right tile region; $5201 scrolls its rows, $5202 selects its 4 KiB CHR
 *   bank. The split row wraps 240->0 and prefetch fetches use the next line.
 *
 * Scanline IRQ, multiplier and audio:
 * - $5203 scanline target, $5204 enable/status: bit 7 pending (cleared by a
 *   read), bit 6 "in frame". The scanline counter advances on visible
 *   scanlines while rendering is enabled and resets at frame start/vblank.
 * - $5205/$5206 are the 8x8->16 multiplier operands and product bytes.
 * - $5010/$5011 implement the 8-bit PCM DAC in write mode and read-mode PCM
 *   sampling from $8000-$BFFF; writing/reading $00 trips the PCM IRQ, read
 *   $5010 reports and acknowledges it. $5015 stores/returns the two MMC5
 *   pulse enable/status bits (the MMC5 pulse tone generators themselves are
 *   not mixed; only the PCM channel is added to the APU mixer).
 *
 * Known simplifications: PRG-RAM is presented as a contiguous superset of up
 * to 64 KiB (selected banks wrap modulo the available RAM); open bus values
 * are returned as 0; MMC5 pulse waveform generation and MMC5A-only registers
 * ($5207-$520A, $5800-$5BFF) are not modelled; the scanline IRQ uses scanline
 * boundaries from the PPU rather than every individual PPU read pattern, and
 * CPU-cycle-exact in-frame clearing (three idle M2 rises) is approximated at
 * vblank/rendering boundaries.
 */
import { Mapper, registerMapper } from './Mapper.js';

const ATTRIB_BY_PALETTE = [0x00, 0x55, 0xaa, 0xff];

export class Mapper5 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC5';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`MMC5 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(`MMC5 needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.ramBanks = Math.max(1, Math.floor((cartridge.prgRam ? cartridge.prgRam.length : 0) / 8192));
    this.submapper = cartridge.submapper ?? 0;
    this.variant = this.submapper === 1 ? 'MMC5A' : 'MMC5';
    this.isMmc5a = this.submapper === 1;
    this.ppu = null;

    this.ciram = new Uint8Array(0x800);
    this.exram = new Uint8Array(0x400);
    this.prgRegs = new Uint8Array(4);
    this.vromBank = new Uint16Array(12);
    this.ntMap = new Uint8Array(4);
    this.slotRam = [false, false, false, false];
    this.slotRamBank = new Uint8Array(4);
    this.slotRomBank = new Uint8Array(4);
    this.reset();
  }

  reset() {
    // Values from the MMC5 reset detection (NESdev) plus deterministic
    // power-on values for registers without a documented reset value.
    this.prgMode = 3;
    this.chrMode = 0;
    this.ramProtect1 = 1;
    this.ramProtect2 = 2;
    this.exramMode = 3;
    this.ntMap.fill(0);
    this.fillTile = 0;
    this.fillAttr = 0;
    this.wramBase = 0;
    this.prgRegs.set([0xfc, 0xfd, 0xfe, 0xff]);
    this.vromBank.fill(0x3ff);
    this.highChr = 0;
    this.lastChrSet = 0;
    this.splitEnabled = false;
    this.splitRight = false;
    this.splitThreshold = 0;
    this.splitScroll = 0;
    this.splitBank = 0;
    this.irqTarget = 0;
    this.irqPending = false;
    this.irqEnabled = false;
    this.inFrame = false;
    this.scanlineCounter = 0;
    this.mult1 = 0;
    this.mult2 = 0;
    this.pcmValue = 0;
    this.pcmMode = 0;
    this.pcmIrqEnabled = false;
    this.pcmIrqTripped = false;
    this.soundEnable = 0;
    this.exByte = 0;
    this.ciram.fill(0);
    this.exram.fill(0);
    this.updatePrgSlots();
  }

  get irqLine() {
    return (this.irqPending && this.irqEnabled) || (this.pcmIrqTripped && this.pcmIrqEnabled);
  }

  /** Current PCM DAC level (0..255) for the APU external-audio hook. */
  get audioLevel() {
    return this.pcmValue;
  }

  /** PRG slot bookkeeping: which register controls each 8 KiB CPU slot. */
  updatePrgSlots() {
    const regForSlot = [
      [3, 3, 3, 3],
      [1, 1, 3, 3],
      [1, 1, 2, 3],
      [0, 1, 2, 3],
    ][this.prgMode];
    const sizeMask = [
      [3, 3, 3, 3],
      [1, 1, 1, 1],
      [1, 1, 0, 0],
      [0, 0, 0, 0],
    ][this.prgMode];
    for (let slot = 0; slot < 4; slot++) {
      const reg = regForSlot[slot];
      const mask = sizeMask[slot];
      const value = this.prgRegs[reg];
      const bank = ((value & ~mask) & 0x7f) | (slot & mask);
      this.slotRam[slot] = reg !== 3 && (value & 0x80) === 0;
      this.slotRamBank[slot] = bank & 0x07;
      this.slotRomBank[slot] = bank % this.prgBanks;
    }
  }

  prgRamWritable() {
    return (this.ramProtect1 & 0x03) === 2 && (this.ramProtect2 & 0x03) === 1;
  }

  readPrgRamBank(bank, offset) {
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return 0;
    const ramBanks = Math.max(1, Math.floor(ram.length / 0x2000));
    const index = ((bank % ramBanks) * 0x2000 + (offset & 0x1fff)) % ram.length;
    return ram[index];
  }

  writePrgRamBank(bank, offset, value) {
    if (!this.prgRamWritable()) return;
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return;
    const ramBanks = Math.max(1, Math.floor(ram.length / 0x2000));
    const index = ((bank % ramBanks) * 0x2000 + (offset & 0x1fff)) % ram.length;
    ram[index] = value & 0xff;
  }

  readPrgRomBank(bank, offset) {
    const rom = this.cartridge.prgRom;
    return rom[(bank * 0x2000 + (offset & 0x1fff)) % rom.length];
  }

  /** CPU PRG bank number for a ROM address in $8000-$FFFF (debug/tests). */
  prgBankFor(address) {
    const slot = (address >> 13) & 3;
    return this.slotRam[slot] ? null : this.slotRomBank[slot];
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      return this.readPrgRamBank(this.wramBase, address - 0x6000);
    }
    if (address >= 0x8000) {
      const slot = (address >> 13) & 3;
      let value;
      if (this.slotRam[slot]) {
        value = this.readPrgRamBank(this.slotRamBank[slot], address & 0x1fff);
      } else {
        value = this.readPrgRomBank(this.slotRomBank[slot], address & 0x1fff);
      }
      if (address < 0xc000 && this.pcmMode === 1) this.handlePcmValue(value);
      if (address === 0xfffa || address === 0xfffb) this.resetScanlineCounter();
      return value;
    }

    switch (address) {
      case 0x5010: {
        const result = ((this.pcmIrqTripped && this.pcmIrqEnabled) ? 0x80 : 0) | (this.isMmc5a ? 0x01 : 0x00);
        this.pcmIrqTripped = false;
        return result;
      }
      case 0x5015:
        return this.soundEnable & 0x03;
      case 0x5204: {
        const result = (this.irqPending ? 0x80 : 0) | (this.inFrame ? 0x40 : 0);
        this.irqPending = false;
        return result;
      }
      case 0x5205:
        return (this.mult1 * this.mult2) & 0xff;
      case 0x5206:
        return ((this.mult1 * this.mult2) >> 8) & 0xff;
      default:
        if (address >= 0x5c00 && address <= 0x5fff) {
          return (this.exramMode & 0x02) ? this.exram[address & 0x3ff] : 0;
        }
        return 0;
    }
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRamBank(this.wramBase, address - 0x6000, value);
      return;
    }
    if (address >= 0x8000) {
      const slot = (address >> 13) & 3;
      if (this.slotRam[slot]) this.writePrgRamBank(this.slotRamBank[slot], address & 0x1fff, value);
      return;
    }
    if (address >= 0x5c00 && address <= 0x5fff) {
      if (this.exramMode === 2) {
        this.exram[address & 0x3ff] = value;
      } else if (this.exramMode === 0 || this.exramMode === 1) {
        if (this.ppu && this.ppu.renderingEnabled()) this.exram[address & 0x3ff] = value;
      }
      return;
    }

    switch (address) {
      case 0x5010:
        this.pcmIrqEnabled = (value & 0x80) !== 0;
        this.pcmMode = value & 0x01;
        break;
      case 0x5011:
        if (this.pcmMode === 0) this.handlePcmValue(value);
        break;
      case 0x5015:
        this.soundEnable = value & 0x03;
        break;
      case 0x5100:
        this.prgMode = value & 0x03;
        this.updatePrgSlots();
        break;
      case 0x5101:
        this.chrMode = value & 0x03;
        break;
      case 0x5102:
        this.ramProtect1 = value & 0x03;
        break;
      case 0x5103:
        this.ramProtect2 = value & 0x03;
        break;
      case 0x5104:
        this.exramMode = value & 0x03;
        break;
      case 0x5105:
        this.ntMap[0] = value & 0x03;
        this.ntMap[1] = (value >> 2) & 0x03;
        this.ntMap[2] = (value >> 4) & 0x03;
        this.ntMap[3] = (value >> 6) & 0x03;
        break;
      case 0x5106:
        this.fillTile = value;
        break;
      case 0x5107:
        this.fillAttr = value & 0x03;
        break;
      case 0x5113:
        this.wramBase = value & 0x07;
        break;
      case 0x5114:
      case 0x5115:
      case 0x5116:
      case 0x5117:
        this.prgRegs[address - 0x5114] = value;
        this.updatePrgSlots();
        break;
      case 0x5130:
        this.highChr = value & 0x03;
        break;
      case 0x5200:
        this.splitEnabled = (value & 0x80) !== 0;
        this.splitRight = (value & 0x40) !== 0;
        this.splitThreshold = value & 0x1f;
        break;
      case 0x5201:
        this.splitScroll = value;
        break;
      case 0x5202:
        this.splitBank = value;
        break;
      case 0x5203:
        this.irqTarget = value;
        break;
      case 0x5204:
        this.irqEnabled = (value & 0x80) !== 0;
        break;
      case 0x5205:
        this.mult1 = value;
        break;
      case 0x5206:
        this.mult2 = value;
        break;
      default:
        if (address >= 0x5120 && address <= 0x512b) {
          this.writeChrBank(address - 0x5120, value);
        } else if (address >= 0x5000 && address <= 0x5007) {
          // MMC5 pulse channels are not generated; writes are ignored.
        }
        break;
    }
  }

  writeChrBank(index, value) {
    const reg = this.vromBank;
    switch (this.chrMode) {
      case 0:
        reg[index] = (reg[index] & 0x006) | ((value & 0x7f) << 3) | (value & 1);
        break;
      case 1:
        reg[index] = (reg[index] & 0x002) | ((value & 0xff) << 2) | (value & 1);
        break;
      case 2:
        reg[index] = ((this.highChr & 0x01) << 9) | ((value & 0xff) << 1) | (value & 1);
        break;
      default:
        reg[index] = ((this.highChr & 0x03) << 8) | (value & 0xff);
        break;
    }
    this.lastChrSet = index >= 8 ? 1 : 0;
  }

  handlePcmValue(value) {
    if ((value & 0xff) === 0) {
      this.pcmIrqTripped = true;
    } else {
      this.pcmValue = value & 0xff;
    }
  }

  resetScanlineCounter() {
    this.inFrame = false;
    this.scanlineCounter = 0;
    this.irqPending = false;
  }

  /** Called by the PPU at the start of every scanline (dot 0). */
  onPpuScanline(scanline) {
    const rendering = this.ppu ? this.ppu.renderingEnabled() : false;
    if (scanline >= 240) {
      this.inFrame = false;
      if (scanline >= 241) this.irqPending = false;
      return;
    }
    if (!rendering) {
      this.inFrame = false;
      return;
    }
    if (!this.inFrame) {
      this.inFrame = true;
      this.scanlineCounter = 0;
      if (this.irqTarget === 0 || this.irqTarget >= 240) this.irqPending = false;
    } else {
      this.scanlineCounter = (this.scanlineCounter + 1) & 0xff;
      if (this.irqTarget >= 1 && this.irqTarget < 240 && this.scanlineCounter === this.irqTarget) {
        this.irqPending = true;
      }
    }
  }

  onOamDma() {
    this.resetScanlineCounter();
  }

  onPpuStatusRead(value) {
    if ((value & 0x80) !== 0) this.resetScanlineCounter();
  }

  // --- Nametable / ExRAM / substitutions ----------------------------------

  renderingEnabled() {
    if (!this.ppu) return true;
    return typeof this.ppu.renderingEnabled === 'function' ? this.ppu.renderingEnabled() : (this.ppu.mask & 0x18) !== 0;
  }

  splitActiveFor(context) {
    if (!this.splitEnabled || !context.rendering || context.sprite) return false;
    if ((this.exramMode & 0x02) !== 0) return false;
    if (!this.renderingEnabled()) return false;
    const tileColumn = context.tileColumn ?? 0;
    if (tileColumn >= 34) return false;
    return this.splitRight ? tileColumn >= this.splitThreshold : tileColumn < this.splitThreshold;
  }

  splitYFor(scanline) {
    let y = this.splitScroll + (scanline ?? 0);
    if (this.splitScroll >= 240) {
      if (y < 256) return y;
      y -= 256;
    }
    return y % 240;
  }

  ppuReadNametable(address, context = {}) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 3;
    const within = offset & 0x03ff;
    const attr = context.attribute ?? within >= 0x3c0;
    const rendering = !!context.rendering;

    if (rendering && this.splitActiveFor(context)) {
      const y = this.splitYFor(context.scanline);
      const tile = (context.tileColumn ?? 0) & 0x1f;
      if (attr) return this.exram[0x3c0 | ((y >> 5) << 3) | (tile >> 2)];
      return this.exram[((y >> 3) << 5) | tile];
    }

    if (rendering && this.exramMode === 1 && this.renderingEnabled()) {
      if (attr) {
        return ATTRIB_BY_PALETTE[(this.exByte >> 6) & 0x03];
      }
      this.exByte = this.exram[within];
    }

    const source = this.ntMap[page];
    switch (source) {
      case 0:
      case 1:
        return this.ciram[(source << 10) | within];
      case 2:
        if ((this.exramMode & 0x02) !== 0) return 0;
        return this.exram[within];
      default:
        return attr ? ATTRIB_BY_PALETTE[this.fillAttr & 0x03] : this.fillTile;
    }
  }

  ppuWriteNametable(address, value) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 3;
    const within = offset & 0x03ff;
    const source = this.ntMap[page];
    if (source === 0 || source === 1) {
      this.ciram[(source << 10) | within] = value & 0xff;
    } else if (source === 2) {
      if ((this.exramMode & 0x02) === 0) this.exram[within] = value & 0xff;
    }
  }

  // --- CHR banking ---------------------------------------------------------

  independentChrBanks() {
    return !!(this.ppu && (this.ppu.ctrl & 0x20) !== 0 && (this.ppu.mask & 0x18) !== 0);
  }

  chrAddressFor(reg, address) {
    const regs = this.vromBank;
    switch (this.chrMode) {
      case 0: {
        const r = regs[reg >= 8 ? 11 : 7];
        return ((r >>> 3) << 13) | (address & 0x1fff);
      }
      case 1: {
        const r = regs[reg | 3];
        return ((r >>> 2) << 12) | (address & 0x0fff);
      }
      case 2: {
        const r = regs[reg | 1];
        return ((r >>> 1) << 11) | (address & 0x07ff);
      }
      default:
        return ((regs[reg & 0x0f] & 0x3ff) << 10) | (address & 0x03ff);
    }
  }

  chrReadAt(address) {
    if (this.cartridge.hasChrRam) {
      const ram = this.cartridge.chrRam;
      return ram[address % ram.length];
    }
    const rom = this.cartridge.chrRom;
    return rom[address % rom.length];
  }

  chrWriteAt(address, value) {
    if (!this.cartridge.hasChrRam) return;
    const ram = this.cartridge.chrRam;
    ram[address % ram.length] = value & 0xff;
  }

  backgroundChrAddress(address, context = {}) {
    if (context.rendering && !context.sprite) {
      if (this.splitActiveFor(context)) {
        const y = this.splitYFor(context.scanline);
        const offset = (address & 0x0ff8) | (y & 0x07);
        return ((this.splitBank & 0xff) << 12) | offset;
      }
      if (this.exramMode === 1 && this.renderingEnabled()) {
        const bank = (this.exByte & 0x3f) | ((this.highChr & 0x03) << 6);
        return (bank << 12) | (address & 0x0fff);
      }
    }
    const bank = (address >> 10) & 7;
    let reg;
    if (!context.rendering) {
      if (this.independentChrBanks() && this.lastChrSet === 1) reg = 8 + (bank & 3);
      else reg = bank;
    } else if (context.sprite) {
      reg = bank;
    } else if (this.independentChrBanks()) {
      reg = 8 + (bank & 3);
    } else {
      reg = bank;
    }
    return this.chrAddressFor(reg, address);
  }

  ppuRead(address, context = {}) {
    address &= 0x1fff;
    const mapped = this.backgroundChrAddress(address, context);
    return this.chrReadAt(mapped);
  }

  ppuWrite(address, value) {
    address &= 0x1fff;
    const mapped = this.backgroundChrAddress(address, { rendering: false, sprite: false });
    this.chrWriteAt(mapped, value);
  }

  saveState() {
    return {
      prgMode: this.prgMode,
      chrMode: this.chrMode,
      ramProtect1: this.ramProtect1,
      ramProtect2: this.ramProtect2,
      exramMode: this.exramMode,
      ntMap: Array.from(this.ntMap),
      fillTile: this.fillTile,
      fillAttr: this.fillAttr,
      wramBase: this.wramBase,
      prgRegs: Array.from(this.prgRegs),
      vromBank: Array.from(this.vromBank),
      highChr: this.highChr,
      lastChrSet: this.lastChrSet,
      splitEnabled: this.splitEnabled,
      splitRight: this.splitRight,
      splitThreshold: this.splitThreshold,
      splitScroll: this.splitScroll,
      splitBank: this.splitBank,
      irqTarget: this.irqTarget,
      irqPending: this.irqPending,
      irqEnabled: this.irqEnabled,
      inFrame: this.inFrame,
      scanlineCounter: this.scanlineCounter,
      mult1: this.mult1,
      mult2: this.mult2,
      pcmValue: this.pcmValue,
      pcmMode: this.pcmMode,
      pcmIrqEnabled: this.pcmIrqEnabled,
      pcmIrqTripped: this.pcmIrqTripped,
      soundEnable: this.soundEnable,
      exByte: this.exByte,
      ciram: Array.from(this.ciram),
      exram: Array.from(this.exram),
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgMode = state.prgMode ?? 3;
    this.chrMode = state.chrMode ?? 0;
    this.ramProtect1 = state.ramProtect1 ?? 1;
    this.ramProtect2 = state.ramProtect2 ?? 2;
    this.exramMode = state.exramMode ?? 3;
    if (state.ntMap) this.ntMap.set(state.ntMap);
    this.fillTile = state.fillTile ?? 0;
    this.fillAttr = state.fillAttr ?? 0;
    this.wramBase = state.wramBase ?? 0;
    if (state.prgRegs) this.prgRegs.set(state.prgRegs);
    if (state.vromBank) this.vromBank.set(state.vromBank);
    this.highChr = state.highChr ?? 0;
    this.lastChrSet = state.lastChrSet ?? 0;
    this.splitEnabled = state.splitEnabled ?? false;
    this.splitRight = state.splitRight ?? false;
    this.splitThreshold = state.splitThreshold ?? 0;
    this.splitScroll = state.splitScroll ?? 0;
    this.splitBank = state.splitBank ?? 0;
    this.irqTarget = state.irqTarget ?? 0;
    this.irqPending = state.irqPending ?? false;
    this.irqEnabled = state.irqEnabled ?? false;
    this.inFrame = state.inFrame ?? false;
    this.scanlineCounter = state.scanlineCounter ?? 0;
    this.mult1 = state.mult1 ?? 0;
    this.mult2 = state.mult2 ?? 0;
    this.pcmValue = state.pcmValue ?? 0;
    this.pcmMode = state.pcmMode ?? 0;
    this.pcmIrqEnabled = state.pcmIrqEnabled ?? false;
    this.pcmIrqTripped = state.pcmIrqTripped ?? false;
    this.soundEnable = state.soundEnable ?? 0;
    this.exByte = state.exByte ?? 0;
    if (state.ciram) this.ciram.set(state.ciram);
    if (state.exram) this.exram.set(state.exram);
    this.updatePrgSlots();
  }
}

registerMapper(5, Mapper5);
