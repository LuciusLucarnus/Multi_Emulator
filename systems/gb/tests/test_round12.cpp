#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "test_bus.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

std::string rom_dir() {
    const char* env = std::getenv("GB_TEST_ROM_DIR");
    return env ? std::string(env) : std::string("build/roms");
}

std::vector<uint8_t> read_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return {};
    return std::vector<uint8_t>((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
}

std::string serial_string(const GameBoy& gb) {
    return std::string(gb.serial_log().begin(), gb.serial_log().end());
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

struct AudioStats {
    int min_l = 32767;
    int max_l = -32768;
    int min_r = 32767;
    int max_r = -32768;
    int sign_changes_l = 0;
    double rms_l = 0.0;
    double rms_r = 0.0;
    double rms_lr_diff = 0.0;
    bool lr_equal = true;
};

AudioStats audio_stats(const std::vector<int16_t>& s, size_t begin_frame = 0) {
    AudioStats st;
    int prev_sign = 0;
    int64_t sum_l = 0;
    int64_t sum_r = 0;
    int64_t sum_diff = 0;
    size_t frames = 0;
    for (size_t f = begin_frame; f * 2 + 1 < s.size(); ++f) {
        const int l = s[f * 2];
        const int r = s[f * 2 + 1];
        st.min_l = std::min(st.min_l, l);
        st.max_l = std::max(st.max_l, l);
        st.min_r = std::min(st.min_r, r);
        st.max_r = std::max(st.max_r, r);
        if (l != r) st.lr_equal = false;
        const int sign = l < 0 ? -1 : (l > 0 ? 1 : 0);
        if (prev_sign != 0 && sign != 0 && sign != prev_sign) ++st.sign_changes_l;
        if (sign != 0) prev_sign = sign;
        sum_l += int64_t(l) * l;
        sum_r += int64_t(r) * r;
        sum_diff += int64_t(l - r) * (l - r);
        ++frames;
    }
    if (frames > 0) {
        st.rms_l = std::sqrt(double(sum_l) / double(frames));
        st.rms_r = std::sqrt(double(sum_r) / double(frames));
        st.rms_lr_diff = std::sqrt(double(sum_diff) / double(frames));
    }
    return st;
}

uint16_t noise_reference_step(uint16_t lfsr, bool short_mode) {
    const uint16_t feedback = uint16_t((((lfsr & 1) ^ ((lfsr >> 1) & 1)) ^ 1) & 1);
    lfsr = uint16_t((lfsr >> 1) | (feedback << 14));
    if (short_mode) lfsr = uint16_t((lfsr & ~0x0040u) | (feedback << 6));
    return lfsr;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. APU: frame sequencer exact rates and step mapping
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_frame_sequencer_exact) {
    // Length 64 (CH1/CH2/CH4): clocks at steps 0/2/4/6 = 256 Hz, so 64
    // length clocks need 126 frame ticks to get to length 1, the 127th turns
    // the channel off.
    APU len1;
    len1.write(0x26, 0x80);
    len1.write(0x11, 0x80);  // length load 0 -> 64
    len1.write(0x12, 0xF0);
    len1.write(0x14, 0xC0 | 0x06);  // trigger + length enable, freq 0x600
    CHECK_EQ(len1.read(0x26) & 0x01, 0x01);
    for (int i = 0; i < 126; ++i) len1.clock_frame_sequencer();
    CHECK_EQ(len1.frame_step(), 6);
    CHECK_EQ(len1.read(0x26) & 0x01, 0x01);
    len1.clock_frame_sequencer();  // step 6: 64th length clock
    CHECK_EQ(len1.read(0x26) & 0x01, 0x00);
    CHECK_EQ(len1.frame_step(), 7);

    // Length 256 on CH3: 511 frame ticks -> still on, 511th clock (call 511)
    // turns it off; 510 calls leave length 1.
    APU len3;
    len3.write(0x26, 0x80);
    len3.write(0x1A, 0x80);
    len3.write(0x1B, 0x00);  // length load 0 -> 256
    len3.write(0x1C, 0x20);
    len3.write(0x1E, 0xC0 | 0x06);
    CHECK_EQ(len3.read(0x26) & 0x04, 0x04);
    for (int i = 0; i < 510; ++i) len3.clock_frame_sequencer();
    CHECK_EQ(len3.frame_step(), 6);
    CHECK_EQ(len3.read(0x26) & 0x04, 0x04);
    len3.clock_frame_sequencer();
    CHECK_EQ(len3.read(0x26) & 0x04, 0x00);

    // Envelope: clocks at step 7 only (64 Hz = every 8 frame ticks).
    APU env;
    env.write(0x26, 0x80);
    env.write(0x16, 0x80);  // CH2 50% duty
    env.write(0x17, 0xF1);  // volume 15, decrease, period 1
    env.write(0x19, 0x80 | 0x06);
    CHECK_EQ(env.channel_volume(1), 15);
    for (int i = 0; i < 7; ++i) env.clock_frame_sequencer();
    CHECK_EQ(env.frame_step(), 7);
    CHECK_EQ(env.channel_volume(1), 15);
    env.clock_frame_sequencer();  // step 7: envelope clock
    CHECK_EQ(env.channel_volume(1), 14);
    CHECK_EQ(env.frame_step(), 0);
    for (int i = 0; i < 7; ++i) env.clock_frame_sequencer();
    CHECK_EQ(env.channel_volume(1), 14);
    env.clock_frame_sequencer();
    CHECK_EQ(env.channel_volume(1), 13);

    // Sweep: clocks at steps 2 and 6 (128 Hz = every 4 frame ticks).
    APU sw;
    sw.write(0x26, 0x80);
    sw.write(0x11, 0x80);
    sw.write(0x12, 0xF0);
    sw.write(0x10, 0x11);  // pace 1, add, shift 1
    sw.write(0x13, 0x00);
    sw.write(0x14, 0x80 | 0x01);  // freq 0x100 -> trigger calc 0x180
    CHECK_EQ(sw.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((sw.channel_frequency(0) >> 8) & 0x07), 0x01);  // 0x180 high bits
    sw.clock_frame_sequencer();  // step 0 length
    CHECK_EQ(((sw.channel_frequency(0) >> 8) & 0x07), 0x01);
    sw.clock_frame_sequencer();  // step 1
    CHECK_EQ(((sw.channel_frequency(0) >> 8) & 0x07), 0x01);
    sw.clock_frame_sequencer();  // step 2: sweep -> 0x240
    CHECK_EQ(((sw.channel_frequency(0) >> 8) & 0x07), 0x02);
    sw.clock_frame_sequencer();  // step 3
    sw.clock_frame_sequencer();  // step 4
    sw.clock_frame_sequencer();  // step 5
    CHECK_EQ(((sw.channel_frequency(0) >> 8) & 0x07), 0x02);
    sw.clock_frame_sequencer();  // step 6: sweep -> 0x360
    CHECK_EQ(((sw.channel_frequency(0) >> 8) & 0x07), 0x03);

    // Whole-machine 512 Hz clock: DIV-APU falling edge (bit 12 normal speed)
    // every 8192 base clocks = 2048 gb.tick() calls (4 T each).
    GameBoy gb;
    int last = gb.apu().frame_step();
    int since = 0;
    bool seen_edge = false;
    std::vector<int> intervals;
    for (int i = 0; i < 22000 && intervals.size() < 8; ++i) {
        gb.tick();
        ++since;
        const int cur = gb.apu().frame_step();
        if (cur != last) {
            if (seen_edge) intervals.push_back(since);
            seen_edge = true;
            since = 0;
            last = cur;
        }
    }
    CHECK_EQ(intervals.size(), size_t(8));
    for (int v : intervals) CHECK_EQ(v, 2048);

    // Double speed: bit 13 is used, gb.tick() advances 2 base clocks and the
    // timer still gets 4 CPU clocks, so the frame sequencer stays at 512 Hz
    // base time = 4096 ticks per edge (8192 base clocks).
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!cgb_rom.empty());
    if (!cgb_rom.empty()) {
        GameBoy cgb;
        std::string error;
        CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
        cgb.write(0xFF4D, 0x01);
        cgb.cpu_stop();
        finish_stop_wait(cgb);
        CHECK(cgb.double_speed());
        last = cgb.apu().frame_step();
        since = 0;
        seen_edge = false;
        intervals.clear();
        for (int i = 0; i < 44000 && intervals.size() < 8; ++i) {
            cgb.tick();
            ++since;
            const int cur = cgb.apu().frame_step();
            if (cur != last) {
                if (seen_edge) intervals.push_back(since);
                seen_edge = true;
                since = 0;
                last = cur;
            }
        }
        CHECK_EQ(intervals.size(), size_t(8));
        for (int v : intervals) CHECK_EQ(v, 4096);
    }
}

// ---------------------------------------------------------------------------
// 2. Envelope reset behavior
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_envelope_reset) {
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x16, 0x80);  // CH2 50%
    apu.write(0x17, 0x82);  // volume 8, decrease, period 2
    apu.write(0x19, 0x80 | 0x06);
    CHECK_EQ(apu.channel_volume(1), 8);
    // Period 2: first envelope tick only decrements the timer (2 -> 1).
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.channel_volume(1), 8);
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.channel_volume(1), 7);

    // Retrigger in the middle resets volume, direction, timer and stopped
    // flag; the new envelope starts from the initial volume again.
    apu.write(0x19, 0x80 | 0x06);  // fs_step is 0 again after 16 calls
    CHECK_EQ(apu.channel_volume(1), 8);
    for (int i = 0; i < 7; ++i) apu.clock_frame_sequencer();
    apu.clock_frame_sequencer();  // step 7: timer 2 -> 1
    CHECK_EQ(apu.channel_volume(1), 8);
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.channel_volume(1), 7);

    // Reaching 0 stops automatic updates but leaves the channel enabled;
    // a retrigger resets both the stopped state and the volume.
    APU low;
    low.write(0x26, 0x80);
    low.write(0x16, 0x80);
    low.write(0x17, 0x11);  // volume 1, decrease, period 1
    low.write(0x19, 0x80 | 0x06);
    for (int i = 0; i < 8; ++i) low.clock_frame_sequencer();
    CHECK_EQ(low.channel_volume(1), 0);
    CHECK_EQ(low.read(0x26) & 0x02, 0x02);
    for (int i = 0; i < 16; ++i) low.clock_frame_sequencer();
    CHECK_EQ(low.channel_volume(1), 0);
    low.write(0x19, 0x80 | 0x06);  // retrigger: fs_step is 0
    CHECK_EQ(low.channel_volume(1), 1);
    for (int i = 0; i < 8; ++i) low.clock_frame_sequencer();
    CHECK_EQ(low.channel_volume(1), 0);
    CHECK_EQ(low.read(0x26) & 0x02, 0x02);

    // Increase envelope stops at 15, retrigger from 15 increase does not
    // advance volume but restores the initial volume.
    APU high;
    high.write(0x26, 0x80);
    high.write(0x11, 0x80);  // CH1
    high.write(0x12, 0xE9);  // volume 14, increase, period 1
    high.write(0x14, 0x80 | 0x06);
    for (int i = 0; i < 8; ++i) high.clock_frame_sequencer();
    CHECK_EQ(high.channel_volume(0), 15);
    for (int i = 0; i < 16; ++i) high.clock_frame_sequencer();
    CHECK_EQ(high.channel_volume(0), 15);
    CHECK_EQ(high.read(0x26) & 0x01, 0x01);
    high.write(0x14, 0x80 | 0x06);  // retrigger resets to 14
    CHECK_EQ(high.channel_volume(0), 14);
}

// ---------------------------------------------------------------------------
// 3. Sweep: overflow, mute, step-0 discard, negate
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_sweep_overflow_and_mute) {
    // Individual step 0 with pace != 0: the calculation still runs its
    // overflow check, but a fitting result is discarded (no writeback and
    // no second overflow check using that discarded value).
    APU a;
    a.write(0x26, 0x80);
    a.write(0x11, 0x80);
    a.write(0x12, 0xF0);
    a.write(0x10, 0x10);  // pace 1, add, step 0
    a.write(0x13, 0x00);
    a.write(0x14, 0x80 | 0x03);  // freq 0x300, trigger
    CHECK_EQ(a.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((a.channel_frequency(0) >> 8) & 0x07), 0x03);
    for (int i = 0; i < 599; ++i) {
        a.clock_frame_sequencer();  // many sweep clocks
        CHECK_EQ(((a.channel_frequency(0) >> 8) & 0x07), 0x03);
        CHECK_EQ(a.read(0x26) & 0x01, 0x01);
    }

    // Step 0 overflow: candidate 0x500 + 0x500 > 0x7FF disables CH1.
    APU b;
    b.write(0x26, 0x80);
    b.write(0x11, 0x80);
    b.write(0x12, 0xF0);
    b.write(0x10, 0x10);  // pace 1, add, step 0
    b.write(0x13, 0x00);
    b.write(0x14, 0x80 | 0x05);  // freq 0x500
    CHECK_EQ(b.read(0x26) & 0x01, 0x01);
    b.clock_frame_sequencer();  // step 0
    b.clock_frame_sequencer();  // step 1
    b.clock_frame_sequencer();  // step 2: 2 * 0x500 overflows -> mute
    CHECK_EQ(b.read(0x26) & 0x01, 0x00);
    // Register writes do not re-enable; a fresh trigger does.
    b.write(0x10, 0x00);
    b.write(0x13, 0x00);
    b.write(0x14, 0x02);  // freq high bits only, no trigger
    CHECK_EQ(b.read(0x26) & 0x01, 0x00);
    // Muted output: DAC stays on and outputs digital 0 (+15) until the HPF
    // removes the DC component; there is no oscillating waveform left.
    b.clear_samples();
    b.tick(4194304 / 20);  // 0.05 s
    CHECK(!b.samples().empty());
    const int last = b.samples()[b.samples().size() - 2];
    CHECK(std::abs(last) < 100);
    b.write(0x14, 0x80 | 0x02);  // trigger at 0x200 with sweep off
    CHECK_EQ(b.read(0x26) & 0x01, 0x01);

    // Second overflow check on trigger: 0x500 + 0x280 = 0x780 fits and is
    // written back, but the immediate second calculation 0x780 + 0x3C0
    // overflows and disables CH1.
    APU c;
    c.write(0x26, 0x80);
    c.write(0x11, 0x80);
    c.write(0x12, 0xF0);
    c.write(0x10, 0x11);  // pace 1, add, shift 1
    c.write(0x13, 0x00);
    c.write(0x14, 0x80 | 0x05);  // freq 0x500
    CHECK_EQ(c.read(0x26) & 0x01, 0x00);
    CHECK_EQ(((c.channel_frequency(0) >> 8) & 0x07), 0x07);  // 0x780 written back

    // Negate mode lowers the frequency without underflow-disabling CH1;
    // once it reaches 1 it stays there.
    APU d;
    d.write(0x26, 0x80);
    d.write(0x11, 0x80);
    d.write(0x12, 0xF0);
    d.write(0x10, 0x19);  // pace 1, negate, shift 1
    d.write(0x13, 0x00);
    d.write(0x14, 0x80 | 0x01);  // freq 0x100 -> 0x80, next 0x40
    CHECK_EQ(d.read(0x26) & 0x01, 0x01);
    for (int i = 0; i < 40; ++i) d.clock_frame_sequencer();
    CHECK_EQ(d.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((d.channel_frequency(0) >> 8) & 0x07), 0x00);
}

// ---------------------------------------------------------------------------
// 4. Square frequency / sweep timing (CH1 + CH2)
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_square_frequency_timing) {
    // CH2 frequency changes take effect after the current sample period.
    APU a;
    a.write(0x26, 0x80);
    a.write(0x16, 0x80);  // 50% duty
    a.write(0x17, 0xF0);
    a.write(0x18, 0x00);
    a.write(0x19, 0x80 | 0x06);  // trigger freq 0x600 -> 2048+10 T startup
    CHECK_EQ(a.duty_position(1), 0);
    a.tick(2057);
    CHECK_EQ(a.duty_position(1), 0);
    a.tick(1);
    CHECK_EQ(a.duty_position(1), 1);
    // Change frequency without trigger while the current 2048 T count runs.
    a.write(0x18, 0x00);
    a.write(0x19, 0x07);  // freq 0x700 -> 1024 T period
    a.tick(2047);
    CHECK_EQ(a.duty_position(1), 1);
    a.tick(1);
    CHECK_EQ(a.duty_position(1), 2);
    a.tick(1023);
    CHECK_EQ(a.duty_position(1), 2);
    a.tick(1);
    CHECK_EQ(a.duty_position(1), 3);

    // Trigger preserves duty position and the low two timer bits; an active
    // retrigger adds 6 T-cycles instead of the 10 of an inactive trigger.
    // Tick to a multiple of four base clocks first so the 1 MHz APU phase
    // bit is 0 (the single-speed CPU write alignment).
    a.tick(2);  // total 5132 ticks (phase bit 0); timer 1024 -> 1022 (low 2)
    CHECK_EQ(a.duty_position(1), 3);
    CHECK(!a.pulse_phase_bit());
    a.write(0x19, 0x80 | 0x07);  // trigger at 0x700 while active
    CHECK_EQ(a.duty_position(1), 3);
    CHECK_EQ(a.channel_timer(1), ((2048 - 0x700) * 4 | 2) + 6);
    a.tick(1031);  // 1026+6=1032 -> 1, no reload yet
    CHECK_EQ(a.duty_position(1), 3);
    a.tick(1);
    CHECK_EQ(a.duty_position(1), 4);

    // CH1: trigger sets the timer from the trigger frequency, the immediate
    // sweep calculation changes the active frequency, and the next reload
    // uses the swept frequency (0x480 -> 3584 T).
    APU b;
    b.write(0x26, 0x80);
    b.write(0x11, 0x80);
    b.write(0x12, 0xF0);
    b.write(0x10, 0x11);  // pace 1, add, shift 1
    b.write(0x13, 0x00);
    b.write(0x14, 0x80 | 0x03);  // freq 0x300 -> trigger calc 0x480
    CHECK_EQ(b.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((b.channel_frequency(0) >> 8) & 0x07), 0x04);  // 0x480 high bits
    CHECK_EQ(b.duty_position(0), 0);
    b.tick(5129);  // trigger timer = (2048 - 0x300) * 4 + 10 = 5130
    CHECK_EQ(b.duty_position(0), 0);
    b.tick(1);
    CHECK_EQ(b.duty_position(0), 1);
    b.tick(3583);  // next period = (2048 - 0x480) * 4 = 3584
    CHECK_EQ(b.duty_position(0), 1);
    b.tick(1);
    CHECK_EQ(b.duty_position(0), 2);
}

// ---------------------------------------------------------------------------
// 5. Noise LFSR exact 15-bit / 7-bit feedback, lock-up and shift 14/15
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_noise_lfsr_exact) {
    // 15-bit mode: divisor 8, shift 0 -> one LFSR clock every 8 T-cycles.
    APU a;
    a.write(0x26, 0x80);
    a.write(0x20, 0x00);
    a.write(0x21, 0xF0);  // volume 15, DAC on
    a.write(0x22, 0x00);  // 15-bit, divider 8, shift 0
    a.write(0x23, 0x80);
    CHECK_EQ(a.noise_lfsr(), 0);
    CHECK_EQ(a.channel_digital(3), 0);  // bit 0 = 0 -> digital 0
    uint16_t ref = 0;
    for (int i = 0; i < 500; ++i) {
        a.tick(8);
        ref = noise_reference_step(ref, false);
        CHECK_EQ(a.noise_lfsr(), ref);
        CHECK_EQ(a.channel_digital(3), (ref & 1) ? 15 : 0);
    }

    // 7-bit mode: feedback is copied into bit 14 and bit 6 after the shift.
    APU b;
    b.write(0x26, 0x80);
    b.write(0x20, 0x00);
    b.write(0x21, 0xF0);
    b.write(0x22, 0x08);  // 7-bit, divider 8, shift 0
    b.write(0x23, 0x80);
    CHECK_EQ(b.noise_lfsr(), 0);
    ref = 0;
    for (int i = 0; i < 400; ++i) {
        b.tick(8);
        ref = noise_reference_step(ref, true);
        CHECK_EQ(b.noise_lfsr(), ref);
        CHECK_EQ(b.channel_digital(3), (ref & 1) ? 15 : 0);
    }
    const uint16_t before_low = uint16_t(b.noise_lfsr() & 0x7F);
    for (int i = 0; i < 127; ++i) b.tick(8);
    CHECK_EQ(uint16_t(b.noise_lfsr() & 0x7F), before_low);  // 127-step low7 cycle

    // 7-bit lock-up: switch from 15-bit to 7-bit while the low 7 bits are
    // all ones. The active part stays 0x7F (output constant 15) until a
    // retrigger resets the LFSR.
    APU lock;
    lock.write(0x26, 0x80);
    lock.write(0x20, 0x00);
    lock.write(0x21, 0xF0);
    lock.write(0x22, 0x00);
    lock.write(0x23, 0x80);
    int guard = 0;
    while ((lock.noise_lfsr() & 0x7F) != 0x7F && guard++ < 2000) lock.tick(8);
    CHECK(guard < 2000);
    CHECK_EQ(lock.noise_lfsr() & 0x7F, 0x7F);
    lock.write(0x22, 0x08);  // switch to 7-bit without retrigger
    const uint16_t locked_low = uint16_t(lock.noise_lfsr() & 0x7F);
    for (int i = 0; i < 20; ++i) {
        lock.tick(8);
        CHECK_EQ(uint16_t(lock.noise_lfsr() & 0x7F), locked_low);
        CHECK_EQ(lock.channel_digital(3), 15);  // bit 0 = 1 -> volume
    }
    lock.write(0x23, 0x80);  // retrigger resets LFSR
    CHECK_EQ(lock.noise_lfsr(), 0);
    CHECK_EQ(lock.channel_digital(3), 0);
    lock.tick(8);
    CHECK_EQ(lock.noise_lfsr(), 0x4040);  // feedback 1 into bit 14 and bit 6

    // Clock shift 14/15: timer still expires but the LFSR gets no clocks.
    APU stop;
    stop.write(0x26, 0x80);
    stop.write(0x20, 0x00);
    stop.write(0x21, 0xF0);
    stop.write(0x22, 0xE0);  // shift 14, divider 8 -> 131072 T
    stop.write(0x23, 0x80);
    CHECK_EQ(stop.noise_lfsr(), 0);
    stop.tick(131072);
    CHECK_EQ(stop.noise_lfsr(), 0);
    CHECK_EQ(stop.read(0x26) & 0x08, 0x08);
}

// ---------------------------------------------------------------------------
// 6. Wave channel timing and wave-RAM access while active
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_wave_timing_and_ram_access) {
    APU dmg;
    dmg.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) {
        // byte 0 = 0x12, byte 1 = 0x34, byte 2 = 0x56, ...
        dmg.write(uint8_t(0x30 + i), uint8_t(((2 * i + 1) << 4) | (2 * i + 2)));
    }
    dmg.write(0x1A, 0x80);  // CH3 DAC on
    dmg.write(0x1C, 0x20);  // 100%
    dmg.write(0x1D, 0x00);
    dmg.write(0x1E, 0x80 | 0x06);  // trigger, freq 0x600 -> 1024 T/sample
    CHECK_EQ(dmg.wave_position(), 0);
    CHECK_EQ(dmg.wave_sample(), 0);  // buffer not reloaded on trigger
    dmg.tick(1029);  // sample period 1024 + 6 cycle trigger delay
    CHECK_EQ(dmg.wave_position(), 0);
    // New frequency written while running: current fetch still uses the
    // already running timer; its reload uses the new frequency 0x700 (512 T).
    dmg.write(0x1D, 0x00);
    dmg.write(0x1E, 0x07);
    dmg.tick(1);
    CHECK_EQ(dmg.wave_position(), 1);
    CHECK_EQ(dmg.wave_sample(), 0x02);  // sample index 1 = low nibble byte 0
    dmg.tick(511);
    CHECK_EQ(dmg.wave_position(), 1);
    dmg.tick(1);
    CHECK_EQ(dmg.wave_position(), 2);
    CHECK_EQ(dmg.wave_sample(), 0x03);  // high nibble byte 1

    // DMG active access: only the short fetch window is open. The fetch just
    // happened, so tick one cycle to close it.
    dmg.tick(1);
    CHECK_EQ(dmg.read(0x30), 0xFF);
    CHECK_EQ(dmg.read(0x35), 0xFF);
    dmg.write(0x30, 0xEE);  // ignored
    // Next fetch (pos 3 -> byte 1) opens the window; any address maps to the
    // current byte and writes go to that byte.
    dmg.tick(511);
    CHECK_EQ(dmg.wave_position(), 3);
    CHECK_EQ(dmg.wave_sample(), 0x04);  // low nibble byte 1
    CHECK_EQ(dmg.read(0x30), 0x34);
    CHECK_EQ(dmg.read(0x3F), 0x34);
    dmg.write(0x3A, 0x99);
    dmg.write(0x1A, 0x00);  // DAC off stops CH3 and frees wave RAM
    CHECK_EQ(dmg.read(0x30), 0x12);
    CHECK_EQ(dmg.read(0x31), 0x99);
    dmg.tick(1);
    CHECK_EQ(dmg.wave_access_window(), false);

    // CGB active access maps any address to the current byte all the time.
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x80 | 0x06);
    CHECK_EQ(cgb.read(0x30), 0x10);
    CHECK_EQ(cgb.read(0x3F), 0x10);
    cgb.write(0x3F, 0x77);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(cgb.read(0x30), 0x77);
    CHECK_EQ(cgb.read(0x31), 0x11);

    // DMG retrigger near a fetch corrupts the first four wave-RAM bytes.
    APU corrupt;
    corrupt.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) {
        corrupt.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    }
    corrupt.write(0x1A, 0x80);
    corrupt.write(0x1C, 0x20);
    corrupt.write(0x1D, 0xFE);
    corrupt.write(0x1E, 0x80 | 0x07);  // freq 0x7FE -> 4 T per fetch
    corrupt.tick(42);                  // first fetch at 10, then every 4: pos 9
    CHECK_EQ(corrupt.wave_position(), 9);
    corrupt.tick(2);                   // about to fetch
    corrupt.write(0x1E, 0x80 | 0x07);  // retrigger -> aligned group 4..7
    corrupt.write(0x1A, 0x00);
    CHECK_EQ(corrupt.read(0x30), 0x14);
    CHECK_EQ(corrupt.read(0x31), 0x15);
    CHECK_EQ(corrupt.read(0x32), 0x16);
    CHECK_EQ(corrupt.read(0x33), 0x17);
}

// ---------------------------------------------------------------------------
// 7. DACs per channel, NR52 power and mixer/panning
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_dac_and_nr52_power) {
    // CH1/CH2/CH4 DACs are enabled by NRx2 bits 3-7 being non-zero.
    APU a;
    a.write(0x26, 0x80);
    a.write(0x11, 0x80);
    a.write(0x12, 0x07);  // DAC off
    a.write(0x13, 0x00);
    a.write(0x14, 0x80 | 0x06);  // trigger does nothing without DAC
    CHECK(!a.channel_enabled(0));
    CHECK_EQ(a.read(0x26) & 0x01, 0x00);
    a.write(0x12, 0x08);  // DAC on, volume 0
    a.write(0x14, 0x80 | 0x06);
    CHECK(a.channel_enabled(0));
    CHECK_EQ(a.read(0x26) & 0x01, 0x01);
    CHECK_EQ(a.channel_digital(0), 0);  // volume 0
    a.write(0x12, 0x00);  // DAC off stops the channel at once
    CHECK(!a.channel_enabled(0));
    CHECK_EQ(a.read(0x26) & 0x01, 0x00);

    a.write(0x16, 0x80);
    a.write(0x17, 0x07);
    a.write(0x19, 0x80 | 0x06);
    CHECK(!a.channel_enabled(1));
    a.write(0x17, 0x08);
    a.write(0x19, 0x80 | 0x06);
    CHECK(a.channel_enabled(1));
    a.write(0x17, 0x00);
    CHECK(!a.channel_enabled(1));

    a.write(0x20, 0x00);
    a.write(0x21, 0x07);
    a.write(0x23, 0x80);
    CHECK(!a.channel_enabled(3));
    a.write(0x21, 0x08);
    a.write(0x23, 0x80);
    CHECK(a.channel_enabled(3));
    a.write(0x21, 0x00);
    CHECK(!a.channel_enabled(3));

    // CH3 DAC is controlled only by NR30 bit 7; NR32 mute does not stop it.
    a.write(0x1A, 0x00);
    a.write(0x1B, 0x00);
    a.write(0x1C, 0x20);
    a.write(0x1D, 0x00);
    a.write(0x1E, 0x80 | 0x06);
    CHECK(!a.channel_enabled(2));
    a.write(0x1A, 0x80);
    a.write(0x1E, 0x80 | 0x06);
    CHECK(a.channel_enabled(2));
    CHECK_EQ(a.read(0x26) & 0x04, 0x04);
    a.write(0x1C, 0x00);
    CHECK(a.channel_enabled(2));
    CHECK_EQ(a.channel_digital(2), 0);
    a.write(0x1A, 0x00);
    CHECK(!a.channel_enabled(2));

    // An enabled DAC whose channel is inactive still emits digital 0
    // (analog +15) into the mixer; with all DACs off the output is silent.
    APU mix;
    mix.write(0x26, 0x80);
    mix.write(0x24, 0x77);
    mix.write(0x25, 0x88);  // CH4 both
    mix.write(0x21, 0x08);  // DAC on, volume 0, NOT triggered
    mix.tick(300);
    CHECK(!mix.samples().empty());
    CHECK(int(mix.samples()[0]) > 7000);
    CHECK_EQ(int(mix.samples()[0]), int(mix.samples()[1]));

    APU off;
    off.write(0x26, 0x80);
    off.write(0x24, 0x77);
    off.write(0x25, 0xFF);
    off.tick(1000);
    CHECK(!off.samples().empty());
    bool all_zero = true;
    for (int16_t v : off.samples()) {
        if (v != 0) all_zero = false;
    }
    CHECK(all_zero);

    // NR52 power-off: clears registers and channels, keeps wave RAM, mutes
    // output. DMG keeps the length counters (writeable while off); CGB
    // clears length counters on power-on.
    APU dmg;
    dmg.set_cgb(false);
    dmg.write(0x26, 0x80);
    dmg.write(0x24, 0x77);
    dmg.write(0x25, 0xFF);
    dmg.write(0x30, 0xAB);
    dmg.write(0x11, 0x80);
    dmg.write(0x12, 0xF0);
    dmg.write(0x13, 0x00);
    dmg.write(0x14, 0x80 | 0x03);
    dmg.write(0x10, 0x7F);  // non-zero register value, no trigger
    CHECK_EQ(dmg.read(0x10), 0xFF);
    dmg.write(0x1A, 0x80);
    dmg.write(0x1E, 0x80 | 0x06);
    CHECK(dmg.channel_enabled(0));
    CHECK(dmg.channel_enabled(2));
    dmg.write(0x26, 0x00);
    CHECK(!dmg.powered());
    CHECK_EQ(dmg.read(0x26), 0x70);
    CHECK_EQ(dmg.read(0x10), 0x80);
    CHECK_EQ(dmg.read(0x24), 0x00);
    CHECK_EQ(dmg.read(0x25), 0x00);
    CHECK_EQ(dmg.read(0x30), 0xAB);
    CHECK(!dmg.channel_enabled(0));
    CHECK(!dmg.channel_enabled(1));
    CHECK(!dmg.channel_enabled(2));
    CHECK(!dmg.channel_enabled(3));
    dmg.clear_samples();
    dmg.tick(1000);
    all_zero = true;
    for (int16_t v : dmg.samples()) {
        if (v != 0) all_zero = false;
    }
    CHECK(all_zero);

    // DMG: write a length while off; it survives power-on.
    dmg.write(0x16, 0x3F);  // NR21 while off -> length 1
    dmg.write(0x26, 0x80);
    dmg.write(0x17, 0xF0);
    dmg.write(0x19, 0x80 | 0x40 | 0x06);  // trigger + length enable
    CHECK_EQ(dmg.read(0x26) & 0x02, 0x02);
    dmg.clock_frame_sequencer();  // step 0: length 1 -> 0
    CHECK_EQ(dmg.read(0x26) & 0x02, 0x00);

    // CGB: power-on clears the length counter, so trigger reloads 64.
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    cgb.write(0x16, 0x3F);
    cgb.write(0x17, 0xF0);
    cgb.write(0x26, 0x00);
    cgb.write(0x26, 0x80);
    CHECK_EQ(cgb.read(0x26), 0xF0);
    cgb.write(0x17, 0xF0);
    cgb.write(0x19, 0x80 | 0x40 | 0x06);
    CHECK_EQ(cgb.read(0x26) & 0x02, 0x02);
    cgb.clock_frame_sequencer();  // 64 -> 63, channel stays on
    CHECK_EQ(cgb.read(0x26) & 0x02, 0x02);
}

GB_TEST(round12_apu_mixer_panning_nr50) {
    // NR51: each channel's left/right bits route an enabled inactive DAC
    // (digital 0 -> analog +15) to exactly the selected side(s).
    const uint8_t left_bit[4] = {0x10, 0x20, 0x40, 0x80};
    const uint8_t right_bit[4] = {0x01, 0x02, 0x04, 0x08};
    for (int ch = 0; ch < 4; ++ch) {
        for (int mode = 0; mode < 3; ++mode) {
            APU a;
            a.write(0x26, 0x80);
            a.write(0x24, 0x77);  // max volume L/R
            const uint8_t pan = uint8_t((mode == 0 || mode == 2 ? left_bit[ch] : 0) |
                                        (mode == 1 || mode == 2 ? right_bit[ch] : 0));
            a.write(0x25, pan);
            if (ch == 2) {
                a.write(0x1A, 0x80);  // CH3 DAC on
            } else {
                const uint8_t env_reg = ch == 0 ? 0x12 : (ch == 1 ? 0x17 : 0x21);
                a.write(env_reg, 0x08);  // DAC on, volume 0, no trigger
            }
            a.tick(300);
            CHECK(!a.samples().empty());
            const bool left_on = (mode == 0 || mode == 2);
            const bool right_on = (mode == 1 || mode == 2);
            if (left_on) {
                CHECK(int(a.samples()[0]) > 7000);
            } else {
                CHECK_EQ(int(a.samples()[0]), 0);
            }
            if (right_on) {
                CHECK(int(a.samples()[1]) > 7000);
            } else {
                CHECK_EQ(int(a.samples()[1]), 0);
            }
        }
    }

    // NR50 master volumes: 7 -> 8x, 0 -> 1x (not mute), independent L/R.
    APU v;
    v.write(0x26, 0x80);
    v.write(0x25, 0x88);  // CH4 both
    v.write(0x21, 0x08);  // DAC on, no trigger
    v.write(0x24, 0x70);  // left vol 7, right vol 0
    v.tick(300);
    CHECK(!v.samples().empty());
    const int l = v.samples()[0];
    const int r = v.samples()[1];
    CHECK(l > 7000);
    CHECK(r > 800 && r < 1200);
    CHECK(l / r >= 6 && l / r <= 9);
}

// ---------------------------------------------------------------------------
// 8. Link cable at machine level: exact byte timing and interrupt flags
// ---------------------------------------------------------------------------

GB_TEST(round12_link_byte_timing_and_irq) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_test.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy master;
    GameBoy slave;
    std::string error;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);
    // Exact timing test: disable the default 8-T link delay explicitly.
    master.set_serial_cable_delay(0);
    slave.set_serial_cable_delay(0);
    master.connect_serial(slave);

    master.write(0xFF01, 0x96);
    slave.write(0xFF01, 0x3A);
    slave.write(0xFF02, 0x80);  // external clock
    master.write(0xFF02, 0x81); // internal clock, 8192 Hz (512 T per bit)
    CHECK(master.serial().internal_clock());
    CHECK(slave.serial().external_clock_pending());

    // 3 bits = 3 * 512 T = 384 M-cycles (4 T each).
    for (int i = 0; i < 384; ++i) {
        master.tick();
        slave.tick();
    }
    CHECK(master.serial().transferring());
    CHECK(slave.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), 0xB1);
    CHECK_EQ(int(slave.read(0xFF01)), 0xD4);
    CHECK_EQ(master.serial_log().size(), size_t(0));
    CHECK_EQ(slave.serial_log().size(), size_t(0));
    CHECK_EQ(master.read(0xFF0F) & 0x08, 0x00);
    CHECK_EQ(slave.read(0xFF0F) & 0x08, 0x00);

    // 1023 M-cycles = 4092 T: seven bits done, the eighth is still pending.
    for (int i = 0; i < 1023 - 384; ++i) {
        master.tick();
        slave.tick();
    }
    CHECK(master.serial().transferring());
    CHECK(slave.serial().transferring());
    CHECK_EQ(master.serial_log().size(), size_t(0));
    CHECK_EQ(master.read(0xFF0F) & 0x08, 0x00);
    CHECK_EQ(slave.read(0xFF0F) & 0x08, 0x00);

    // The 1024th M-cycle completes the byte on both sides at 4096 T.
    master.tick();
    slave.tick();
    CHECK(!master.serial().transferring());
    CHECK(!slave.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), 0x3A);
    CHECK_EQ(int(slave.read(0xFF01)), 0x96);
    CHECK_EQ(int(master.read(0xFF02) & 0x80), 0x00);
    CHECK_EQ(int(slave.read(0xFF02) & 0x80), 0x00);
    CHECK_EQ(master.read(0xFF0F) & 0x08, 0x08);
    CHECK_EQ(slave.read(0xFF0F) & 0x08, 0x08);
    CHECK_EQ(master.serial_log().size(), size_t(1));
    CHECK_EQ(slave.serial_log().size(), size_t(1));
    CHECK_EQ(int(master.serial_log()[0]), 0x96);
    CHECK_EQ(int(slave.serial_log()[0]), 0x3A);

    // Clear the interrupt flags and exchange a second byte.
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);
    master.write(0xFF01, 0x12);
    slave.write(0xFF01, 0x34);
    slave.write(0xFF02, 0x80);
    master.write(0xFF02, 0x81);
    for (int i = 0; i < 1024; ++i) {
        master.tick();
        slave.tick();
    }
    CHECK_EQ(int(master.read(0xFF01)), 0x34);
    CHECK_EQ(int(slave.read(0xFF01)), 0x12);
    CHECK_EQ(master.serial_log().size(), size_t(2));
    CHECK_EQ(int(master.serial_log()[1]), 0x12);
    CHECK_EQ(int(slave.serial_log()[1]), 0x34);
    CHECK_EQ(master.read(0xFF0F) & 0x08, 0x08);
    CHECK_EQ(slave.read(0xFF0F) & 0x08, 0x08);
}

// ---------------------------------------------------------------------------
// 9. Link echo loop ROM: two cores, master/slave, serial IRQ, 8 bytes
// ---------------------------------------------------------------------------

GB_TEST(round12_link_echo_loop_rom) {
    const std::vector<uint8_t> master_rom = read_file(rom_dir() + "/link_echo_master.gb");
    const std::vector<uint8_t> slave_rom = read_file(rom_dir() + "/link_echo_slave.gb");
    CHECK_MSG(!master_rom.empty(), "run `make roms` first (link_echo_master.gb missing)");
    CHECK_MSG(!slave_rom.empty(), "run `make roms` first (link_echo_slave.gb missing)");
    if (master_rom.empty() || slave_rom.empty()) return;

    GameBoy master;
    GameBoy slave;
    std::string error;
    CHECK_MSG(master.load_rom(master_rom, &error), error);
    CHECK_MSG(slave.load_rom(slave_rom, &error), error);
    master.connect_serial(slave);

    const uint8_t expected[8] = {0x40, 0x51, 0x62, 0x73, 0x84, 0x95, 0xA6, 0xB7};
    int guard = 0;
    while (guard++ < 400000) {
        master.step_instruction();
        slave.step_instruction();
        if (master.read(0xC011) != 0 && slave.read(0xC011) != 0) break;
    }
    CHECK(guard < 400000);
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(int(master.read(0xC011)), 0x5A);
    CHECK_EQ(int(slave.read(0xC011)), 0x5A);
    CHECK_EQ(int(master.read(0xC002)), 0x00);  // no mismatch
    CHECK_EQ(int(slave.read(0xC002)), 0x00);
    CHECK_EQ(int(master.read(0xC000)), 8);
    CHECK_EQ(int(slave.read(0xC000)), 8);
    CHECK_EQ(int(master.read(0xC001)), 0xB7);
    CHECK_EQ(int(slave.read(0xC001)), 0xB7);
    CHECK_EQ(int(master.read(0xC003)), 0xB7);
    CHECK_EQ(int(slave.read(0xC003)), 0xB7);
    CHECK_EQ(int(master.read(0xC004)), 0x00);  // no pending arm
    CHECK_EQ(int(slave.read(0xC004)), 0x00);

    CHECK_EQ(master.serial_log().size(), size_t(8));
    CHECK_EQ(slave.serial_log().size(), size_t(8));
    for (int i = 0; i < 8; ++i) {
        CHECK_EQ(int(master.serial_log()[i]), expected[i]);
        CHECK_EQ(int(slave.serial_log()[i]), expected[i]);
    }
}

// ---------------------------------------------------------------------------
// 10. Amplitude / LFSR test ROM with per-phase audio capture
// ---------------------------------------------------------------------------

GB_TEST(round12_apu_amp_lfsr_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_amp_lfsr_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (apu_amp_lfsr_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.clear_audio_samples();
    std::vector<int16_t> phase[6];
    int current = 0;
    int guard = 0;
    while (gb.serial_log().size() < 6 && guard++ < 3000000) {
        const uint8_t before = gb.read(0xC000);
        gb.step_instruction();
        const uint8_t after = gb.read(0xC000);
        if (after != before) {
            gb.clear_audio_samples();
            if (after >= 1 && after <= 4) {
                current = after;
                phase[current].clear();
            } else {
                current = 0;
            }
        } else if (current >= 1 && current <= 4) {
            const auto& s = gb.audio_samples();
            phase[current].insert(phase[current].end(), s.begin(), s.end());
            gb.clear_audio_samples();
        } else {
            gb.clear_audio_samples();
        }
    }
    CHECK(guard < 3000000);
    CHECK_EQ(serial_string(gb), std::string("APU3OK"));
    CHECK_EQ(int(gb.read(0xC000)), 5);
    CHECK_EQ(int(gb.read(0xC001)), 0x5A);

    for (int p = 1; p <= 4; ++p) {
        CHECK_MSG(phase[p].size() >= 2000, "phase audio capture too short");
    }

    // Phase 1: CH2 50% square, volume 15, max master volume both sides.
    const AudioStats p1 = audio_stats(phase[1]);
    CHECK(p1.max_l > 5000 && p1.max_l <= 20000);
    CHECK(p1.min_l < -5000 && p1.min_l >= -20000);
    CHECK(p1.max_r > 5000 && p1.min_r < -5000);
    CHECK(p1.lr_equal);
    CHECK(p1.sign_changes_l >= 10);

    // Phase 2: left-only square; right side decays to silence after the
    // panning change while left keeps full amplitude.
    const size_t p2_frames = phase[2].size() / 2;
    const AudioStats p2 = audio_stats(phase[2], p2_frames / 2);
    CHECK(p2.max_l > 5000);
    CHECK(p2.min_l < -5000);
    CHECK(std::abs(p2.max_r) < 300);
    CHECK(std::abs(p2.min_r) < 300);

    // Phase 3: 15-bit LFSR noise, phase 4: 7-bit LFSR noise. Both must
    // produce stereo noise with real amplitude and many edges; the two
    // widths must yield different sample streams.
    const AudioStats p3 = audio_stats(phase[3]);
    const AudioStats p4 = audio_stats(phase[4]);
    CHECK(p3.max_l > 3000 && p3.min_l < -3000);
    CHECK(p3.max_r > 3000 && p3.min_r < -3000);
    CHECK(p3.rms_l > 800.0 && p3.rms_r > 800.0);
    CHECK(p3.sign_changes_l > 50);
    CHECK(p3.rms_lr_diff < 250.0);
    CHECK(p4.max_l > 2500 && p4.min_l < -2500);
    CHECK(p4.max_r > 2500 && p4.min_r < -2500);
    CHECK(p4.rms_l > 500.0 && p4.rms_r > 500.0);
    CHECK(p4.sign_changes_l > 50);
    CHECK(p4.rms_lr_diff < 250.0);
    bool differing = false;
    const size_t common = std::min(phase[3].size(), phase[4].size());
    for (size_t i = 0; i < common; ++i) {
        if (phase[3][i] != phase[4][i]) {
            differing = true;
            break;
        }
    }
    CHECK(differing);
}
