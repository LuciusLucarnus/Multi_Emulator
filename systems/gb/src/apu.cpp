#include "polycore/gb/apu.hpp"

#include <cmath>
#include <cstring>

namespace polycore::gb {

namespace {

// Duty patterns indexed by [duty][duty_pos].
constexpr uint8_t kDutyPattern[4][8] = {
    {0, 0, 0, 0, 0, 0, 0, 1},  // 12.5%
    {1, 0, 0, 0, 0, 0, 0, 1},  // 25%
    {1, 0, 0, 0, 0, 1, 1, 1},  // 50%
    {0, 1, 1, 1, 1, 1, 1, 0},  // 75%
};

// Read masks for FF10..FF2F (index = reg - 0x10). A read returns value | mask.
constexpr uint8_t kReadMasks[0x20] = {
    0x80, 0x3F, 0x00, 0xFF, 0xBF, 0xFF,        // NR10..NR14, FF15
    0x3F, 0x00, 0xFF, 0xBF, 0x7F,              // NR21..NR24, NR30
    0xFF, 0x9F, 0xFF, 0xBF, 0xFF,              // NR31..NR34, FF1F
    0xFF, 0x00, 0x00, 0xBF, 0x00, 0x00, 0x70,  // NR41..NR44, NR50, NR51, NR52
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,  // FF27..FF2F
};

constexpr int kNoiseDivisors[8] = {8, 16, 32, 48, 64, 80, 96, 112};

}  // namespace

void APU::SquareChannel::io(StateIO& s) {
    s.value(on);
    s.value(dac);
    s.value(duty_pos);
    s.value(volume);
    s.value(length);
    s.value(timer);
    s.value(env_timer);
    s.value(freq);
    s.value(sweep_enabled);
    s.value(sweep_negate_used);
    s.value(sweep_timer);
    s.value(sweep_shadow);
    s.value(env_period);
    s.value(env_raise);
    s.value(env_stopped);
}

void APU::WaveChannel::io(StateIO& s) {
    s.value(on);
    s.value(dac);
    s.value(pos);
    s.value(sample);
    s.value(length);
    s.value(timer);
    s.value(freq);
}

void APU::NoiseChannel::io(StateIO& s) {
    s.value(on);
    s.value(dac);
    s.value(volume);
    s.value(length);
    s.value(timer);
    s.value(env_timer);
    s.value(lfsr);
    s.value(env_period);
    s.value(env_raise);
    s.value(env_stopped);
}

APU::APU(IrqSink* irq) : irq_(irq) {
    reset();
}

void APU::reset() {
    powered_ = false;
    fs_step_ = 0;
    fs_skip_ = 0;
    div_high_ = false;
    clock_phase_ = 0;
    std::memset(nr_, 0, sizeof(nr_));
    std::memset(wave_ram_, 0, sizeof(wave_ram_));
    ch1_ = SquareChannel();
    ch2_ = SquareChannel();
    ch3_ = WaveChannel();
    ch4_ = NoiseChannel();
    samples_.clear();
    sample_acc_ = 0;
    wave_window_ = 0;
    hpf_cap_l_ = 0;
    hpf_cap_r_ = 0;
    lpf_l_ = 0;
    lpf_r_ = 0;
    lpf_legacy_ = 0;
    clear_dac_state();
}

void APU::apply_post_boot_state() {
    // Register values documented by Pan Docs after the boot ROM hands off at
    // PC=$0100. CH1 is left active with an inaudible 0x7FF frequency; the
    // other channels are off (NR52 reads $F1).
    powered_ = true;
    fs_step_ = 0;
    fs_skip_ = 0;
    clock_phase_ = 0;
    wave_window_ = 0;
    std::memset(nr_, 0, sizeof(nr_));
    nr_[0x00] = 0x00;  // NR10 reads $80
    nr_[0x01] = 0x80;  // NR11 reads $BF (duty 50%)
    nr_[0x02] = 0xF3;  // NR12
    nr_[0x03] = 0xFF;  // NR13 (write-only)
    nr_[0x04] = 0x07;  // NR14 reads $BF
    nr_[0x06] = 0x00;  // NR21 reads $3F
    nr_[0x07] = 0x00;  // NR22
    nr_[0x08] = 0xFF;  // NR23 (write-only)
    nr_[0x09] = 0x07;  // NR24 reads $BF
    nr_[0x0A] = 0x00;  // NR30 reads $7F
    nr_[0x0B] = 0xFF;  // NR31
    nr_[0x0C] = 0x00;  // NR32 reads $9F
    nr_[0x0D] = 0xFF;  // NR33 (write-only)
    nr_[0x0E] = 0x07;  // NR34 reads $BF
    nr_[0x10] = 0xFF;  // NR41 (write-only)
    nr_[0x11] = 0x00;  // NR42
    nr_[0x12] = 0x00;  // NR43
    nr_[0x13] = 0x07;  // NR44 reads $BF
    nr_[0x14] = 0x77;  // NR50
    nr_[0x15] = 0xF3;  // NR51

    ch1_ = SquareChannel();
    ch2_ = SquareChannel();
    ch3_ = WaveChannel();
    ch4_ = NoiseChannel();
    ch1_.on = 1;
    ch1_.dac = 1;
    ch1_.volume = 0x0F;
    ch1_.length = 64;
    ch1_.timer = 4;
    ch1_.env_timer = 3;
    ch1_.env_period = 3;
    ch1_.freq = 0x7FF;
    ch1_.sweep_enabled = 0;
    // Post-boot CH1 is already running: no first-step trigger suppression.
    ch1_.start_suppress = 0;
    ch2_.length = 64;
    ch3_.length = 1;
    ch4_.length = 1;
    ch4_.lfsr = 0x0000;
    samples_.clear();
    sample_acc_ = 0;
    hpf_cap_l_ = 0;
    hpf_cap_r_ = 0;
    lpf_l_ = 0;
    lpf_r_ = 0;
    lpf_legacy_ = 0;
    clear_dac_state();
}

void APU::power_off() {
    powered_ = false;
    std::memset(nr_, 0, sizeof(nr_));
    // DMG: length counters survive power-off and can be written while off.
    // CGB: power-off/on clears the length counters as well.
    const int len1 = ch1_.length;
    const int len2 = ch2_.length;
    const int len3 = ch3_.length;
    const int len4 = ch4_.length;
    ch1_ = SquareChannel();
    ch2_ = SquareChannel();
    ch3_ = WaveChannel();
    ch4_ = NoiseChannel();
    if (!cgb_) {
        ch1_.length = len1;
        ch2_.length = len2;
        ch3_.length = len3;
        ch4_.length = len4;
    }
    wave_window_ = 0;
    lpf_l_ = 0;
    lpf_r_ = 0;
    clear_dac_state();
}

void APU::power_on() {
    powered_ = true;
    lpf_l_ = 0;
    lpf_r_ = 0;
    clear_dac_state();
    clock_phase_ = 0;
    fs_step_ = 0;
    fs_skip_ = 0;
    if (div_high_) {
        // Power-on frame-sequencer quirk, identical on DMG and CGB: when NR52
        // turns the APU on while DIV-APU (bit 4) is high the next 512 Hz
        // sequencer event is skipped. Mesen GbApu.cpp sets
        // _skipFirstEventCounter = bit ? 2 : 0 and decrements before each
        // step (2 -> 1 skip, 1 -> 0 execute); SameBoy apu.c skip_div_event.
        // The pending skip also counts as "odd step" for the extra length
        // clock condition (Mesen ProcessLengthEnableFlag).
        fs_skip_ = 2;
    }
    if (cgb_) {
        ch1_.length = 0;
        ch2_.length = 0;
        ch3_.length = 0;
        ch4_.length = 0;
    }
    ch1_.duty_pos = 0;
    ch2_.duty_pos = 0;
    ch1_.start_suppress = 0;
    ch2_.start_suppress = 0;
    ch3_.sample = 0;
}

uint8_t APU::read(uint8_t reg) const {
    if (reg >= 0x30 && reg <= 0x3F) {
        const uint8_t index = uint8_t(reg - 0x30);
        if (ch3_.on) {
            // CGB: any access maps to the byte CH3 is currently fetching.
            // DMG: access only works in the single-cycle fetch window after a
            // CH3 wave read; otherwise reads return 0xFF.
            if (cgb_) return wave_ram_[ch3_.pos >> 1];
            if (wave_window_ != 0) return wave_ram_[ch3_.pos >> 1];
            return 0xFF;
        }
        return wave_ram_[index];
    }
    if (reg < 0x10 || reg > 0x2F) return 0xFF;
    const uint8_t off = uint8_t(reg - 0x10);
    if (off == 0x16) {  // NR52
        uint8_t v = uint8_t(0x70 | (powered_ ? 0x80 : 0x00));
        if (powered_) {
            if (ch1_.on) v |= 0x01;
            if (ch2_.on) v |= 0x02;
            if (ch3_.on) v |= 0x04;
            if (ch4_.on) v |= 0x08;
        }
        return v;
    }
    return uint8_t(nr_[off] | kReadMasks[off]);
}

uint8_t APU::read_pcm(uint8_t reg) const {
    if (!cgb_ || (reg != 0x76 && reg != 0x77)) return 0xFF;
    auto digital = [this](int index) -> uint8_t {
        if (!powered_ || !channel_enabled(index)) return 0;
        return uint8_t(channel_digital(index) & 0x0F);
    };
    if (reg == 0x76) return uint8_t(digital(0) | (digital(1) << 4));
    return uint8_t(digital(2) | (digital(3) << 4));
}

void APU::write(uint8_t reg, uint8_t value) {
    if (reg >= 0x30 && reg <= 0x3F) {
        const uint8_t index = uint8_t(reg - 0x30);
        if (ch3_.on) {
            if (cgb_ || wave_window_ != 0) wave_ram_[ch3_.pos >> 1] = value;
            return;  // DMG outside the fetch window: writes ignored
        }
        wave_ram_[index] = value;
        return;
    }
    if (reg < 0x10 || reg > 0x2F) return;
    const uint8_t off = uint8_t(reg - 0x10);

    if (off == 0x16) {  // NR52
        const bool power = (value & 0x80) != 0;
        if (power != powered_) {
            if (power) power_on();
            else power_off();
        }
        return;
    }
    if (!powered_) {
        // DMG keeps the (write-only) length counters alive while the APU is off.
        if (!cgb_) {
            if (off == 0x01) ch1_.length = 64 - (value & 0x3F);
            else if (off == 0x06) ch2_.length = 64 - (value & 0x3F);
            else if (off == 0x0B) ch3_.length = 256 - value;
            else if (off == 0x10) ch4_.length = 64 - (value & 0x3F);
        }
        return;
    }

    switch (off) {
        case 0x00: {  // NR10 sweep
            const bool old_negate = (nr_[0] & 0x08) != 0;
            const int old_pace = (nr_[0] >> 4) & 7;
            nr_[0] = uint8_t(value & 0x7F);
            const bool new_negate = (nr_[0] & 0x08) != 0;
            const int new_pace = (nr_[0] >> 4) & 7;
            if (new_pace == 0) {
                // Writing pace 0 disables sweep iterations immediately.
                ch1_.sweep_enabled = 0;
            } else if (old_pace == 0) {
                // The sweep timer is reloaded as soon as pace becomes
                // non-zero again after being zero.
                ch1_.sweep_enabled = 1;
                ch1_.sweep_timer = new_pace;
            }
            if (ch1_.on && old_negate && !new_negate && ch1_.sweep_negate_used) {
                ch1_.on = 0;
                ch1_.sweep_enabled = 0;
            }
            break;
        }
        case 0x01:  // NR11
            nr_[1] = value;
            ch1_.length = 64 - (value & 0x3F);
            break;
        case 0x02: {  // NR12
            const bool old_dac = ch1_.dac != 0;
            const bool new_dac = (value & 0xF8) != 0;
            // Capture the fade start level before a DAC-off write resets the
            // digital output to 0.
            if (!new_dac && old_dac) start_dac_fade(0);
            if (!new_dac) {
                // DAC-off write: output becomes digital 0; envelope fields
                // take the written low bits (the special Mesen rule).
                ch1_.volume = 0;
                ch1_.env_period = uint8_t(value & 7);
                ch1_.env_raise = (value & 8) ? 1 : 0;
            } else if (ch1_.on) {
                // Zombie mode applies while the channel is playing (Pan Docs
                // "while a channel is playing"; SameBoy nrx2_glitch runs only
                // for active channels). Inactive-channel writes only update
                // AUD1ENV; trigger reloads volume/envelope from the register.
                zombie_write(ch1_.volume, ch1_.env_period, ch1_.env_raise,
                             ch1_.env_stopped, value);
            }
            nr_[2] = value;
            ch1_.dac = new_dac ? 1 : 0;
            if (!new_dac) {
                ch1_.on = 0;
            } else if (!old_dac) {
                dac_fade_left_[0] = 0;
            }
            break;
        }
        case 0x03:  // NR13
            nr_[3] = value;
            ch1_.freq = (ch1_.freq & 0x700) | value;
            break;
        case 0x04: {  // NR14
            const bool old_enable = (nr_[4] & 0x40) != 0;
            const bool new_enable = (value & 0x40) != 0;
            const bool trigger = (value & 0x80) != 0;
            nr_[4] = uint8_t(value & 0x47);
            ch1_.freq = (ch1_.freq & 0xFF) | ((value & 0x07) << 8);
            extra_length_clock(ch1_.length, ch1_.on, old_enable, new_enable, trigger);
            if (trigger) trigger_square(ch1_, true);
            break;
        }
        case 0x06:  // NR21
            nr_[6] = value;
            ch2_.length = 64 - (value & 0x3F);
            break;
        case 0x07: {  // NR22
            const bool old_dac = ch2_.dac != 0;
            const bool new_dac = (value & 0xF8) != 0;
            if (!new_dac && old_dac) start_dac_fade(1);
            if (!new_dac) {
                ch2_.volume = 0;
                ch2_.env_period = uint8_t(value & 7);
                ch2_.env_raise = (value & 8) ? 1 : 0;
            } else if (ch2_.on) {
                // Zombie mode only while the channel is active (SameBoy).
                zombie_write(ch2_.volume, ch2_.env_period, ch2_.env_raise,
                             ch2_.env_stopped, value);
            }
            nr_[7] = value;
            ch2_.dac = new_dac ? 1 : 0;
            if (!new_dac) {
                ch2_.on = 0;
            } else if (!old_dac) {
                dac_fade_left_[1] = 0;
            }
            break;
        }
        case 0x08:  // NR23
            nr_[8] = value;
            ch2_.freq = (ch2_.freq & 0x700) | value;
            break;
        case 0x09: {  // NR24
            const bool old_enable = (nr_[9] & 0x40) != 0;
            const bool new_enable = (value & 0x40) != 0;
            const bool trigger = (value & 0x80) != 0;
            nr_[9] = uint8_t(value & 0x47);
            ch2_.freq = (ch2_.freq & 0xFF) | ((value & 0x07) << 8);
            extra_length_clock(ch2_.length, ch2_.on, old_enable, new_enable, trigger);
            if (trigger) trigger_square(ch2_, false);
            break;
        }
        case 0x0A: {  // NR30
            nr_[0x0A] = uint8_t(value & 0x80);
            const bool old_dac = ch3_.dac != 0;
            const bool new_dac = (value & 0x80) != 0;
            ch3_.dac = new_dac ? 1 : 0;
            if (!new_dac) {
                if (old_dac) start_dac_fade(2);
                ch3_.on = 0;
            } else if (!old_dac) {
                dac_fade_left_[2] = 0;
            }
            break;
        }
        case 0x0B:  // NR31
            nr_[0x0B] = value;
            ch3_.length = 256 - value;
            break;
        case 0x0C:  // NR32
            nr_[0x0C] = uint8_t(value & 0x60);
            break;
        case 0x0D:  // NR33
            nr_[0x0D] = value;
            ch3_.freq = (ch3_.freq & 0x700) | value;
            break;
        case 0x0E: {  // NR34
            const bool old_enable = (nr_[0x0E] & 0x40) != 0;
            const bool new_enable = (value & 0x40) != 0;
            const bool trigger = (value & 0x80) != 0;
            nr_[0x0E] = uint8_t(value & 0x47);
            ch3_.freq = (ch3_.freq & 0xFF) | ((value & 0x07) << 8);
            extra_length_clock(ch3_.length, ch3_.on, old_enable, new_enable, trigger);
            if (trigger) trigger_wave();
            break;
        }
        case 0x10:  // NR41
            nr_[0x10] = uint8_t(value & 0x3F);
            ch4_.length = 64 - (value & 0x3F);
            break;
        case 0x11: {  // NR42
            const bool old_dac = ch4_.dac != 0;
            const bool new_dac = (value & 0xF8) != 0;
            if (!new_dac && old_dac) start_dac_fade(3);
            if (!new_dac) {
                ch4_.volume = 0;
                ch4_.env_period = uint8_t(value & 7);
                ch4_.env_raise = (value & 8) ? 1 : 0;
            } else if (ch4_.on) {
                // Zombie mode only while the channel is active (SameBoy).
                zombie_write(ch4_.volume, ch4_.env_period, ch4_.env_raise,
                             ch4_.env_stopped, value);
            }
            nr_[0x11] = value;
            ch4_.dac = new_dac ? 1 : 0;
            if (!new_dac) {
                ch4_.on = 0;
            } else if (!old_dac) {
                dac_fade_left_[3] = 0;
            }
            break;
        }
        case 0x12:  // NR43
            nr_[0x12] = value;
            break;
        case 0x13: {  // NR44
            const bool old_enable = (nr_[0x13] & 0x40) != 0;
            const bool new_enable = (value & 0x40) != 0;
            const bool trigger = (value & 0x80) != 0;
            nr_[0x13] = uint8_t(value & 0x47);
            extra_length_clock(ch4_.length, ch4_.on, old_enable, new_enable, trigger);
            if (trigger) trigger_noise();
            break;
        }
        case 0x14:  // NR50
            nr_[0x14] = value;
            break;
        case 0x15:  // NR51
            nr_[0x15] = value;
            break;
        default:
            break;
    }
}

void APU::extra_length_clock(int& length, uint8_t& on, bool old_enable, bool new_enable,
                             bool trigger) {
    // Enabling the length counter on NRx4 clocks it once immediately if the
    // next frame-sequencer step is not a length step (extra length clock).
    // A pending power-on skip also counts as an odd step (Mesen
    // ProcessLengthEnableFlag: ((step & 1) == 1) || _skipFirstEventCounter).
    if (!old_enable && new_enable && ((fs_step_ & 1) || fs_skip_ != 0) && length > 0) {
        --length;
        if (length == 0 && !trigger) on = 0;
    }
}

void APU::trigger_length(int& length, int max_length, uint8_t nrx4_offset) {
    if (length != 0) return;
    length = max_length;
    // Extra length clock quirk: if length is enabled and the next sequencer
    // step does not clock length (odd step or pending power-on skip), the
    // reloaded counter is one shorter (Mesen ProcessLengthEnableFlag).
    if ((nr_[nrx4_offset] & 0x40) && ((fs_step_ & 1) || fs_skip_ != 0)) --length;
}

void APU::zombie_write(uint8_t& volume, uint8_t& env_period, uint8_t& env_raise,
                       uint8_t& env_stopped, uint8_t value) {
    // Zombie envelope write (Pan Docs "while a channel is playing", SameBoy
    // nrx2_glitch runs only for active channels; round 41 gates the call in
    // the NR12/NR22/NR42 handlers). The active-channel transformation follows
    // Mesen GbEnvelope::WriteRegister (Core/Gameboy/APU/GbEnvelope.h):
    //   period = value & 7; raise = value & 8 != 0;
    //   if ((value & 0xF8) == 0): Enabled = false; Output = 0;  // no arithmetic
    //   else: direction-change volume transformation, then period-0 step
    //   EnvPeriod/EnvRaiseVolume are always updated; EnvTimer is untouched.
    const bool raise = (value & 0x08) != 0;
    const uint8_t period = uint8_t(value & 0x07);
    if ((value & 0xF8) == 0) {
        // Mesen's special DAC-off case: output volume becomes 0 without the
        // usual direction-change arithmetic, but the envelope fields update.
        volume = 0;
        env_period = period;
        env_raise = raise ? 1 : 0;
        return;
    }
    bool prevent = false;
    if (raise != (env_raise != 0)) {
        if (raise) {
            if (!env_stopped && env_period == 0) volume = uint8_t(volume ^ 0x0F);
            else volume = uint8_t((14 - int(volume)) & 0x0F);
            prevent = true;
        } else {
            volume = uint8_t((16 - int(volume)) & 0x0F);
        }
    }
    if (!env_stopped && !prevent && env_period == 0 && (period != 0 || raise)) {
        volume = uint8_t((int(volume) + (raise ? 1 : -1)) & 0x0F);
    }
    env_period = period;
    env_raise = raise ? 1 : 0;
}

void APU::trigger_square(SquareChannel& ch, bool is_ch1) {
    const uint8_t env = nr_[is_ch1 ? 0x02 : 0x07];
    const bool was_active = ch.on != 0;
    trigger_length(ch.length, 64, is_ch1 ? 0x04 : 0x09);
    // Hardware quirk: triggering CH1/CH2 does not modify the low two bits
    // of the frequency timer and does not reset the duty step position.
    // Triggering from the inactive state adds a startup delay and suppresses
    // output for the first step; retriggering an active channel starts 4
    // T-cycles earlier. Both SameBoy (apu.c: delay = 6 +/- lf_div 2-MHz ticks,
    // net +10/+8 or +6/+4 T-cycles) and Mesen (GbSquareChannel.cpp: +8/+10,
    // active -4) make the delay depend on the free-running 1 MHz APU phase
    // bit, NOT on DIV bits 5-7 or the frame-sequencer step. That phase bit is
    // modelled by clock_phase_ (bit 1); phase 0 gives the round-28 values
    // (+10/+6) and phase 1 gives +8/+4. In single speed every CPU write lands
    // on phase 0; in double speed the phase alternates per M-cycle. Sources:
    // Pan Docs (Audio Details: low two timer bits not modified), SameBoy
    // Core/apu.c, MesenCE GbSquareChannel.cpp, SameSuite channel_1_delay /
    // channel_1_restart. Which phase a single-speed write hits is not
    // documented; phase 0 at power-on is this core's convention.
    const uint16_t base = uint16_t(((2048 - ch.freq) * 4) | (ch.timer & 3));
    const uint16_t delay = uint16_t((was_active ? 6 : 10) - (pulse_phase_bit() ? 2 : 0));
    ch.timer = uint16_t(base + delay);
    ch.volume = uint8_t((env >> 4) & 0x0F);
    ch.env_timer = (env & 0x07) ? (env & 0x07) : 8;
    // If the next frame-sequencer step clocks the envelope, the timer is
    // reloaded one greater than usual.
    if (fs_step_ == 7) ++ch.env_timer;
    ch.env_period = uint8_t(env & 0x07);
    ch.env_raise = (env & 0x08) ? 1 : 0;
    ch.env_stopped = 0;
    ch.on = ch.dac;
    ch.start_suppress = (ch.on && !was_active) ? 1 : 0;
    if (is_ch1) {
        const uint8_t sweep = nr_[0x00];
        const int pace = (sweep >> 4) & 7;
        const int step = sweep & 7;
        ch.sweep_shadow = ch.freq;
        ch.sweep_timer = pace ? pace : 8;
        ch.sweep_enabled = (pace != 0 || step != 0) ? 1 : 0;
        ch.sweep_negate_used = 0;
        if (step != 0) sweep_calculate();
    }
}

void APU::sweep_calculate() {
    const uint8_t sweep = nr_[0x00];
    const int step = sweep & 7;
    const bool negate = (sweep & 0x08) != 0;
    const int delta = ch1_.sweep_shadow >> step;
    int new_freq;
    if (negate) {
        ch1_.sweep_negate_used = 1;
        new_freq = ch1_.sweep_shadow - delta;
    } else {
        new_freq = ch1_.sweep_shadow + delta;
    }
    // Overflow check always runs, even with individual step 0. With step 0
    // the new frequency is discarded (not written back) when it fits; only
    // the overflow check has an effect.
    if (new_freq > 2047) {
        ch1_.on = 0;
        ch1_.sweep_enabled = 0;
        return;
    }
    if (step == 0) return;
    if (new_freq < 0) new_freq = 0;
    ch1_.sweep_shadow = new_freq;
    ch1_.freq = new_freq;
    nr_[3] = uint8_t(new_freq & 0xFF);
    nr_[4] = uint8_t((nr_[4] & ~0x07) | ((new_freq >> 8) & 0x07));
    // Immediate second overflow check using the new shadow value; its result
    // is not written back.
    const int delta2 = new_freq >> step;
    const int next = negate ? new_freq - delta2 : new_freq + delta2;
    if (next > 2047) {
        ch1_.on = 0;
        ch1_.sweep_enabled = 0;
    }
}

void APU::trigger_wave() {
    // DMG quirk: retriggering CH3 while it is about to fetch a wave byte
    // corrupts the first four bytes of wave RAM. The source byte is the byte
    // the channel is about to read (next sample's byte, SameBoy offset
    // ((index + 1) >> 1) & 0xF; Pan Docs "about to read a byte"). If that
    // byte is in 0..3 only byte 0 is overwritten with it; otherwise bytes 0..3
    // receive the aligned group (4-7, 8-11 or 12-15) of that byte.
    if (!cgb_ && ch3_.on && ch3_.timer <= 2) {
        const int idx = ((ch3_.pos + 1) >> 1) & 15;
        const int base = idx & ~3;
        if (base == 0) {
            wave_ram_[0] = wave_ram_[idx];
        } else {
            for (int i = 0; i < 4; ++i) wave_ram_[i] = wave_ram_[base + i];
        }
    }
    trigger_length(ch3_.length, 256, 0x0E);
    // Playback delay: the last sample buffer keeps playing for one sample
    // period plus 6 base clocks before the first fetch (sample index 1).
    ch3_.timer = (2048 - ch3_.freq) * 2 + kWaveTriggerDelay;
    ch3_.pos = 0;
    ch3_.on = ch3_.dac;
    wave_window_ = 0;
    // The sample buffer is NOT refreshed on trigger: the last sample ever
    // read keeps playing until the next timer expiry (cleared on power-on).
}

void APU::trigger_noise() {
    trigger_length(ch4_.length, 64, 0x13);
    const uint8_t env = nr_[0x11];
    const uint8_t poly = nr_[0x12];
    ch4_.timer = kNoiseDivisors[poly & 7] << ((poly >> 4) & 0x0F);
    ch4_.lfsr = 0x0000;  // hardware resets the LFSR to all zeros on trigger
    ch4_.on = ch4_.dac;
    ch4_.volume = uint8_t((env >> 4) & 0x0F);
    ch4_.env_timer = (env & 0x07) ? (env & 0x07) : 8;
    if (fs_step_ == 7) ++ch4_.env_timer;
    ch4_.env_period = uint8_t(env & 0x07);
    ch4_.env_raise = (env & 0x08) ? 1 : 0;
    ch4_.env_stopped = 0;
}

void APU::clock_frame_sequencer() {
    // The 512 Hz DIV-APU clock keeps feeding the frame sequencer while the
    // APU is powered off; the sequencer phase advances, but no channel unit
    // is clocked (DMG length counters are not clocked while off). Powering
    // on resets the sequencer phase as documented (with the DIV-APU bit quirk).
    // Mesen GbApu.cpp ClockFrameSequencer:
    //   if (_skipFirstEventCounter && --_skipFirstEventCounter) return;
    // so a value of 2 skips one event (2->1) and the following event runs
    // (1->0). SameBoy apu.c uses skip_div_event the same way.
    if (fs_skip_ && --fs_skip_) return;
    const int step = fs_step_;
    fs_step_ = uint8_t((fs_step_ + 1) & 7);
    if (!powered_) return;
    if ((step & 1) == 0) clock_lengths();       // steps 0, 2, 4, 6
    if (step == 2 || step == 6) clock_sweep();  // steps 2, 6
    if (step == 7) clock_envelopes();           // step 7
}

void APU::clock_lengths() {
    if ((nr_[0x04] & 0x40) && ch1_.length > 0) {
        if (--ch1_.length == 0) ch1_.on = 0;
    }
    if ((nr_[0x09] & 0x40) && ch2_.length > 0) {
        if (--ch2_.length == 0) ch2_.on = 0;
    }
    if ((nr_[0x0E] & 0x40) && ch3_.length > 0) {
        if (--ch3_.length == 0) ch3_.on = 0;
    }
    if ((nr_[0x13] & 0x40) && ch4_.length > 0) {
        if (--ch4_.length == 0) ch4_.on = 0;
    }
}

void APU::clock_sweep() {
    if (!ch1_.sweep_enabled) return;
    if (--ch1_.sweep_timer > 0) return;
    const int pace = (nr_[0x00] >> 4) & 7;
    ch1_.sweep_timer = pace ? pace : 8;
    if (pace != 0 && ch1_.on) sweep_calculate();
}

void APU::clock_envelope(uint8_t& volume, int& env_timer, uint8_t env_period,
                         uint8_t env_raise, uint8_t& env_stopped) {
    // Envelope timers treat period 0 as 8 (they keep counting) but never
    // change the volume. Reaching 0 when decreasing or 15 when increasing
    // stops the envelope until the next trigger (the channel stays enabled).
    if (env_stopped) return;
    if (env_timer > 0) --env_timer;
    if (env_timer > 0) return;
    if (env_period == 0) {
        env_timer = 8;
        return;
    }
    env_timer = env_period;
    if (env_raise) {
        if (volume < 15) volume = uint8_t(volume + 1);
        if (volume == 15) env_stopped = 1;
    } else {
        if (volume > 0) volume = uint8_t(volume - 1);
        if (volume == 0) env_stopped = 1;
    }
}

void APU::clock_envelopes() {
    if (ch1_.on) clock_envelope(ch1_.volume, ch1_.env_timer, ch1_.env_period,
                                ch1_.env_raise, ch1_.env_stopped);
    if (ch2_.on) clock_envelope(ch2_.volume, ch2_.env_timer, ch2_.env_period,
                                ch2_.env_raise, ch2_.env_stopped);
    if (ch4_.on) clock_envelope(ch4_.volume, ch4_.env_timer, ch4_.env_period,
                                ch4_.env_raise, ch4_.env_stopped);
    // CH3 has no envelope register (only the fixed NR32 output levels).
}

void APU::clock_square(SquareChannel& ch) {
    if (!ch.on) return;
    if (--ch.timer > 0) return;
    ch.timer += (2048 - ch.freq) * 4;
    ch.duty_pos = uint8_t((ch.duty_pos + 1) & 7);
    ch.start_suppress = 0;
}

void APU::clock_wave() {
    if (!ch3_.on) return;
    if (--ch3_.timer > 0) return;
    ch3_.timer += (2048 - ch3_.freq) * 2;
    ch3_.pos = uint8_t((ch3_.pos + 1) & 31);
    const uint8_t byte = wave_ram_[ch3_.pos >> 1];
    ch3_.sample = uint8_t((ch3_.pos & 1) == 0 ? (byte >> 4) : (byte & 0x0F));
    if (!cgb_) wave_window_ = 2;  // open the DMG wave RAM access window
}

void APU::clock_noise() {
    if (!ch4_.on) return;
    if (--ch4_.timer > 0) return;
    const uint8_t poly = nr_[0x12];
    const int shift = (poly >> 4) & 0x0F;
    ch4_.timer += kNoiseDivisors[poly & 7] << shift;
    if (shift >= 14) return;  // LFSR stops for shift 14/15
    uint16_t lfsr = ch4_.lfsr;
    const uint16_t feedback = uint16_t((((lfsr & 1) ^ ((lfsr >> 1) & 1)) ^ 1) & 1);
    lfsr = uint16_t((lfsr >> 1) | (feedback << 14));
    if (poly & 0x08) {  // 7-bit mode: bit 6 receives the feedback too
        lfsr = uint16_t((lfsr & ~0x0040u) | (feedback << 6));
    }
    ch4_.lfsr = lfsr;
}

bool APU::channel_enabled(int index) const {
    switch (index) {
        case 0: return ch1_.on != 0;
        case 1: return ch2_.on != 0;
        case 2: return ch3_.on != 0;
        case 3: return ch4_.on != 0;
        default: return false;
    }
}

uint8_t APU::wave_digital() const {
    const uint8_t code = uint8_t((nr_[0x0C] >> 5) & 3);
    switch (code) {
        case 1: return ch3_.sample;
        case 2: return uint8_t(ch3_.sample >> 1);
        case 3: return uint8_t(ch3_.sample >> 2);
        default: return 0;
    }
}

uint8_t APU::channel_digital(int index) const {
    // A disabled channel outputs digital 0 into its (still enabled) DAC; this
    // also applies to the CGB PCM taps. An inactive DAC is gated by power and
    // channel state, so introspection here matches the mixer/PCM path.
    if (!powered_ || !channel_enabled(index)) return 0;
    switch (index) {
        case 0: {
            // PCM12 reads the duty generator's digital output; the analog
            // first-step suppression applies in the mixer path (existing
            // round-26 300-frame audio hash keeps this model convention).
            const uint8_t duty = uint8_t((nr_[0x01] >> 6) & 3);
            return kDutyPattern[duty][ch1_.duty_pos] ? ch1_.volume : 0;
        }
        case 1: {
            const uint8_t duty = uint8_t((nr_[0x06] >> 6) & 3);
            return kDutyPattern[duty][ch2_.duty_pos] ? ch2_.volume : 0;
        }
        case 2:
            return wave_digital();
        case 3:
            // Pan Docs: if the bit shifted out is a 0 the channel emits 0,
            // otherwise it emits the current volume (bit 0 is not inverted).
            return (ch4_.lfsr & 1) ? ch4_.volume : 0;
        default:
            return 0;
    }
}

uint8_t APU::analog_digital(int index) const {
    // Mixer-side digital output, including the pulse first-step suppression
    // and the CH3 NR32 shift. Used to capture the true analog level when a
    // DAC is switched off, so the fade starts without a phase/click jump.
    if (!powered_ || !channel_enabled(index)) return 0;
    switch (index) {
        case 0: {
            const uint8_t duty = uint8_t((nr_[0x01] >> 6) & 3);
            return (!ch1_.start_suppress && kDutyPattern[duty][ch1_.duty_pos])
                       ? ch1_.volume : 0;
        }
        case 1: {
            const uint8_t duty = uint8_t((nr_[0x06] >> 6) & 3);
            return (!ch2_.start_suppress && kDutyPattern[duty][ch2_.duty_pos])
                       ? ch2_.volume : 0;
        }
        case 2:
            return wave_digital();
        case 3:
            return (ch4_.lfsr & 1) ? ch4_.volume : 0;
        default:
            return 0;
    }
}

void APU::clear_dac_state() {
    for (int i = 0; i < 4; ++i) {
        dac_level_q_[i] = 0;
        dac_fade_start_q_[i] = 0;
        dac_fade_left_[i] = 0;
    }
}

void APU::start_dac_fade(int index) {
    // Capture the channel's current analog output (digital 0..15 maps to
    // +15..-15, negative slope) and ramp it to analog 0 (digital 7.5) in a
    // short linear DAC-off fade instead of cutting it off at once. Use the
    // mixer-side value (not the PCM tap) so a pending first-step suppression
    // or CH3 level shift is respected.
    const int digital = int(analog_digital(index));
    const int32_t analog = 15 - 2 * digital;
    dac_level_q_[index] = analog << 16;
    dac_fade_start_q_[index] = analog << 16;
    dac_fade_left_[index] = uint16_t(kDacFadeCycles);
}

void APU::tick(int base_cycles) {
    if (base_cycles <= 0) return;
    // All register and power state is fixed for the duration of this call
    // (writes happen at M-cycle boundaries), so the pan/volume controls and
    // duty tables can be loaded once instead of once per T-cycle.
    const bool powered = powered_;
    const uint8_t pan = nr_[0x15];
    const uint8_t nr50 = nr_[0x14];
    const int vol_l = ((nr50 >> 4) & 7) + 1;
    const int vol_r = (nr50 & 7) + 1;
    const bool vin_l = (nr50 & 0x80) != 0;
    const bool vin_r = (nr50 & 0x08) != 0;
    const uint8_t* duty1 = kDutyPattern[(nr_[0x01] >> 6) & 3];
    const uint8_t* duty2 = kDutyPattern[(nr_[0x06] >> 6) & 3];
    const uint8_t wave_code = uint8_t((nr_[0x0C] >> 5) & 3);
    constexpr double kFullScale = 32767.0;
    constexpr double kDenom = 4.0 * 15.0 * 8.0;
    // High-pass coefficient per 4.194304 MHz base cycle in Q24: DMG 0.999958,
    // MGB/CGB 0.998943 (Pan Docs; the CGB HPF is more aggressive).
    const int64_t kHpfCoeff = cgb_ ? 16759482 : 16776511;

    for (int i = 0; i < base_cycles; ++i) {
        if (powered) {
            clock_square(ch1_);
            clock_square(ch2_);
            clock_wave();
            clock_noise();
        }
        int64_t l_q = 0;
        int64_t r_q = 0;
        bool dac_on = false;
        if (powered) {
            int32_t analog_q[4] = {0, 0, 0, 0};
            // Each enabled DAC is always in the mixer; an inactive channel
            // emits digital 0 (analog +15) until the HPF removes the DC.
            if (ch1_.dac) {
                const int32_t digital = ch1_.on ? ((!ch1_.start_suppress && duty1[ch1_.duty_pos]) ? ch1_.volume : 0) : 0;
                analog_q[0] = (15 - 2 * digital) << 16;
                dac_level_q_[0] = analog_q[0];
                dac_on = true;
            } else if (dac_fade_left_[0] > 0) {
                const uint16_t left = --dac_fade_left_[0];
                analog_q[0] = left ? int32_t((int64_t(dac_fade_start_q_[0]) * left) / kDacFadeCycles) : 0;
                dac_level_q_[0] = analog_q[0];
                dac_on = true;
            }
            if (ch2_.dac) {
                const int32_t digital = ch2_.on ? ((!ch2_.start_suppress && duty2[ch2_.duty_pos]) ? ch2_.volume : 0) : 0;
                analog_q[1] = (15 - 2 * digital) << 16;
                dac_level_q_[1] = analog_q[1];
                dac_on = true;
            } else if (dac_fade_left_[1] > 0) {
                const uint16_t left = --dac_fade_left_[1];
                analog_q[1] = left ? int32_t((int64_t(dac_fade_start_q_[1]) * left) / kDacFadeCycles) : 0;
                dac_level_q_[1] = analog_q[1];
                dac_on = true;
            }
            if (ch3_.dac) {
                const int digital = ch3_.on ? (wave_code == 1 ? ch3_.sample
                                    : wave_code == 2 ? (ch3_.sample >> 1)
                                    : wave_code == 3 ? (ch3_.sample >> 2) : 0) : 0;
                analog_q[2] = (15 - 2 * digital) << 16;
                dac_level_q_[2] = analog_q[2];
                dac_on = true;
            } else if (dac_fade_left_[2] > 0) {
                const uint16_t left = --dac_fade_left_[2];
                analog_q[2] = left ? int32_t((int64_t(dac_fade_start_q_[2]) * left) / kDacFadeCycles) : 0;
                dac_level_q_[2] = analog_q[2];
                dac_on = true;
            }
            if (ch4_.dac) {
                const int32_t digital = ch4_.on ? int32_t((ch4_.lfsr & 1) ? ch4_.volume : 0) : 0;
                analog_q[3] = (15 - 2 * digital) << 16;
                dac_level_q_[3] = analog_q[3];
                dac_on = true;
            } else if (dac_fade_left_[3] > 0) {
                const uint16_t left = --dac_fade_left_[3];
                analog_q[3] = left ? int32_t((int64_t(dac_fade_start_q_[3]) * left) / kDacFadeCycles) : 0;
                dac_level_q_[3] = analog_q[3];
                dac_on = true;
            }
            for (int ch = 0; ch < 4; ++ch) {
                if (pan & (0x10u << ch)) l_q += analog_q[ch];
                if (pan & (0x01u << ch)) r_q += analog_q[ch];
            }
            // VIN is mixed in before the master volume control.
            if (vin_l) l_q += int64_t(vin_level_) << 16;
            if (vin_r) r_q += int64_t(vin_level_) << 16;
            l_q *= vol_l;
            r_q *= vol_r;
        }
        int64_t out_l_q = 0;
        int64_t out_r_q = 0;
        if (dac_on) {
            // Pan Docs high-pass filter, once per base cycle:
            //   out = in - capacitor; capacitor = in - out * coeff
            // The capacitor and output are kept in Q16 mixer units.
            const int64_t in_l = l_q;
            const int64_t in_r = r_q;
            out_l_q = in_l - hpf_cap_l_;
            out_r_q = in_r - hpf_cap_r_;
            hpf_cap_l_ = in_l - ((out_l_q * kHpfCoeff) >> 24);
            hpf_cap_r_ = in_r - ((out_r_q * kHpfCoeff) >> 24);
        }
        // Analog output chain per base cycle: DAC code (with the model's
        // DC offset/span, normalized here as +15..-15 around mid-supply) ->
        // VIN adder -> master volume -> Pan Docs HPF -> analog low-pass.
        // The DC offset (2.2 V DMG / 2.33 V CGB) is blocked by the series
        // capacitor/HPF; the settled model therefore filters the deviation
        // from mid-supply. The LPF is a real first-order RC pole, not an
        // ideal/brick-wall or box anti-alias filter:
        //   y += alpha * (x - y), alpha = 1 - exp(-2*pi*fc/base_clock)
        // in Q24. DMG fc=33 kHz -> alpha=0.048232910 -> 809214;
        // CGB fc=24 kHz -> alpha=0.035314054 -> 592472.
        // See apu.hpp for the cutoff sources and their uncertainty.
        if (dac_on) {
            const int64_t alpha = cgb_ ? 592472 : 809214;
            lpf_l_ += (((out_l_q - lpf_l_) * alpha) + (int64_t(1) << 23)) >> 24;
            lpf_r_ += (((out_r_q - lpf_r_) * alpha) + (int64_t(1) << 23)) >> 24;
        } else {
            // All DACs off: the output amplifier is disconnected and both the
            // HPF capacitor and the LPF state sit at 0 (silence).
            lpf_l_ = 0;
            lpf_r_ = 0;
        }
        if (wave_window_ != 0 && powered) --wave_window_;

        sample_acc_ += uint32_t(kSampleRate);
        while (sample_acc_ >= uint32_t(kBaseClock)) {
            sample_acc_ -= uint32_t(kBaseClock);
            // Sample the continuous-time LPF output at the 44.1 kHz cadence
            // (kept exactly by sample_acc_). No box averaging is applied.
            const double value_l = double(lpf_l_) / 65536.0;
            const double value_r = double(lpf_r_) / 65536.0;
            int32_t out_l = int32_t(std::llround(value_l * kFullScale / kDenom));
            int32_t out_r = int32_t(std::llround(value_r * kFullScale / kDenom));
            if (out_l > 32767) out_l = 32767;
            if (out_l < -32768) out_l = -32768;
            if (out_r > 32767) out_r = 32767;
            if (out_r < -32768) out_r = -32768;
            samples_.push_back(int16_t(out_l));
            samples_.push_back(int16_t(out_r));
        }
    }
    // The 1 MHz APU phase bit only matters at register writes (which happen
    // at M-cycle boundaries outside this loop), so advance the 2-bit counter
    // once per tick instead of once per base cycle: identical result, no
    // per-cycle store in the hot loop.
    clock_phase_ = uint8_t((clock_phase_ + base_cycles) & 3);
}

void APU::serialize(StateIO& s) { serialize_impl(s, true); }

void APU::serialize_round28(StateIO& s) {
    s.value(ch1_.start_suppress);
    s.value(ch2_.start_suppress);
}

void APU::reset_round28_state() {
    ch1_.start_suppress = 0;
    ch2_.start_suppress = 0;
}

void APU::serialize_round29(StateIO& s) {
    s.value(clock_phase_);
}

void APU::reset_round29_state() {
    clock_phase_ = 0;
}

void APU::serialize_round12_v5(StateIO& s) { serialize_impl(s, false); }

void APU::serialize_impl(StateIO& s, bool include_dac_fade) {
    s.boolean(powered_);
    s.value(fs_step_);
    s.value(fs_skip_);
    s.array(nr_);
    s.array(wave_ram_);
    s.value(wave_window_);
    s.value(vin_level_);
    s.value(hpf_cap_l_);
    s.value(hpf_cap_r_);
    ch1_.io(s);
    ch2_.io(s);
    ch3_.io(s);
    ch4_.io(s);
    s.value(sample_acc_);
    // Binary-compatible v5 slots (formerly box-filter sums). Old v5 states
    // have a nonzero sum_cycles marker; their box filter is gone, so the new
    // LPF starts from zero when such a state is loaded.
    if (!s.reading()) lpf_legacy_ = 0;
    s.value(lpf_l_);
    s.value(lpf_r_);
    s.value(lpf_legacy_);
    if (s.reading() && lpf_legacy_ != 0) {
        lpf_l_ = 0;
        lpf_r_ = 0;
        lpf_legacy_ = 0;
    }
    if (include_dac_fade) {
        s.array(dac_level_q_);
        s.array(dac_fade_start_q_);
        s.array(dac_fade_left_);
    } else if (s.reading()) {
        // Round-12 states had no DAC fade: start with an idle analog state.
        clear_dac_state();
    }
    // Pending output samples are part of the state: after loading, the
    // audio queue is immediately identical (no silence gap, no loss).
    uint32_t count = static_cast<uint32_t>(samples_.size());
    s.value(count);
    if (!s.ok()) {
        if (s.reading()) samples_.clear();
        return;
    }
    if (s.reading()) {
        if (count > (1u << 20)) {
            s.fail();
            samples_.clear();
            return;
        }
        samples_.resize(count);
    }
    if (count > 0) s.raw(samples_.data(), count * sizeof(int16_t));
    if (s.reading() && !s.ok()) samples_.clear();
}

void APU::deserialize_legacy(StateIO& s, int layout) {
    s.boolean(powered_);
    s.value(fs_step_);
    if (layout == 1) {
        fs_skip_ = 0;
    } else {
        s.value(fs_skip_);
    }
    s.array(nr_);
    s.array(wave_ram_);
    if (layout == 32 || layout == 33 || layout == 4) {
        s.value(wave_window_);
        s.value(vin_level_);
        s.value(hpf_cap_l_);
        s.value(hpf_cap_r_);
    } else {
        wave_window_ = 0;
        vin_level_ = 0;
        hpf_cap_l_ = 0;
        hpf_cap_r_ = 0;
    }
    s.value(ch1_.on);
    s.value(ch1_.dac);
    s.value(ch1_.duty_pos);
    s.value(ch1_.volume);
    s.value(ch1_.length);
    s.value(ch1_.timer);
    s.value(ch1_.env_timer);
    s.value(ch1_.freq);
    s.value(ch1_.sweep_enabled);
    s.value(ch1_.sweep_negate_used);
    s.value(ch1_.sweep_timer);
    s.value(ch1_.sweep_shadow);
    if (layout != 1) {
        s.value(ch1_.env_period);
        s.value(ch1_.env_raise);
        s.value(ch1_.env_stopped);
    } else {
        ch1_.env_period = 0;
        ch1_.env_raise = 0;
        ch1_.env_stopped = 0;
    }
    s.value(ch2_.on);
    s.value(ch2_.dac);
    s.value(ch2_.duty_pos);
    s.value(ch2_.volume);
    s.value(ch2_.length);
    s.value(ch2_.timer);
    s.value(ch2_.env_timer);
    s.value(ch2_.freq);
    s.value(ch2_.sweep_enabled);
    s.value(ch2_.sweep_negate_used);
    s.value(ch2_.sweep_timer);
    s.value(ch2_.sweep_shadow);
    if (layout != 1) {
        s.value(ch2_.env_period);
        s.value(ch2_.env_raise);
        s.value(ch2_.env_stopped);
    } else {
        ch2_.env_period = 0;
        ch2_.env_raise = 0;
        ch2_.env_stopped = 0;
    }
    s.value(ch3_.on);
    s.value(ch3_.dac);
    s.value(ch3_.pos);
    s.value(ch3_.sample);
    s.value(ch3_.length);
    s.value(ch3_.timer);
    s.value(ch3_.freq);
    s.value(ch4_.on);
    s.value(ch4_.dac);
    s.value(ch4_.volume);
    s.value(ch4_.length);
    s.value(ch4_.timer);
    s.value(ch4_.env_timer);
    s.value(ch4_.lfsr);
    if (layout != 1) {
        s.value(ch4_.env_period);
        s.value(ch4_.env_raise);
        s.value(ch4_.env_stopped);
    } else {
        ch4_.env_period = 0;
        ch4_.env_raise = 0;
        ch4_.env_stopped = 0;
    }
    clear_dac_state();  // legacy layouts have no DAC-off fade state
    s.value(sample_acc_);
    s.value(lpf_l_);
    s.value(lpf_r_);
    s.value(lpf_legacy_);
    lpf_l_ = 0;
    lpf_r_ = 0;
    lpf_legacy_ = 0;
    if (layout == 1) {
        samples_.clear();
        return;
    }
    uint32_t count = 0;
    s.value(count);
    if (!s.ok()) {
        samples_.clear();
        return;
    }
    if (count > (1u << 20)) {
        s.fail();
        samples_.clear();
        return;
    }
    samples_.resize(count);
    if (count > 0) s.raw(samples_.data(), count * sizeof(int16_t));
    if (s.reading() && !s.ok()) samples_.clear();
}

}  // namespace polycore::gb
