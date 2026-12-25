#include <algorithm>
#include <cmath>
#include <vector>

#include "test_bus.hpp"
#include "test_framework.hpp"
#include "polycore/gb/apu.hpp"

using namespace polycore::gb;

GB_TEST(apu_power_and_register_masks) {
    APU apu;
    // APU starts powered off: registers read their masks, NR52 = 0x70.
    CHECK(!apu.powered());
    CHECK_EQ(apu.read(0x26), 0x70);
    CHECK_EQ(apu.read(0x10), 0x80);
    CHECK_EQ(apu.read(0x11), 0x3F);
    CHECK_EQ(apu.read(0x12), 0x00);
    CHECK_EQ(apu.read(0x13), 0xFF);
    CHECK_EQ(apu.read(0x14), 0xBF);
    CHECK_EQ(apu.read(0x24), 0x00);
    CHECK_EQ(apu.read(0x25), 0x00);
    CHECK_EQ(apu.read(0x15), 0xFF);

    // Writes are ignored while off
    apu.write(0x12, 0x77);
    apu.write(0x24, 0x77);
    CHECK_EQ(apu.read(0x12), 0x00);
    CHECK_EQ(apu.read(0x24), 0x00);

    // Power on
    apu.write(0x26, 0x80);
    CHECK(apu.powered());
    CHECK_EQ(apu.read(0x26), 0xF0);

    apu.write(0x10, 0x7F);
    CHECK_EQ(apu.read(0x10), 0xFF);
    apu.write(0x11, 0xC0);  // duty 3, length load 0
    CHECK_EQ(apu.read(0x11), 0xFF);
    apu.write(0x12, 0xF3);
    CHECK_EQ(apu.read(0x12), 0xF3);
    apu.write(0x13, 0xAB);
    CHECK_EQ(apu.read(0x13), 0xFF);  // write-only
    apu.write(0x14, 0xFF);
    CHECK_EQ(apu.read(0x14), 0xFF);
    apu.write(0x14, 0x40);  // length enable + freq high bits 0
    CHECK_EQ(apu.read(0x14), 0xFF);  // all bits read 1, bit 6 readable
    apu.write(0x14, 0x00);
    CHECK_EQ(apu.read(0x14), 0xBF);
    apu.write(0x1A, 0x80);  // NR30
    CHECK_EQ(apu.read(0x1A), 0xFF);
    apu.write(0x1C, 0x60);  // NR32
    CHECK_EQ(apu.read(0x1C), 0xFF);
    apu.write(0x20, 0x3F);  // NR41
    CHECK_EQ(apu.read(0x20), 0xFF);
    apu.write(0x24, 0x77);
    CHECK_EQ(apu.read(0x24), 0x77);
    apu.write(0x25, 0xF3);
    CHECK_EQ(apu.read(0x25), 0xF3);

    // Wave RAM is always accessible while CH3 is inactive
    apu.write(0x30, 0x12);
    apu.write(0x3F, 0x34);
    CHECK_EQ(apu.read(0x30), 0x12);
    CHECK_EQ(apu.read(0x3F), 0x34);

    // Power off clears NR10-NR51 (wave RAM is preserved)
    apu.write(0x26, 0x00);
    CHECK(!apu.powered());
    CHECK_EQ(apu.read(0x26), 0x70);
    CHECK_EQ(apu.read(0x12), 0x00);
    CHECK_EQ(apu.read(0x24), 0x00);
    CHECK_EQ(apu.read(0x25), 0x00);
    CHECK_EQ(apu.read(0x30), 0x12);
    CHECK_EQ(apu.read(0x3F), 0x34);
}

GB_TEST(apu_square_trigger_and_length) {
    APU apu;
    apu.write(0x26, 0x80);
    // CH1: 50% duty, volume 15, freq 0x7FF, length load 63 (1 step)
    apu.write(0x10, 0x00);  // no sweep
    apu.write(0x11, 0x80 | 0x3F);
    apu.write(0x12, 0xF0);
    apu.write(0x13, 0xFF);
    apu.write(0x14, 0x40);  // length enable, no trigger yet
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);

    apu.write(0x14, 0x80 | 0x40 | 0x07);  // trigger + length enable + freq high
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);  // CH1 running

    // Frame sequencer step 0 clocks the length counter: 1 -> 0 disables CH1
    apu.clock_frame_sequencer();
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);

    // Without length enable the channel keeps running through all steps
    apu.write(0x11, 0x80 | 0x30);  // length = 16
    apu.write(0x14, 0x80 | 0x07);
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);
    for (int i = 0; i < 7; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);

    // DAC off (upper 5 bits of NR12 zero) disables the channel at once
    apu.write(0x12, 0x07);
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);
    // Trigger with DAC off does not start the channel
    apu.write(0x14, 0x80 | 0x07);
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);

    // CH2 behaves the same
    apu.write(0x16, 0x80 | 0x3F);
    apu.write(0x17, 0xF0);
    apu.write(0x18, 0xFF);
    apu.write(0x19, 0x80 | 0x40 | 0x07);
    CHECK_EQ(apu.read(0x26) & 0x02, 0x02);
    apu.clock_frame_sequencer();
    CHECK_EQ(apu.read(0x26) & 0x02, 0x00);
}

GB_TEST(apu_sweep) {
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x11, 0x80);
    apu.write(0x12, 0xF0);

    // Overflow check on trigger: 0x7FF + 0x3FF > 0x7FF disables CH1
    apu.write(0x10, 0x11);  // pace 1, add, shift 1
    apu.write(0x13, 0xFF);
    apu.write(0x14, 0x80 | 0x07);  // freq 0x7FF
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);

    // Valid positive sweep: freq 0x200 -> trigger stores 0x300 (next 0x480
    // still fits), so CH1 stays enabled and NR14 reflects the new freq.
    apu.write(0x10, 0x11);
    apu.write(0x13, 0x00);
    apu.write(0x14, 0x80 | 0x02);  // freq 0x200
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((apu.channel_frequency(0) >> 8) & 0x07), 0x03);  // 0x300 high bits

    // Frame sequencer steps 0/2/4/6 clock length and sweep; the sweep timer
    // (reloaded with pace 1) expires on step 2: 0x300 + 0x180 = 0x480.
    apu.clock_frame_sequencer();  // step 0
    apu.clock_frame_sequencer();  // step 1
    apu.clock_frame_sequencer();  // step 2: sweep -> 0x480
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((apu.channel_frequency(0) >> 8) & 0x07), 0x04);
    apu.clock_frame_sequencer();  // step 3
    apu.clock_frame_sequencer();  // step 4
    apu.clock_frame_sequencer();  // step 5
    apu.clock_frame_sequencer();  // step 6: sweep -> 0x6C0, next 0xA20 > 0x7FF
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);

    // Negate mode: 0x600 - 0x300 = 0x300; clearing the negate bit after a
    // negation disables CH1 (obsolete negate quirk).
    apu.write(0x10, 0x19);  // pace 1, negate, shift 1
    apu.write(0x13, 0x00);
    apu.write(0x14, 0x80 | 0x06);  // freq 0x600
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);
    CHECK_EQ(((apu.channel_frequency(0) >> 8) & 0x07), 0x03);
    apu.write(0x10, 0x11);  // negate cleared
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);
}

GB_TEST(apu_wave_channel) {
    APU apu;
    apu.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) apu.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    CHECK_EQ(apu.read(0x30), 0x10);

    apu.write(0x1A, 0x80);  // DAC on
    apu.write(0x1B, 0xF0);  // length = 16
    apu.write(0x1C, 0x20);  // 100% volume
    apu.write(0x1D, 0xFF);
    apu.write(0x1E, 0x80 | 0x07);  // trigger
    CHECK_EQ(apu.read(0x26) & 0x04, 0x04);

    // DMG: wave RAM is blocked while CH3 is active
    CHECK_EQ(apu.read(0x30), 0xFF);
    apu.write(0x30, 0xEE);
    // CGB: wave RAM access hits the byte CH3 is currently reading
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0xFF);
    cgb.write(0x1E, 0x80 | 0x07);
    CHECK_EQ(cgb.read(0x26) & 0x04, 0x04);
    // Position is 0 right after the trigger -> current byte is wave RAM[0]
    CHECK_EQ(cgb.read(0x30), 0x10);
    CHECK_EQ(cgb.read(0x35), 0x10);  // any address maps to the current byte
    cgb.write(0x3F, 0x99);           // writes the current byte (wave RAM[0])
    cgb.write(0x1A, 0x00);           // DAC off -> channel stops, RAM free again
    CHECK_EQ(cgb.read(0x26) & 0x04, 0x00);
    CHECK_EQ(cgb.read(0x30), 0x99);
    CHECK_EQ(cgb.read(0x31), 0x11);

    // Length counter: CH3 has 256 steps
    apu.write(0x1B, 0xFF);  // length = 1
    apu.write(0x1E, 0x80 | 0x40 | 0x07);
    CHECK_EQ(apu.read(0x26) & 0x04, 0x04);
    apu.clock_frame_sequencer();
    CHECK_EQ(apu.read(0x26) & 0x04, 0x00);

    // DAC off stops the channel; wave RAM accessible again (DMG value unchanged)
    apu.write(0x1B, 0x00);
    apu.write(0x1E, 0x80 | 0x07);
    CHECK_EQ(apu.read(0x26) & 0x04, 0x04);
    apu.write(0x1A, 0x00);
    CHECK_EQ(apu.read(0x26) & 0x04, 0x00);
    CHECK_EQ(apu.read(0x30), 0x10);  // the blocked write did not change it
}

GB_TEST(apu_noise_channel) {
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x20, 0x3F);  // length 1
    apu.write(0x21, 0xF0);  // volume 15
    apu.write(0x22, 0x00);
    apu.write(0x23, 0x80 | 0x40);  // trigger + length enable
    CHECK_EQ(apu.read(0x26) & 0x08, 0x08);
    apu.clock_frame_sequencer();
    CHECK_EQ(apu.read(0x26) & 0x08, 0x00);

    // Trigger again without length enable: stays on
    apu.write(0x23, 0x80);
    CHECK_EQ(apu.read(0x26) & 0x08, 0x08);
    // DAC off disables the channel
    apu.write(0x21, 0x00);
    CHECK_EQ(apu.read(0x26) & 0x08, 0x00);
}

GB_TEST(apu_sample_generation) {
    // CH2 square wave, 50% duty, volume 15, max volume both sides.
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);  // NR50: max volume L/R
    apu.write(0x25, 0xFF);  // NR51: all channels both sides
    apu.write(0x16, 0x80);  // 50% duty
    apu.write(0x17, 0xF0);  // volume 15, no envelope
    apu.write(0x18, 0x00);
    apu.write(0x19, 0x80 | 0x06);  // trigger, freq 0x600

    apu.tick(4194304 / 10);  // 0.1 seconds of base clock
    const auto& s = apu.samples();
    CHECK(s.size() >= 2 * 4400);
    CHECK(s.size() <= 2 * 4430);
    bool non_zero = false;
    bool left_eq_right = true;
    int max_abs = 0;
    for (size_t i = 0; i + 1 < s.size(); i += 2) {
        if (s[i] != 0 || s[i + 1] != 0) non_zero = true;
        if (s[i] != s[i + 1]) left_eq_right = false;
        const int a = std::abs(int(s[i]));
        if (a > max_abs) max_abs = a;
    }
    CHECK(non_zero);
    CHECK(left_eq_right);
    CHECK(max_abs > 1000);  // a single square channel at max volume is loud
    // Triggering from inactive suppresses the first sample (Mesen FirstStep /
    // SameBoy sample_surpressed): the initial output is digital 0 = analog +15,
    // so the first sample is positive; the 50% wave then reaches negative values.
    CHECK(s[0] > 0);
    bool any_negative = false;
    for (size_t i = 0; i + 1 < s.size(); i += 2) {
        if (s[i] < -1000) any_negative = true;
    }
    CHECK(any_negative);

    // 12.5% duty starts with suppressed digital 0 -> analog +15 -> positive
    APU apu2;
    apu2.write(0x26, 0x80);
    apu2.write(0x24, 0x77);
    apu2.write(0x25, 0xFF);
    apu2.write(0x16, 0x00);  // 12.5% duty
    apu2.write(0x17, 0xF0);
    apu2.write(0x18, 0x00);
    apu2.write(0x19, 0x80 | 0x06);
    apu2.tick(1000);
    CHECK(!apu2.samples().empty());
    CHECK(apu2.samples()[0] > 0);

    // A powered-off APU produces silence but still emits sample frames
    APU silent;
    silent.clear_samples();
    silent.tick(1000);
    CHECK(!silent.samples().empty());
    bool all_zero = true;
    for (int16_t v : silent.samples()) {
        if (v != 0) all_zero = false;
    }
    CHECK(all_zero);

    // Powering off an active APU silences it. The first sample may still
    // carry the box-filter window from before the power-off.
    apu.write(0x26, 0x00);
    apu.clear_samples();
    apu.tick(4000);
    CHECK(apu.samples().size() > 2);
    bool tail_zero = true;
    for (size_t i = 2; i < apu.samples().size(); ++i) {
        if (apu.samples()[i] != 0) tail_zero = false;
    }
    CHECK(tail_zero);
}

GB_TEST(apu_serialize) {
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
    apu.write(0x11, 0x80 | 0x20);
    apu.write(0x12, 0xF2);
    apu.write(0x13, 0x40);
    apu.write(0x14, 0x80 | 0x05);
    apu.write(0x30, 0xAB);
    apu.tick(5000);

    StateIO out;
    apu.serialize(out);
    const std::vector<uint8_t> blob = out.take();

    APU restored;
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK(restored.powered());
    CHECK_EQ(restored.read(0x26), apu.read(0x26));
    CHECK_EQ(restored.read(0x12), apu.read(0x12));
    CHECK_EQ(restored.read(0x13), 0xFF);  // write-only, still 0xFF
    CHECK_EQ(restored.read(0x30), 0xAB);

    apu.tick(20000);
    restored.tick(20000);
    CHECK_EQ(restored.read(0x26), apu.read(0x26));
}

GB_TEST(apu_extra_length_clock) {
    APU apu;
    apu.write(0x26, 0x80);
    // Let the frame sequencer pass step 0 (length is disabled, so the length
    // counter stays at 1) -> the next step (1) is not a length step.
    apu.write(0x11, 0x80 | 0x3F);  // length = 1
    apu.write(0x12, 0xF0);
    apu.clock_frame_sequencer();   // step 0
    CHECK_EQ(apu.frame_step(), 1);
    apu.write(0x14, 0x80 | 0x07);  // trigger, length disabled
    CHECK_EQ(apu.read(0x26) & 0x01, 0x01);
    // Enabling length (0 -> 1) on NR14 while the next step is not a length
    // step clocks the length counter once immediately: 1 -> 0 disables CH1.
    apu.write(0x14, 0x40 | 0x07);
    CHECK_EQ(apu.read(0x26) & 0x01, 0x00);

    // Same enable when the next step IS a length step: no extra clock.
    APU apu2;
    apu2.write(0x26, 0x80);
    apu2.write(0x11, 0x80 | 0x3F);
    apu2.write(0x12, 0xF0);
    apu2.write(0x14, 0x80 | 0x07);  // trigger at fs_step 0, length disabled
    CHECK_EQ(apu2.read(0x26) & 0x01, 0x01);
    apu2.write(0x14, 0x40 | 0x07);  // enable length, fs_step 0 (even)
    CHECK_EQ(apu2.read(0x26) & 0x01, 0x01);  // still running
    apu2.clock_frame_sequencer();            // step 0 clocks 1 -> 0
    CHECK_EQ(apu2.read(0x26) & 0x01, 0x00);

    // Enabling with trigger set does not disable the channel early; the
    // trigger then reloads a zeroed counter.
    APU apu3;
    apu3.write(0x26, 0x80);
    apu3.write(0x11, 0x80 | 0x3F);
    apu3.write(0x12, 0xF0);
    apu3.clock_frame_sequencer();  // fs_step = 1
    apu3.write(0x14, 0x80 | 0x07);  // trigger, length disabled
    apu3.write(0x14, 0xC0 | 0x07);  // enable + trigger while fs_step is odd
    CHECK_EQ(apu3.read(0x26) & 0x01, 0x01);
}

GB_TEST(apu_trigger_length_quirk) {
    // Build two APUs whose CH1 has length 0 and is disabled, with the frame
    // sequencer one step apart. Triggering with length enabled reloads the
    // counter, but one shorter when the next step is not a length step.
    APU odd;
    odd.write(0x26, 0x80);
    odd.write(0x11, 0x80 | 0x3F);  // length = 1
    odd.write(0x12, 0xF0);
    odd.write(0x14, 0x80 | 0x40 | 0x07);  // trigger + length enable
    odd.clock_frame_sequencer();  // step 0: length 1 -> 0, CH1 off
    CHECK_EQ(odd.read(0x26) & 0x01, 0x00);
    CHECK_EQ(odd.frame_step(), 1);
    odd.write(0x14, 0x80 | 0x40 | 0x07);  // trigger at fs_step 1 (odd)
    CHECK_EQ(odd.read(0x26) & 0x01, 0x01);

    APU even;
    even.write(0x26, 0x80);
    even.write(0x11, 0x80 | 0x3F);
    even.write(0x12, 0xF0);
    even.write(0x14, 0x80 | 0x40 | 0x07);
    even.clock_frame_sequencer();  // step 0: length 1 -> 0, off, fs_step = 1
    even.clock_frame_sequencer();  // step 1 -> fs_step = 2 (even)
    CHECK_EQ(even.frame_step(), 2);
    even.write(0x14, 0x80 | 0x40 | 0x07);  // trigger at fs_step 2 (even)
    CHECK_EQ(even.read(0x26) & 0x01, 0x01);

    auto steps_until_off = [](APU& apu) {
        int steps = 0;
        while ((apu.read(0x26) & 0x01) && steps < 400) {
            apu.clock_frame_sequencer();
            ++steps;
        }
        return steps;
    };
    const int odd_steps = steps_until_off(odd);
    const int even_steps = steps_until_off(even);
    // With the quirk odd has 63 length clocks (126 steps from phase 1);
    // without it even needs 64 clocks (127 steps from phase 2).
    CHECK_EQ(odd_steps, 126);
    CHECK_EQ(even_steps, 127);

    // Channel 3 (256 steps) and channel 4 (64 steps) use the same quirk.
    APU ch4;
    ch4.write(0x26, 0x80);
    ch4.write(0x20, 0x3F);  // length = 1
    ch4.write(0x21, 0xF0);
    ch4.write(0x23, 0x80 | 0x40);  // trigger + length enable
    ch4.clock_frame_sequencer();  // step 0: 1 -> 0, off
    CHECK_EQ(ch4.read(0x26) & 0x08, 0x00);
    ch4.write(0x23, 0x80 | 0x40);  // trigger at fs_step 1 (odd)
    CHECK_EQ(ch4.read(0x26) & 0x08, 0x08);
}

GB_TEST(apu_frame_sequencer_delay) {
    // Power-on with DIV APU bit high (Mesen _skipFirstEventCounter = 2,
    // SameBoy skip_div_event): both models skip the next sequencer event,
    // then start at step 0. The pending skip also counts as an odd step for
    // the extra length clock condition.
    for (bool is_cgb : {false, true}) {
        APU a;
        a.set_cgb(is_cgb);
        a.reset();
        a.set_div_apu_level(true);  // level at the NR52 power-on write
        a.write(0x26, 0x80);
        CHECK_EQ(a.frame_step(), 0);
        CHECK(a.frame_skip_pending());
        // CH2: volume 0, envelope up, period 1.
        a.write(0x16, 0x80);  // NR21
        a.write(0x17, 0x09);  // NR22: volume 0, envelope up, period 1
        a.write(0x19, 0x80 | 0x06);  // NR24 trigger CH2
        CHECK_EQ(a.channel_volume(1), 0);
        a.clock_frame_sequencer();  // skipped edge (2 -> 1)
        CHECK(a.frame_skip_pending());
        CHECK_EQ(a.channel_volume(1), 0);
        CHECK_EQ(a.frame_step(), 0);
        a.clock_frame_sequencer();  // step 0 (length), counter cleared
        CHECK(!a.frame_skip_pending());
        CHECK_EQ(a.frame_step(), 1);
        for (int i = 0; i < 7; ++i) a.clock_frame_sequencer();  // steps 1..7
        CHECK_EQ(a.channel_volume(1), 1);
        CHECK_EQ(a.frame_step(), 0);
    }

    // Enabling length while the power-on skip is pending extra-clocks the
    // counter immediately (Mesen ProcessLengthEnableFlag includes the skip
    // counter in the non-length-step condition).
    for (bool is_cgb : {false, true}) {
        APU a;
        a.set_cgb(is_cgb);
        a.reset();
        a.set_div_apu_level(true);
        a.write(0x26, 0x80);
        a.write(0x11, 0x80 | 0x3F);  // CH1 length = 1
        a.write(0x12, 0xF0);
        a.write(0x14, 0x80 | 0x07);  // trigger, length disabled
        CHECK_EQ(a.read(0x26) & 0x01, 0x01);
        a.write(0x14, 0x40 | 0x07);  // enable length: skip pending -> clock
        CHECK_EQ(a.read(0x26) & 0x01, 0x00);
    }

    // Low DIV bit: no delay on either model.
    for (bool is_cgb : {false, true}) {
        APU low;
        low.set_cgb(is_cgb);
        low.reset();
        low.set_div_apu_level(false);
        low.write(0x26, 0x80);
        CHECK_EQ(low.frame_step(), 0);
        CHECK(!low.frame_skip_pending());
        low.clock_frame_sequencer();
        CHECK_EQ(low.frame_step(), 1);
    }
}

GB_TEST(apu_zombie_mode) {
    // CH1: volume 10, envelope down, period 3, triggered
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x11, 0x80);
    apu.write(0x12, 0xA3);
    apu.write(0x14, 0x80 | 0x06);
    CHECK_EQ(apu.channel_volume(0), 10);
    // Same direction, period cleared to 0: old period was non-zero -> no change
    apu.write(0x12, 0xA0);
    CHECK_EQ(apu.channel_volume(0), 10);
    // Same direction, old period 0 and new period 1 -> volume decreases by 1
    apu.write(0x12, 0xA1);
    CHECK_EQ(apu.channel_volume(0), 9);
    // Direction change to increase with non-zero old period: 14 - volume
    apu.write(0x12, 0xA8);  // value & 7 = 0, raise = 1
    CHECK_EQ(apu.channel_volume(0), 5);

    // Direction change to increase with period 0 and running envelope:
    // volume ^= 0x0F
    APU apu2;
    apu2.write(0x26, 0x80);
    apu2.write(0x16, 0x80);  // CH2
    apu2.write(0x17, 0xA0);  // volume 10, down, period 0
    apu2.write(0x19, 0x80 | 0x06);
    CHECK_EQ(apu2.channel_volume(1), 10);
    apu2.write(0x17, 0xA8);  // raise, period 0
    CHECK_EQ(apu2.channel_volume(1), 5);  // 10 ^ 0x0F

    // Increase -> decrease: 16 - volume (masked to 4 bits)
    APU apu3;
    apu3.write(0x26, 0x80);
    apu3.write(0x16, 0x80);
    apu3.write(0x17, 0xF0);  // volume 15, down, period 0
    apu3.write(0x19, 0x80 | 0x06);
    apu3.write(0x17, 0xF8);  // switch to raise: 15 ^ 0x0F = 0
    CHECK_EQ(apu3.channel_volume(1), 0);

    // Envelope reaching its boundary stops further automatic changes;
    // zombie writes still apply direction changes but no period-0 step.
    APU apu4;
    apu4.write(0x26, 0x80);
    apu4.write(0x16, 0x80);
    apu4.write(0x17, 0xF9);  // volume 15, raise, period 1
    apu4.write(0x19, 0x80 | 0x06);
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();
    apu4.clock_frame_sequencer();  // step 7: envelope tick -> at 15, stopped
    CHECK_EQ(apu4.channel_volume(1), 15);
    apu4.write(0x17, 0xF0);  // raise -> decrease: 16 - 15 = 1
    CHECK_EQ(apu4.channel_volume(1), 1);
    apu4.write(0x17, 0xF1);  // same direction, period 0 -> 1 at 1, but stopped
    CHECK_EQ(apu4.channel_volume(1), 1);

    // Noise channel uses the same rules: volume 10, down -> raise period 0
    APU noise;
    noise.write(0x26, 0x80);
    noise.write(0x21, 0xA0);
    noise.write(0x23, 0x80);
    CHECK_EQ(noise.channel_volume(3), 10);
    noise.write(0x21, 0xA8);
    CHECK_EQ(noise.channel_volume(3), 5);  // 10 ^ 0x0F

    // Mesen DAC-off write (value & 0xF8 == 0): volume is forced to 0
    // without direction-change arithmetic, while the envelope fields update
    // and the channel disables (DAC off). Start from volume 10, down, period
    // 0, then write 0x07 (raise bit set, period 7): 10 would warped to
    // 10 ^ 0x0F = 5 or 14 - 10 = 4 without the special case.
    APU dacoff;
    dacoff.write(0x26, 0x80);
    dacoff.write(0x16, 0x80);
    dacoff.write(0x17, 0xA0);
    dacoff.write(0x19, 0x80 | 0x06);
    CHECK_EQ(dacoff.channel_volume(1), 10);
    dacoff.write(0x17, 0x07);
    CHECK_EQ(dacoff.channel_volume(1), 0);
    CHECK(!dacoff.channel_enabled(1));
    CHECK_EQ(dacoff.read(0x26) & 0x02, 0x00);
    // The DAC-off fade starts from the actual mixer-side level and lasts
    // exactly 1024 base clocks. The fresh CH2 trigger has first-step
    // suppression, so the pre-write mixer level is digital 0 (analog +15),
    // not the PCM tap's duty*volume digital 10 (old model analog -5).
    CHECK_EQ(dacoff.dac_fade_remaining(1), APU::kDacFadeCycles);
    dacoff.tick(1);
    CHECK_EQ(dacoff.dac_fade_remaining(1), APU::kDacFadeCycles - 1);
    const int32_t start_q = 15 * 65536;  // suppressed digital 0 -> analog +15
    CHECK_EQ(dacoff.dac_level_q(1), int32_t((int64_t(start_q) * (APU::kDacFadeCycles - 1)) / APU::kDacFadeCycles));
    dacoff.tick(APU::kDacFadeCycles - 1);
    CHECK_EQ(dacoff.dac_fade_remaining(1), 0);
    CHECK_EQ(dacoff.dac_level_q(1), 0);

    // Zombie state is serialized (volume survives a state round trip).
    StateIO out;
    apu.serialize(out);
    std::vector<uint8_t> blob = out.take();
    APU restored;
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(restored.channel_volume(0), apu.channel_volume(0));
    restored.write(0x12, 0xA9);  // same write on both must yield same volume
    apu.write(0x12, 0xA9);
    CHECK_EQ(restored.channel_volume(0), apu.channel_volume(0));
}

GB_TEST(apu_wave_channel_quirks) {
    // --- Sample buffer, position and first sample after trigger (DMG) ---
    APU apu;
    apu.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) {
        // byte 0 = 0x0F, byte 1 = 0x1E, byte 2 = 0x2D, ...
        apu.write(uint8_t(0x30 + i), uint8_t((i << 4) | ((15 - i) & 0x0F)));
    }
    apu.write(0x1A, 0x80);  // DAC on
    apu.write(0x1C, 0x20);  // 100%
    apu.write(0x1D, 0x00);
    apu.write(0x1E, 0x80 | 0x07);  // trigger, freq 0x700 -> 512 T per sample
    CHECK_EQ(apu.wave_position(), 0);
    CHECK_EQ(apu.wave_sample(), 0);  // buffer cleared on APU power-on, not on trigger
    CHECK_EQ(apu.channel_digital(2), 0);

    apu.tick(517);  // sample period 512 + 6 cycle trigger delay
    CHECK_EQ(apu.wave_position(), 0);
    CHECK_EQ(apu.channel_digital(2), 0);
    apu.tick(1);
    CHECK_EQ(apu.wave_position(), 1);
    CHECK_EQ(apu.wave_sample(), 0x0F);  // first read is sample index 1 (low nibble byte 0)
    CHECK_EQ(apu.channel_digital(2), 0x0F);
    apu.tick(512);
    CHECK_EQ(apu.wave_position(), 2);
    CHECK_EQ(apu.wave_sample(), 0x01);  // then index 2 (high nibble byte 1)
    apu.tick(512);
    CHECK_EQ(apu.wave_position(), 3);
    CHECK_EQ(apu.wave_sample(), 0x0E);  // index 3 (low nibble byte 1)

    // NR32 shifts the digital sample: 100% / 50% / 25% / mute.
    apu.write(0x1C, 0x40);
    CHECK_EQ(apu.channel_digital(2), 7);
    apu.write(0x1C, 0x60);
    CHECK_EQ(apu.channel_digital(2), 3);
    apu.write(0x1C, 0x00);
    CHECK_EQ(apu.channel_digital(2), 0);
    apu.write(0x1C, 0x20);
    CHECK_EQ(apu.channel_digital(2), 0x0E);

    // DMG wave RAM is blocked while CH3 is active outside the short fetch
    // window (reads 0xFF, writes ignored). Tick one cycle so the window from
    // the last fetch has closed.
    apu.tick(1);
    CHECK_EQ(apu.read(0x30), 0xFF);
    CHECK_EQ(apu.read(0x3F), 0xFF);
    apu.write(0x30, 0x99);
    apu.write(0x1A, 0x00);  // DAC off -> channel stops, RAM accessible
    CHECK_EQ(apu.read(0x26) & 0x04, 0x00);
    CHECK_EQ(apu.read(0x30), 0x0F);
    CHECK_EQ(apu.read(0x31), 0x1E);

    // --- Retrigger keeps the sample buffer, resets position (CGB) ---
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) {
        cgb.write(uint8_t(0x30 + i), uint8_t((i << 4) | ((15 - i) & 0x0F)));
    }
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x80 | 0x07);
    cgb.tick(518);  // first fetch: 512 + 6
    CHECK_EQ(cgb.wave_position(), 1);
    CHECK_EQ(cgb.wave_sample(), 0x0F);
    cgb.tick(512);  // pos 2: sample 0x01
    CHECK_EQ(cgb.wave_position(), 2);
    CHECK_EQ(cgb.wave_sample(), 0x01);
    cgb.tick(100);
    cgb.write(0x1E, 0x80 | 0x07);  // retrigger while far from the next fetch
    CHECK_EQ(cgb.wave_position(), 0);
    CHECK_EQ(cgb.wave_sample(), 0x01);  // old sample is still emitted
    CHECK_EQ(cgb.channel_digital(2), 0x01);
    cgb.tick(517);
    CHECK_EQ(cgb.wave_position(), 0);
    CHECK_EQ(cgb.wave_sample(), 0x01);
    cgb.tick(1);
    CHECK_EQ(cgb.wave_position(), 1);
    CHECK_EQ(cgb.wave_sample(), 0x0F);  // next fetch is index 1 again
    cgb.tick(512);

    // CGB active wave RAM access maps any address to the current byte.
    // Position 2 is the third sample, from byte 1 (0x1E); reads at any
    // address (including FF30) return that byte.
    CHECK_EQ(cgb.wave_position(), 2);
    CHECK_EQ(int(cgb.read(0x30)), 0x1E);
    CHECK_EQ(cgb.read(0x3F), 0x1E);
    cgb.write(0x35, 0x77);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(cgb.read(0x31), 0x77);
    CHECK_EQ(cgb.read(0x30), 0x0F);

    // APU power cycle clears the wave sample buffer again.
    APU power;
    power.write(0x26, 0x80);
    power.write(0x30, 0xFF);
    power.write(0x1A, 0x80);
    power.write(0x1C, 0x20);
    power.write(0x1E, 0x80 | 0x07);
    power.tick(518);
    CHECK_EQ(power.wave_sample(), 0x0F);
    power.write(0x26, 0x00);
    power.write(0x26, 0x80);
    power.write(0x1A, 0x80);
    power.write(0x1C, 0x20);
    power.write(0x1E, 0x80 | 0x07);
    CHECK_EQ(power.wave_sample(), 0);
}

GB_TEST(apu_wave_channel_dmg_trigger_corruption) {
    // DMG: retriggering while CH3 is about to fetch corrupts wave RAM.
    // Later byte (index 4..15): bytes 0..3 get the aligned group 4..7.
    APU dmg;
    dmg.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) dmg.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0xFE);
    dmg.write(0x1E, 0x80 | 0x07);  // freq 0x7FE -> 4 T-cycles per fetch
    dmg.tick(42);                  // first fetch at 10, then every 4: pos 9
    CHECK_EQ(dmg.wave_position(), 9);
    dmg.tick(2);                   // timer 2 (about to fetch)
    dmg.write(0x1E, 0x80 | 0x07);  // retrigger -> corruption
    CHECK_EQ(dmg.wave_position(), 0);
    dmg.write(0x1A, 0x00);
    CHECK_EQ(dmg.read(0x30), 0x14);
    CHECK_EQ(dmg.read(0x31), 0x15);
    CHECK_EQ(dmg.read(0x32), 0x16);
    CHECK_EQ(dmg.read(0x33), 0x17);
    CHECK_EQ(dmg.read(0x34), 0x14);
    CHECK_EQ(dmg.read(0x37), 0x17);

    // Current byte in 0..3: only byte 0 is overwritten with that byte.
    APU first;
    first.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) first.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    first.write(0x1A, 0x80);
    first.write(0x1C, 0x20);
    first.write(0x1D, 0xFE);
    first.write(0x1E, 0x80 | 0x07);
    first.tick(18);  // fetch at 10, then every 4: pos 3 (byte 1)
    CHECK_EQ(first.wave_position(), 3);
    first.tick(2);   // timer 2 (about to fetch byte 2)
    first.write(0x1E, 0x80 | 0x07);
    first.write(0x1A, 0x00);
    // The source byte is the byte about to be read: (3 + 1) >> 1 = 2.
    CHECK_EQ(first.read(0x30), 0x12);
    CHECK_EQ(first.read(0x31), 0x11);
    CHECK_EQ(first.read(0x32), 0x12);

    // CGB does not corrupt wave RAM on retrigger.
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0xFE);
    cgb.write(0x1E, 0x80 | 0x07);
    cgb.tick(42);
    cgb.tick(2);
    cgb.write(0x1E, 0x80 | 0x07);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(cgb.read(0x30), 0x10);
    CHECK_EQ(cgb.read(0x31), 0x11);
    CHECK_EQ(cgb.read(0x34), 0x14);
}

GB_TEST(apu_envelope_and_length_corners) {
    // --- Envelope boundary and period-0 corners (CH1, CH2, CH4) ---
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x16, 0x80);      // CH2 50% duty
    apu.write(0x17, 0x11);      // volume 1, decrease, period 1
    apu.write(0x19, 0x80 | 0x06);
    CHECK_EQ(apu.channel_volume(1), 1);
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();  // one envelope edge
    CHECK_EQ(apu.channel_volume(1), 0);
    CHECK_EQ(apu.read(0x26) & 0x02, 0x02);  // volume 0 does not disable channel
    for (int i = 0; i < 16; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.channel_volume(1), 0);
    // Retrigger reloads the initial volume and restarts the envelope.
    apu.write(0x19, 0x80 | 0x06);
    CHECK_EQ(apu.channel_volume(1), 1);

    // Increase from 14 -> 15 stops at 15; retrigger resets.
    apu.write(0x17, 0xE9);  // volume 14, raise, period 1
    apu.write(0x19, 0x80 | 0x06);
    CHECK_EQ(apu.channel_volume(1), 14);
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.channel_volume(1), 15);
    for (int i = 0; i < 16; ++i) apu.clock_frame_sequencer();
    CHECK_EQ(apu.channel_volume(1), 15);
    CHECK_EQ(apu.read(0x26) & 0x02, 0x02);

    // Starting at 0 with decrease or at 15 with increase stops immediately
    // at the first envelope edge.
    APU edge;
    edge.write(0x26, 0x80);
    edge.write(0x16, 0x80);
    edge.write(0x17, 0x09);  // volume 0, raise, period 1
    edge.write(0x19, 0x80 | 0x06);
    edge.write(0x11, 0x80);
    edge.write(0x12, 0xF9);  // CH1 volume 15, raise, period 1
    edge.write(0x14, 0x80 | 0x06);
    for (int i = 0; i < 8; ++i) edge.clock_frame_sequencer();
    CHECK_EQ(edge.channel_volume(1), 1);
    CHECK_EQ(edge.channel_volume(0), 15);
    // Changing the direction after the envelope stopped: volume 15 -> 1
    // (16 - 15) and then no automatic decreases any more.
    edge.write(0x12, 0xF0);
    CHECK_EQ(edge.channel_volume(0), 1);
    for (int i = 0; i < 8; ++i) edge.clock_frame_sequencer();
    CHECK_EQ(edge.channel_volume(0), 1);

    // Envelope period 0 disables automatic changes.
    APU off;
    off.write(0x26, 0x80);
    off.write(0x16, 0x80);
    off.write(0x17, 0xB0);  // volume 11, decrease, period 0
    off.write(0x19, 0x80 | 0x06);
    for (int i = 0; i < 32; ++i) off.clock_frame_sequencer();
    CHECK_EQ(off.channel_volume(1), 11);

    // Trigger when the next DIV-APU step clocks the envelope: the timer is
    // reloaded with period + 1, so the first envelope edge is delayed.
    APU ch4;
    ch4.write(0x26, 0x80);
    ch4.write(0x20, 0x00);
    ch4.write(0x21, 0x09);  // volume 0, raise, period 1
    for (int i = 0; i < 7; ++i) ch4.clock_frame_sequencer();  // fs_step = 7
    CHECK_EQ(ch4.frame_step(), 7);
    ch4.write(0x23, 0x80);  // trigger CH4 at step 7
    CHECK_EQ(ch4.channel_volume(3), 0);
    ch4.clock_frame_sequencer();  // step 7: timer 2 -> 1
    CHECK_EQ(ch4.channel_volume(3), 0);
    CHECK_EQ(ch4.frame_step(), 0);
    for (int i = 0; i < 8; ++i) ch4.clock_frame_sequencer();
    CHECK_EQ(ch4.channel_volume(3), 1);

    // CH4 zombie mode: same rules as CH1/CH2 but on NR42.
    APU z;
    z.write(0x26, 0x80);
    z.write(0x21, 0xA0);  // volume 10, decrease, period 0
    z.write(0x23, 0x80);
    CHECK_EQ(z.channel_volume(3), 10);
    z.write(0x21, 0xA1);  // same direction, old period 0 -> new period 1: -1
    CHECK_EQ(z.channel_volume(3), 9);
    z.write(0x21, 0xA8);  // direction change to raise (old period 1): 14 - 9 = 5
    CHECK_EQ(z.channel_volume(3), 5);
    z.write(0x21, 0xA9);  // same raise, old period 0 -> new period 1: +1
    CHECK_EQ(z.channel_volume(3), 6);

    // --- Length corners on all four channels ---
    // CH2: length 1 (load 63), enable + trigger, one length clock disables.
    APU len;
    len.write(0x26, 0x80);
    len.write(0x16, 0x80 | 0x3F);
    len.write(0x17, 0xF0);
    len.write(0x19, 0x80 | 0x40 | 0x06);
    CHECK_EQ(len.read(0x26) & 0x02, 0x02);
    len.clock_frame_sequencer();  // step 0
    CHECK_EQ(len.read(0x26) & 0x02, 0x00);

    // CH3: length 1 (NR31 = 0xFF), enable + trigger on a length step.
    len.write(0x1A, 0x80);
    len.write(0x1B, 0xFF);
    len.write(0x1C, 0x20);
    len.clock_frame_sequencer();  // step 1 -> fs_step 2 (next step is length)
    CHECK_EQ(len.frame_step(), 2);
    len.write(0x1E, 0x80 | 0x40 | 0x06);
    CHECK_EQ(len.read(0x26) & 0x04, 0x04);
    len.clock_frame_sequencer();  // step 2: length 1 -> 0
    CHECK_EQ(len.read(0x26) & 0x04, 0x00);

    // CH4: length 1, trigger on a length step (fs_step 4).
    len.write(0x20, 0x3F);
    len.write(0x21, 0xF0);
    len.clock_frame_sequencer();  // step 3 -> fs_step 4 (next step is length)
    CHECK_EQ(len.frame_step(), 4);
    len.write(0x23, 0x80 | 0x40);
    CHECK_EQ(len.read(0x26) & 0x08, 0x08);
    len.clock_frame_sequencer();  // step 4: length 1 -> 0
    CHECK_EQ(len.read(0x26) & 0x08, 0x00);

    // Extra length clock on CH3 when enabling length on a non-length step.
    APU extra;
    extra.write(0x26, 0x80);
    extra.write(0x1A, 0x80);
    extra.write(0x1B, 0xFF);  // length 1
    extra.write(0x1C, 0x20);
    extra.clock_frame_sequencer();  // step 0 -> fs_step 1 (non-length next)
    extra.write(0x1E, 0x80 | 0x06);  // trigger, length disabled
    CHECK_EQ(extra.read(0x26) & 0x04, 0x04);
    extra.write(0x1E, 0x40 | 0x06);  // enable length -> extra clock 1 -> 0
    CHECK_EQ(extra.read(0x26) & 0x04, 0x00);

    // Trigger-length quirk: load 0 -> 63 (CH2) / 255 (CH3) when next step is
    // not a length step.
    auto steps_until_off = [](APU& a, uint8_t mask) {
        int steps = 0;
        while ((a.read(0x26) & mask) && steps < 800) {
            a.clock_frame_sequencer();
            ++steps;
        }
        return steps;
    };
    APU q2;
    q2.write(0x26, 0x80);
    q2.write(0x16, 0x80 | 0x3F);  // length 1
    q2.write(0x17, 0xF0);
    q2.write(0x19, 0x80 | 0x40 | 0x06);  // trigger at fs_step 0 (length step)
    q2.clock_frame_sequencer();           // step 0: length 1 -> 0, off, fs_step 1
    CHECK_EQ(q2.read(0x26) & 0x02, 0x00);
    CHECK_EQ(q2.frame_step(), 1);
    q2.write(0x19, 0x80 | 0x40 | 0x06);  // trigger at odd step, length 0 -> 63
    CHECK_EQ(q2.read(0x26) & 0x02, 0x02);
    // Clocks at steps 2,4,6,0,...; from fs_step 1, 63 clocks take 126 steps.
    CHECK_EQ(steps_until_off(q2, 0x02), 126);

    APU q3;
    q3.write(0x26, 0x80);
    q3.write(0x1A, 0x80);
    q3.write(0x1B, 0xFF);  // length 1
    q3.write(0x1C, 0x20);
    q3.write(0x1E, 0x80 | 0x40 | 0x06);  // trigger at fs_step 0
    q3.clock_frame_sequencer();           // step 0: length 1 -> 0, off, fs_step 1
    CHECK_EQ(q3.read(0x26) & 0x04, 0x00);
    CHECK_EQ(q3.frame_step(), 1);
    q3.write(0x1E, 0x80 | 0x40 | 0x06);  // trigger at odd step, length 0 -> 255
    CHECK_EQ(q3.read(0x26) & 0x04, 0x04);
    // 255 clocks at every second step from fs_step 1 -> 510 steps.
    CHECK_EQ(steps_until_off(q3, 0x04), 510);

    // CH3 has no envelope: NR32 stays fixed and frame sequencer steps only
    // clock length/sweep, never a wave volume envelope.
    APU w;
    w.write(0x26, 0x80);
    w.write(0x30, 0xFF);
    w.write(0x1A, 0x80);
    w.write(0x1C, 0x40);  // 50%
    w.write(0x1E, 0x80 | 0x06);  // no length enable
    for (int i = 0; i < 64; ++i) w.clock_frame_sequencer();
    CHECK_EQ(w.read(0x26) & 0x04, 0x04);
    CHECK_EQ(w.read(0x1C), 0xDF);  // NR32 value 0x40 | read mask 0x9F unchanged
}

GB_TEST(apu_mixer_reference_values) {
    // Linear mixer reference: digital 0 -> +8192, digital 15 -> -8192 for one
    // channel at volume 15 with NR50 = 0x77 (master volume 8) and 480 full scale.
    const int kFull = 8192;

    // CH2 50% duty, 256 Hz at freq 0x600: amplitude, duty and frequency.
    APU ch2;
    ch2.write(0x26, 0x80);
    ch2.write(0x24, 0x77);
    ch2.write(0x25, 0x22);  // CH2 both left and right
    ch2.write(0x16, 0x80);  // 50% duty
    ch2.write(0x17, 0xF0);
    ch2.write(0x19, 0x80 | 0x06);
    ch2.tick(4194304 / 10);  // 0.1 s
    const auto& s2 = ch2.samples();
    CHECK(s2.size() >= 2 * 4400);
    int min_v = 32767, max_v = -32768;
    int neg = 0, frames = int(s2.size() / 2);
    int rising = 0, prev_sign = 0;
    int64_t sum_l = 0;
    for (int i = 0; i < frames; ++i) {
        const int l = s2[size_t(i) * 2];
        CHECK_EQ(int(s2[size_t(i) * 2 + 1]), l);  // mono centre: L == R
        if (l < min_v) min_v = l;
        if (l > max_v) max_v = l;
        if (l < 0) ++neg;
        sum_l += l;
        const int sign = l < 0 ? -1 : (l > 0 ? 1 : 0);
        if (prev_sign < 0 && sign > 0) ++rising;
        if (sign != 0) prev_sign = sign;
    }
    // The AC-coupling high-pass filter removes DC and doubles fast steps
    // (overshoot above the raw +/-8192 mixer level), but the average over
    // many cycles stays near zero and both peaks stay well within int16.
    CHECK(min_v < -8000 && min_v >= -2 * kFull);
    CHECK(max_v > 8000 && max_v <= 2 * kFull);
    CHECK(std::abs(sum_l / frames) < 300);
    const double duty = double(neg) / double(frames);
    CHECK(duty > 0.48 && duty < 0.52);
    // 256 Hz over 0.1 s = 25.6 cycles -> 25 or 26 rising edges.
    CHECK(rising >= 25 && rising <= 27);

    // All four duty settings: high (digital 15, negative) fraction.
    const double expected_duty[4] = {0.125, 0.25, 0.50, 0.75};
    for (int d = 0; d < 4; ++d) {
        APU a;
        a.write(0x26, 0x80);
        a.write(0x24, 0x77);
        a.write(0x25, 0x22);
        a.write(0x16, uint8_t(d << 6));
        a.write(0x17, 0xF0);
        a.write(0x19, 0x80 | 0x06);
        a.tick(4194304 / 10);
        int n = 0, f = int(a.samples().size() / 2);
        for (int i = 0; i < f; ++i) {
            if (a.samples()[size_t(i) * 2] < 0) ++n;
        }
        const double frac = double(n) / double(f);
        CHECK(frac > expected_duty[d] - 0.02 && frac < expected_duty[d] + 0.02);
    }

    // CH1 25% duty: same linear amplitude and frequency as CH2.
    APU ch1;
    ch1.write(0x26, 0x80);
    ch1.write(0x24, 0x77);
    ch1.write(0x25, 0x11);  // CH1 both sides
    ch1.write(0x10, 0x00);  // sweep off
    ch1.write(0x11, 0x40);  // 25% duty
    ch1.write(0x12, 0xF0);
    ch1.write(0x14, 0x80 | 0x06);
    ch1.tick(4194304 / 10);
    const auto& s1 = ch1.samples();
    min_v = 32767;
    max_v = -32768;
    neg = 0;
    frames = int(s1.size() / 2);
    rising = 0;
    prev_sign = 0;
    for (int i = 0; i < frames; ++i) {
        const int l = s1[size_t(i) * 2];
        if (l < min_v) min_v = l;
        if (l > max_v) max_v = l;
        if (l < 0) ++neg;
        const int sign = l < 0 ? -1 : (l > 0 ? 1 : 0);
        if (prev_sign < 0 && sign > 0) ++rising;
        if (sign != 0) prev_sign = sign;
    }
    CHECK(min_v < -8000 && min_v >= -2 * kFull);
    CHECK(max_v > 8000 && max_v <= 2 * kFull);
    const double duty1 = double(neg) / double(frames);
    CHECK(duty1 > 0.23 && duty1 < 0.27);
    CHECK(rising >= 25 && rising <= 27);

    // Master volume NR50: left = 7 (8x), right = 0 (1x) -> 8192 vs 1024.
    APU pan;
    pan.write(0x26, 0x80);
    pan.write(0x24, 0x70);  // left max, right min
    pan.write(0x25, 0x22);  // CH2 both sides
    pan.write(0x16, 0x80);
    pan.write(0x17, 0xF0);
    pan.write(0x19, 0x80 | 0x06);
    pan.tick(4194304 / 100);
    int max_l = 0, max_r = 0;
    for (size_t i = 0; i + 1 < pan.samples().size(); i += 2) {
        max_l = std::max(max_l, std::abs(int(pan.samples()[i])));
        max_r = std::max(max_r, std::abs(int(pan.samples()[i + 1])));
    }
    CHECK(max_l > 8000 && max_l <= 2 * 8192);
    CHECK(max_r > 1000 && max_r <= 2 * 1024);
    CHECK(max_l / max_r >= 7 && max_l / max_r <= 9);  // left/right = 8x

    // CH3 wave channel: alternating full-scale samples at 2048 Hz, stereo.
    APU ch3;
    ch3.write(0x26, 0x80);
    ch3.write(0x24, 0x77);
    ch3.write(0x25, 0x44);  // CH3 both sides
    for (int i = 0; i < 16; ++i) ch3.write(uint8_t(0x30 + i), 0xF0);
    ch3.write(0x1A, 0x80);
    ch3.write(0x1C, 0x20);
    ch3.write(0x1D, 0x00);
    ch3.write(0x1E, 0x80 | 0x06);  // freq 0x600 -> 1024 T per sample
    ch3.tick(4194304 / 20);  // 0.05 s
    const auto& s3 = ch3.samples();
    min_v = 32767;
    max_v = -32768;
    rising = 0;
    prev_sign = 0;
    frames = int(s3.size() / 2);
    for (int i = 0; i < frames; ++i) {
        const int l = s3[size_t(i) * 2];
        if (l < min_v) min_v = l;
        if (l > max_v) max_v = l;
        const int sign = l < 0 ? -1 : (l > 0 ? 1 : 0);
        if (prev_sign < 0 && sign > 0) ++rising;
        if (sign != 0) prev_sign = sign;
    }
    CHECK(min_v < -8000 && min_v >= -2 * kFull);
    CHECK(max_v > 8000 && max_v <= 2 * kFull);
    // 2048 Hz over 0.05 s = 102.4 cycles -> about 102 rising edges.
    CHECK(rising >= 100 && rising <= 105);
    // Sample position and NR32 digital levels are consistent with the mixer.
    CHECK_EQ(ch3.wave_sample(), ch3.channel_digital(2));

    // CH4 noise: LFSR resets to 0 on trigger (not stuck), amplitude follows
    // the same linear DAC scaling; volume 0 with DAC on gives +8192.
    APU ch4;
    ch4.write(0x26, 0x80);
    ch4.write(0x24, 0x77);
    ch4.write(0x25, 0x88);  // CH4 both sides
    ch4.write(0x21, 0xF0);  // volume 15
    ch4.write(0x22, 0x00);  // divisor 8, shift 0
    ch4.write(0x23, 0x80);
    ch4.tick(4194304 / 100);  // 0.01 s
    bool saw_on = false, saw_off = false;
    min_v = 32767;
    max_v = -32768;
    for (size_t i = 0; i + 1 < ch4.samples().size(); i += 2) {
        const int l = ch4.samples()[i];
        if (l < min_v) min_v = l;
        if (l > max_v) max_v = l;
    }
    // LFSR resets to 0 on trigger: bit 0 = 0 emits digital 0 -> analog +15
    // (first samples are full positive), later ones swing negative.
    CHECK(int(ch4.samples()[0]) > 8000);
    CHECK(min_v < -5000 && min_v >= -2 * kFull);
    CHECK(max_v > 8000 && max_v <= 2 * kFull);
    for (int i = 0; i < 2000; ++i) {
        const uint8_t d = ch4.channel_digital(3);
        if (d == 15) saw_on = true;
        if (d == 0) saw_off = true;
        ch4.tick(8);
    }
    CHECK(saw_on && saw_off);

    APU quiet;
    quiet.write(0x26, 0x80);
    quiet.write(0x24, 0x77);
    quiet.write(0x25, 0x88);
    quiet.write(0x21, 0x08);  // volume 0, DAC on (bit 3 set), period 0
    quiet.write(0x22, 0x00);
    quiet.write(0x23, 0x80);
    quiet.tick(200);  // first samples: digital 0 -> analog +15
    CHECK(!quiet.samples().empty());
    // First sample starts at the mixer level and the high-pass then removes
    // the DC component (it cannot exceed the raw full scale initially).
    CHECK(int(quiet.samples()[0]) > 7000 && int(quiet.samples()[0]) <= kFull);
}

GB_TEST(apu_highpass_and_vin) {
    // DC input through the output high-pass: first sample starts at the
    // mixer level, then the DC component decays to zero.
    APU dc;
    dc.write(0x26, 0x80);
    dc.write(0x24, 0x77);
    dc.write(0x25, 0x88);  // CH4 both sides
    dc.write(0x21, 0x08);  // volume 0, DAC on, period 0 -> digital 0
    dc.write(0x22, 0x00);
    dc.write(0x23, 0x80);
    dc.tick(200);
    CHECK(!dc.samples().empty());
    const int first = int(dc.samples()[0]);
    CHECK(first > 7000 && first <= 8192);
    dc.clear_samples();
    dc.tick(4194304 / 5);  // 0.2 s >> HPF time constant (~5.7 ms)
    CHECK(!dc.samples().empty());
    const int last = int(dc.samples()[dc.samples().size() - 2]);
    CHECK(std::abs(last) < 100);

    // A square wave is AC coupled: edges overshoot the raw mixer level and
    // the long-term average stays near zero.
    APU sq;
    sq.write(0x26, 0x80);
    sq.write(0x24, 0x77);
    sq.write(0x25, 0x22);
    sq.write(0x16, 0x80);
    sq.write(0x17, 0xF0);
    sq.write(0x19, 0x80 | 0x06);
    sq.tick(4194304 / 10);
    int max_abs = 0;
    int64_t sum = 0;
    int frames = int(sq.samples().size() / 2);
    for (int i = 0; i < frames; ++i) {
        const int v = sq.samples()[size_t(i) * 2];
        max_abs = std::max(max_abs, std::abs(v));
        sum += v;
    }
    CHECK(max_abs > 8192);  // high-pass overshoot above the raw DAC level
    CHECK(std::abs(sum / frames) < 300);

    // VIN: mixed before master volume when NR50 bit 7 (left) / bit 3 (right)
    // is set. One DAC must be on for the output path to be connected.
    APU vin;
    vin.write(0x26, 0x80);
    vin.write(0x25, 0x00);  // no channel panned
    vin.write(0x21, 0x08);  // CH4 DAC on, volume 0, silent channel
    vin.write(0x22, 0x00);
    vin.write(0x23, 0x80);
    vin.set_vin_level(15);
    vin.write(0x24, 0xF7);  // left VIN on, left/right master vol 7
    vin.tick(2000);
    CHECK(!vin.samples().empty());
    CHECK(int(vin.samples()[0]) > 7000 && int(vin.samples()[0]) <= 8192);
    bool right_zero = true;
    for (size_t i = 1; i + 1 < vin.samples().size(); i += 2) {
        if (vin.samples()[i] != 0) right_zero = false;
    }
    CHECK(right_zero);  // right VIN bit clear

    // VIN scales with the master volume (left volume 0 -> 1x not 8x).
    APU vin_lo;
    vin_lo.write(0x26, 0x80);
    vin_lo.write(0x25, 0x00);
    vin_lo.write(0x21, 0x08);
    vin_lo.write(0x23, 0x80);
    vin_lo.set_vin_level(15);
    vin_lo.write(0x24, 0x87);  // left VIN, left vol 0, right vol 7 (no VIN)
    vin_lo.tick(2000);
    CHECK(int(vin_lo.samples()[0]) > 900 && int(vin_lo.samples()[0]) <= 1024);

    // Negative VIN level gives a negative first sample.
    APU vin_neg;
    vin_neg.write(0x26, 0x80);
    vin_neg.write(0x25, 0x00);
    vin_neg.write(0x21, 0x08);
    vin_neg.write(0x23, 0x80);
    vin_neg.set_vin_level(-15);
    vin_neg.write(0x24, 0xF7);
    vin_neg.tick(2000);
    CHECK(int(vin_neg.samples()[0]) < -7000 && int(vin_neg.samples()[0]) >= -8192);
}

GB_TEST(apu_dmg_wave_access_window) {
    APU dmg;
    dmg.write(0x26, 0x80);
    for (int i = 0; i < 16; ++i) dmg.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0xFE);
    dmg.write(0x1E, 0x80 | 0x07);  // freq 0x7FE -> 4 T-cycles per sample
    CHECK(!dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);  // outside the fetch window
    dmg.tick(10);  // first fetch at 4 + 6; pos 1, window open
    CHECK_EQ(int(dmg.wave_position()), 1);
    CHECK(dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0x10);
    CHECK_EQ(int(dmg.read(0x3F)), 0x10);  // any address maps to current byte
    dmg.write(0x35, 0xAB);
    CHECK_EQ(int(dmg.read(0x30)), 0xAB);

    // One cycle later the window is closed again: reads 0xFF, writes ignored.
    dmg.tick(1);
    CHECK(!dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    dmg.write(0x30, 0x99);

    // Next fetch (pos 2, byte 1) opens the window again.
    dmg.tick(3);
    CHECK_EQ(int(dmg.wave_position()), 2);
    CHECK(dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0x11);
    dmg.write(0x30, 0xCD);  // redirects to the current byte (byte 1)
    dmg.tick(1);
    dmg.write(0x1A, 0x00);  // DAC off: wave RAM fully accessible
    CHECK_EQ(int(dmg.read(0x30)), 0xAB);
    CHECK_EQ(int(dmg.read(0x31)), 0xCD);
    CHECK_EQ(int(dmg.read(0x32)), 0x12);
}

GB_TEST(apu_quirks_sweep_envelope_frame) {
    // --- Frame sequencer phase advances while the APU is powered off ---
    APU off;
    CHECK(!off.powered());
    off.clock_frame_sequencer();
    off.clock_frame_sequencer();
    off.clock_frame_sequencer();
    CHECK_EQ(int(off.frame_step()), 3);
    off.write(0x26, 0x80);
    CHECK_EQ(int(off.frame_step()), 0);  // power-on resets the sequencer

    // --- DMG length counters survive power-off and are not clocked while off ---
    APU dmg;
    dmg.set_cgb(false);
    dmg.write(0x26, 0x80);
    dmg.write(0x11, 0x3F);  // length = 1
    dmg.write(0x12, 0xF0);
    dmg.write(0x14, 0x40);  // length enable
    dmg.write(0x26, 0x00);  // power off: DMG length counter preserved
    for (int i = 0; i < 8; ++i) dmg.clock_frame_sequencer();  // must not clock length
    dmg.write(0x26, 0x80);  // power on: DMG length counter still there
    dmg.write(0x12, 0xF0);
    dmg.write(0x14, 0x80 | 0x40);  // trigger + length enable (length != 0)
    CHECK_EQ(dmg.read(0x26) & 0x01, 0x01);
    dmg.clock_frame_sequencer();  // step 0 clocks length 1 -> 0
    CHECK_EQ(dmg.read(0x26) & 0x01, 0x00);

    // --- CGB length counters are cleared when the APU is powered on ---
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    cgb.write(0x11, 0x3F);  // length = 1
    cgb.write(0x12, 0xF0);
    cgb.write(0x14, 0x40);
    cgb.write(0x26, 0x00);
    cgb.write(0x26, 0x80);  // CGB power-on clears length -> trigger reloads 64
    cgb.write(0x12, 0xF0);
    cgb.write(0x14, 0x80 | 0x40);
    cgb.clock_frame_sequencer();  // step 0 clocks length 64 -> 63
    CHECK_EQ(cgb.read(0x26) & 0x01, 0x01);

    // --- Sweep overflow disables CH1 until the next trigger ---
    APU sw;
    sw.write(0x26, 0x80);
    sw.write(0x11, 0x80);
    sw.write(0x12, 0xF0);
    sw.write(0x10, 0x11);
    sw.write(0x13, 0xFF);
    sw.write(0x14, 0x80 | 0x07);  // 0x7FF + 0x3FF > 0x7FF -> overflow
    CHECK_EQ(sw.read(0x26) & 0x01, 0x00);
    sw.write(0x10, 0x00);  // register writes do not re-enable CH1
    CHECK_EQ(sw.read(0x26) & 0x01, 0x00);
    sw.write(0x13, 0x00);
    sw.write(0x14, 0x80 | 0x02);  // trigger at 0x200 with sweep off
    CHECK_EQ(sw.read(0x26) & 0x01, 0x01);

    // --- Sweep timer treats period 0 as 8 ---
    APU sw2;
    sw2.write(0x26, 0x80);
    sw2.write(0x11, 0x80);
    sw2.write(0x12, 0xF0);
    sw2.write(0x10, 0x11);  // pace 1, add, shift 1
    sw2.write(0x13, 0x00);
    sw2.write(0x14, 0x80 | 0x02);  // freq 0x200 -> trigger calc 0x300
    CHECK_EQ(int(((sw2.channel_frequency(0) >> 8) & 0x07)), 0x03);
    sw2.write(0x10, 0x01);  // pace 0, shift 1: iterations instantly disabled
    for (int i = 0; i < 40; ++i) {
        sw2.clock_frame_sequencer();  // many sweep clocks must not calculate
        CHECK_EQ(int(((sw2.channel_frequency(0) >> 8) & 0x07)), 0x03);
        CHECK_EQ(sw2.read(0x26) & 0x01, 0x01);
    }
    sw2.write(0x10, 0x11);  // period non-zero again: timer reloaded to 1
    int sweep_clocks = 0;
    while ((((sw2.channel_frequency(0) >> 8) & 0x07)) == 0x03 && sweep_clocks < 20) {
        const int step = sw2.frame_step();
        sw2.clock_frame_sequencer();
        if (step == 2 || step == 6) ++sweep_clocks;
    }
    // Pace 0 writes disable sweep iterations immediately; setting a non-zero
    // pace reloads the timer, so the next sweep clock calculates: 0x300 -> 0x480.
    CHECK_EQ(sweep_clocks, 1);
    CHECK_EQ(int(((sw2.channel_frequency(0) >> 8) & 0x07)), 0x04);
    CHECK_EQ(sw2.read(0x26) & 0x01, 0x01);

    // --- Envelope period 0 counts as 8 for the envelope timer ---
    APU env;
    env.write(0x26, 0x80);
    env.write(0x16, 0x80);
    env.write(0x17, 0xA0);  // volume 10, decrease, period 0
    env.write(0x19, 0x80 | 0x06);
    for (int i = 0; i < 56; ++i) env.clock_frame_sequencer();  // 7 envelope edges
    CHECK_EQ(int(env.channel_volume(1)), 10);
    env.write(0x17, 0xA1);  // period 0 -> 1: zombie write drops volume to 9
    CHECK_EQ(int(env.channel_volume(1)), 9);
    for (int i = 0; i < 8; ++i) env.clock_frame_sequencer();  // timer 1 -> expiry
    CHECK_EQ(int(env.channel_volume(1)), 8);

    // --- Zombie mode on CH1: writing $08 while volume runs up, period 0 ---
    APU zombie;
    zombie.write(0x26, 0x80);
    zombie.write(0x11, 0x80);
    zombie.write(0x12, 0x58);  // volume 5, raise, period 0
    zombie.write(0x14, 0x80 | 0x06);
    CHECK_EQ(int(zombie.channel_volume(0)), 5);
    zombie.write(0x12, 0x08);  // same direction, period stays 0 -> volume + 1
    CHECK_EQ(int(zombie.channel_volume(0)), 6);
    zombie.write(0x12, 0x08);
    CHECK_EQ(int(zombie.channel_volume(0)), 7);

    // --- Trigger keeps duty position and the low two timer bits ---
    APU trig;
    trig.write(0x26, 0x80);
    trig.write(0x11, 0x80);
    trig.write(0x12, 0xF0);
    trig.write(0x13, 0x00);
    trig.write(0x14, 0x80 | 0x03);  // freq 0x300 -> timer 5120
    // Trigger from inactive adds 10 base clocks (Mesen/SameBoy startup delay)
    // and suppresses the first sample until the first duty step.
    CHECK_EQ(trig.channel_timer(0), 5130);
    trig.tick(5130);  // one full duty step
    CHECK_EQ(int(trig.duty_position(0)), 1);
    CHECK_EQ(trig.channel_timer(0), 5120);
    trig.tick(3);  // timer low bits = 1
    CHECK_EQ(trig.channel_timer(0), 5117);
    trig.write(0x14, 0x80 | 0x03);  // retrigger active: +6, keeps low 2 bits/pos
    CHECK_EQ(trig.channel_timer(0), 5127);
    CHECK_EQ(int(trig.duty_position(0)), 1);
}

GB_TEST(apu_serialize_pending_samples) {
    APU apu;
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
    apu.write(0x16, 0x80);
    apu.write(0x17, 0xF0);
    apu.write(0x19, 0x80 | 0x06);
    apu.tick(5000);
    CHECK(!apu.samples().empty());

    StateIO out;
    apu.serialize(out);
    const std::vector<uint8_t> blob = out.take();

    APU restored;
    restored.tick(1000);  // has its own pending samples before loading
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK(restored.samples() == apu.samples());  // pending samples restored

    apu.tick(3000);
    restored.tick(3000);
    CHECK(restored.samples() == apu.samples());
    CHECK_EQ(restored.read(0x26), apu.read(0x26));
}
