// Round 26: analog APU output chain (DAC offset/span, Pan Docs HPF, real
// first-order RC low-pass per model, exact 1024-cycle DAC-off fade), exact
// Mesen zombie-envelope writes, power-on frame-sequencer skip quirk, floating
// VIN default (mid-supply = 0), MBC30 rule tests live in test_round22/24, and
// the round-26 test ROM with a 300-frame audio hash.
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/gameboy.hpp"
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

void power_ap(APU& apu, bool cgb = false) {
    apu.set_cgb(cgb);
    apu.write(0x26, 0x80);
}

// Independent transcription of Mesen GbEnvelope::WriteRegister
// (Core/Gameboy/APU/GbEnvelope.h); used to check the C++ implementation over
// every possible NRx2 byte value.
struct RefEnvelope {
    int volume = 0;
    int period = 0;
    bool raise = false;
    bool stopped = false;
};

void ref_mesen_write(RefEnvelope& e, uint8_t value) {
    const int period = value & 7;
    const bool raise = (value & 8) != 0;
    if ((value & 0xF8) == 0) {
        e.volume = 0;
        e.period = period;
        e.raise = raise;
        return;
    }
    bool prevent = false;
    if (raise != e.raise) {
        if (raise) {
            if (!e.stopped && e.period == 0) e.volume ^= 0x0F;
            else e.volume = (14 - e.volume) & 0x0F;
            prevent = true;
        } else {
            e.volume = (16 - e.volume) & 0x0F;
        }
    }
    if (!e.stopped && !prevent && e.period == 0 && (period != 0 || raise)) {
        e.volume = (e.volume + (raise ? 1 : -1)) & 0x0F;
    }
    e.period = period;
    e.raise = raise;
}

void measure_rms(bool cgb, double* out_low, double* out_10k, double* out_20k) {
    auto one = [&](uint16_t f) {
        APU a;
        a.set_cgb(cgb);
        a.write(0x26, 0x80);
        a.write(0x24, 0x77);
        a.write(0x25, 0x44);
        for (int i = 0; i < 16; ++i) a.write(uint8_t(0x30 + i), 0xF0);
        a.write(0x1A, 0x80);
        a.write(0x1C, 0x20);
        a.write(0x1D, uint8_t(f & 0xFF));
        a.write(0x1E, uint8_t(0x80 | ((f >> 8) & 0x07)));
        a.tick(APU::kBaseClock / 20);
        const auto& s = a.samples();
        const int frames = int(s.size() / 2);
        double sum = 0.0;
        int used = 0;
        for (int i = 200; i < frames; ++i) {
            const double v = double(s[size_t(i) * 2]);
            sum += v * v;
            ++used;
        }
        return used > 0 ? std::sqrt(sum / double(used)) : 0.0;
    };
    *out_low = one(1000);
    *out_10k = one(1943);
    *out_20k = one(1996);
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Analog chain constants, first-order RC response, exact DAC-off fade
// ---------------------------------------------------------------------------

GB_TEST(round26_analog_dac_lpf_models) {
    // Documented model numbers (sources in apu.hpp): DMG DAC 0.7..3.7 V
    // (offset 2.2 V, span 3.0 V), CGB 1.92..2.74 V (offset 2.33 V, span
    // 0.82 V), one RC pole (6 dB/octave) with fc 33 kHz (DMG) / 24 kHz (CGB).
    CHECK_EQ(APU::kLpfOrder, 1);
    CHECK_EQ(APU::kDacOffsetDmgMv, 2200);
    CHECK_EQ(APU::kDacOffsetCgbMv, 2330);
    CHECK_EQ(APU::kDacSpanDmgMv, 3000);
    CHECK_EQ(APU::kDacSpanCgbMv, 820);
    CHECK(APU::kLpfCutoffDmgHz > 22050.0);
    CHECK(APU::kLpfCutoffCgbHz > 22050.0);
    CHECK(APU::kLpfCutoffDmgHz > APU::kLpfCutoffCgbHz);
    CHECK_EQ(APU::kDacFadeCycles, 1024);

    // Real one-pole response (square wave through HPF + LPF): both models
    // roll off highs, the 20 kHz attenuation stays well above a brick wall,
    // and the lower CGB corner gives a lower absolute 20 kHz level.
    double dmg_low = 0, dmg_10 = 0, dmg_20 = 0;
    double cgb_low = 0, cgb_10 = 0, cgb_20 = 0;
    measure_rms(false, &dmg_low, &dmg_10, &dmg_20);
    measure_rms(true, &cgb_low, &cgb_10, &cgb_20);
    CHECK(dmg_low > 7000.0);
    CHECK(dmg_10 / dmg_low > 0.86 && dmg_10 / dmg_low < 0.96);
    CHECK(dmg_20 / dmg_low > 0.72 && dmg_20 / dmg_low < 0.86);
    CHECK(dmg_10 > dmg_20);
    CHECK(cgb_low > 6000.0 && cgb_low < dmg_low);  // CGB HPF 0.998943
    CHECK(cgb_10 / cgb_low > 0.92);
    CHECK(cgb_20 / cgb_low > 0.75 && cgb_20 / cgb_low < 0.92);
    CHECK(cgb_20 < dmg_20);
    CHECK(cgb_20 > cgb_low * 0.5);  // not an ideal/brick-wall filter

    // Exact 1024-base-clock DAC-off fade, tick for tick. CH2 duty 50% at
    // duty_pos 0 would output digital 15, but the trigger first-step
    // suppression means the actual mixer output is digital 0 (analog +15)
    // (round 40/41: fade start uses the mixer-side level, not the PCM tap).
    // Disabling the DAC with NR22=0 starts at +15: the next 1024 base clocks
    // step linearly 1023/1024 ... 0/1024; the last tick reaches analog 0
    // exactly.
    APU a;
    power_ap(a, false);
    a.write(0x24, 0x77);
    a.write(0x25, 0x22);
    a.write(0x16, 0x80);
    a.write(0x17, 0xF0);
    a.write(0x18, 0x00);
    a.write(0x19, 0x86);
    a.write(0x17, 0x00);
    CHECK_EQ(a.dac_fade_remaining(1), APU::kDacFadeCycles);
    const int64_t fade_start_pos = int64_t(15) * 65536;  // +15 << 16
    for (int i = 1; i <= APU::kDacFadeCycles; ++i) {
        a.tick(1);
        CHECK_EQ(a.dac_fade_remaining(1), APU::kDacFadeCycles - i);
        const int64_t expected = fade_start_pos * (APU::kDacFadeCycles - i) /
                                 APU::kDacFadeCycles;
        CHECK_EQ(int64_t(a.dac_level_q(1)), expected);
    }
    CHECK_EQ(a.dac_level_q(1), 0);
    CHECK_EQ(a.dac_fade_remaining(1), 0);
    a.tick(10);
    CHECK_EQ(a.dac_level_q(1), 0);

    // Positive fade direction (CH3 with DAC on but inactive = digital 0 = +15).
    APU p;
    power_ap(p, true);
    p.write(0x25, 0x44);
    p.write(0x1A, 0x80);
    p.write(0x1C, 0x00);
    p.write(0x1A, 0x00);
    CHECK_EQ(p.dac_fade_remaining(2), APU::kDacFadeCycles);
    const int64_t start_pos = int64_t(15) << 16;
    p.tick(1);
    CHECK_EQ(p.dac_fade_remaining(2), APU::kDacFadeCycles - 1);
    CHECK_EQ(int64_t(p.dac_level_q(2)),
             start_pos * (APU::kDacFadeCycles - 1) / APU::kDacFadeCycles);
    p.tick(APU::kDacFadeCycles - 1);
    CHECK_EQ(p.dac_level_q(2), 0);

    // Filter state is part of the save-state: save/restore mid-tone produces
    // identical subsequent samples, and the v5 APU block size is unchanged
    // (242 bytes without pending samples, so frontend adapters stay valid).
    APU s1;
    power_ap(s1, false);
    s1.write(0x24, 0x77);
    s1.write(0x25, 0x22);
    s1.write(0x16, 0x80);
    s1.write(0x17, 0xF0);
    s1.write(0x19, 0x86);
    s1.tick(7000);
    s1.clear_samples();
    StateIO out;
    s1.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    CHECK_EQ(blob.size(), size_t(242));
    APU s2;
    StateIO in = StateIO::reader(blob);
    s2.serialize(in);
    CHECK(in.ok());
    s1.tick(3000);
    s2.tick(3000);
    CHECK(s1.samples() == s2.samples());
}

// ---------------------------------------------------------------------------
// 2. Mesen zombie-envelope writes, exact for CH1/CH2/CH4
// ---------------------------------------------------------------------------

GB_TEST(round26_zombie_mesen_exact) {
    // Exhaustive CH2 sweep: every NR22 byte (0x00..0xFF) after a trigger,
    // with both a running envelope and a stopped one. The reference model is
    // an independent transcription of Mesen GbEnvelope::WriteRegister.
    for (int stopped = 0; stopped < 2; ++stopped) {
        for (int v = 0; v <= 0xFF; ++v) {
            APU a;
            power_ap(a, false);
            RefEnvelope ref;
            a.write(0x16, 0x80);  // CH2 duty 50%
            if (!stopped) {
                a.write(0x17, 0xA3);  // vol 10, decrease, period 3
                ref = {10, 3, false, false};
            } else {
                a.write(0x17, 0xF9);  // vol 15, increase, period 1
                ref = {15, 1, true, false};
            }
            a.write(0x19, 0x86);  // trigger
            if (stopped) {
                for (int i = 0; i < 8; ++i) a.clock_frame_sequencer();
                ref.stopped = true;  // reached 15 and stopped at step 7
                CHECK_EQ(a.channel_volume(1), 15);
            }
            const uint8_t value = uint8_t(v);
            a.write(0x17, value);
            ref_mesen_write(ref, value);
            CHECK_EQ(a.channel_volume(1), ref.volume);
            CHECK_EQ(a.channel_enabled(1), (value & 0xF8) != 0);
            if ((value & 0xF8) != 0) CHECK_EQ(int(a.read(0x17)), int(value));
        }
    }

    // Representative values on CH1 (NR12/NR14) and CH4 (NR42/NR44),
    // including stopped envelopes and the value & 0xF8 == 0 special case.
    const uint8_t values[] = {0x00, 0x07, 0x08, 0x0F, 0x10, 0x1F, 0x58, 0x80,
                              0xA0, 0xA1, 0xA8, 0xB0, 0xF0, 0xF1, 0xF8, 0xFF};
    for (int stopped = 0; stopped < 2; ++stopped) {
        for (uint8_t value : values) {
            // CH1
            {
                APU a;
                power_ap(a, false);
                RefEnvelope ref;
                a.write(0x11, 0x80);
                if (!stopped) {
                    a.write(0x12, 0xA3);
                    ref = {10, 3, false, false};
                } else {
                    a.write(0x12, 0xF9);
                    ref = {15, 1, true, false};
                }
                a.write(0x14, 0x86);
                if (stopped) {
                    for (int i = 0; i < 8; ++i) a.clock_frame_sequencer();
                    ref.stopped = true;
                }
                a.write(0x12, value);
                ref_mesen_write(ref, value);
                CHECK_EQ(a.channel_volume(0), ref.volume);
                CHECK_EQ(a.channel_enabled(0), (value & 0xF8) != 0);
            }
            // CH4
            {
                APU a;
                power_ap(a, false);
                RefEnvelope ref;
                a.write(0x20, 0x00);
                if (!stopped) {
                    a.write(0x21, 0xA3);
                    ref = {10, 3, false, false};
                } else {
                    a.write(0x21, 0xF9);
                    ref = {15, 1, true, false};
                }
                a.write(0x22, 0x00);
                a.write(0x23, 0x80);
                if (stopped) {
                    for (int i = 0; i < 8; ++i) a.clock_frame_sequencer();
                    ref.stopped = true;
                }
                a.write(0x21, value);
                ref_mesen_write(ref, value);
                CHECK_EQ(a.channel_volume(3), ref.volume);
                CHECK_EQ(a.channel_enabled(3), (value & 0xF8) != 0);
            }
        }
    }

    // Round 41: zombie writes apply only while the channel is active (Pan
    // Docs "while a channel is playing"; SameBoy nrx2_glitch runs only for
    // active channels). An inactive channel with DAC on only stores AUD2ENV;
    // the next trigger reloads volume/envelope from that register. (The old
    // Mesen-style unconditional write changed volume 0 -> 15 here.)
    APU off;
    power_ap(off, false);
    off.write(0x16, 0x80);
    off.write(0x17, 0xA0);
    off.write(0x19, 0x86);
    CHECK(off.channel_enabled(1));
    CHECK_EQ(off.channel_volume(1), 10);
    off.write(0x17, 0x00);
    CHECK(!off.channel_enabled(1));
    CHECK_EQ(off.channel_volume(1), 0);
    off.write(0x17, 0xA8);
    CHECK(!off.channel_enabled(1));
    CHECK_EQ(off.channel_volume(1), 0);
    off.write(0x19, 0x86);  // trigger reloads initial volume 10 from NR22
    CHECK(off.channel_enabled(1));
    CHECK_EQ(off.channel_volume(1), 10);

    // A value & 0xF8 == 0 write must not change the DAC-off fade start level
    // (captured before the volume reset). After a fresh trigger the pulse
    // first-step suppression makes the actual mixer level digital 0 (+15),
    // so the fade starts positive rather than at the duty pattern's -15.
    APU fade;
    power_ap(fade, false);
    fade.write(0x16, 0x80);
    fade.write(0x17, 0xF0);
    fade.write(0x19, 0x86);
    fade.write(0x17, 0x07);
    CHECK_EQ(fade.dac_fade_remaining(1), APU::kDacFadeCycles);
    fade.tick(1);
    CHECK(fade.dac_level_q(1) > 0);  // mixer digital 0 -> +15, not -15
}

// ---------------------------------------------------------------------------
// 3. Power-on frame-sequencer skip quirk (both models)
// ---------------------------------------------------------------------------

GB_TEST(round26_power_on_frame_sequencer_quirk) {
    for (bool cgb : {false, true}) {
        APU a;
        a.set_cgb(cgb);
        a.reset();
        a.set_div_apu_level(true);
        a.write(0x26, 0x80);
        CHECK_EQ(a.frame_step(), 0);
        CHECK(a.frame_skip_pending());
        // First 512 Hz event is skipped; the second executes step 0.
        a.clock_frame_sequencer();
        CHECK_EQ(a.frame_step(), 0);
        CHECK(a.frame_skip_pending());
        a.clock_frame_sequencer();
        CHECK_EQ(a.frame_step(), 1);
        CHECK(!a.frame_skip_pending());

        // Trigger with length enabled while the skip is pending: reload 64
        // and take the extra length clock (63), then 63 length clocks at
        // steps 0/2/4/6 (every second sequencer call): skip call 1, first
        // length clock call 2, last call 2 + 62*2 = 126.
        APU len;
        len.set_cgb(cgb);
        len.reset();
        len.set_div_apu_level(true);
        len.write(0x26, 0x80);
        len.write(0x16, 0x80);  // CH2 length load 0
        len.write(0x17, 0xF0);
        len.write(0x19, 0x80 | 0x40 | 0x06);  // trigger + length enable
        CHECK_EQ(len.read(0x26) & 0x02, 0x02);
        int calls = 0;
        while ((len.read(0x26) & 0x02) && calls < 400) {
            len.clock_frame_sequencer();
            ++calls;
        }
        CHECK_EQ(calls, 126);

        // Low DIV: no skip, no extra trigger-length shortcut.
        APU low;
        low.set_cgb(cgb);
        low.reset();
        low.set_div_apu_level(false);
        low.write(0x26, 0x80);
        CHECK(!low.frame_skip_pending());
        low.write(0x16, 0x80);
        low.write(0x17, 0xF0);
        low.write(0x19, 0x80 | 0x40 | 0x06);
        calls = 0;
        while ((low.read(0x26) & 0x02) && calls < 400) {
            low.clock_frame_sequencer();
            ++calls;
        }
        // 64 length clocks from step 0: first call 1, last 1 + 63*2 = 127.
        CHECK_EQ(calls, 127);
    }
}

// ---------------------------------------------------------------------------
// 4. VIN default: floating pin = mid-supply = 0 analog units (silence)
// ---------------------------------------------------------------------------

GB_TEST(round26_vin_default_floating_mid_supply) {
    for (bool cgb : {false, true}) {
        APU a;
        a.set_cgb(cgb);
        CHECK_EQ(a.vin_level(), 0);
        a.write(0x26, 0x80);
        a.write(0x24, 0xFF);  // VIN L/R selected, master volume 7/7
        a.write(0x25, 0x00);  // no channel panned
        a.write(0x21, 0x08);  // CH4 DAC on, volume 0, silent channel
        a.write(0x22, 0x00);
        a.write(0x23, 0x80);
        a.tick(2000);
        CHECK(!a.samples().empty());
        bool silent = true;
        for (int16_t v : a.samples()) {
            if (v != 0) silent = false;
        }
        CHECK(silent);  // default VIN adds no DC step

        APU b;
        b.set_cgb(cgb);
        b.write(0x26, 0x80);
        b.write(0x24, 0xFF);
        b.write(0x25, 0x00);
        b.write(0x21, 0x08);
        b.write(0x22, 0x00);
        b.write(0x23, 0x80);
        b.set_vin_level(15);
        b.tick(2000);
        CHECK(!b.samples().empty());
        CHECK(int(b.samples()[0]) > 7000 && int(b.samples()[0]) <= 8192);
    }
}

// ---------------------------------------------------------------------------
// 5. Round-26 test ROM: register state and 300-frame audio hash
// ---------------------------------------------------------------------------

GB_TEST(round26_apu_test_rom_and_audio_hash) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_round26_test.gb");
    CHECK_MSG(!rom.empty(), "missing test ROM apu_round26_test.gb");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    CHECK_EQ(gb.apu().vin_level(), 0);  // VIN default after load

    uint32_t hash = 2166136261u;
    uint64_t sample_count = 0;
    for (int frame = 0; frame < 300; ++frame) {
        gb.run_frame();
        for (int16_t v : gb.audio_samples()) {
            const uint16_t u = uint16_t(v);
            hash ^= uint32_t(u & 0xFF);
            hash *= 16777619u;
            hash ^= uint32_t(u >> 8);
            hash *= 16777619u;
            ++sample_count;
        }
        gb.clear_audio_samples();
    }
    CHECK_MSG(serial_string(gb).find("APU26OK") != std::string::npos,
              "apu_round26_test.gb printed " + serial_string(gb));
    CHECK(serial_string(gb).find("APU26NO") == std::string::npos);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // Checked zombie volumes stored by the ROM.
    CHECK_EQ(int(gb.read(0xC000)), 5);
    CHECK_EQ(int(gb.read(0xC001)), 6);
    CHECK_EQ(int(gb.read(0xC002)), 6);
    CHECK_EQ(int(gb.read(0xC003)), 10);
    CHECK_EQ(int(gb.read(0xC004)), 5);
    CHECK_EQ(int(gb.read(0xC005)), 6);
    CHECK_EQ(int(gb.read(0xC020)), 32);  // 32 multi-frame zombie writes

    // Final stable state at frame 300: powered, VIN still floating 0, NR50
    // VIN bits selected, four channels active, CH1/CH2/CH4 retriggered with
    // envelope period 0 at volumes 10/7/12.
    CHECK(gb.apu().powered());
    CHECK_EQ(gb.apu().vin_level(), 0);
    CHECK_EQ(int(gb.read(0xFF24)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF25)), 0xFF);
    CHECK(gb.apu().channel_enabled(0));
    CHECK(gb.apu().channel_enabled(1));
    CHECK(gb.apu().channel_enabled(2));
    CHECK(gb.apu().channel_enabled(3));
    CHECK_EQ(int(gb.apu().channel_volume(0)), 10);
    CHECK_EQ(int(gb.apu().channel_volume(1)), 7);
    CHECK_EQ(int(gb.apu().channel_volume(3)), 12);
    CHECK(sample_count > 300u * 700u);  // ~735 stereo frames per GB frame
    // Round 28: pulse triggers now include the Mesen/SameBoy +10/+6 base-clock
    // startup delay and suppress the first analog sample until the first duty
    // step, so the 300-frame audio hash changes from 0x824078A9.
    CHECK_EQ(hash, 0xCC059381u);
}
