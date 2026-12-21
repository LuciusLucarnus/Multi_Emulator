#pragma once

#include <cstdint>
#include <vector>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Basic Game Boy APU: two pulse channels (CH1 with frequency sweep), wave
// channel, noise channel, length counters, envelopes, frame sequencer and a
// stereo mixer with 44.1 kHz output (interleaved int16 L/R).
// The register interface (NR10..NR52, wave RAM) follows the documented
// read masks, power-off behaviour and access rules.
class APU {
public:
    static constexpr int kSampleRate = 44100;
    static constexpr int kBaseClock = 4194304;

    explicit APU(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    void set_cgb(bool cgb) { cgb_ = cgb; }
    void reset();

    // Advance by base-clock cycles (4.194304 MHz).
    void tick(int base_cycles);
    // 512 Hz frame sequencer clock (falling edge of DIV bit 4).
    void clock_frame_sequencer();

    uint8_t read(uint8_t reg) const;  // reg = offset from 0xFF00 (0x10..0x3F)
    void write(uint8_t reg, uint8_t value);

    std::vector<int16_t>& samples() { return samples_; }
    const std::vector<int16_t>& samples() const { return samples_; }
    void clear_samples() { samples_.clear(); }

    bool powered() const { return powered_; }

    void serialize(StateIO& s);

private:
    struct SquareChannel {
        uint8_t on = 0;
        uint8_t dac = 0;
        uint8_t duty_pos = 0;
        uint8_t volume = 0;
        int length = 0;
        int timer = 0;
        int env_timer = 0;
        int freq = 0;
        uint8_t sweep_enabled = 0;
        uint8_t sweep_negate_used = 0;
        int sweep_timer = 0;
        int sweep_shadow = 0;
        void io(StateIO& s);
    };
    struct WaveChannel {
        uint8_t on = 0;
        uint8_t dac = 0;
        uint8_t pos = 0;
        uint8_t sample = 0;
        int length = 0;
        int timer = 0;
        int freq = 0;
        void io(StateIO& s);
    };
    struct NoiseChannel {
        uint8_t on = 0;
        uint8_t dac = 0;
        uint8_t volume = 0;
        int length = 0;
        int timer = 0;
        int env_timer = 0;
        uint16_t lfsr = 0x7FFF;
        void io(StateIO& s);
    };

    IrqSink* irq_ = nullptr;
    bool cgb_ = false;
    bool powered_ = false;
    uint8_t fs_step_ = 0;
    uint8_t nr_[0x20] = {};  // FF10..FF2F (NR10..NR52 area)
    uint8_t wave_ram_[16] = {};
    SquareChannel ch1_;
    SquareChannel ch2_;
    WaveChannel ch3_;
    NoiseChannel ch4_;

    // Sample generation
    std::vector<int16_t> samples_;
    uint32_t sample_acc_ = 0;
    int32_t sum_left_ = 0;
    int32_t sum_right_ = 0;
    uint32_t sum_cycles_ = 0;

    void power_off();
    void power_on();
    void trigger_square(SquareChannel& ch, bool is_ch1);
    void trigger_wave();
    void trigger_noise();
    void sweep_calculate();
    void clock_lengths();
    void clock_sweep();
    void clock_envelopes();
    void clock_square(SquareChannel& ch);
    void clock_wave();
    void clock_noise();
    void add_channel(int index, bool active, int digital, int32_t& left, int32_t& right) const;
    void mix_cycle(int32_t& left, int32_t& right) const;
};

}  // namespace polycore::gb
