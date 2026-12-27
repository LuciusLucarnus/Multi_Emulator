// Round 41: APU edge cases.
//  - CH3 wave-RAM access while playback: DMG (0xFF/ignored outside the
//    one-tick fetch window, current byte inside) vs CGB (every FF30..FF3F
//    access redirects to the byte CH3 is currently reading). Pan Docs
//    "FF30-FF3F Wave pattern RAM", gbdev wiki "Differences", SameBoy apu.c.
//  - NR52 power off/on: documented register reset values, wave RAM kept,
//    DMG length counters preserved/writable while off, CGB lengths cleared,
//    mid-tone off/on and output silence.
//  - Sweep overflow: CH1 disabled without writing the overflowing candidate
//    to the period register; second overflow disables after the first
//    writeback. Envelope at volume 0 on CH1/CH2/CH4.
//  - Zombie NRx2 writes on CH1/CH2/CH4, active-only gate (Pan Docs/SameBoy),
//    trigger with length 0, envelope restart, inactive DAC-on writes.
//  - DAC on/off clicks: 1024-base-clock linear fade starts at the real
//    mixer-side analog level (including first-step suppression and NR32
//    shift), trigger with DAC off stays off, DAC on alone does not start,
//    re-enable DC click, all DACs off = silence.
//  - CGB double speed: APU base-clock audio, 512 Hz frame sequencer and all
//    channel counters keep real time; 1s tone = 44100 stereo frames and same
//    samples; speed-switch pause does not freeze APU; envelope seconds equal.
//  - GB27 save-state roundtrip (v8 in round 41; round 43 extends it to
//    v9 / 14317 bytes); legacy loading is
//    covered by the earlier round save-state tests.
//  - 3-second golden PCM file tests/golden/round41_tone_3s.pcm: 44100 Hz
//    stereo interleaved int16 little-endian, 132300 frames, sample-exact.
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

void power_ap(APU& apu, bool cgb = false) {
    apu.set_cgb(cgb);
    apu.write(0x26, 0x80);
}

void env_clock(APU& apu) {
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();
}

int fs_calls_until_off(APU& apu, int channel, int limit = 800) {
    int calls = 0;
    while (apu.channel_enabled(channel) && calls < limit) {
        apu.clock_frame_sequencer();
        ++calls;
    }
    return calls;
}

std::vector<uint8_t> make_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "R41 CGB";
    for (size_t i = 0; i < 7; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    uint8_t x = 0;
    for (int a = 0x134; a <= 0x14C; ++a) x = uint8_t(x - rom[size_t(a)] - 1);
    rom[0x14D] = x;
    return rom;
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 100000) gb.step_instruction();
}

// Write the envelope register for CH1 (0), CH2 (1) or CH4 (3).
void write_env(APU& apu, int channel, uint8_t value) {
    if (channel == 0) apu.write(0x12, value);
    else if (channel == 1) apu.write(0x17, value);
    else apu.write(0x21, value);
}

// Configure and trigger a zombie test channel at period 0x600 (CH1/CH2) or
// NR43=0 (CH4). NRx1 is the raw readable length/duty value; pass 0x80 for
// CH1/CH2 (50% duty, length 64) and 0x00 for CH4.
void setup_channel(APU& apu, int channel, uint8_t nrx1, uint8_t env) {
    if (channel == 0) {
        apu.write(0x10, 0x00);
        apu.write(0x11, nrx1);
        apu.write(0x12, env);
        apu.write(0x13, 0x00);
        apu.write(0x14, 0x86);
    } else if (channel == 1) {
        apu.write(0x16, nrx1);
        apu.write(0x17, env);
        apu.write(0x18, 0x00);
        apu.write(0x19, 0x86);
    } else {
        apu.write(0x20, nrx1 & 0x3F);
        apu.write(0x21, env);
        apu.write(0x22, 0x00);
        apu.write(0x23, 0x80);
    }
}

void trigger_channel(APU& apu, int channel, bool length_enable) {
    if (channel == 0) {
        apu.write(0x14, uint8_t((length_enable ? 0xC0 : 0x80) | 0x06));
    } else if (channel == 1) {
        apu.write(0x19, uint8_t((length_enable ? 0xC0 : 0x80) | 0x06));
    } else {
        apu.write(0x23, length_enable ? 0xC0 : 0x80);
    }
}

void configure_steady_ch1_direct(APU& apu) {
    apu.set_cgb(false);
    apu.write(0x26, 0x00);
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0x11);
    apu.write(0x10, 0x00);
    apu.write(0x11, 0x80);
    apu.write(0x12, 0xF0);
    apu.write(0x13, 0x00);
    apu.write(0x14, 0x86);
}

void configure_steady_ch1(GameBoy& gb) {
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0x11);
    gb.write(0xFF10, 0x00);  // no sweep
    gb.write(0xFF11, 0x80);  // duty 50%, length 64
    gb.write(0xFF12, 0xF0);  // volume 15, no envelope, DAC on
    gb.write(0xFF13, 0x00);
    gb.write(0xFF14, 0x86);  // trigger, freq 0x600
}

void configure_all_counters(GameBoy& gb) {
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0xFF);
    gb.write(0xFF10, 0x00);
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF0);
    gb.write(0xFF13, 0x00);
    gb.write(0xFF14, 0x86);  // CH1 freq 0x600
    gb.write(0xFF16, 0x80);
    gb.write(0xFF17, 0xF0);
    gb.write(0xFF18, 0x00);
    gb.write(0xFF19, 0x86);  // CH2 freq 0x600
    for (int i = 0; i < 16; ++i) gb.write(0xFF30 + uint16_t(i), uint8_t(0x10 + i));
    gb.write(0xFF1A, 0x80);
    gb.write(0xFF1C, 0x20);
    gb.write(0xFF1D, 0xF0);
    gb.write(0xFF1E, 0x87);  // CH3 freq 0x7F0 (32-base-clock period)
    gb.write(0xFF20, 0x00);
    gb.write(0xFF21, 0xF0);
    gb.write(0xFF22, 0x00);  // CH4 divisor 0 = 8 clocks, shift 0
    gb.write(0xFF23, 0x80);
}

// Golden 3-second tone: all four channels, envelopes decay, then a
// coordinated retrigger at 1.5 s, total exactly 3.0 s.
void golden_tone_part1(APU& apu) {
    apu.set_cgb(false);
    apu.write(0x26, 0x00);
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
    apu.write(0x10, 0x00);
    apu.write(0x11, 0x80);  // CH1 50% duty
    apu.write(0x12, 0xF2);  // volume 15, decrease, period 2
    apu.write(0x13, 0x00);
    apu.write(0x14, 0x86);  // freq 0x600
    apu.write(0x16, 0x40);  // CH2 25% duty
    apu.write(0x17, 0xA4);  // volume 10, decrease, period 4
    apu.write(0x18, 0xB0);
    apu.write(0x19, 0x85);  // freq 0x5B0
    const uint8_t wave[16] = {0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF,
                              0xFE, 0xDC, 0xBA, 0x98, 0x76, 0x54, 0x32, 0x10};
    for (int i = 0; i < 16; ++i) apu.write(uint8_t(0x30 + i), wave[i]);
    apu.write(0x1A, 0x80);
    apu.write(0x1B, 0x00);
    apu.write(0x1C, 0x20);  // 100%
    apu.write(0x1D, 0x00);
    apu.write(0x1E, 0x86);  // freq 0x600
    apu.write(0x20, 0x00);
    apu.write(0x21, 0x83);  // CH4 volume 8, decrease, period 3
    apu.write(0x22, 0x44);  // shift 4, divisor 4
    apu.write(0x23, 0x80);
}

void golden_tone_part2(APU& apu) {
    apu.write(0x13, 0x20);  // CH1 freq 0x620
    apu.write(0x14, 0x86);
    apu.write(0x19, 0x85);  // CH2 retrigger
    apu.write(0x1E, 0x86);  // CH3 retrigger
    apu.write(0x23, 0x80);  // CH4 retrigger
}

std::vector<int16_t> render_golden_tone() {
    APU apu;
    golden_tone_part1(apu);
    const int half = 3 * APU::kBaseClock / 2;
    apu.tick(half);
    golden_tone_part2(apu);
    apu.tick(half);
    return apu.samples();
}

std::string golden_path() {
    const char* env = std::getenv("GB_TEST_GOLDEN_DIR");
    if (env) return std::string(env) + "/round41_tone_3s.pcm";
    if (std::ifstream("tests/golden/round41_tone_3s.pcm", std::ios::binary).good()) {
        return "tests/golden/round41_tone_3s.pcm";
    }
    return "systems/gb/tests/golden/round41_tone_3s.pcm";
}

std::vector<uint8_t> read_bytes(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return {};
    return std::vector<uint8_t>((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
}

bool find_gb27(const std::vector<uint8_t>& blob, uint32_t& version, uint32_t& length) {
    for (size_t i = blob.size() >= 12 ? blob.size() - 12 : 0; i-- > 0;) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            std::memcpy(&version, blob.data() + i + 4, 4);
            std::memcpy(&length, blob.data() + i + 8, 4);
            return true;
        }
        if (i == 0) break;
    }
    return false;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. CH3 wave RAM access while active: separate DMG and CGB models
// ---------------------------------------------------------------------------
GB_TEST(round41_wave_ram_active_models_dmg_cgb) {
    // DMG: active outside the fetch window reads 0xFF and ignores writes.
    APU dmg;
    power_ap(dmg, false);
    for (int i = 0; i < 16; ++i) dmg.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    // DAC on but channel inactive: normal byte access (Pan Docs).
    dmg.write(0x1A, 0x80);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x10 + i);
    // DAC off: normal access as well.
    dmg.write(0x1A, 0x00);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x10 + i);

    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);  // 100%
    dmg.write(0x1D, 0xFF);
    dmg.write(0x1E, 0x87);  // trigger, freq 0x7FF, first fetch in 8 ticks
    CHECK(dmg.channel_enabled(2));
    CHECK_EQ(int(dmg.channel_timer(2)), 8);
    dmg.tick(7);
    CHECK(!dmg.wave_access_window());
    for (int i = 0; i < 16; ++i) {
        CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0xFF);
        dmg.write(uint8_t(0x30 + i), 0xEE);
    }
    dmg.write(0x1A, 0x00);  // stop and inspect: all writes were ignored
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x10 + i);

    // Fetch window: one base tick that CH3 reads a byte. Any address maps to
    // the current byte (position 1 = low nibble of byte 0). The window is a
    // model value (one 2 MHz tick; SameBoy wave_form_just_read, Pan Docs
    // "same cycle").
    dmg.write(0x1A, 0x80);
    dmg.write(0x1E, 0x87);
    dmg.tick(8);
    CHECK_EQ(int(dmg.wave_position()), 1);
    CHECK(dmg.wave_access_window());
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x10);
    dmg.write(0x35, 0xAA);  // writes redirect to current byte 0
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0xAA);
    dmg.tick(1);  // next base tick decrements the window to 0
    CHECK(!dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    dmg.write(0x30, 0xEE);  // ignored again
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);

    dmg.tick(1);  // position 2 fetch: current byte 1
    CHECK_EQ(int(dmg.wave_position()), 2);
    CHECK(dmg.wave_access_window());
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x11);
    dmg.write(0x3F, 0x5C);  // writes redirect to current byte 1
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x5C);

    // Advance to position 31 (byte 15) and check the mapping there too.
    while (dmg.wave_position() != 31) dmg.tick(1);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x1F);
    dmg.write(0x30, 0x6D);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(dmg.read(uint8_t(0x30 + i))), 0x6D);
    dmg.write(0x1A, 0x00);
    CHECK_EQ(int(dmg.read(0x30)), 0xAA);
    CHECK_EQ(int(dmg.read(0x31)), 0x5C);
    CHECK_EQ(int(dmg.read(0x3F)), 0x6D);

    // CGB: while active every FF30..FF3F read/write maps to the byte CH3 is
    // currently reading; there is no DMG lock. DAC on inactive still allows
    // normal indexed access.
    APU cgb;
    power_ap(cgb, true);
    for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    cgb.write(0x1A, 0x80);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x10 + i);
    cgb.write(0x1A, 0x00);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0xFF);
    cgb.write(0x1E, 0x87);
    CHECK_EQ(int(cgb.wave_position()), 0);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x10);
    cgb.write(0x3F, 0x77);  // redirects to byte 0
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x77);
    cgb.tick(8);  // position 1, still byte 0
    CHECK_EQ(int(cgb.wave_position()), 1);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x77);
    cgb.write(0x30, 0x66);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x66);
    cgb.tick(2);  // position 2, byte 1
    CHECK_EQ(int(cgb.wave_position()), 2);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x11);
    cgb.write(0x3A, 0x55);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0x55);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(int(cgb.read(0x30)), 0x66);
    CHECK_EQ(int(cgb.read(0x31)), 0x55);
    CHECK_EQ(int(cgb.read(0x32)), 0x12);

    // Bind the model difference explicitly at the same active position:
    // DMG outside window 0xFF, CGB current byte.
    APU d2, c2;
    power_ap(d2, false);
    power_ap(c2, true);
    for (APU* p : {&d2, &c2}) {
        for (int i = 0; i < 16; ++i) p->write(uint8_t(0x30 + i), uint8_t(0x80 + i));
        p->write(0x1A, 0x80);
        p->write(0x1C, 0x20);
        p->write(0x1D, 0x00);
        p->write(0x1E, 0x82);  // freq 0x200, fetch in 3078 ticks
    }
    CHECK_EQ(int(d2.read(0x37)), 0xFF);
    CHECK_EQ(int(c2.read(0x37)), 0x80);
    d2.write(0x37, 0x11);  // DMG outside window: ignored
    c2.write(0x37, 0x11);  // CGB: redirects to current byte 0
    CHECK_EQ(int(d2.read(0x30)), 0xFF);
    CHECK_EQ(int(c2.read(0x30)), 0x11);
    d2.write(0x1A, 0x00);
    c2.write(0x1A, 0x00);
    CHECK_EQ(int(d2.read(0x30)), 0x80);
    CHECK_EQ(int(d2.read(0x37)), 0x87);
    CHECK_EQ(int(c2.read(0x30)), 0x11);
    CHECK_EQ(int(c2.read(0x37)), 0x87);
}

// ---------------------------------------------------------------------------
// 2. NR52 power off/on: reset values, lengths, mid-tone off/on
// ---------------------------------------------------------------------------
GB_TEST(round41_nr52_power_off_reset_lengths_mid_tone) {
    const uint8_t expected[][2] = {
        {0x10, 0x80}, {0x11, 0x3F}, {0x12, 0x00}, {0x13, 0xFF}, {0x14, 0xBF},
        {0x16, 0x3F}, {0x17, 0x00}, {0x18, 0xFF}, {0x19, 0xBF},
        {0x1A, 0x7F}, {0x1B, 0xFF}, {0x1C, 0x9F}, {0x1D, 0xFF}, {0x1E, 0xBF},
        {0x20, 0xFF}, {0x21, 0x00}, {0x22, 0x00}, {0x23, 0xBF},
        {0x24, 0x00}, {0x25, 0x00}, {0x26, 0x70},
    };
    for (bool cgb : {false, true}) {
        APU a;
        power_ap(a, cgb);
        for (int i = 0; i < 16; ++i) a.write(uint8_t(0x30 + i), uint8_t(0xA0 + i));
        a.write(0x10, 0x11);
        a.write(0x11, 0xBC);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x81);  // freq 0x100: trigger sweep fits (0x100 -> 0x180)

        a.write(0x16, 0xBC);
        a.write(0x17, 0xF0);
        a.write(0x18, 0x21);
        a.write(0x19, 0x86);
        a.write(0x1A, 0x80);
        a.write(0x1B, 0x10);
        a.write(0x1C, 0x20);
        a.write(0x1D, 0x77);
        a.write(0x1E, 0x86);
        a.write(0x20, 0x00);
        a.write(0x21, 0xF0);
        a.write(0x22, 0x44);
        a.write(0x23, 0x80);
        a.write(0x24, 0x77);
        a.write(0x25, 0xFF);
        a.tick(500);
        CHECK_EQ(int(a.read(0x26) & 0x0F), 0x0F);
        a.clear_samples();

        // Power off mid-tone: every documented register reset value; all
        // channels off; wave RAM kept; DAC fade state cleared (model:
        // NR52 off disconnects the mixer immediately rather than ramping).
        a.write(0x26, 0x00);
        for (const auto& e : expected) {
            CHECK_EQ(int(a.read(e[0])), e[1]);
        }
        for (int i = 0; i < 16; ++i) CHECK_EQ(int(a.read(uint8_t(0x30 + i))), 0xA0 + i);
        for (int ch = 0; ch < 4; ++ch) {
            CHECK(!a.channel_enabled(ch));
            CHECK_EQ(a.dac_fade_remaining(ch), 0);
            CHECK_EQ(int(a.dac_level_q(ch)), 0);
        }
        CHECK_EQ(int(a.channel_frequency(0)), 0);
        CHECK_EQ(int(a.channel_frequency(1)), 0);
        CHECK_EQ(int(a.channel_frequency(2)), 0);
        CHECK_EQ(int(a.channel_timer(2)), 0);
        CHECK_EQ(int(a.wave_position()), 0);
        CHECK_EQ(int(a.wave_sample()), 0);
        CHECK_EQ(int(a.duty_position(0)), 0);
        CHECK_EQ(int(a.duty_position(1)), 0);
        CHECK_EQ(int(a.read_pcm(0x76)), cgb ? 0 : 0xFF);
        CHECK_EQ(int(a.read_pcm(0x77)), cgb ? 0 : 0xFF);
        // Unused FF15/FF1F/FF27-FF2F keep their read mask 0xFF.
        CHECK_EQ(int(a.read(0x15)), 0xFF);
        CHECK_EQ(int(a.read(0x1F)), 0xFF);
        for (int r = 0x27; r <= 0x2F; ++r) CHECK_EQ(int(a.read(uint8_t(r))), 0xFF);
        // Output is silent while powered off.
        a.tick(96);
        for (int16_t s : a.samples()) CHECK_EQ(int(s), 0);

        // Register writes while off are ignored (including NR52 low bits).
        a.write(0x26, 0x0F);  // stays off; channel/power bits ignored
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x14, 0x86);
        a.write(0x1A, 0x80);
        a.write(0x1E, 0x86);
        a.write(0x24, 0x77);
        a.write(0x25, 0xFF);
        a.write(0x26, 0x00);
        for (const auto& e : expected) CHECK_EQ(int(a.read(e[0])), e[1]);
        CHECK_EQ(int(a.read(0x30)), 0xA0);

        // Power on: channels stay off, registers clear, wave RAM kept,
        // frame-sequencer phase/clock phase reset, CGB lengths cleared.
        a.write(0x26, 0x80);
        CHECK_EQ(int(a.read(0x26)), 0xF0);
        CHECK_EQ(int(a.frame_step()), 0);
        CHECK_EQ(int(a.clock_phase()), 0);
        CHECK_EQ(int(a.channel_volume(0)), 0);
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK_EQ(int(a.channel_volume(3)), 0);
        CHECK_EQ(int(a.wave_position()), 0);
        CHECK_EQ(int(a.wave_sample()), 0);
        CHECK_EQ(int(a.read(0x24)), 0x00);
        CHECK_EQ(int(a.read(0x25)), 0x00);
        CHECK_EQ(int(a.read(0x30)), 0xA0);
        for (int ch = 0; ch < 4; ++ch) CHECK(!a.channel_enabled(ch));
    }

    // DMG length counters survive power-off and are used by the next
    // trigger (length 4 -> 7 FS calls to off). Fresh APU per channel so every
    // trigger starts at frame-sequencer step 0 (no extra length clock).
    for (int ch : {0, 1, 2, 3}) {
        APU dmg;
        power_ap(dmg, false);
        if (ch == 0) dmg.write(0x11, 0xBC);       // length 4
        else if (ch == 1) dmg.write(0x16, 0xBC);
        else if (ch == 2) dmg.write(0x1B, 0xFC);
        else dmg.write(0x20, 0x3C);              // 64 - 60 = 4 (bits 7-6 ignored)
        dmg.write(0x26, 0x00);
        dmg.write(0x26, 0x80);
        if (ch == 0) {
            dmg.write(0x12, 0xF0);
            dmg.write(0x14, 0xC6);
        } else if (ch == 1) {
            dmg.write(0x17, 0xF0);
            dmg.write(0x19, 0xC6);
        } else if (ch == 2) {
            dmg.write(0x1A, 0x80);
            dmg.write(0x1C, 0x20);
            dmg.write(0x1E, 0xC6);
        } else {
            dmg.write(0x21, 0xF0);
            dmg.write(0x23, 0xC0);
        }
        CHECK(dmg.channel_enabled(ch));
        CHECK_EQ(fs_calls_until_off(dmg, ch), 7);
    }
    // DMG writes to NR11/21/31/41 while off set the length (2 -> 3 FS
    // calls); CGB ignores those writes and clears lengths on power-off/on,
    // so a trigger with length enable reloads 64 (127 calls) or 256 for CH3
    // (511 calls). Fresh APU per channel at fs_step 0.
    for (bool cgb : {false, true}) {
        for (int ch : {0, 1, 2, 3}) {
            APU a;
            power_ap(a, cgb);
            if (ch == 0) a.write(0x11, 0xBC);
            else if (ch == 1) a.write(0x16, 0xBC);
            else if (ch == 2) a.write(0x1B, 0xFC);
            else a.write(0x20, 0xBC);
            a.write(0x26, 0x00);
            if (ch == 0) a.write(0x11, 0xBE);  // length 2 (DMG only)
            else if (ch == 1) a.write(0x16, 0xBE);
            else if (ch == 2) a.write(0x1B, 0xFE);
            else a.write(0x20, 0x3E);
            a.write(0x26, 0x80);
            if (ch == 0) {
                a.write(0x12, 0xF0);
                a.write(0x14, 0xC6);
            } else if (ch == 1) {
                a.write(0x17, 0xF0);
                a.write(0x19, 0xC6);
            } else if (ch == 2) {
                a.write(0x1A, 0x80);
                a.write(0x1C, 0x20);
                a.write(0x1E, 0xC6);
            } else {
                a.write(0x21, 0xF0);
                a.write(0x23, 0xC0);
            }
            CHECK(a.channel_enabled(ch));
            const int expected_calls = cgb ? (ch == 2 ? 511 : 127) : 3;
            CHECK_EQ(fs_calls_until_off(a, ch), expected_calls);
        }
    }

    // Mid-tone off/on: old channels/registers do not resume; a newly
    // configured and triggered tone starts cleanly.
    {
        APU a;
        power_ap(a, false);
        a.write(0x24, 0x77);
        a.write(0x25, 0x11);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x14, 0x86);
        a.write(0x26, 0x00);
        a.write(0x26, 0x80);
        a.clear_samples();
        a.tick(512);
        CHECK(!a.channel_enabled(0));
        for (int16_t s : a.samples()) CHECK_EQ(int(s), 0);
        a.write(0x24, 0x77);
        a.write(0x25, 0x11);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x14, 0x86);
        a.clear_samples();
        a.tick(4096);
        CHECK(a.channel_enabled(0));
        bool non_silent = false;
        for (int16_t s : a.samples()) non_silent = non_silent || s != 0;
        CHECK(non_silent);
    }
}

// ---------------------------------------------------------------------------
// 3. Sweep overflow and frequency register
// ---------------------------------------------------------------------------
GB_TEST(round41_sweep_overflow_preserves_frequency) {
    // First overflow check at trigger: channel turns off, the overflowing
    // candidate is not written back to the period register.
    {
        APU a;
        power_ap(a, false);
        a.write(0x10, 0x11);  // pace 1, add, shift 1
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x86);  // 0x600 + 0x300 = 0x900 > 0x7FF
        CHECK(!a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x600);
        CHECK_EQ(int(a.read(0x26) & 1), 0);
        // Changing NR10 to empty sweep lets the same frequency play; the
        // overflow state did not modify the stored frequency.
        a.write(0x10, 0x00);
        a.write(0x14, 0x86);
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x600);
    }
    // Out-of-range second check: the first new period IS written back, the
    // second overflowing candidate is not; channel disabled.
    {
        APU a;
        power_ap(a, false);
        a.write(0x10, 0x11);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x85);  // 0x500 -> 0x780; second 0x780+0x3C0 > 0x7FF
        CHECK(!a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x780);
    }
    // Empty sweep register keeps a 0x7FF channel playing; pace 0 with a
    // nonzero individual step still performs the overflow check at trigger.
    {
        APU a;
        power_ap(a, false);
        a.write(0x10, 0x00);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0xFF);
        a.write(0x14, 0x87);
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x7FF);
        for (int i = 0; i < 32; ++i) a.clock_frame_sequencer();
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x7FF);

        APU b;
        power_ap(b, false);
        b.write(0x10, 0x01);  // pace 0, add, shift 1
        b.write(0x11, 0x80);
        b.write(0x12, 0xF0);
        b.write(0x13, 0xFF);
        b.write(0x14, 0x87);
        CHECK(!b.channel_enabled(0));
        CHECK_EQ(int(b.channel_frequency(0)), 0x7FF);
    }
    // Running sweep: at FS step 2 the first calculation writes 0x6C0; the
    // immediate second check overflows and disables CH1 while the period
    // stays at the last successfully written value (not the 0xA20 candidate).
    {
        APU a;
        power_ap(a, false);
        a.write(0x10, 0x11);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x83);  // trigger freq 0x300 -> 0x480
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x480);
        a.clock_frame_sequencer();  // step 0 length
        CHECK_EQ(int(a.channel_frequency(0)), 0x480);
        a.clock_frame_sequencer();  // step 1
        CHECK_EQ(int(a.channel_frequency(0)), 0x480);
        a.clock_frame_sequencer();  // step 2 sweep: 0x480 -> 0x6C0, second off
        CHECK(!a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x6C0);
    }
    // Negate sweep cannot overflow; period 0 stays 0 and the channel stays on.
    {
        APU a;
        power_ap(a, false);
        a.write(0x10, 0x19);  // pace 1, negate, shift 1
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x84);  // 0x400 -> 0x200
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x200);
        a.write(0x13, 0x00);
        a.write(0x14, 0x80);  // freq 0 (trigger, negate 0-0 fits)
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0);
        for (int i = 0; i < 40; ++i) {
            a.clock_frame_sequencer();
            CHECK(a.channel_enabled(0));
            CHECK_EQ(int(a.channel_frequency(0)), 0);
        }
    }
}

// ---------------------------------------------------------------------------
// 4. Envelope at volume 0 on CH1/CH2/CH4
// ---------------------------------------------------------------------------
GB_TEST(round41_envelope_volume_zero) {
    for (int ch : {0, 1, 3}) {
        // Volume 0, increase, period 1: channel stays enabled, envelope
        // climbs from 0 to 1 on the first 64 Hz clock and stops at 15.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0x09);
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            CHECK_EQ(int(a.channel_digital(ch)), 0);
            CHECK_EQ(int(a.read(0x26) & (1 << ch)), 1 << ch);
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 1);
            CHECK(a.channel_enabled(ch));
            for (int i = 0; i < 14; ++i) env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 15);
            CHECK(a.channel_enabled(ch));
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 15);
            CHECK(a.channel_enabled(ch));
        }
        // Envelope decays to volume 0 (volume 1, decrease, period 1): it
        // stops at 0 and the channel stays enabled; PCM tap is 0. (A direct
        // volume-0/decrease NRx2 would have DAC bits 3-7 all zero.)
        {
            APU a;
            power_ap(a, true);
            setup_channel(a, ch, 0x80, 0x11);
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(int(a.channel_volume(ch)), 1);
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            CHECK(a.channel_enabled(ch));
            for (int i = 0; i < 5; ++i) env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            CHECK_EQ(int(a.channel_digital(ch)), 0);
            CHECK(a.channel_enabled(ch));
            if (ch == 0) CHECK_EQ(int(a.read_pcm(0x76) & 0x0F), 0);
            if (ch == 1) CHECK_EQ(int(a.read_pcm(0x76) & 0xF0), 0);
            if (ch == 3) CHECK_EQ(int(a.read_pcm(0x77) & 0xF0), 0);
        }
        // Volume 0 with envelope period 0: period 0 disables the envelope
        // (it still counts 8 internally) so volume stays 0, channel enabled.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0x08);  // increase but period 0
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            for (int i = 0; i < 12; ++i) env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            CHECK(a.channel_enabled(ch));
        }
        // Trigger from volume 0 with decrease period 1, decay stops; a
        // retrigger reloads volume and restarts the envelope.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0x11);  // volume 1, decrease, period 1
            CHECK_EQ(int(a.channel_volume(ch)), 1);
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            CHECK(a.channel_enabled(ch));
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            trigger_channel(a, ch, false);
            CHECK_EQ(int(a.channel_volume(ch)), 1);
            CHECK(a.channel_enabled(ch));
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
        }
    }
}

// ---------------------------------------------------------------------------
// 5. Zombie mode on CH1/CH2/CH4, triggers, lengths
// ---------------------------------------------------------------------------
GB_TEST(round41_zombie_mode_ch1_ch2_ch4) {
    for (int ch : {0, 1, 3}) {
        // Active zombie transformations: decrease->increase with old period
        // 0 inverts the volume (10 -> 5); then period 1 / increase ticks +1
        // (5 -> 6); DAC-off special turns the channel off and volume 0.
        {
            APU a;
            power_ap(a, true);
            setup_channel(a, ch, 0x80, 0xA0);  // volume 10, decrease, period 0
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(int(a.channel_volume(ch)), 10);
            write_env(a, ch, 0xA8);  // increase, old period 0: 10 ^ 0x0F = 5
            CHECK_EQ(int(a.channel_volume(ch)), 5);
            write_env(a, ch, 0xA9);  // same direction, old period 0 -> +1 = 6
            CHECK_EQ(int(a.channel_volume(ch)), 6);
            write_env(a, ch, 0x07);  // DAC off special
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            CHECK(!a.channel_enabled(ch));
            CHECK_EQ(int(a.read(0x26) & (1 << ch)), 0);
            if (ch == 0) CHECK_EQ(int(a.read_pcm(0x76) & 0x0F), 0);
            if (ch == 1) CHECK_EQ(int(a.read_pcm(0x76) & 0xF0), 0);
            if (ch == 3) CHECK_EQ(int(a.read_pcm(0x77) & 0xF0), 0);
        }
        // Manual volume increments with $08 writes (period 0, increase) on
        // an active channel: 10 -> 11 -> 12 -> 13.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0xA8);  // volume 10, increase, period 0
            CHECK_EQ(int(a.channel_volume(ch)), 10);
            for (int expected = 11; expected <= 13; ++expected) {
                write_env(a, ch, 0x08);
                CHECK_EQ(int(a.channel_volume(ch)), expected);
                CHECK(a.channel_enabled(ch));
            }
        }
        // Old period 0 decrease -> new period 1 decrease ticks -1 (10 -> 9);
        // old period 0 decrease -> new period 1 increase inverts (10 -> 5).
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0xA0);
            write_env(a, ch, 0xA1);  // decrease, period 1, old period 0
            CHECK_EQ(int(a.channel_volume(ch)), 9);
            write_env(a, ch, 0x09);  // period 1 increase: direction change
            CHECK_EQ(int(a.channel_volume(ch)), 5);  // raise path: 14 - 9
        }
        // Stopped envelope: direction change transforms volume (0 -> 14),
        // further writes do not auto-tick while stopped.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0x11);  // volume 1, decrease, period 1
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            write_env(a, ch, 0x09);  // decrease -> increase at stopped volume 0
            CHECK_EQ(int(a.channel_volume(ch)), 14);
            write_env(a, ch, 0x08);  // stopped: no manual tick
            CHECK_EQ(int(a.channel_volume(ch)), 14);
            CHECK(a.channel_enabled(ch));
        }
        // Inactive DAC-on write is not zombie: it only updates NRx2; trigger
        // reloads volume/envelope from the register. The old Mesen-style
        // unconditional write changed volume 0 -> 15 here.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0x00);  // DAC off, trigger leaves it off
            CHECK(!a.channel_enabled(ch));
            write_env(a, ch, 0xA8);  // inactive DAC-on write
            CHECK(!a.channel_enabled(ch));
            CHECK_EQ(int(a.channel_volume(ch)), 0);
            trigger_channel(a, ch, false);
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(int(a.channel_volume(ch)), 10);
        }
        // Trigger restarts a running envelope from the register value.
        {
            APU a;
            power_ap(a, false);
            setup_channel(a, ch, 0x80, 0x52);  // volume 5, decrease, period 2
            env_clock(a);
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 4);
            trigger_channel(a, ch, false);
            CHECK_EQ(int(a.channel_volume(ch)), 5);
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 5);
            env_clock(a);
            CHECK_EQ(int(a.channel_volume(ch)), 4);
        }
        // Trigger with length 0 reloads 64 (63 extra clock only on an odd
        // frame-sequencer step; fresh power-on is step 0 -> 127 FS calls).
        {
            APU a;
            power_ap(a, false);
            // DAC on, but do not write NRx1 (or write 0 for CH1/CH2 duty
            // 12.5%): the length counter stays 0 until the trigger reload.
            if (ch == 0) a.write(0x12, 0xF0);
            else if (ch == 1) a.write(0x17, 0xF0);
            else a.write(0x21, 0xF0);
            trigger_channel(a, ch, true);
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(fs_calls_until_off(a, ch), 127);
        }
        // Nonzero length is not reloaded by a retrigger while active; the
        // length expires with its remaining value.
        {
            APU a;
            power_ap(a, false);
            uint8_t len1 = (ch == 3) ? 0x3E : 0xBE;  // length 2
            if (ch != 3) {
                a.write(ch == 0 ? 0x11 : 0x16, len1);
                a.write(ch == 0 ? 0x12 : 0x17, 0xF0);
                a.write(ch == 0 ? 0x13 : 0x18, 0x00);
            } else {
                a.write(0x20, 0x3E);
                a.write(0x21, 0xF0);
                a.write(0x22, 0x00);
            }
            trigger_channel(a, ch, true);
            a.clock_frame_sequencer();  // step 0: length 2 -> 1
            CHECK(a.channel_enabled(ch));
            trigger_channel(a, ch, true);  // retrigger at odd fs step; no reload
            CHECK(a.channel_enabled(ch));
            a.clock_frame_sequencer();  // step 1: no length
            CHECK(a.channel_enabled(ch));
            a.clock_frame_sequencer();  // step 2: length 1 -> 0
            CHECK(!a.channel_enabled(ch));
        }
    }
}

// ---------------------------------------------------------------------------
// 6. DAC on/off clicks, fade start level, trigger with DAC off
// ---------------------------------------------------------------------------
GB_TEST(round41_dac_clicks_fade_and_off_trigger) {
    // CH1: right after trigger the first duty step is suppressed, so the
    // real mixer level is digital 0 (+15) even though the duty pattern at
    // position 0 is high. DAC off must fade from +15 (+15 << 16), not -15.
    {
        APU a;
        power_ap(a, false);
        a.write(0x11, 0x80);  // duty 50%, pos 0 high
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x86);
        CHECK_EQ(int(a.channel_digital(0)), 15);  // PCM tap ignores suppression
        a.write(0x12, 0x00);  // DAC off
        CHECK_EQ(int(a.dac_fade_remaining(0)), APU::kDacFadeCycles);
        CHECK_EQ(int(a.dac_level_q(0)), 15 << 16);
        for (int i = 1; i <= APU::kDacFadeCycles; ++i) {
            a.tick(1);
            const int64_t expected = (int64_t(15) << 16) *
                                     (APU::kDacFadeCycles - i) / APU::kDacFadeCycles;
            CHECK_EQ(int64_t(a.dac_level_q(0)), expected);
        }
        CHECK_EQ(int(a.dac_level_q(0)), 0);
        CHECK_EQ(int(a.dac_fade_remaining(0)), 0);
        CHECK(!a.channel_enabled(0));
    }
    // CH2 after the first duty step has run: pos 5 of 50% duty is high
    // (digital 15, analog -15); DAC off fades negative to 0.
    {
        APU a;
        power_ap(a, false);
        a.write(0x16, 0x80);
        a.write(0x17, 0xF0);
        a.write(0x18, 0x00);
        a.write(0x19, 0x86);  // freq 0x600 = 2048 base period, +10 delay
        a.tick(2058);         // duty pos 1, suppression cleared
        CHECK_EQ(int(a.duty_position(1)), 1);
        a.tick(4 * 2048);     // pos 5 (high)
        CHECK_EQ(int(a.duty_position(1)), 5);
        CHECK_EQ(int(a.dac_level_q(1)), -(15 << 16));
        a.write(0x17, 0x00);
        CHECK_EQ(int(a.dac_fade_remaining(1)), APU::kDacFadeCycles);
        CHECK_EQ(int(a.dac_level_q(1)), -(15 << 16));
        a.tick(1);
        CHECK(a.dac_level_q(1) < 0);
        CHECK(a.dac_level_q(1) > -(15 << 16));
        a.tick(APU::kDacFadeCycles - 1);
        CHECK_EQ(int(a.dac_level_q(1)), 0);
    }
    // CH3 with NR32 50% shift: sample 15 becomes digital 7 (analog +1);
    // the fade starts from the shifted mixer level, not the raw sample.
    {
        APU cgb;
        power_ap(cgb, true);
        cgb.write(0x30, 0x0F);  // high nibble 0, low nibble 15
        cgb.write(0x1A, 0x80);
        cgb.write(0x1C, 0x40);  // 50%
        cgb.write(0x1D, 0xFF);
        cgb.write(0x1E, 0x87);  // freq 0x7FF, first fetch at tick 8
        cgb.tick(8);
        CHECK_EQ(int(cgb.wave_position()), 1);
        CHECK_EQ(int(cgb.wave_sample()), 15);
        CHECK_EQ(int(cgb.channel_digital(2)), 7);
        CHECK_EQ(int(cgb.dac_level_q(2)), 1 << 16);
        cgb.write(0x1A, 0x00);
        CHECK_EQ(int(cgb.dac_fade_remaining(2)), APU::kDacFadeCycles);
        CHECK_EQ(int(cgb.dac_level_q(2)), 1 << 16);
        cgb.tick(1);
        CHECK_EQ(int64_t(cgb.dac_level_q(2)),
                 ((int64_t(1) << 16) * (APU::kDacFadeCycles - 1)) / APU::kDacFadeCycles);
        cgb.tick(APU::kDacFadeCycles - 1);
        CHECK_EQ(int(cgb.dac_level_q(2)), 0);
        CHECK_EQ(int(cgb.read(0x30)), 0x0F);  // DAC off leaves wave RAM indexable
    }
    // CH4: after 15 LFSR clocks the shifted-out bit is 1 (digital 15,
    // analog -15); DAC off fades from -15.
    {
        APU a;
        power_ap(a, false);
        a.write(0x20, 0x00);
        a.write(0x21, 0xF0);
        a.write(0x22, 0x00);  // divisor 8 base clocks
        a.write(0x23, 0x80);
        a.tick(15 * 8);
        CHECK((a.noise_lfsr() & 1) == 1);
        CHECK_EQ(int(a.channel_digital(3)), 15);
        CHECK_EQ(int(a.dac_level_q(3)), -(15 << 16));
        a.write(0x21, 0x00);
        CHECK_EQ(int(a.dac_fade_remaining(3)), APU::kDacFadeCycles);
        CHECK_EQ(int(a.dac_level_q(3)), -(15 << 16));
        a.tick(APU::kDacFadeCycles);
        CHECK_EQ(int(a.dac_level_q(3)), 0);
    }
    // Trigger with DAC off on all four channels: the channel stays off,
    // PCM taps read 0, and enabling the DAC alone does not start it. A later
    // trigger starts normally.
    {
        APU a;
        power_ap(a, true);
        // CH1 & CH2
        for (int ch : {0, 1}) {
            uint8_t base = ch == 0 ? 0x10 : 0x15;
            a.write(uint8_t(base + 1), 0x80);
            a.write(uint8_t(base + 2), 0x00);  // DAC off
            a.write(uint8_t(base + 3), 0x00);
            a.write(uint8_t(base + 4), 0x86);  // trigger
            CHECK(!a.channel_enabled(ch));
            CHECK_EQ(int(a.read(0x26) & (1 << ch)), 0);
            CHECK_EQ(int(a.read_pcm(0x76) & (ch == 0 ? 0x0F : 0xF0)), 0);
            a.write(uint8_t(base + 2), 0xF0);  // DAC on alone
            CHECK(!a.channel_enabled(ch));
            a.tick(1);
            CHECK_EQ(int(a.dac_level_q(ch)), 15 << 16);  // idle DAC digital 0
            CHECK_EQ(int(a.read_pcm(0x76) & (ch == 0 ? 0x0F : 0xF0)), 0);
            a.write(uint8_t(base + 4), 0x86);  // trigger now starts
            CHECK(a.channel_enabled(ch));
            CHECK_EQ(int(a.read_pcm(0x76) & (ch == 0 ? 0x0F : 0xF0)),
                     ch == 0 ? 0x0F : 0xF0);
        }
        // CH3
        a.write(0x1A, 0x80);  // make sure byte 0 is indexable, then DAC off
        a.write(0x30, 0x5A);
        a.write(0x1A, 0x00);
        a.write(0x1E, 0x86);  // trigger with DAC off
        CHECK(!a.channel_enabled(2));
        CHECK_EQ(int(a.read(0x26) & 0x04), 0);
        CHECK_EQ(int(a.read_pcm(0x77) & 0x0F), 0);
        a.write(0x1A, 0x80);  // DAC on alone: channel stays off, RAM normal
        CHECK(!a.channel_enabled(2));
        a.write(0x31, 0x3C);
        CHECK_EQ(int(a.read(0x31)), 0x3C);
        CHECK_EQ(int(a.read(0x30)), 0x5A);
        a.write(0x1E, 0x86);
        CHECK(a.channel_enabled(2));
        // CH4
        a.write(0x21, 0x00);  // DAC off
        a.write(0x22, 0x00);
        a.write(0x23, 0x80);  // trigger
        CHECK(!a.channel_enabled(3));
        CHECK_EQ(int(a.read(0x26) & 0x08), 0);
        CHECK_EQ(int(a.read_pcm(0x77) & 0xF0), 0);
        a.write(0x21, 0xF0);  // DAC on alone
        CHECK(!a.channel_enabled(3));
        a.tick(1);
        CHECK_EQ(int(a.dac_level_q(3)), 15 << 16);
        a.write(0x23, 0x80);
        CHECK(a.channel_enabled(3));
    }
    // Re-enable DAC without trigger after a completed fade: analog level
    // jumps from 0 to digital 0 (+15) -> DC step / click; channel stays off.
    {
        APU a;
        power_ap(a, false);
        a.write(0x24, 0x77);
        a.write(0x25, 0x11);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x14, 0x86);
        a.write(0x12, 0x00);
        a.tick(APU::kDacFadeCycles);
        CHECK_EQ(int(a.dac_level_q(0)), 0);
        CHECK(!a.channel_enabled(0));
        a.clear_samples();
        a.tick(256);
        for (int16_t s : a.samples()) CHECK_EQ(int(s), 0);
        a.write(0x12, 0xF0);  // DAC on alone
        CHECK(!a.channel_enabled(0));
        CHECK_EQ(int(a.dac_fade_remaining(0)), 0);
        a.clear_samples();
        a.tick(256);
        CHECK_EQ(int(a.dac_level_q(0)), 15 << 16);
        bool click = false;
        for (int16_t s : a.samples()) click = click || s != 0;
        CHECK(click);
        CHECK(!a.channel_enabled(0));
    }
    // All four DACs off -> mixer disconnected, output samples are exactly 0.
    {
        APU a;
        power_ap(a, false);
        a.write(0x24, 0x77);
        a.write(0x25, 0xFF);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x14, 0x86);
        a.write(0x17, 0xF0);
        a.write(0x19, 0x86);
        a.write(0x1A, 0x80);
        a.write(0x1C, 0x20);
        a.write(0x1E, 0x86);
        a.write(0x21, 0xF0);
        a.write(0x23, 0x80);
        a.tick(4096);
        a.write(0x12, 0x00);
        a.write(0x17, 0x00);
        a.write(0x1A, 0x00);
        a.write(0x21, 0x00);
        a.tick(APU::kDacFadeCycles);
        a.clear_samples();
        a.tick(2048);
        for (int16_t s : a.samples()) CHECK_EQ(int(s), 0);
    }
}

// ---------------------------------------------------------------------------
// 7. Double speed: audio tick, frame sequencer and all counters in real time
// ---------------------------------------------------------------------------
GB_TEST(round41_double_speed_audio_counters_seconds) {
    // APU tick chunking: 2-base-clock chunks (CGB double speed) produce
    // exactly the same samples and internal state as 4-base-clock chunks
    // for the same total base time.
    {
        APU a, b;
        golden_tone_part1(a);
        golden_tone_part1(b);
        a.tick(8192);
        for (int i = 0; i < 4096; ++i) b.tick(2);
        CHECK(a.samples() == b.samples());
        CHECK_EQ(a.samples().size(), b.samples().size());
        CHECK_EQ(int64_t(a.samples().size() / 2),
                 (int64_t(8192) * 44100) / 4194304);
        CHECK_EQ(int(a.wave_position()), int(b.wave_position()));
        CHECK_EQ(int(a.wave_sample()), int(b.wave_sample()));
        CHECK_EQ(int(a.channel_timer(0)), int(b.channel_timer(0)));
        CHECK_EQ(int(a.channel_timer(1)), int(b.channel_timer(1)));
        CHECK_EQ(int(a.channel_timer(2)), int(b.channel_timer(2)));
        CHECK_EQ(int(a.channel_timer(3)), int(b.channel_timer(3)));
        CHECK_EQ(int(a.channel_volume(0)), int(b.channel_volume(0)));
        CHECK_EQ(int(a.channel_volume(1)), int(b.channel_volume(1)));
        CHECK_EQ(int(a.channel_volume(3)), int(b.channel_volume(3)));
        CHECK_EQ(int(a.duty_position(0)), int(b.duty_position(0)));
        CHECK_EQ(int(a.duty_position(1)), int(b.duty_position(1)));
        CHECK_EQ(a.noise_lfsr(), b.noise_lfsr());
        CHECK_EQ(int(a.frame_step()), int(b.frame_step()));
        CHECK_EQ(int(a.clock_phase()), int(b.clock_phase()));
        CHECK(a.dac_level_q(0) == b.dac_level_q(0));
        CHECK(a.dac_level_q(1) == b.dac_level_q(1));
        CHECK(a.dac_level_q(2) == b.dac_level_q(2));
        CHECK(a.dac_level_q(3) == b.dac_level_q(3));
        CHECK_EQ(int(a.read_pcm(0x76)), int(b.read_pcm(0x76)));
        CHECK_EQ(int(a.read_pcm(0x77)), int(b.read_pcm(0x77)));
    }
    // Direct APU: exactly 1.0 s (4194304 base clocks) always yields 44100
    // stereo frames; a steady tone is sample-for-sample identical whether
    // clocked in 4-clock (normal) or 2-clock (double-speed) chunks.
    {
        APU normal, dbl;
        configure_steady_ch1_direct(normal);
        configure_steady_ch1_direct(dbl);
        normal.tick(APU::kBaseClock);  // single-call reference
        for (int i = 0; i < APU::kBaseClock / 2; ++i) dbl.tick(2);
        CHECK_EQ(normal.samples().size(), size_t(44100 * 2));
        CHECK_EQ(dbl.samples().size(), size_t(44100 * 2));
        CHECK(normal.samples() == dbl.samples());
        const std::vector<int16_t> one_sec = normal.samples();
        // Two seconds in 96/2-clock chunks: same sample sequence scaled by
        // deterministic tick; verify 88200 frames and identical prefix.
        normal.tick(APU::kBaseClock);
        CHECK_EQ(normal.samples().size(), size_t(88200 * 2));
        CHECK(std::memcmp(normal.samples().data(), one_sec.data(),
                          one_sec.size() * sizeof(int16_t)) == 0);
    }

    // GameBoy normal vs double speed: all four counters advance identical
    // to the same base time. 8192 base cycles = 1/512 s; both machines are
    // configured at DIV=0/power-on and advanced in equal base-clock steps.
    {
        const std::vector<uint8_t> rom = make_cgb_rom();
        std::string error;
        GameBoy gn, gd;
        CHECK_MSG(gn.load_rom(rom, &error), error);
        CHECK_MSG(gd.load_rom(rom, &error), error);
        gd.write(0xFF4D, 0x01);
        gd.cpu_stop();
        finish_stop_wait(gd);
        CHECK(gd.double_speed());
        configure_all_counters(gn);
        configure_all_counters(gd);
        // 8192 base clocks: 2048 normal ticks (4 base) vs 4096 double ticks
        // (2 base). Clear sample queues after setup to compare the window.
        gn.clear_audio_samples();
        gd.clear_audio_samples();
        for (int i = 0; i < 8192 / 4; ++i) gn.tick();
        for (int i = 0; i < 8192 / 2; ++i) gd.tick();
        for (int ch = 0; ch < 4; ++ch) {
            CHECK_EQ(gn.apu().channel_enabled(ch), gd.apu().channel_enabled(ch));
            CHECK(gn.apu().channel_enabled(ch));
            CHECK_EQ(int(gn.apu().channel_frequency(ch)),
                     int(gd.apu().channel_frequency(ch)));
        }
        // CH1/CH2: period 2048 base, delay 10 -> first duty step at 2058,
        // then every 2048: steps at 2058, 4106, 6154 -> pos 3, timer 10.
        for (int ch : {0, 1}) {
            CHECK_EQ(int(gn.apu().duty_position(ch)), 3);
            CHECK_EQ(int(gd.apu().duty_position(ch)), 3);
            CHECK_EQ(int(gn.apu().channel_timer(ch)), 10);
            CHECK_EQ(int(gd.apu().channel_timer(ch)), 10);
        }
        // CH3: period 32 base, first fetch at 38 -> pos 1 then every 32:
        // 38 + 32*254 = 8166 -> pos 31, timer 6 at t=8192.
        CHECK_EQ(int(gn.apu().wave_position()), 31);
        CHECK_EQ(int(gd.apu().wave_position()), 31);
        CHECK_EQ(int(gn.apu().channel_timer(2)), 6);
        CHECK_EQ(int(gd.apu().channel_timer(2)), 6);
        CHECK_EQ(int(gn.apu().wave_sample()), int(gd.apu().wave_sample()));
        // CH4: divisor 8, 8192/8 = 1024 LFSR clocks, timer reloads to 8.
        CHECK_EQ(int(gn.apu().channel_timer(3)), 8);
        CHECK_EQ(int(gd.apu().channel_timer(3)), 8);
        CHECK_EQ(gn.apu().noise_lfsr(), gd.apu().noise_lfsr());
        CHECK(gn.apu().noise_lfsr() != 0);
        CHECK_EQ(int(gn.apu().frame_step()), 1);
        CHECK_EQ(int(gd.apu().frame_step()), 1);  // 512 Hz edge at 8192 base
    }

    // Double-speed machine: frame sequencer events and channel seconds.
    {
        const std::vector<uint8_t> rom = make_cgb_rom();
        std::string error;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        finish_stop_wait(gb);
        CHECK(gb.double_speed());

        // 512 Hz frame sequencer: eight steps at 8192 base clocks each.
        gb.write(0xFF26, 0x00);
        gb.write(0xFF04, 0x00);
        gb.write(0xFF26, 0x80);
        for (int step = 1; step <= 8; ++step) {
            int ticks = 0;
            const uint8_t before = gb.apu().frame_step();
            while (gb.apu().frame_step() == before && ticks < 5000) {
                gb.tick();
                ++ticks;
            }
            CHECK_EQ(ticks, 4096);
            CHECK_EQ(ticks * 2, 8192);
            CHECK_EQ(int(gb.apu().frame_step()), step & 7);
        }

        // Length 1 expires at the first FS step: 8192 base clocks.
        gb.write(0xFF26, 0x00);
        gb.write(0xFF04, 0x00);
        gb.write(0xFF26, 0x80);
        gb.write(0xFF16, 0xBF);
        gb.write(0xFF17, 0xF0);
        gb.write(0xFF18, 0x00);
        gb.write(0xFF19, 0xC6);
        int ticks = 0;
        while (gb.apu().channel_enabled(1) && ticks < 9000) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks * 2, 8192);

        // Sweep first clock is FS step 2: 3 * 8192 = 24576 base clocks.
        gb.write(0xFF26, 0x00);
        gb.write(0xFF04, 0x00);
        gb.write(0xFF26, 0x80);
        gb.write(0xFF10, 0x11);
        gb.write(0xFF11, 0x80);
        gb.write(0xFF12, 0xF0);
        gb.write(0xFF13, 0x00);
        gb.write(0xFF14, 0x83);  // 0x300 -> 0x480 at trigger
        CHECK(gb.apu().channel_enabled(0));
        ticks = 0;
        while (gb.apu().channel_enabled(0) && ticks < 20000) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks * 2, 24576);

        // Envelope clocks at FS step 7: first volume change after 65536 base
        // clocks; a full decay 15 -> 0 with period 1 takes 15 * 65536.
        gb.write(0xFF26, 0x00);
        gb.write(0xFF04, 0x00);
        gb.write(0xFF26, 0x80);
        gb.write(0xFF16, 0x80);
        gb.write(0xFF17, 0xF1);
        gb.write(0xFF18, 0x00);
        gb.write(0xFF19, 0x86);
        ticks = 0;
        while (gb.apu().channel_volume(1) == 15 && ticks < 40000) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks * 2, 65536);
        CHECK_EQ(int(gb.apu().channel_volume(1)), 14);
    }

    // Normal vs double speed: an envelope decay to volume 0 takes the same
    // wall-clock base cycles (and thus the same seconds) in both modes.
    {
        const std::vector<uint8_t> rom = make_cgb_rom();
        std::string error;
        GameBoy gn, gd;
        CHECK_MSG(gn.load_rom(rom, &error), error);
        CHECK_MSG(gd.load_rom(rom, &error), error);
        gd.write(0xFF4D, 0x01);
        gd.cpu_stop();
        finish_stop_wait(gd);
        CHECK(gd.double_speed());
        for (GameBoy* p : {&gn, &gd}) {
            p->write(0xFF26, 0x00);
            p->write(0xFF04, 0x00);
            p->write(0xFF26, 0x80);
            p->write(0xFF16, 0x80);
            p->write(0xFF17, 0x21);  // volume 2, decrease, period 1
            p->write(0xFF18, 0x00);
            p->write(0xFF19, 0x86);
        }
        int nt = 0;
        while (gn.apu().channel_volume(1) != 0 && nt < 100000) {
            gn.tick();
            ++nt;
        }
        int dt = 0;
        while (gd.apu().channel_volume(1) != 0 && dt < 200000) {
            gd.tick();
            ++dt;
        }
        CHECK_EQ(nt * 4, 131072);
        CHECK_EQ(dt * 2, 131072);
        CHECK(gn.apu().channel_enabled(1));
        CHECK(gd.apu().channel_enabled(1));
    }

    // Speed-switch pause (normal -> double via STOP) keeps the APU running
    // in base-clock time: during the 65540-base-clock pause samples continue
    // and the CH1 duty timer advances (it is not a low-power STOP).
    {
        const std::vector<uint8_t> rom = make_cgb_rom();
        std::string error;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        configure_steady_ch1(gb);
        gb.clear_audio_samples();
        const int pos_before = gb.apu().duty_position(0);
        const int timer_before = gb.apu().channel_timer(0);
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        finish_stop_wait(gb);
        CHECK(gb.double_speed());
        const size_t frames = gb.apu().samples().size() / 2;
        // 65540 base clocks * 44100 / 4194304 = 689.05 frames.
        CHECK(frames >= 688 && frames <= 690);
        CHECK(gb.apu().channel_enabled(0));
        const int pos_after = gb.apu().duty_position(0);
        const int timer_after = gb.apu().channel_timer(0);
        CHECK(pos_after != pos_before || timer_after != timer_before);
    }
}

// ---------------------------------------------------------------------------
// 8. Save-state: GB27 save-state still round-trips (round 43: v9 / 14317)
// ---------------------------------------------------------------------------
GB_TEST(round41_save_state_gb27_v8_audio) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0xFF);
    gb.write(0xFF10, 0x11);
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF2);
    gb.write(0xFF13, 0x00);
    gb.write(0xFF14, 0x83);  // sweep active
    gb.write(0xFF16, 0x80);
    gb.write(0xFF17, 0xA4);
    gb.write(0xFF18, 0x00);
    gb.write(0xFF19, 0x86);
    gb.write(0xFF1A, 0x80);
    gb.write(0xFF1C, 0x20);
    gb.write(0xFF1D, 0xFF);
    gb.write(0xFF1E, 0x87);
    gb.write(0xFF21, 0xF0);
    gb.write(0xFF22, 0x00);
    gb.write(0xFF23, 0x80);
    for (int i = 0; i < 16; ++i) gb.write(0xFF30 + uint16_t(i), uint8_t(0x11 * i));
    for (int i = 0; i < 120; ++i) gb.tick();  // mid-tone, before any FS edge
    gb.write(0xFF12, 0x00);  // DAC fade in progress on CH1
    for (int i = 0; i < 200; ++i) gb.tick();
    const std::vector<uint8_t> blob = gb.save_state();
    uint32_t version = 0, length = 0;
    CHECK(find_gb27(blob, version, length));
    CHECK_EQ(int(version), 11);
    CHECK_EQ(int(length), 27134);

    GameBoy restored;
    CHECK_MSG(restored.load_rom(rom, &error), error);
    CHECK_MSG(restored.load_state(blob, &error), error);
    CHECK_EQ(restored.apu().channel_frequency(0),
             gb.apu().channel_frequency(0));
    CHECK_EQ(restored.apu().wave_position(), gb.apu().wave_position());
    CHECK_EQ(restored.apu().noise_lfsr(), gb.apu().noise_lfsr());
    CHECK_EQ(restored.apu().dac_fade_remaining(0),
             gb.apu().dac_fade_remaining(0));
    CHECK_EQ(restored.apu().dac_level_q(0), gb.apu().dac_level_q(0));
    for (int i = 0; i < 400; ++i) {
        gb.tick();
        restored.tick();
    }
    CHECK(restored.apu().samples() == gb.apu().samples());
    CHECK_EQ(restored.apu().channel_frequency(0),
             gb.apu().channel_frequency(0));
    CHECK_EQ(restored.apu().channel_volume(1), gb.apu().channel_volume(1));
}

// ---------------------------------------------------------------------------
// 9. Sample-for-sample golden file: 3-second tone
// ---------------------------------------------------------------------------
GB_TEST(round41_golden_tone_3s) {
    const std::vector<int16_t> samples = render_golden_tone();
    CHECK_EQ(samples.size(), size_t(132300 * 2));  // 3.0 s at 44.1 kHz stereo
    // Not silent, and the tone actually varies (not just a DC / fade).
    int16_t lo = 32767, hi = -32768;
    int64_t energy = 0;
    bool varies = false;
    for (size_t i = 0; i < samples.size(); ++i) {
        lo = samples[i] < lo ? samples[i] : lo;
        hi = samples[i] > hi ? samples[i] : hi;
        energy += int64_t(samples[i]) * samples[i];
        if (i >= 2 && samples[i] != samples[i - 2]) varies = true;
    }
    CHECK(hi - lo > 1000);
    CHECK(energy > 100000000);
    CHECK(varies);

    const std::string path = golden_path();
    const std::vector<uint8_t> golden = read_bytes(path);
    CHECK_MSG(golden.size() == samples.size() * sizeof(int16_t),
              std::string("golden size mismatch for ") + path +
                  ": got " + std::to_string(golden.size()) + " expected " +
                  std::to_string(samples.size() * sizeof(int16_t)));
    if (golden.size() != samples.size() * sizeof(int16_t)) return;
    const size_t mismatch = [&]() {
        const size_t count = samples.size();
        const int16_t* g = reinterpret_cast<const int16_t*>(golden.data());
        for (size_t i = 0; i < count; ++i) {
            if (g[i] != samples[i]) return i;
        }
        return count;
    }();
    CHECK_MSG(mismatch == samples.size(),
              std::string("golden sample mismatch at sample ") +
                  std::to_string(mismatch) + " of " + std::to_string(samples.size()));
}
