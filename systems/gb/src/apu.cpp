#include "polycore/gb/apu.hpp"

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
    0x80, 0x3F, 0x00, 0xFF, 0xB8, 0xFF,        // NR10..NR14, FF15
    0x3F, 0x00, 0xFF, 0xB8, 0x7F,              // NR21..NR24, NR30
    0xFF, 0x9F, 0xFF, 0xB8, 0xFF,              // NR31..NR34, FF1F
    0xFF, 0x00, 0x00, 0xB8, 0x00, 0x00, 0x70,  // NR41..NR44, NR50, NR51, NR52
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
}

APU::APU(IrqSink* irq) : irq_(irq) {
    reset();
}

void APU::reset() {
    powered_ = false;
    fs_step_ = 0;
    std::memset(nr_, 0, sizeof(nr_));
    std::memset(wave_ram_, 0, sizeof(wave_ram_));
    ch1_ = SquareChannel();
    ch2_ = SquareChannel();
    ch3_ = WaveChannel();
    ch4_ = NoiseChannel();
    samples_.clear();
    sample_acc_ = 0;
    sum_left_ = 0;
    sum_right_ = 0;
    sum_cycles_ = 0;
}

void APU::power_off() {
    powered_ = false;
    std::memset(nr_, 0, sizeof(nr_));
    ch1_ = SquareChannel();
    ch2_ = SquareChannel();
    ch3_ = WaveChannel();
    ch4_ = NoiseChannel();
}

void APU::power_on() {
    powered_ = true;
    fs_step_ = 0;
    ch1_.duty_pos = 0;
    ch2_.duty_pos = 0;
    ch3_.sample = 0;
}

uint8_t APU::read(uint8_t reg) const {
    if (reg >= 0x30 && reg <= 0x3F) {
        const uint8_t index = uint8_t(reg - 0x30);
        if (ch3_.on) {
            // DMG: wave RAM blocked while CH3 runs. CGB: read current byte.
            return cgb_ ? wave_ram_[ch3_.pos >> 1] : 0xFF;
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

void APU::write(uint8_t reg, uint8_t value) {
    if (reg >= 0x30 && reg <= 0x3F) {
        const uint8_t index = uint8_t(reg - 0x30);
        if (ch3_.on) {
            if (cgb_) wave_ram_[ch3_.pos >> 1] = value;
            return;  // DMG: writes ignored while CH3 is active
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
            nr_[0] = uint8_t(value & 0x7F);
            const bool new_negate = (nr_[0] & 0x08) != 0;
            if (ch1_.on && old_negate && !new_negate && ch1_.sweep_negate_used) {
                ch1_.on = 0;
            }
            break;
        }
        case 0x01:  // NR11
            nr_[1] = value;
            ch1_.length = 64 - (value & 0x3F);
            break;
        case 0x02:  // NR12
            nr_[2] = value;
            ch1_.dac = (value & 0xF8) != 0 ? 1 : 0;
            if (!ch1_.dac) ch1_.on = 0;
            break;
        case 0x03:  // NR13
            nr_[3] = value;
            ch1_.freq = (ch1_.freq & 0x700) | value;
            break;
        case 0x04:  // NR14
            nr_[4] = uint8_t(value & 0x47);
            ch1_.freq = (ch1_.freq & 0xFF) | ((value & 0x07) << 8);
            if (value & 0x80) trigger_square(ch1_, true);
            break;
        case 0x06:  // NR21
            nr_[6] = value;
            ch2_.length = 64 - (value & 0x3F);
            break;
        case 0x07:  // NR22
            nr_[7] = value;
            ch2_.dac = (value & 0xF8) != 0 ? 1 : 0;
            if (!ch2_.dac) ch2_.on = 0;
            break;
        case 0x08:  // NR23
            nr_[8] = value;
            ch2_.freq = (ch2_.freq & 0x700) | value;
            break;
        case 0x09:  // NR24
            nr_[9] = uint8_t(value & 0x47);
            ch2_.freq = (ch2_.freq & 0xFF) | ((value & 0x07) << 8);
            if (value & 0x80) trigger_square(ch2_, false);
            break;
        case 0x0A:  // NR30
            nr_[0x0A] = uint8_t(value & 0x80);
            ch3_.dac = (value & 0x80) != 0 ? 1 : 0;
            if (!ch3_.dac) ch3_.on = 0;
            break;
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
        case 0x0E:  // NR34
            nr_[0x0E] = uint8_t(value & 0x47);
            ch3_.freq = (ch3_.freq & 0xFF) | ((value & 0x07) << 8);
            if (value & 0x80) trigger_wave();
            break;
        case 0x10:  // NR41
            nr_[0x10] = uint8_t(value & 0x3F);
            ch4_.length = 64 - (value & 0x3F);
            break;
        case 0x11:  // NR42
            nr_[0x11] = value;
            ch4_.dac = (value & 0xF8) != 0 ? 1 : 0;
            if (!ch4_.dac) ch4_.on = 0;
            break;
        case 0x12:  // NR43
            nr_[0x12] = value;
            break;
        case 0x13:  // NR44
            nr_[0x13] = uint8_t(value & 0x47);
            if (value & 0x80) trigger_noise();
            break;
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

void APU::trigger_square(SquareChannel& ch, bool is_ch1) {
    const uint8_t env = nr_[is_ch1 ? 0x02 : 0x07];
    if (ch.length == 0) ch.length = 64;
    ch.timer = (2048 - ch.freq) * 4;
    ch.duty_pos = 0;
    ch.volume = uint8_t((env >> 4) & 0x0F);
    ch.env_timer = (env & 0x07) ? (env & 0x07) : 8;
    ch.on = ch.dac;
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
    if (new_freq > 2047) {
        ch1_.on = 0;
        return;
    }
    if (new_freq < 0) new_freq = 0;
    ch1_.sweep_shadow = new_freq;
    ch1_.freq = new_freq;
    nr_[3] = uint8_t(new_freq & 0xFF);
    nr_[4] = uint8_t((nr_[4] & ~0x07) | ((new_freq >> 8) & 0x07));
    if (!negate) {
        const int next = new_freq + (new_freq >> step);
        if (next > 2047) ch1_.on = 0;
    }
}

void APU::trigger_wave() {
    if (ch3_.length == 0) ch3_.length = 256;
    ch3_.timer = (2048 - ch3_.freq) * 2;
    ch3_.pos = 0;
    ch3_.on = ch3_.dac;
    if (!ch3_.dac) ch3_.sample = 0;
}

void APU::trigger_noise() {
    if (ch4_.length == 0) ch4_.length = 64;
    const uint8_t env = nr_[0x11];
    const uint8_t poly = nr_[0x12];
    ch4_.timer = kNoiseDivisors[poly & 7] << ((poly >> 4) & 0x0F);
    ch4_.lfsr = 0x7FFF;
    ch4_.on = ch4_.dac;
    ch4_.volume = uint8_t((env >> 4) & 0x0F);
    ch4_.env_timer = (env & 0x07) ? (env & 0x07) : 8;
}

void APU::clock_frame_sequencer() {
    if (!powered_) return;
    const int step = fs_step_;
    fs_step_ = uint8_t((fs_step_ + 1) & 7);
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

void APU::clock_envelopes() {
    auto step_square = [](SquareChannel& ch, uint8_t reg) {
        const int period = reg & 0x07;
        if (!ch.on || period == 0) return;
        if (--ch.env_timer > 0) return;
        ch.env_timer = period;
        if (reg & 0x08) {
            if (ch.volume < 15) ch.volume = uint8_t(ch.volume + 1);
        } else {
            if (ch.volume > 0) ch.volume = uint8_t(ch.volume - 1);
        }
    };
    step_square(ch1_, nr_[0x02]);
    step_square(ch2_, nr_[0x07]);

    const uint8_t env = nr_[0x11];
    const int period = env & 0x07;
    if (ch4_.on && period != 0) {
        if (--ch4_.env_timer <= 0) {
            ch4_.env_timer = period;
            if (env & 0x08) {
                if (ch4_.volume < 15) ch4_.volume = uint8_t(ch4_.volume + 1);
            } else {
                if (ch4_.volume > 0) ch4_.volume = uint8_t(ch4_.volume - 1);
            }
        }
    }
}

void APU::clock_square(SquareChannel& ch) {
    if (!ch.on) return;
    if (--ch.timer > 0) return;
    ch.timer += (2048 - ch.freq) * 4;
    ch.duty_pos = uint8_t((ch.duty_pos + 1) & 7);
}

void APU::clock_wave() {
    if (!ch3_.on) return;
    if (--ch3_.timer > 0) return;
    ch3_.timer += (2048 - ch3_.freq) * 2;
    ch3_.pos = uint8_t((ch3_.pos + 1) & 31);
    const uint8_t byte = wave_ram_[ch3_.pos >> 1];
    ch3_.sample = uint8_t((ch3_.pos & 1) == 0 ? (byte >> 4) : (byte & 0x0F));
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

void APU::add_channel(int index, bool active, int digital, int32_t& left, int32_t& right) const {
    if (!active) return;
    const int32_t analog = 2 * digital - 15;  // -15..+15, digital 0 -> +1
    const uint8_t pan = nr_[0x15];
    if (pan & (0x10u << index)) left += analog;
    if (pan & (0x01u << index)) right += analog;
}

void APU::mix_cycle(int32_t& left, int32_t& right) const {
    left = 0;
    right = 0;
    if (!powered_) return;

    {
        const uint8_t duty = uint8_t((nr_[0x01] >> 6) & 3);
        const int digital = kDutyPattern[duty][ch1_.duty_pos] ? ch1_.volume : 0;
        add_channel(0, ch1_.on != 0, digital, left, right);
    }
    {
        const uint8_t duty = uint8_t((nr_[0x06] >> 6) & 3);
        const int digital = kDutyPattern[duty][ch2_.duty_pos] ? ch2_.volume : 0;
        add_channel(1, ch2_.on != 0, digital, left, right);
    }
    {
        const uint8_t code = uint8_t((nr_[0x0C] >> 5) & 3);
        int digital = 0;
        switch (code) {
            case 1: digital = ch3_.sample; break;
            case 2: digital = ch3_.sample >> 1; break;
            case 3: digital = ch3_.sample >> 2; break;
            default: break;
        }
        add_channel(2, ch3_.on != 0, digital, left, right);
    }
    {
        const int digital = (ch4_.lfsr & 1) ? 0 : ch4_.volume;
        add_channel(3, ch4_.on != 0, digital, left, right);
    }

    const int vol_l = ((nr_[0x14] >> 4) & 7) + 1;
    const int vol_r = (nr_[0x14] & 7) + 1;
    left *= vol_l;
    right *= vol_r;
}

void APU::tick(int base_cycles) {
    if (base_cycles <= 0) return;
    for (int i = 0; i < base_cycles; ++i) {
        if (powered_) {
            clock_square(ch1_);
            clock_square(ch2_);
            clock_wave();
            clock_noise();
        }
        int32_t l = 0;
        int32_t r = 0;
        mix_cycle(l, r);
        sum_left_ += l;
        sum_right_ += r;
        ++sum_cycles_;

        sample_acc_ += uint32_t(kSampleRate);
        while (sample_acc_ >= uint32_t(kBaseClock)) {
            sample_acc_ -= uint32_t(kBaseClock);
            int32_t out_l = 0;
            int32_t out_r = 0;
            if (sum_cycles_ > 0) {
                // Average over the cycles since the last sample (box filter),
                // then scale full scale (+-480) to int16.
                out_l = (sum_left_ / int32_t(sum_cycles_)) * 32767 / 480;
                out_r = (sum_right_ / int32_t(sum_cycles_)) * 32767 / 480;
            }
            if (out_l > 32767) out_l = 32767;
            if (out_l < -32768) out_l = -32768;
            if (out_r > 32767) out_r = 32767;
            if (out_r < -32768) out_r = -32768;
            samples_.push_back(int16_t(out_l));
            samples_.push_back(int16_t(out_r));
            sum_left_ = 0;
            sum_right_ = 0;
            sum_cycles_ = 0;
        }
    }
}

void APU::serialize(StateIO& s) {
    s.boolean(powered_);
    s.value(fs_step_);
    s.array(nr_);
    s.array(wave_ram_);
    ch1_.io(s);
    ch2_.io(s);
    ch3_.io(s);
    ch4_.io(s);
    s.value(sample_acc_);
    s.value(sum_left_);
    s.value(sum_right_);
    s.value(sum_cycles_);
    if (s.reading()) {
        samples_.clear();
    }
}

}  // namespace polycore::gb
