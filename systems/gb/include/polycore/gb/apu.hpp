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
    // DAC-off ramp to analog 0 (mid-supply). 1024 base clocks is this
    // project's model value: Pan Docs documents that the fade time is not
    // deterministic and varies by model, but gives no number. SameBoy uses a
    // 50 us exponential discharge (DAC_DECAY_SPEED 20000, Core/apu.c) and
    // Mesen fades in 100 steps x 250 clocks = 25000 clocks (GbChannelDac.h).
    static constexpr int kDacFadeCycles = 1024;
    // Analog DAC output model, measured in millivolts around the mid-supply
    // DC offset (quoted in analog_audio.html / gbdev "Vin Mixing"):
    //   DMG: 0.7 V + 0.2 V * digital (0.7..3.7 V, midpoint 2.2 V, span 3.0 V),
    //        iceboy "Game Boy analog audio" DMG-CPU-B die analysis;
    //        gbdev lists DMG/MGB VIN 0.847..3.710 V as equivalent range.
    //   CGB/MGB: 1.920..2.740 V (midpoint 2.330 V, span 0.82 V), gbdev
    //        "Vin Mixing" (CGB VIN equivalent = 1/4 of the DMG span). Used as
    //        the CGB DAC/mixer full-scale model; exact CGB DAC die levels are
    //        not documented and remain an approximation.
    static constexpr int kDacOffsetDmgMv = 2200;
    static constexpr int kDacOffsetCgbMv = 2330;
    static constexpr int kDacSpanDmgMv = 3000;
    static constexpr int kDacSpanCgbMv = 820;
    // Analog output low-pass model (first-order RC, 6 dB/octave, -20 dB/dec,
    // phase lag 45 deg at fc). It is NOT an ideal brick-wall filter and the
    // exact corner is not documented for either model:
    //   GBSOUND.txt (Lord Nightmare, 2004): DMG/MGB/CGB have "a lowpass filter
    //   with a cutoff somewhere above 22050hz?" (CGB additionally ~60 Hz HPF).
    //   DMG-CPU-06 / MGB-CPU schematics show 47 nF shunt capacitors at the
    //   output (C7/C8/C9 DMG; C14/C15/C16 MGB) with 510 ohm series resistors;
    //   no amplifier output impedance / exact load is documented, so the pole
    //   cannot be computed from the schematic alone.
    //   holycater (2021, 96 kHz capture) still measures DMG pulse tones up to
    //   32.765 kHz; own 44.1 kHz comparison of psgcabal SNDTEST (sndtest_dmg.
    //   ogg / sndtest_gbc.ogg, noise burst 8.30-8.42 s, FFT bands) shows both
    //   records fall ~6 dB from 2-5 kHz to 18-20 kHz with no model-separating
    //   corner visible below the 22.05 kHz Nyquist limit.
    // Therefore the two cutoffs below are documented MODEL VALUES, chosen
    // just above the known lower bounds, not measured constants:
    //   DMG 33 kHz: above the measured 32.765 kHz tone and GBSOUND >22.05 kHz.
    //   CGB 24 kHz: above GBSOUND >22.05 kHz, separate because the CGB output
    //   amplifier has a different supply/mixer and its own HPF coefficient;
    //   the exact CGB corner is unmeasured (remaining uncertainty).
    static constexpr double kLpfCutoffDmgHz = 33000.0;
    static constexpr double kLpfCutoffCgbHz = 24000.0;
    static constexpr int kLpfOrder = 1;  // one RC pole, 6 dB/octave
    // CH3 trigger delay: the first fetch happens one sample period + 6 base
    // clocks after the trigger (SameBoy sample_countdown +3 at 2 MHz, SameSuite
    // channel_3_delay.asm: sample length + 3 ticks). Pan Docs only states that
    // the old sample buffer keeps playing until the next read.
    static constexpr int kWaveTriggerDelay = 6;

    explicit APU(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    void set_cgb(bool cgb) { cgb_ = cgb; }
    // Level of DIV bit 4/5 at the moment NR52 powers the APU on (frame
    // sequencer delay quirk). The machine feeds this before the NR52 write.
    void set_div_apu_level(bool high) { div_high_ = high; }
    void reset();
    // Applies the documented post-boot register state (Pan Docs, PC=$0100)
    // for machines started without a boot ROM.
    void apply_post_boot_state();

    // Advance by base-clock cycles (4.194304 MHz).
    void tick(int base_cycles);
    // 512 Hz frame sequencer clock (falling edge of DIV bit 4).
    void clock_frame_sequencer();

    uint8_t read(uint8_t reg) const;  // reg = offset from 0xFF00 (0x10..0x3F)
    void write(uint8_t reg, uint8_t value);
    // CGB-only PCM12 (0x76) / PCM34 (0x77): read-only direct taps of the
    // channel digital outputs (low nibble = first channel, high = second).
    // DMG returns 0xFF; writes are ignored.
    uint8_t read_pcm(uint8_t reg) const;

    std::vector<int16_t>& samples() { return samples_; }
    const std::vector<int16_t>& samples() const { return samples_; }
    void clear_samples() { samples_.clear(); }

    bool powered() const { return powered_; }

    // External VIN level in the same analog units as one channel DAC sample
    // (+15 .. -15; default 0 = mid-supply / silence). gbdev Wiki "Gameboy
    // sound hardware": an unconnected VIN pin floats to the middle of the
    // supply rail, which is the AC-neutral level after the input capacitor,
    // so a freshly powered machine with NR50 VIN bits set adds no DC step.
    // Mixed before master volume when NR50 bit 7 (left) / bit 3 (right)
    // selects VIN; set_vin_level() remains for external VIN sources/tests.
    void set_vin_level(int32_t level) { vin_level_ = level; }
    int32_t vin_level() const { return vin_level_; }

    // Introspection for tests/debugging.
    uint8_t frame_step() const { return fs_step_; }
    bool frame_skip_pending() const { return fs_skip_ != 0; }
    uint8_t clock_phase() const { return clock_phase_; }
    bool pulse_phase_bit() const { return ((clock_phase_ >> 1) & 1) != 0; }
    bool wave_access_window() const { return wave_window_ != 0; }
    uint8_t channel_volume(int index) const {
        if (index == 0) return ch1_.volume;
        if (index == 1) return ch2_.volume;
        if (index == 3) return ch4_.volume;
        return 0;  // CH3 has no envelope/volume register (use channel_digital)
    }
    bool channel_enabled(int index) const;
    int channel_length(int index) const {
        if (index == 0) return ch1_.length;
        if (index == 1) return ch2_.length;
        if (index == 2) return ch3_.length;
        if (index == 3) return ch4_.length;
        return 0;
    }
    // Current digital output (0..15) of a channel after duty/envelope/NR32.
    uint8_t channel_digital(int index) const;
    // Internal period register (11 bit, 0..2047) of a channel. NRx3/NRx4
    // frequency bits are write-only on hardware (NRx4 always reads $BF), so
    // tests use this accessor to observe sweep results.
    uint16_t channel_frequency(int index) const {
        if (index == 0) return uint16_t(ch1_.freq & 0x7FF);
        if (index == 1) return uint16_t(ch2_.freq & 0x7FF);
        if (index == 2) return uint16_t(ch3_.freq & 0x7FF);
        return 0;
    }
    uint8_t wave_position() const { return ch3_.pos; }
    uint8_t wave_sample() const { return ch3_.sample; }
    uint16_t noise_lfsr() const { return ch4_.lfsr; }
    int dac_fade_remaining(int index) const {
        return (index >= 0 && index < 4) ? dac_fade_left_[index] : 0;
    }
    // Current per-channel analog DAC level in Q16 mixer units (+15..-15 << 16).
    int32_t dac_level_q(int index) const {
        return (index >= 0 && index < 4) ? dac_level_q_[index] : 0;
    }
    int channel_timer(int index) const {
        if (index == 0) return ch1_.timer;
        if (index == 1) return ch2_.timer;
        if (index == 2) return ch3_.timer;
        if (index == 3) return ch4_.timer;
        return 0;
    }
    uint8_t duty_position(int index) const {
        if (index == 0) return ch1_.duty_pos;
        if (index == 1) return ch2_.duty_pos;
        return 0;
    }

    void serialize(StateIO& s);
    // Round 28 extension tail: pulse-channel first-step suppression after a
    // trigger from the inactive state.
    void serialize_round28(StateIO& s);
    void reset_round28_state();
    // Round 29 extension tail: 2-bit APU clock phase counter. Bit 1 is the
    // 1 MHz phase bit used by the pulse trigger startup delay (SameBoy
    // lf_div, Mesen IsOddApuCycle).
    void serialize_round29(StateIO& s);
    void reset_round29_state();
    // Round-12 v5 layout: identical to serialize(), but without the three
    // DAC fade arrays added in round 13. Used to load old v5 save-states.
    void serialize_round12_v5(StateIO& s);
    // Loads APU state from old layouts 1/2/31-33/4.
    void deserialize_legacy(StateIO& s, int layout);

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
        uint8_t env_period = 0;
        uint8_t env_raise = 0;
        uint8_t env_stopped = 0;
        // Trigger from inactive suppresses output until the first duty step
        // (Mesen FirstStep / SameBoy sample suppression). Serialized in the
        // round-28 tail so the v5 body layout stays unchanged.
        uint8_t start_suppress = 0;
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
        uint8_t env_period = 0;
        uint8_t env_raise = 0;
        uint8_t env_stopped = 0;
        void io(StateIO& s);
    };

    IrqSink* irq_ = nullptr;
    bool cgb_ = false;
    bool powered_ = false;
    uint8_t fs_step_ = 0;
    // Power-on sequencer delay (Mesen GbApu.cpp _skipFirstEventCounter and
    // SameBoy apu.c skip_div_event): both models set the counter to 2 when
    // NR52 turns on while DIV-APU is high; the next sequencer event is skipped.
    uint8_t fs_skip_ = 0;
    bool div_high_ = false;
    // Free-running APU clock phase, advanced by the base clocks of each
    // APU::tick() (equivalent to one increment per base clock). Bit 1 is the
    // 1 MHz phase bit used by the pulse trigger delay (+10/+8 from inactive,
    // +6/+4 while active; SameBoy apu.c lf_div, Mesen IsOddApuCycle). It is
    // reset only by APU power-on, not by DIV writes or frame-sequencer steps.
    uint8_t clock_phase_ = 0;
    uint8_t nr_[0x20] = {};  // FF10..FF2F (NR10..NR52 area)
    uint8_t wave_ram_[16] = {};
    SquareChannel ch1_;
    SquareChannel ch2_;
    WaveChannel ch3_;
    NoiseChannel ch4_;

    // Sample generation
    std::vector<int16_t> samples_;
    uint32_t sample_acc_ = 0;
    uint8_t wave_window_ = 0;  // base cycles left in the DMG wave RAM access window
    int32_t vin_level_ = 0;
    int64_t hpf_cap_l_ = 0;    // Q16 mixer units (full scale = 480 << 16)
    int64_t hpf_cap_r_ = 0;
    // Analog low-pass filter states (Q16 mixer units), one per stereo side.
    // The serialization slots keep the old sum_left_/sum_right_/sum_cycles_
    // layout so v5 save-states (including the frontend adapter offsets) stay
    // binary compatible; lpf_legacy_ is nonzero only for old box-filter blobs.
    int64_t lpf_l_ = 0;
    int64_t lpf_r_ = 0;
    uint32_t lpf_legacy_ = 0;
    // Per-channel analog DAC output in Q16 units (-15..+15 << 16). When a DAC
    // is turned off it fades linearly to analog 0 over kDacFadeCycles.
    int32_t dac_level_q_[4] = {};
    int32_t dac_fade_start_q_[4] = {};
    uint16_t dac_fade_left_[4] = {};

    void power_off();
    void power_on();
    void trigger_square(SquareChannel& ch, bool is_ch1);
    void trigger_wave();
    void trigger_noise();
    void sweep_calculate();
    void clock_lengths();
    void extra_length_clock(int& length, uint8_t& on, bool old_enable, bool new_enable,
                            bool trigger);
    void trigger_length(int& length, int max_length, uint8_t nrx4_offset);
    void zombie_write(uint8_t& volume, uint8_t& env_period, uint8_t& env_raise,
                      uint8_t& env_stopped, uint8_t value);
    void clock_sweep();
    void clock_envelope(uint8_t& volume, int& env_timer, uint8_t env_period,
                        uint8_t env_raise, uint8_t& env_stopped);
    void clock_envelopes();
    uint8_t wave_digital() const;
    // Current digital output actually fed into the mixer (includes the pulse
    // first-step suppression, unlike the CGB PCM tap in channel_digital()).
    uint8_t analog_digital(int index) const;
    void clock_square(SquareChannel& ch);
    void clock_wave();
    void clock_noise();
    void serialize_impl(StateIO& s, bool include_dac_fade);
    void start_dac_fade(int index);
    void clear_dac_state();
};

}  // namespace polycore::gb
