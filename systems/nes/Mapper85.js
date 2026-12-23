/**
 * PolyCore – NES mapper 85 (Konami VRC7).
 *
 * Faithful clean-room implementation based on the NESdev VRC7 and VRC7 audio
 * pages:
 * - PRG ROM: 8 KiB windows. $8000, $A000 and $C000 are switchable through
 *   $8000, $8010/$8008 and $9000 (6-bit bank numbers, modulo PRG size);
 *   $E000-$FFFF is fixed to the last 8 KiB bank. $6000-$7FFF is 8 KiB
 *   PRG RAM, enabled by $E000 bit 7 (reads return open bus and writes are
 *   ignored while protected).
 * - CHR ROM/RAM: eight 1 KiB windows selected by writes to $A000/$A008,
 *   $B000/$B008, $C000/$C008 and $D000/$D008 (8-bit bank numbers; the
 *   $x010 board wiring is folded to $x008 exactly like the VRC7a/VRC7b
 *   address-line difference). CHR RAM boards use the same mapping for
 *   reads and writes.
 * - Mirroring: $E000 bits 0-1 select vertical, horizontal, single-lower
 *   (one-screen A) and single-upper (one-screen B). The iNES header
 *   mirroring is the reset default.
 * - VRC IRQ (shared with VRC4/VRC6): latch $E008/$E010, control $F000
 *   (bit 2 = cycle mode, bit 1 = enable, bit 0 = enable-after-ack),
 *   acknowledge $F008/$F010. Scanline mode uses the 341-step prescaler
 *   stepping by -3 per CPU cycle (114/114/113 cadence); cycle mode clocks
 *   every CPU cycle. The counter increments and wraps $FF -> latch,
 *   raising IRQ. advanceCpuCycles(cycles) ticks IRQ and audio.
 * - Audio ($9010 select, $9030 data): the real VRC7 has SIX 2-operator FM
 *   channels (12 operators), not eight channels; each channel has a
 *   modulator and carrier. Registers are $00-$07 custom patch, $0F test,
 *   $10-$15 frequency low, $20-$25 sustain/trigger/octave/frequency high,
 *   $30-$35 instrument/volume. Instrument 0 selects the 8-byte custom patch;
 *   instruments 1-15 are the VRC7's hardwired ROM patch set (the 15 values
 *   dumped from silicon are in VRC7_PATCH_ROM below). Writing $E000 bit 6
 *   resets/silences the audio registers and ignores $9010/$9030 until bit 6
 *   is cleared.
 * - FM model: real YM2413/OPLL core ported from emu2413 v1.7.1 restricted
 *   to the VRC7 configuration (see Vrc7Opll.js): six 2-operator channels,
 *   OPLL log-sine/exp tables, hardware patch ROM, envelope generator with
 *   key-rate scaling/SL/RR override, feedback, key-level scaling, waveform
 *   select, tremolo/vibrato LFOs and the $0F test register. Channels are
 *   updated at the VRC7's 49,716 Hz rate (one update per 72 VRC7 clocks,
 *   ~36 NES CPU cycles), accumulating CPU cycles in advanceCpuCycles().
 *   `audioMix` exposes six signed channel outputs (`vrc7Channels`, -15..15,
 *   normalized from the OPLL channel DAC range), their signed mean
 *   (`vrc7Mix`) and activity (`vrc7ActiveChannels`, `vrc7Level`); the main
 *   integration mixes these fields as expansion audio.
 *
 * Audio write timing: the VRC7 register interface requires 6 CPU cycles of
 * quiet time after a write to $9010 (register select) and 42 CPU cycles after
 * a write to $9030 (data), before any further $9010/$9030 access. Writes in
 * that busy window are ignored and counted in `audioRejectedWrites`; the
 * exact CPU write cycle is used when Nes provides `cpuCycleProvider`, and
 * `advanceCpuCycles()` clocks the same window for standalone callers.
 *
 * VRC7b (submapper 1) has the sound registers wired (A5) but lacks the
 * ceramic resonator that clocks the OPLL: $9010/$9030 writes latch into the
 * registers (with the same 6/42-cycle quiet windows), but the synthesis core
 * is never clocked and `audioMix`/`audioLevel` stay silent. VRC7a (submapper
 * 2) and unmarked boards run the full OPLL core. Writing $E000 bit 6 clears
 * the audio registers and tremolo LFO state (vibrato LFO phase and sample
 * clock keep running) and disregards $9010/$9030 until it is cleared.
 *
 * Remaining limits: the analog DAC/output mixer and the VRC7 debug mode are
 * not modelled, and the 72-clock multiplexed channel scan is treated as six
 * simultaneously mixed channels (one update per ~36 CPU cycles).
 */
import { Mapper, registerMapper } from './Mapper.js';

import {
  Vrc7Audio,
  Vrc7Opll,
  Vrc7Channel,
  VRC7_CHANNEL_COUNT,
  VRC7_OPERATORS_PER_CHANNEL,
  VRC7_OPERATOR_COUNT,
  VRC7_CUSTOM_PATCH_REGISTERS,
  VRC7_PATCH_COUNT,
  VRC7_BUILTIN_PATCH_COUNT,
  VRC7_MULTIPLIER_TABLE,
  VRC7_FEEDBACK_TABLE,
  VRC7_CARRIER_MOD_INDEX,
  VRC7_PATCH_ROM,
  decodeVrc7Patch,
} from './Vrc7Opll.js';

export {
  Vrc7Opll,
  Vrc7Audio,
  Vrc7Channel,
  VRC7_CHANNEL_COUNT,
  VRC7_OPERATORS_PER_CHANNEL,
  VRC7_OPERATOR_COUNT,
  VRC7_CUSTOM_PATCH_REGISTERS,
  VRC7_PATCH_COUNT,
  VRC7_BUILTIN_PATCH_COUNT,
  VRC7_MULTIPLIER_TABLE,
  VRC7_FEEDBACK_TABLE,
  VRC7_CARRIER_MOD_INDEX,
  VRC7_PATCH_ROM,
  decodeVrc7Patch,
};

export const VRC7_PRG_BANK_SIZE = 0x2000;
export const VRC7_CHR_BANK_SIZE = 0x400;
export const VRC7_SAMPLE_RATE = 49716;
export const VRC7_CPU_CLOCK = 1789773;
export const VRC7_SAMPLE_CYCLES = VRC7_CPU_CLOCK / VRC7_SAMPLE_RATE;
/** NESdev VRC7 audio-port quiet windows in CPU cycles. */
export const VRC7_SELECT_DELAY_CYCLES = 6;
export const VRC7_DATA_DELAY_CYCLES = 42;

export class Mapper85 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'VRC7';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % VRC7_PRG_BANK_SIZE !== 0) {
      throw new Error(`VRC7 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x80000) {
      throw new Error(`VRC7 supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (prgLength < 0x8000) {
      throw new Error(`VRC7 needs at least 32 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % VRC7_CHR_BANK_SIZE !== 0) {
        throw new Error(`VRC7 needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`);
      }
      if (chrLength > 0x40000) {
        throw new Error(`VRC7 supports at most 256 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / VRC7_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / VRC7_CHR_BANK_SIZE))
      : cartridge.chrRom.length / VRC7_CHR_BANK_SIZE;
    this.submapper = cartridge.submapper ?? 0;
    this.variant = this.submapper === 1 ? 'VRC7b' : this.submapper === 2 ? 'VRC7a' : 'VRC7';
    this.audioSupported = this.submapper !== 1;
    this.audio = new Vrc7Audio();
    this.silentAudioMix = Object.freeze({
      vrc7Channels: Object.freeze([0, 0, 0, 0, 0, 0]),
      vrc7Mix: 0,
      vrc7ActiveChannels: 0,
      vrc7Level: 0,
    });
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(3);
    this.chrBankRegs = new Uint8Array(8);
    this.controlFlags = 0;
    this.audioMuted = false;
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqEnable = false;
    this.irqMode = false;
    this.irqAckOnAck = false;
    this.irqPending = false;
    this.irqPrescaler = 341;
    this.audioCpuCycles = 0;
    this.audioBusyCycles = 0;
    this.audioRejectedWrites = 0;
    this.audio.reset();
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  get audioMix() {
    return this.audioSupported ? this.audio.audioMix : this.silentAudioMix;
  }

  get audioLevel() {
    return this.audioSupported ? this.audio.audioLevel : 0;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  /** Current CPU cycle, using the exact write cycle when Nes provides it. */
  currentCpuCycle() {
    if (typeof this.cpuCycleProvider === 'function') {
      const value = this.cpuCycleProvider();
      if (Number.isFinite(value)) return Math.floor(value);
    }
    return this.audioCpuCycles;
  }

  /** Remaining quiet cycles at the actual CPU write cycle. */
  audioQuietAtWrite(cycle) {
    // The CPU computes the write cycle before Nes advances the APU/mapper by
    // the instruction's cycles, so the write can be up to one instruction
    // ahead of audioCpuCycles. Include that in-flight offset when checking.
    const pending = Math.max(0, Math.min(8, cycle - this.audioCpuCycles));
    return this.audioBusyCycles - pending;
  }

  /** Queue one accepted audio port write and start its quiet window. */
  acceptAudioWrite(cycle, quietCycles) {
    const offset = Math.max(0, Math.min(8, cycle - this.audioCpuCycles));
    this.audioBusyCycles = quietCycles + offset;
  }

  prgRamEnabled() {
    return (this.controlFlags & 0x80) !== 0;
  }

  /** Normalize A4-selected register addresses to the A3 ($x008) layout. */
  normalizeAddress(address) {
    let addr = address & 0xffff;
    if ((addr & 0x10) && (addr & 0xf010) !== 0x9010) {
      addr |= 0x08;
      addr &= ~0x10;
    }
    return addr;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if (!this.prgRamEnabled()) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const offset = address & 0x1fff;
    let bank;
    if (address < 0xa000) bank = this.prgBankRegs[0];
    else if (address < 0xc000) bank = this.prgBankRegs[1];
    else if (address < 0xe000) bank = this.prgBankRegs[2];
    else bank = this.prgBanks - 1;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[bank * VRC7_PRG_BANK_SIZE + offset];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgRamEnabled()) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const addr = this.normalizeAddress(address);
    switch (addr & 0xf038) {
      case 0x8000:
        this.prgBankRegs[0] = value & 0x3f;
        break;
      case 0x8008:
        this.prgBankRegs[1] = value & 0x3f;
        break;
      case 0x9000:
        this.prgBankRegs[2] = value & 0x3f;
        break;
      case 0x9010:
        if (!this.audioMuted) {
          const cycle = this.currentCpuCycle();
          if (this.audioQuietAtWrite(cycle) > 0) {
            this.audioRejectedWrites += 1;
          } else {
            this.audio.writeSelect(value);
            this.acceptAudioWrite(cycle, VRC7_SELECT_DELAY_CYCLES);
          }
        }
        break;
      case 0x9030:
        if (!this.audioMuted) {
          const cycle = this.currentCpuCycle();
          if (this.audioQuietAtWrite(cycle) > 0) {
            this.audioRejectedWrites += 1;
          } else {
            this.audio.writeData(value);
            this.acceptAudioWrite(cycle, VRC7_DATA_DELAY_CYCLES);
          }
        }
        break;
      case 0xa000:
        this.chrBankRegs[0] = value;
        break;
      case 0xa008:
        this.chrBankRegs[1] = value;
        break;
      case 0xb000:
        this.chrBankRegs[2] = value;
        break;
      case 0xb008:
        this.chrBankRegs[3] = value;
        break;
      case 0xc000:
        this.chrBankRegs[4] = value;
        break;
      case 0xc008:
        this.chrBankRegs[5] = value;
        break;
      case 0xd000:
        this.chrBankRegs[6] = value;
        break;
      case 0xd008:
        this.chrBankRegs[7] = value;
        break;
      case 0xe000:
        this.controlFlags = value;
        this.updateControlState();
        break;
      case 0xe008:
        this.irqLatch = value;
        break;
      case 0xf000:
        this.writeIrqControl(value);
        break;
      case 0xf008:
        this.acknowledgeIrq();
        break;
      default:
        break;
    }
  }

  updateControlState() {
    const modes = ['vertical', 'horizontal', 'single', 'single-high'];
    this.setMirroring(modes[this.controlFlags & 0x03]);
    const mute = (this.controlFlags & 0x40) !== 0;
    if (mute) {
      // Bit 6 resets/silences the expansion audio and ignores $9010/$9030
      // while it remains set.
      this.audio.resetRegisters();
      this.audioMuted = true;
    } else {
      this.audioMuted = false;
    }
  }

  // --- VRC IRQ -------------------------------------------------------------

  writeIrqControl(value) {
    this.irqMode = (value & 0x04) !== 0;
    this.irqEnable = (value & 0x02) !== 0;
    this.irqAckOnAck = (value & 0x01) !== 0;
    this.irqPending = false;
    this.irqPrescaler = 341;
    if (this.irqEnable) this.irqCounter = this.irqLatch & 0xff;
  }

  acknowledgeIrq() {
    this.irqPending = false;
    this.irqEnable = this.irqAckOnAck;
  }

  clockIrqCounter() {
    if (this.irqCounter === 0xff) {
      this.irqCounter = this.irqLatch & 0xff;
      this.irqPending = true;
    } else {
      this.irqCounter = (this.irqCounter + 1) & 0xff;
    }
  }

  clockIrqCycle() {
    if (!this.irqEnable) return;
    if (this.irqMode) {
      this.clockIrqCounter();
      return;
    }
    this.irqPrescaler -= 3;
    if (this.irqPrescaler <= 0) {
      this.irqPrescaler += 341;
      this.clockIrqCounter();
    }
  }

  /** Advance IRQ timer and FM audio by CPU cycles. */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.trunc(Number(cycles) || 0));
    if (count === 0) return;
    this.audioCpuCycles += count;
    if (this.audioBusyCycles > 0) {
      this.audioBusyCycles -= count;
      if (this.audioBusyCycles < 0) this.audioBusyCycles = 0;
    }
    if (this.irqEnable) {
      if (this.irqMode) {
        for (let i = 0; i < count; i++) this.clockIrqCounter();
      } else {
        for (let i = 0; i < count; i++) this.clockIrqCycle();
      }
    }
    if (this.audioSupported) {
      this.audio.sampleAccumulator += count;
      while (this.audio.sampleAccumulator >= VRC7_SAMPLE_CYCLES) {
        this.audio.sampleAccumulator -= VRC7_SAMPLE_CYCLES;
        this.audio.tickSample();
      }
    }
  }

  // --- PPU -----------------------------------------------------------------

  chrBankFor(address) {
    const window = (address >> 10) & 7;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * VRC7_CHR_BANK_SIZE + (address & 0x03ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * VRC7_CHR_BANK_SIZE + (address & 0x03ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      variant: this.variant,
      prgBankRegs: Array.from(this.prgBankRegs),
      chrBankRegs: Array.from(this.chrBankRegs),
      controlFlags: this.controlFlags,
      audioMuted: this.audioMuted,
      mirroring: this.mirroring,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqEnable: this.irqEnable,
      irqMode: this.irqMode,
      irqAckOnAck: this.irqAckOnAck,
      irqPending: this.irqPending,
      irqPrescaler: this.irqPrescaler,
      audioCpuCycles: this.audioCpuCycles,
      audioBusyCycles: this.audioBusyCycles,
      audioRejectedWrites: this.audioRejectedWrites,
      audio: this.audio.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < 3; i++) this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & 0x3f;
    }
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < 8; i++) this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
    }
    this.controlFlags = state.controlFlags ?? 0;
    this.audioMuted = !!state.audioMuted;
    this.irqLatch = (state.irqLatch ?? 0) & 0xff;
    this.irqCounter = (state.irqCounter ?? 0) & 0xff;
    this.irqEnable = !!state.irqEnable;
    this.irqMode = !!state.irqMode;
    this.irqAckOnAck = !!state.irqAckOnAck;
    this.irqPending = !!state.irqPending;
    this.irqPrescaler = Number.isFinite(state.irqPrescaler) ? state.irqPrescaler : 341;
    this.audioCpuCycles = Number.isFinite(state.audioCpuCycles)
      ? Math.max(0, Math.trunc(state.audioCpuCycles))
      : 0;
    this.audioBusyCycles = Number.isFinite(state.audioBusyCycles)
      ? Math.max(0, Math.trunc(state.audioBusyCycles))
      : 0;
    this.audioRejectedWrites = Number.isFinite(state.audioRejectedWrites)
      ? Math.max(0, Math.trunc(state.audioRejectedWrites))
      : 0;
    if (state.audio) this.audio.loadState(state.audio);
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(85, Mapper85);
