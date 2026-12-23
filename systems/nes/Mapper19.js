/**
 * PolyCore – NES mapper 19 (Namco 129 / Namco 163).
 *
 * This is a clean-room implementation based on the NESdev wiki:
 * - PRG ROM: four 8 KiB CPU windows. $8000, $A000 and $C000 are switchable
 *   with the 6-bit registers at $E000-$E7FF, $E800-$EFFF and $F000-$F7FF;
 *   $E000-$FFFF is fixed to the last 8 KiB PRG bank.
 * - PRG RAM: 8 KiB at $6000-$7FFF when present. The write-protect register
 *   shares its address ($F800-$FFFF) with the sound RAM address port: writes
 *   are enabled per 2 KiB window only when the upper nibble is $4 and the
 *   window's protect bit is clear. Because bit 7 is the sound address
 *   auto-increment flag, enabling auto-increment also write-protects PRG RAM.
 * - CHR: eight 1 KiB pattern-table banks (registers $8000-$BFFF) and four
 *   1 KiB nametable source banks (registers $C000-$DFFF). Bank values $E0-$FF
 *   select the internal 2 KiB CIRAM (even = page A, odd = page B) unless the
 *   corresponding half of pattern space has CIRAM disabled via $E800 bits 6/7.
 *   Values $00-$DF select CHR-ROM (or CHR-RAM on RAM boards) pages. Nametable
 *   sources below $E0 can point at CHR pages; CIRAM and CHR-RAM nametable
 *   writes are stored, CHR-ROM writes are ignored.
 * - IRQ: 15-bit CPU-cycle up-counter. $5000 reads/writes the low byte;
 *   $5800 writes the high 7 bits (bits 0-6) and the IRQ enable (bit 7).
 *   Reading $5800 returns the high 7 counter bits in bits 0-6 and, in bit 7,
 *   the pin-22 level when $E000 bit 7 selects input (0) or 0 when it selects
 *   output (1); commercial boards tie pin 22 to GND, so bit 7 reads 0 by
 *   default. The counter increments while enabled until $7FFF, raises the
 *   IRQ line and stops. Writing either counter byte acknowledges the IRQ.
 * - Audio: 128 bytes of internal sound RAM ($4800 data port, $F800 address
 *   port with bit 7 auto-increment) hold the wavetables and eight channel
 *   register blocks ($40-$47 for channel 1 ... $78-$7F for channel 8). One
 *   enabled channel is clocked every 15 CPU cycles; the enabled channel count
 *   is bits 4-6 of $7F + 1 (highest numbered channels first). Each channel
 *   steps a 24-bit phase accumulator by its 18-bit frequency modulo
 *   length<<16 and reads 4-bit little-endian samples from sound RAM.
 *
 * Audio integration: `audioMix` is a cached object with:
 *   - `namco`: array of eight channel outputs in 0..15 units. For each enabled
 *     channel this is clamp(8 + ((sample - 8) * volume) / 15, 0, 15); silent
 *     center is 8, disabled channels are 0. This lets the APU mixer add the
 *     channels directly in the same units as pulse channels.
 *   - `namcoRaw`: the signed hardware channel values (sample-8)*volume
 *     (-120..105) for exact external mixing.
 *   - `namcoEnabled`: number of enabled channels (1..8).
 *   - `namcoMix`: signed average raw output of the enabled channels divided by
 *     15, useful as a single normalized expansion-audio term.
 *   - `namcoSerial`: held serial channel output in signed raw/15 units,
 *     updated only when a channel is clocked (0 while halted/disabled), for
 *     observation or accurate external DAC models.
 *
 * Power-on register state is unspecified on hardware; this model uses
 * sequential pattern banks 0..7, CIRAM nametable mapping from the iNES header,
 * all PRG/CHR bank registers zero and sound enabled (audio is silent because
 * sound RAM is zeroed). The Namco 129 length-only register variant, the
 * pin-44 debug mode, the sound-RAM-read + DMC multi-read quirk and an analog
 * output DAC/mixing network are not separately modelled; `namcoMix` uses the
 * NESdev-recommended channel average.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const NAMCO163_RAM_SIZE = 0x80;
export const NAMCO163_SAMPLE_PERIOD = 15;
export const NAMCO163_IRQ_MAX = 0x7fff;

// NES 2.0 mapper 19 submappers: 1/2 have no expansion sound, 3/4/5 select
// the measured N163 mixing resistors (midpoints of the documented ranges:
// 11-13, 16-17 and 18-19.5 dB louder than the APU pulse channel).
const APU_PULSE_FULL_SCALE = 95.52 / (8128 / 15 + 100);
const NAMCO_FULL_SCALE_TERM = 163.67 / (24329 / 14 + 100);
export const NAMCO163_MIX_GAIN_DB = Object.freeze({ 0: 0, 3: 12, 4: 16.5, 5: 18.75 });
export const NAMCO163_MIX_GAIN = Object.freeze({
  0: 1,
  3: (APU_PULSE_FULL_SCALE * 10 ** (12 / 20)) / NAMCO_FULL_SCALE_TERM,
  4: (APU_PULSE_FULL_SCALE * 10 ** (16.5 / 20)) / NAMCO_FULL_SCALE_TERM,
  5: (APU_PULSE_FULL_SCALE * 10 ** (18.75 / 20)) / NAMCO_FULL_SCALE_TERM,
});

const SOUND_FREQ_LOW = 0;
const SOUND_PHASE_LOW = 1;
const SOUND_FREQ_MID = 2;
const SOUND_PHASE_MID = 3;
const SOUND_FREQ_HIGH_LENGTH = 4;
const SOUND_PHASE_HIGH = 5;
const SOUND_WAVE_ADDRESS = 6;
const SOUND_VOLUME = 7;

function defaultNametableBanks(mirroring) {
  switch (mirroring) {
    case 'vertical':
      return [0xe0, 0xe1, 0xe0, 0xe1];
    case 'four':
      // The ASIC only has 2 KiB of internal CIRAM; use the standard vertical
      // pairing until software selects CHR pages for individual tables.
      return [0xe0, 0xe1, 0xe0, 0xe1];
    case 'single':
    case 'single-low':
      return [0xe0, 0xe0, 0xe0, 0xe0];
    case 'single-high':
      return [0xe1, 0xe1, 0xe1, 0xe1];
    case 'horizontal':
    default:
      return [0xe0, 0xe0, 0xe1, 0xe1];
  }
}

export class Mapper19 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Namco 163';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`Namco 163 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(`Namco 163 needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.isNes20 = cartridge.format === 'NES 2.0';
    this.submapper = this.isNes20 ? (cartridge.submapper ?? 0) : 0;
    this.expansionSound = this.submapper !== 1 && this.submapper !== 2;
    this.mixGain = NAMCO163_MIX_GAIN[this.submapper] ?? 1;
    this.prgBankCount = prgLength / 8192;
    this.chrBankCount = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;

    this.ciram = new Uint8Array(0x800); // 2 KiB internal nametable RAM
    this.soundRam = new Uint8Array(NAMCO163_RAM_SIZE);
    this.channelOutput = new Int16Array(8);
    this._mix = {
      namco: new Array(8).fill(0),
      namcoRaw: new Array(8).fill(0),
      namcoEnabled: 1,
      namcoMix: 0,
      namcoSerial: 0,
      namcoGain: this.mixGain,
    };
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(3); // $8000, $A000, $C000
    this.characterBanks = new Uint8Array(12); // 8 pattern + 4 nametable
    for (let i = 0; i < 8; i++) this.characterBanks[i] = i % this.chrBankCount;
    const nt = defaultNametableBanks(this.cartridge.mirroring);
    for (let i = 0; i < 4; i++) this.characterBanks[8 + i] = nt[i];

    this.restoreMirroring(this.cartridge.mirroring);
    this.ciram.fill(0);
    this.ciramEnableLow = true; // $E800 bit 6 clear
    this.ciramEnableHigh = true; // $E800 bit 7 clear
    this.prgRamWriteProtect = 0;

    this.irqCounter = 0; // 15-bit up-counter
    this.irqEnable = false;
    this.irqPending = false;

    this.soundRam.fill(0);
    this.channelOutput.fill(0);
    this.soundAddress = 0;
    this.soundAutoIncrement = false;
    this.soundDisabled = !this.expansionSound;
    this.updateCounter = 0;
    this.currentChannel = 7;
    this.pin22Direction = 0;
    this.pin22Input = 0; // commercial Namco boards tie pin 22 to GND
    this.pinBits = 0;
    this.lastOutput = 0;
  }

  get irqLine() {
    return this.irqPending;
  }

  // --- CPU memory -----------------------------------------------------------

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x4800 && address < 0x5000) {
      const value = this.soundRam[this.soundAddress & 0x7f];
      if (this.soundAutoIncrement) this.soundAddress = (this.soundAddress + 1) & 0x7f;
      return value;
    }
    if (address >= 0x5000 && address < 0x5800) {
      return this.irqCounter & 0xff;
    }
    if (address >= 0x5800 && address < 0x6000) {
      const pin22 = this.pin22Direction ? 0 : (this.pin22Input & 1);
      return (pin22 << 7) | ((this.irqCounter >> 8) & 0x7f);
    }
    if (address >= 0x6000 && address < 0x8000) {
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();

    const slot = (address >> 13) & 3;
    const bank = slot === 3 ? this.prgBankCount - 1 : this.prgBankRegs[slot] & 0x3f;
    const offset = (bank % this.prgBankCount) * 0x2000 + (address & 0x1fff);
    return this.cartridge.prgRom[offset % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;

    if (address >= 0x4800 && address < 0x5000) {
      this.soundRam[this.soundAddress & 0x7f] = value;
      if (this.soundAutoIncrement) this.soundAddress = (this.soundAddress + 1) & 0x7f;
      return;
    }
    if (address >= 0x5000 && address < 0x5800) {
      this.irqCounter = (this.irqCounter & 0x7f00) | value;
      this.irqPending = false;
      return;
    }
    if (address >= 0x5800 && address < 0x6000) {
      this.irqCounter = (this.irqCounter & 0x00ff) | ((value & 0x7f) << 8);
      this.irqEnable = (value & 0x80) !== 0;
      this.irqPending = false;
      return;
    }
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgRamWritable(address - 0x6000)) {
        this.writePrgRam(address - 0x6000, value);
      }
      return;
    }
    if (address < 0x8000) return;

    const reg = address & 0xf800;
    if (reg >= 0x8000 && reg <= 0xd800) {
      const index = (reg - 0x8000) >> 11; // 0..7 pattern, 8..11 nametable
      this.characterBanks[index] = value;
      return;
    }
    switch (reg) {
      case 0xe000:
        this.prgBankRegs[0] = value & 0x3f;
        this.soundDisabled = !this.expansionSound || (value & 0x40) !== 0;
        this.pin22Direction = (value >> 7) & 1;
        break;
      case 0xe800:
        this.prgBankRegs[1] = value & 0x3f;
        this.ciramEnableLow = (value & 0x40) === 0;
        this.ciramEnableHigh = (value & 0x80) === 0;
        break;
      case 0xf000:
        this.prgBankRegs[2] = value & 0x3f;
        this.pinBits = (value >> 6) & 0x03;
        break;
      case 0xf800:
        // Shared chip-RAM address port and external PRG-RAM write protect.
        this.soundAddress = value & 0x7f;
        this.soundAutoIncrement = (value & 0x80) !== 0;
        this.prgRamWriteProtect = value;
        break;
      default:
        break;
    }
  }

  prgRamWritable(offset) {
    const reg = this.prgRamWriteProtect & 0xff;
    if ((reg & 0xf0) !== 0x40) return false;
    const window = (offset >> 11) & 3;
    return ((reg >> window) & 1) === 0;
  }

  // --- CHR / nametable memory ----------------------------------------------

  ciramEnabledForPattern(bankIndex) {
    return bankIndex < 4 ? this.ciramEnableLow : this.ciramEnableHigh;
  }

  resolveChrBank(bankValue, ciramAllowed) {
    const bank = bankValue & 0xff;
    if (bank >= 0xe0 && ciramAllowed) {
      return { type: 'ciram', offset: ((bank & 1) << 10) };
    }
    if (this.cartridge.hasChrRam) {
      return {
        type: 'chrRam',
        offset: ((bank % this.chrBankCount) * 0x400) % this.cartridge.chrRam.length,
      };
    }
    return {
      type: 'chrRom',
      offset: ((bank % this.chrBankCount) * 0x400) % this.cartridge.chrRom.length,
    };
  }

  readChrAt(bankIndex, offset, isNametable = false) {
    const bankValue = this.characterBanks[bankIndex & 15];
    const ciramAllowed = isNametable || bankIndex >= 8 || this.ciramEnabledForPattern(bankIndex);
    const target = this.resolveChrBank(bankValue, ciramAllowed);
    const index = target.offset + (offset & 0x3ff);
    if (target.type === 'ciram') return this.ciram[index & 0x7ff];
    if (target.type === 'chrRam') return this.cartridge.chrRam[index % this.cartridge.chrRam.length];
    return this.cartridge.chrRom[index % this.cartridge.chrRom.length];
  }

  writeChrAt(bankIndex, offset, value, isNametable = false) {
    const bankValue = this.characterBanks[bankIndex & 15];
    const ciramAllowed = isNametable || bankIndex >= 8 || this.ciramEnabledForPattern(bankIndex);
    const target = this.resolveChrBank(bankValue, ciramAllowed);
    const index = target.offset + (offset & 0x3ff);
    if (target.type === 'ciram') {
      this.ciram[index & 0x7ff] = value & 0xff;
    } else if (target.type === 'chrRam') {
      this.cartridge.chrRam[index % this.cartridge.chrRam.length] = value & 0xff;
    }
    // CHR-ROM writes are ignored.
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bankIndex = (address >> 10) & 7;
    return this.readChrAt(bankIndex, address & 0x3ff, false);
  }

  ppuWrite(address, value) {
    address &= 0x1fff;
    const bankIndex = (address >> 10) & 7;
    this.writeChrAt(bankIndex, address & 0x3ff, value, false);
  }

  ppuReadNametable(address) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 3;
    return this.readChrAt(8 + page, offset & 0x3ff, true);
  }

  ppuWriteNametable(address, value) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 3;
    this.writeChrAt(8 + page, offset & 0x3ff, value, true);
  }

  // --- IRQ and sound clocking ----------------------------------------------

  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.floor(Number(cycles) || 0));
    for (let i = 0; i < count; i++) {
      // IRQ: 15-bit up-counter, stops at $7FFF.
      if (this.irqEnable && this.irqCounter !== NAMCO163_IRQ_MAX) {
        this.irqCounter = (this.irqCounter + 1) & 0x7fff;
        if (this.irqCounter === NAMCO163_IRQ_MAX) this.irqPending = true;
      }
      // Sound: one channel updated every 15 CPU cycles.
      if (!this.soundDisabled) {
        this.updateCounter++;
        if (this.updateCounter >= NAMCO163_SAMPLE_PERIOD) {
          this.updateCounter = 0;
          this.updateChannel(this.currentChannel);
          this.currentChannel = (this.currentChannel - 1) & 7;
          const firstEnabled = 8 - this.enabledChannelCount();
          if (this.currentChannel < firstEnabled) this.currentChannel = 7;
        }
      }
    }
  }

  enabledChannelCount() {
    return ((this.soundRam[0x7f] >> 4) & 0x07) + 1;
  }

  soundChannelBase(channel) {
    return 0x40 + ((channel & 7) * 8);
  }

  getFrequency(channel) {
    const base = this.soundChannelBase(channel);
    return (
      ((this.soundRam[base + SOUND_FREQ_HIGH_LENGTH] & 0x03) << 16) |
      (this.soundRam[base + SOUND_FREQ_MID] << 8) |
      this.soundRam[base + SOUND_FREQ_LOW]
    );
  }

  getPhase(channel) {
    const base = this.soundChannelBase(channel);
    return (
      (this.soundRam[base + SOUND_PHASE_HIGH] << 16) |
      (this.soundRam[base + SOUND_PHASE_MID] << 8) |
      this.soundRam[base + SOUND_PHASE_LOW]
    );
  }

  getWaveLength(channel) {
    return 256 - (this.soundRam[this.soundChannelBase(channel) + SOUND_FREQ_HIGH_LENGTH] & 0xfc);
  }

  getVolume(channel) {
    return this.soundRam[this.soundChannelBase(channel) + SOUND_VOLUME] & 0x0f;
  }

  updateChannel(channel) {
    const ch = channel & 7;
    const base = this.soundChannelBase(ch);
    const freq = this.getFrequency(ch);
    const phase = this.getPhase(ch);
    const length = this.getWaveLength(ch);
    const offset = this.soundRam[base + SOUND_WAVE_ADDRESS];
    const volume = this.getVolume(ch);
    const phaseMask = length << 16;
    const nextPhase = phaseMask > 0 ? (phase + freq) % phaseMask : 0;
    const samplePosition = (((nextPhase >>> 16) + offset) & 0xff);
    const byte = this.soundRam[(samplePosition >> 1) & 0x7f];
    const sample = (samplePosition & 1) ? (byte >> 4) : (byte & 0x0f);
    this.soundRam[base + SOUND_PHASE_LOW] = nextPhase & 0xff;
    this.soundRam[base + SOUND_PHASE_MID] = (nextPhase >> 8) & 0xff;
    this.soundRam[base + SOUND_PHASE_HIGH] = (nextPhase >> 16) & 0xff;
    this.channelOutput[ch] = (sample - 8) * volume;
    this.lastOutput = this.channelOutput[ch];
  }

  /**
   * Current expansion-audio snapshot (cached arrays, updated on read).
   * See the file header for the exact 0..15 scaling and raw fields.
   */
  get audioMix() {
    const mix = this._mix;
    const count = this.enabledChannelCount();
    mix.namcoEnabled = count;
    const first = 8 - count;
    let rawSum = 0;
    for (let ch = 0; ch < 8; ch++) {
      if (!this.soundDisabled && ch >= first) {
        const raw = this.channelOutput[ch];
        rawSum += raw;
        mix.namcoRaw[ch] = raw;
        const scaled = 8 + raw / 15;
        mix.namco[ch] = scaled < 0 ? 0 : scaled > 15 ? 15 : scaled;
      } else {
        mix.namcoRaw[ch] = 0;
        mix.namco[ch] = 0;
      }
    }
    mix.namcoMix = this.soundDisabled ? 0 : rawSum / count / 15;
    mix.namcoSerial = this.soundDisabled ? 0 : this.lastOutput / 15;
    mix.namcoGain = this.mixGain;
    return mix;
  }

  // --- save states ----------------------------------------------------------

  saveState() {
    return {
      prgBankRegs: Array.from(this.prgBankRegs),
      characterBanks: Array.from(this.characterBanks),
      mirroring: this.mirroring,
      ciram: Array.from(this.ciram),
      ciramEnableLow: this.ciramEnableLow,
      ciramEnableHigh: this.ciramEnableHigh,
      prgRamWriteProtect: this.prgRamWriteProtect,
      irqCounter: this.irqCounter,
      irqEnable: this.irqEnable,
      irqPending: this.irqPending,
      soundRam: Array.from(this.soundRam),
      channelOutput: Array.from(this.channelOutput),
      soundAddress: this.soundAddress,
      soundAutoIncrement: this.soundAutoIncrement,
      soundDisabled: this.soundDisabled,
      updateCounter: this.updateCounter,
      currentChannel: this.currentChannel,
      pin22Direction: this.pin22Direction,
      pin22Input: this.pin22Input,
      pinBits: this.pinBits,
      lastOutput: this.lastOutput,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < 3; i++) this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & 0x3f;
    }
    if (Array.isArray(state.characterBanks)) {
      for (let i = 0; i < 12; i++) this.characterBanks[i] = (state.characterBanks[i] ?? 0) & 0xff;
    }
    if (Array.isArray(state.ciram)) {
      const count = Math.min(state.ciram.length, this.ciram.length);
      for (let i = 0; i < count; i++) this.ciram[i] = state.ciram[i] & 0xff;
    }
    if (Array.isArray(state.soundRam)) {
      const count = Math.min(state.soundRam.length, this.soundRam.length);
      for (let i = 0; i < count; i++) this.soundRam[i] = state.soundRam[i] & 0xff;
    }
    if (Array.isArray(state.channelOutput)) {
      for (let i = 0; i < 8; i++) this.channelOutput[i] = Number(state.channelOutput[i]) || 0;
    }
    this.ciramEnableLow = state.ciramEnableLow ?? true;
    this.ciramEnableHigh = state.ciramEnableHigh ?? true;
    this.prgRamWriteProtect = state.prgRamWriteProtect ?? 0;
    this.irqCounter = (state.irqCounter ?? 0) & 0x7fff;
    this.irqEnable = !!state.irqEnable;
    this.irqPending = !!state.irqPending;
    this.soundAddress = (state.soundAddress ?? 0) & 0x7f;
    this.soundAutoIncrement = !!state.soundAutoIncrement;
    this.soundDisabled = !this.expansionSound || !!state.soundDisabled;
    this.updateCounter = (state.updateCounter ?? 0) % NAMCO163_SAMPLE_PERIOD;
    this.currentChannel = (state.currentChannel ?? 7) & 7;
    this.pin22Direction = state.pin22Direction ?? 0;
    this.pin22Input = (state.pin22Input ?? 0) & 1;
    this.pinBits = state.pinBits ?? 0;
    this.lastOutput = Number.isFinite(state.lastOutput) ? state.lastOutput : 0;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(19, Mapper19);
