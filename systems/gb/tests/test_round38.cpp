// Round 38: exact APU.
//  - Register read masks (NRx4 frequency bits read 1, $BF), internal period
//    introspection, frame sequencer steps 0..7 in base dots from APU power-on
//    (DIV-APU low/high skip, double speed real-time clocks).
//  - Envelope start phase, direction, period 0 as 8, mid-count period change,
//    trigger restart, 0/15 stop with the channel staying enabled.
//  - Sweep overflow immediate + second check, negate quirk, empty sweep
//    register, pace 0/pace change mid-count, double-speed timing.
//  - Length only when enabled, writes during count, trigger with length 0,
//    DMG/CGB power-off retention.
//  - Wave RAM conflict CGB (current byte, positions 0..3) vs DMG (0xFF
//    outside the fetch window, current byte inside), sample buffer rules.
//  - NR52 power off/on, DAC on/off/fade/hang states, first-duty-step delay.
//  - Zombie NRx2 writes, NR43 divisor 0 and shifts 14/15.
//  - 44.1 kHz stereo output formula and GB27 save state (v8 in round 38;
//    round 43 extends it to v9 / 14317 bytes).
//  - New round-38 test ROMs with markers and 0xC010 = 0x5A.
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

bool wait_serial(GameBoy& gb, const std::string& marker, int max_frames = 200) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void power_ap(APU& apu, bool cgb = false) {
    apu.set_cgb(cgb);
    apu.write(0x26, 0x80);
}

std::vector<uint8_t> make_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "R38 CGB";
    for (size_t i = 0; i < 7; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    uint8_t x = 0;
    for (int a = 0x134; a <= 0x14C; ++a) x = uint8_t(x - rom[size_t(a)] - 1);
    rom[0x14D] = x;
    return rom;
}

// One envelope clock = eight frame-sequencer clocks.
void env_clock(APU& apu) {
    for (int i = 0; i < 8; ++i) apu.clock_frame_sequencer();
}

// Run one frame-sequencer clock and report whether it was a sweep step.
bool fs_step_is_sweep(APU& apu) {
    const int step = apu.frame_step();
    apu.clock_frame_sequencer();
    return step == 2 || step == 6;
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
// 1. Register masks and internal period introspection
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_register_masks_and_frequency) {
    APU apu;
    apu.write(0x26, 0x80);
    // Frequency high bits are write-only: bits 0-2 and 3,5,7 read 1.
    for (uint8_t reg : {uint8_t(0x14), uint8_t(0x19), uint8_t(0x1E), uint8_t(0x23)}) {
        apu.write(reg, 0x07);
        CHECK_EQ(int(apu.read(reg)), 0xBF);
        apu.write(reg, 0x47);
        CHECK_EQ(int(apu.read(reg)), 0xFF);
        apu.write(reg, 0x00);
        CHECK_EQ(int(apu.read(reg)), 0xBF);
    }
    // Write-only period-low and length registers read 0xFF.
    for (uint8_t reg : {uint8_t(0x13), uint8_t(0x18), uint8_t(0x1D), uint8_t(0x20)}) {
        apu.write(reg, 0x5A);
        CHECK_EQ(int(apu.read(reg)), 0xFF);
    }
    CHECK_EQ(int(apu.read(0x26)), 0xF0);  // power + channel bits + 0x70

    // Internal period registers hold the written 11-bit values.
    apu.write(0x13, 0x34);
    apu.write(0x14, 0x07);
    CHECK_EQ(int(apu.channel_frequency(0)), 0x734);
    apu.write(0x18, 0x21);
    apu.write(0x19, 0x05);
    CHECK_EQ(int(apu.channel_frequency(1)), 0x521);
    apu.write(0x1D, 0x77);
    apu.write(0x1E, 0x02);
    CHECK_EQ(int(apu.channel_frequency(2)), 0x277);

    // Power off clears the registers; masks still apply (NRx4 = 0xBF).
    apu.write(0x26, 0x00);
    CHECK_EQ(int(apu.read(0x26)), 0x70);
    CHECK_EQ(int(apu.read(0x14)), 0xBF);
    CHECK_EQ(int(apu.read(0x19)), 0xBF);
    CHECK_EQ(int(apu.read(0x1E)), 0xBF);
    CHECK_EQ(int(apu.read(0x23)), 0xBF);

    // Post-boot state has CH1 running with NRx4 masks 0xBF.
    APU boot;
    boot.apply_post_boot_state();
    CHECK_EQ(int(boot.read(0x26)), 0xF1);
    CHECK_EQ(int(boot.read(0x14)), 0xBF);
    CHECK_EQ(int(boot.read(0x24)), 0x77);
    CHECK_EQ(int(boot.read(0x19)), 0xBF);
    CHECK_EQ(int(boot.read(0x1E)), 0xBF);
    CHECK_EQ(int(boot.read(0x23)), 0xBF);
    CHECK_EQ(int(boot.channel_frequency(0)), 0x7FF);
}

// ---------------------------------------------------------------------------
// 2. Frame sequencer exact steps, power-on offset and double speed
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_frame_sequencer_steps) {
    // Length on steps 0, 2, 4, 6: CH2 length 2 enabled, trigger at step 0.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0xBE);  // duty 50%, length 2
        a.write(0x17, 0xF0);
        a.write(0x18, 0x00);
        a.write(0x19, 0xC6);  // trigger + length enable, even fs_step
        CHECK_EQ(int(a.frame_step()), 0);
        a.clock_frame_sequencer();  // step 0: 2 -> 1
        CHECK(a.channel_enabled(1));
        a.clock_frame_sequencer();  // step 1: no length
        CHECK(a.channel_enabled(1));
        a.clock_frame_sequencer();  // step 2: 1 -> 0
        CHECK(!a.channel_enabled(1));
    }
    // Sweep on steps 2 and 6: pace 1 add shift 1, freq 0x100.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x11);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x81);  // trigger, freq 0x100 -> calc 0x180 at trigger
        CHECK_EQ(int(a.channel_frequency(0)), 0x180);
        for (int step = 0; step < 8; ++step) {
            a.clock_frame_sequencer();
            if (step == 2) CHECK_EQ(int(a.channel_frequency(0)), 0x240);  // step 2
            if (step == 6) CHECK_EQ(int(a.channel_frequency(0)), 0x360);  // step 6
            if (step == 0 || step == 1 || step == 3 || step == 4 || step == 5 || step == 7) {
                const int expected = step < 2 ? 0x180 : (step < 6 ? 0x240 : 0x360);
                CHECK_EQ(int(a.channel_frequency(0)), expected);
            }
        }
    }
    // Envelope only on step 7: CH2 vol 15, decrease, period 1.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xF1);
        a.write(0x18, 0x00);
        a.write(0x19, 0x86);
        for (int step = 0; step < 7; ++step) {
            a.clock_frame_sequencer();
            CHECK_EQ(int(a.channel_volume(1)), 15);
        }
        a.clock_frame_sequencer();  // step 7
        CHECK_EQ(int(a.channel_volume(1)), 14);
    }
    // Power-on skip while DIV-APU is high: first FS event skipped.
    {
        APU a;
        a.set_cgb(false);
        a.set_div_apu_level(true);
        a.write(0x26, 0x80);
        CHECK_EQ(int(a.frame_step()), 0);
        CHECK(a.frame_skip_pending());
        a.write(0x16, 0xBE);  // length 2 (pending skip extra-clocks to 1)
        a.write(0x17, 0xF0);
        a.write(0x19, 0xC6);
        CHECK(a.channel_enabled(1));
        a.clock_frame_sequencer();  // skipped event (skip 2 -> 1)
        CHECK_EQ(int(a.frame_step()), 0);
        CHECK(a.channel_enabled(1));
        CHECK(a.frame_skip_pending());
        a.clock_frame_sequencer();  // step 0 supported: length 1 -> 0
        CHECK_EQ(int(a.frame_step()), 1);
        CHECK(!a.frame_skip_pending());
        CHECK(!a.channel_enabled(1));
    }
}

GB_TEST(round38_apu_frame_sequencer_machine_timing) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);

    // Normal speed, power on at DIV-APU low (DIV=0): first FS step at 8192
    // base dots = 2048 M-cycles.
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    CHECK_EQ(int(gb.apu().frame_step()), 0);
    CHECK(!gb.apu().frame_skip_pending());
    int ticks = 0;
    while (gb.apu().frame_step() == 0 && ticks < 5000) {
        gb.tick();
        ++ticks;
    }
    CHECK_EQ(ticks, 2048);
    CHECK_EQ(ticks * 4, 8192);

    // Power on while DIV-APU high (4096 dots after DIV reset): first event
    // skipped, first executed step 0 at 12288 dots = 3072 M-cycles later.
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    for (int i = 0; i < 1024; ++i) gb.tick();  // 4096 dots, bit 12 high
    gb.write(0xFF26, 0x80);
    CHECK(gb.apu().frame_skip_pending());
    ticks = 0;
    while (gb.apu().frame_step() == 0 && ticks < 6000) {
        gb.tick();
        ++ticks;
    }
    CHECK_EQ(ticks, 3072);
    CHECK_EQ(ticks * 4, 12288);

    // Double speed: switch with KEY1 + STOP.
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
    CHECK(gb.double_speed());

    // In double speed each gb.tick() is 2 base dots; the frame sequencer
    // stays at 512 Hz real time: first step 8192 base dots = 4096 ticks.
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    ticks = 0;
    while (gb.apu().frame_step() == 0 && ticks < 8000) {
        gb.tick();
        ++ticks;
    }
    CHECK_EQ(ticks, 4096);
    CHECK_EQ(ticks * 2, 8192);

    // Length counter real-time in double speed: length 1 enabled turns CH2
    // off at the first FS step, 8192 base dots after power-on.
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF16, 0xBF);  // length 1
    gb.write(0xFF17, 0xF0);
    gb.write(0xFF18, 0x00);
    gb.write(0xFF19, 0xC6);
    ticks = 0;
    while (gb.apu().channel_enabled(1) && ticks < 8000) {
        gb.tick();
        ++ticks;
    }
    CHECK_EQ(ticks, 4096);
    CHECK_EQ(ticks * 2, 8192);

    // Sweep real-time in double speed: pace 1 add shift 1, freq 0x300.
    // Trigger: 0x480 (second check 0x6C0 fits). First sweep clock at FS
    // step 2 (three FS steps = 24576 base dots) overflows -> CH1 off.
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF10, 0x11);
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF0);
    gb.write(0xFF13, 0x00);
    gb.write(0xFF14, 0x83);
    CHECK(gb.apu().channel_enabled(0));
    CHECK_EQ(int(gb.apu().channel_frequency(0)), 0x480);
    ticks = 0;
    while (gb.apu().channel_enabled(0) && ticks < 20000) {
        gb.tick();
        ++ticks;
    }
    CHECK_EQ(ticks * 2, 24576);

    // Envelope real-time in double speed: period 1 decrease changes 15 -> 14
    // at FS step 7 = eight FS steps = 65536 base dots.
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

// ---------------------------------------------------------------------------
// 3. Envelope details
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_envelope_details) {
    // Start phase and direction with period 2: first change after 2 clocks.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xA2);  // volume 10, decrease, period 2
        a.write(0x18, 0x00);
        a.write(0x19, 0x86);
        CHECK_EQ(int(a.channel_volume(1)), 10);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 10);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 9);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 9);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 8);
    }
    // Decrease reaches 0 and stops; channel stays enabled; retrigger resets.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0x11);  // volume 1, decrease, period 1
        a.write(0x19, 0x86);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK(a.channel_enabled(1));
        env_clock(a);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK(a.channel_enabled(1));
        // Retrigger reloads volume and clears the stopped state.
        a.write(0x17, 0x51);  // volume 5, decrease, period 1
        a.write(0x19, 0x86);
        CHECK_EQ(int(a.channel_volume(1)), 5);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 4);
    }
    // Increase reaches 15 and stops; channel stays enabled.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xE9);  // volume 14, increase, period 1
        a.write(0x19, 0x86);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 15);
        CHECK(a.channel_enabled(1));
        env_clock(a);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 15);
        CHECK(a.channel_enabled(1));
    }
    // Period 0 counts as 8; changing to period 2 mid-count keeps the
    // remaining timer (zombie write drops volume 6 -> 5 once).
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0x60);  // volume 6, decrease, period 0
        a.write(0x19, 0x86);
        for (int i = 0; i < 3; ++i) env_clock(a);  // timer 8 -> 5
        CHECK_EQ(int(a.channel_volume(1)), 6);
        a.write(0x17, 0x62);  // old period 0 -> new period 2: zombie -1
        CHECK_EQ(int(a.channel_volume(1)), 5);
        for (int i = 0; i < 4; ++i) env_clock(a);  // timer 5 -> 1
        CHECK_EQ(int(a.channel_volume(1)), 5);
        env_clock(a);  // timer 1 -> 0: change, reload period 2
        CHECK_EQ(int(a.channel_volume(1)), 4);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 4);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 3);
    }
    // Mid-count period change from 4 to 1 keeps the current timer value.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xA4);  // volume 10, decrease, period 4
        a.write(0x19, 0x86);
        env_clock(a);
        env_clock(a);  // timer 4 -> 2
        a.write(0x17, 0xA1);  // period 4 -> 1, no zombie volume step
        CHECK_EQ(int(a.channel_volume(1)), 10);
        env_clock(a);  // timer 2 -> 1
        CHECK_EQ(int(a.channel_volume(1)), 10);
        env_clock(a);  // timer 1 -> 0: change, reload period 1
        CHECK_EQ(int(a.channel_volume(1)), 9);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 8);
    }
    // Trigger when fs_step == 7 adds one to the envelope timer.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xF2);  // volume 15, decrease, period 2
        for (int i = 0; i < 7; ++i) a.clock_frame_sequencer();  // fs_step 7
        CHECK_EQ(int(a.frame_step()), 7);
        a.write(0x19, 0x86);
        env_clock(a);  // period 2 + 1 = 3: 3 -> 2
        CHECK_EQ(int(a.channel_volume(1)), 15);
        env_clock(a);  // 2 -> 1
        CHECK_EQ(int(a.channel_volume(1)), 15);
        env_clock(a);  // 1 -> 0: change
        CHECK_EQ(int(a.channel_volume(1)), 14);
    }
}

// ---------------------------------------------------------------------------
// 4. Sweep details
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_sweep_details) {
    // Overflow on trigger and on the immediate second check.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x11);  // pace 1, add, shift 1
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x86);  // 0x600 + 0x300 > 0x7FF -> off
        CHECK(!a.channel_enabled(0));
        a.write(0x14, 0x85);  // 0x500 -> 0x780, second check 0x780+0x3C0 off
        CHECK(!a.channel_enabled(0));
        // Register writes do not re-enable.
        CHECK_EQ(int(a.read(0x26) & 1), 0);
    }
    // Negate quirk: clearing negate after a subtraction calc disables CH1.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x19);  // pace 1, negate, shift 1
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x84);  // 0x400 -> 0x200
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x200);
        a.write(0x10, 0x11);  // clear negate
        CHECK(!a.channel_enabled(0));
    }
    // Negate without shift 0: trigger does not calculate, so clearing negate
    // keeps the channel; enabling shift 1 then calculating does set the latch.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x18);  // pace 1, negate, shift 0
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x84);
        CHECK(a.channel_enabled(0));
        a.write(0x10, 0x10);  // clear negate: no subtraction calc yet
        CHECK(a.channel_enabled(0));
        a.write(0x10, 0x19);  // negate + shift 1, same non-zero pace
        bool calc = false;
        for (int i = 0; i < 16 && !calc; ++i) {
            if (fs_step_is_sweep(a)) calc = true;
        }
        CHECK(calc);
        a.write(0x10, 0x11);  // clear negate after subtraction calc
        CHECK(!a.channel_enabled(0));
    }
    // Trigger with an empty sweep register: plays, no iterations, no overflow
    // even at 0x7FF; pace 0 with nonzero shift still checks overflow.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x00);
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0xFF);
        a.write(0x14, 0x87);  // trigger 0x7FF, empty sweep
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x7FF);
        for (int i = 0; i < 32; ++i) a.clock_frame_sequencer();
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(a.channel_frequency(0)), 0x7FF);
        a.write(0x10, 0x01);  // pace 0, add, shift 1
        a.write(0x14, 0x87);  // trigger overflow check still runs -> off
        CHECK(!a.channel_enabled(0));
    }
    // Pace change mid-count: the timer keeps its old countdown, new pace is
    // used at the next reload; writing pace 0 disables iterations at once.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x11);  // pace 1
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x81);  // 0x100 -> 0x180
        CHECK_EQ(int(a.channel_frequency(0)), 0x180);
        a.write(0x10, 0x31);  // pace 1 -> 3 mid-count (timer still 1)
        int sweeps = 0;
        while (sweeps < 1) {
            if (fs_step_is_sweep(a)) ++sweeps;
        }
        CHECK_EQ(int(a.channel_frequency(0)), 0x240);
        // Next two sweep clocks do not calculate (timer 3 -> 2 -> 1).
        sweeps = 0;
        while (sweeps < 2) {
            if (fs_step_is_sweep(a)) ++sweeps;
        }
        CHECK_EQ(int(a.channel_frequency(0)), 0x240);
        while (sweeps < 3) {
            if (fs_step_is_sweep(a)) ++sweeps;
        }
        CHECK_EQ(int(a.channel_frequency(0)), 0x360);
        // Pace 0 disables immediately; a non-zero pace reloads the timer.
        a.write(0x10, 0x01);
        for (int i = 0; i < 16; ++i) {
            if (fs_step_is_sweep(a)) {
                CHECK_EQ(int(a.channel_frequency(0)), 0x360);
            }
        }
        a.write(0x10, 0x11);
        sweeps = 0;
        while (sweeps < 1) {
            if (fs_step_is_sweep(a)) ++sweeps;
        }
        CHECK_EQ(int(a.channel_frequency(0)), 0x510);
        CHECK(a.channel_enabled(0));
    }
}

// ---------------------------------------------------------------------------
// 5. Length details
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_length_details) {
    // Length counts only when enabled; enabling on an even step does not
    // extra-clock, enabling on an odd step does.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0xBF);  // length 1
        a.write(0x17, 0xF0);
        a.write(0x19, 0x86);  // trigger, length disabled
        for (int i = 0; i < 8; ++i) a.clock_frame_sequencer();
        CHECK(a.channel_enabled(1));
        CHECK_EQ(int(a.frame_step()), 0);
        a.write(0x19, 0x46);  // enable at step 0 (even): no extra clock
        CHECK(a.channel_enabled(1));
        a.clock_frame_sequencer();  // step 0: length 1 -> 0
        CHECK(!a.channel_enabled(1));
    }
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0xBF);
        a.write(0x17, 0xF0);
        a.write(0x19, 0x86);
        a.clock_frame_sequencer();  // step 0, now fs_step 1
        CHECK_EQ(int(a.frame_step()), 1);
        a.write(0x19, 0x46);  // enable at odd step: extra clock 1 -> 0
        CHECK(!a.channel_enabled(1));
    }
    // Trigger with length 0 reloads 64 (127 FS calls until off) and 256
    // for the wave channel (511 calls); a nonzero length is not reloaded.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);  // length 64
        a.write(0x17, 0xF0);
        a.write(0x19, 0xC6);  // trigger + length enable
        CHECK(a.channel_enabled(1));
        int calls = 0;
        while (a.channel_enabled(1) && calls < 400) {
            a.clock_frame_sequencer();
            ++calls;
        }
        CHECK_EQ(calls, 127);

        APU w;
        power_ap(w);
        w.write(0x1A, 0x80);
        w.write(0x1B, 0x00);  // length 256
        w.write(0x1C, 0x20);
        w.write(0x1E, 0xC6);
        CHECK(w.channel_enabled(2));
        calls = 0;
        while (w.channel_enabled(2) && calls < 700) {
            w.clock_frame_sequencer();
            ++calls;
        }
        CHECK_EQ(calls, 511);

        APU n;
        power_ap(n);
        n.write(0x16, 0xBE);  // length 2
        n.write(0x17, 0xF0);
        n.write(0x19, 0xC6);
        n.clock_frame_sequencer();  // step 0: 2 -> 1
        n.clock_frame_sequencer();  // step 1
        CHECK_EQ(int(n.frame_step()), 2);
        CHECK(n.channel_enabled(1));
        n.write(0x19, 0xC6);  // retrigger: length 1 is not reloaded
        n.clock_frame_sequencer();  // step 2: 1 -> 0
        CHECK(!n.channel_enabled(1));
    }
    // Trigger after the length expired (length 0) on an odd step reloads
    // 64 - 1 = 63 into CH2 (125 FS calls from odd step 1 until off).
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0xBF);  // length 1
        a.write(0x17, 0xF0);
        a.write(0x19, 0xC6);
        a.clock_frame_sequencer();  // step 0: 1 -> 0, channel off
        a.clock_frame_sequencer();  // step 1 (fs_step 2)
        CHECK(!a.channel_enabled(1));
        // Move to an odd fs_step: clock once more (step 2 -> fs_step 3).
        a.clock_frame_sequencer();
        CHECK_EQ(int(a.frame_step()), 3);
        a.write(0x19, 0xC6);  // trigger on odd step: reload 64 -> extra 63
        CHECK(a.channel_enabled(1));
        int calls = 0;
        while (a.channel_enabled(1) && calls < 400) {
            a.clock_frame_sequencer();
            ++calls;
        }
        CHECK_EQ(calls, 126);
    }
    // Write length during a running countdown replaces the remaining length.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80 | 0x3B);  // duty 50%, length 5
        a.write(0x17, 0xF0);
        a.write(0x19, 0xC6);
        a.clock_frame_sequencer();  // step 0: 5 -> 4
        a.clock_frame_sequencer();  // step 1
        a.clock_frame_sequencer();  // step 2: 4 -> 3
        CHECK(a.channel_enabled(1));
        CHECK_EQ(int(a.frame_step()), 3);
        a.write(0x16, 0x80 | 0x3E);  // length 2 written while active
        CHECK(a.channel_enabled(1));
        a.clock_frame_sequencer();  // step 3
        a.clock_frame_sequencer();  // step 4: 2 -> 1
        CHECK(a.channel_enabled(1));
        a.clock_frame_sequencer();  // step 5
        a.clock_frame_sequencer();  // step 6: 1 -> 0
        CHECK(!a.channel_enabled(1));
    }
    // DMG keeps length counters while off and accepts NRx1 writes while off;
    // CGB clears them and ignores those writes.
    {
        APU dmg;
        dmg.set_cgb(false);
        dmg.write(0x26, 0x80);
        dmg.write(0x16, 0xBF);  // length 1
        dmg.write(0x26, 0x00);
        dmg.write(0x16, 0xBE);  // write while off: length 2
        dmg.write(0x26, 0x80);
        dmg.write(0x17, 0xF0);
        dmg.write(0x19, 0xC6);  // trigger, length 2 preserved
        CHECK(dmg.channel_enabled(1));
        dmg.clock_frame_sequencer();  // step 0: 2 -> 1
        CHECK(dmg.channel_enabled(1));
        dmg.clock_frame_sequencer();  // step 1
        dmg.clock_frame_sequencer();  // step 2: 1 -> 0
        CHECK(!dmg.channel_enabled(1));

        APU cgb;
        cgb.set_cgb(true);
        cgb.write(0x26, 0x80);
        cgb.write(0x16, 0xBF);
        cgb.write(0x26, 0x00);
        cgb.write(0x16, 0xBE);  // ignored while off
        cgb.write(0x26, 0x80);  // clears lengths
        cgb.write(0x17, 0xF0);
        cgb.write(0x19, 0xC6);  // trigger reloads 64
        int calls = 0;
        while (cgb.channel_enabled(1) && calls < 400) {
            cgb.clock_frame_sequencer();
            ++calls;
        }
        CHECK_EQ(calls, 127);
    }
}

// ---------------------------------------------------------------------------
// 6. Wave channel: RAM conflict and positions on CGB vs DMG
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_wave_ram_cgb_positions) {
    APU cgb;
    power_ap(cgb, true);
    cgb.write(0x30, 0xB5);
    cgb.write(0x31, 0x97);
    cgb.write(0x32, 0x4C);
    cgb.write(0x33, 0x21);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);  // 100%
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x82);  // trigger, freq 0x200 (period 3072)
    CHECK_EQ(int(cgb.channel_timer(2)), 3078);
    CHECK_EQ(int(cgb.wave_position()), 0);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x0);
    // Position 0 maps to byte 0; trigger does not refresh the sample buffer.
    CHECK_EQ(int(cgb.read(0x30)), 0xB5);
    CHECK_EQ(int(cgb.read(0x35)), 0xB5);
    CHECK_EQ(int(cgb.read(0x3F)), 0xB5);
    cgb.write(0x35, 0x3A);  // CGB write redirects to current byte 0
    CHECK_EQ(int(cgb.read(0x30)), 0x3A);
    CHECK_EQ(int(cgb.read(0x3F)), 0x3A);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x0);
    cgb.tick(3077);
    CHECK_EQ(int(cgb.wave_position()), 0);
    cgb.tick(1);  // position 1: low nibble of byte 0
    CHECK_EQ(int(cgb.wave_position()), 1);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x0A);
    CHECK_EQ(int(cgb.read(0x30)), 0x3A);
    CHECK_EQ(int(cgb.read(0x35)), 0x3A);
    cgb.write(0x3F, 0x6B);
    CHECK_EQ(int(cgb.read(0x30)), 0x6B);
    cgb.tick(3072);  // position 2: high nibble of byte 1
    CHECK_EQ(int(cgb.wave_position()), 2);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x09);
    CHECK_EQ(int(cgb.read(0x30)), 0x97);
    CHECK_EQ(int(cgb.read(0x3F)), 0x97);
    cgb.write(0x30, 0x5C);  // redirects to byte 1
    CHECK_EQ(int(cgb.read(0x35)), 0x5C);
    cgb.tick(3072);  // position 3: low nibble of byte 1
    CHECK_EQ(int(cgb.wave_position()), 3);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x0C);
    CHECK_EQ(int(cgb.read(0x30)), 0x5C);
    cgb.tick(3072);  // position 4: high nibble of byte 2
    CHECK_EQ(int(cgb.wave_position()), 4);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x04);
    CHECK_EQ(int(cgb.read(0x30)), 0x4C);
    CHECK_EQ(int(cgb.read(0x3F)), 0x4C);
    // DAC off frees the RAM; bytes are 0x6B/0x5C/0x4C/0x21.
    cgb.write(0x1A, 0x00);
    CHECK(!cgb.channel_enabled(2));
    CHECK_EQ(int(cgb.read(0x30)), 0x6B);
    CHECK_EQ(int(cgb.read(0x31)), 0x5C);
    CHECK_EQ(int(cgb.read(0x32)), 0x4C);
    CHECK_EQ(int(cgb.read(0x33)), 0x21);
    // Retrigger keeps the last sample (0x4) until the first fetch.
    cgb.write(0x30, 0x2E);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1E, 0x82);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x04);
    CHECK_EQ(int(cgb.read(0x3F)), 0x2E);
    cgb.tick(3078);
    CHECK_EQ(int(cgb.wave_position()), 1);
    CHECK_EQ(int(cgb.channel_digital(2)), 0x0E);
}

GB_TEST(round38_apu_wave_ram_dmg_conflict) {
    APU dmg;
    power_ap(dmg, false);
    dmg.write(0x30, 0x5A);
    dmg.write(0x31, 0x97);
    dmg.write(0x32, 0x4C);
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0x00);
    dmg.write(0x1E, 0x82);  // freq 0x200, first fetch in 3078 ticks
    // Outside the fetch window DMG reads 0xFF and ignores writes.
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    CHECK_EQ(int(dmg.read(0x31)), 0xFF);
    CHECK_EQ(int(dmg.read(0x3F)), 0xFF);
    dmg.write(0x30, 0xEE);
    dmg.write(0x1A, 0x00);  // DAC off
    CHECK_EQ(int(dmg.read(0x30)), 0x5A);
    CHECK_EQ(int(dmg.read(0x31)), 0x97);
    CHECK(!dmg.channel_enabled(2));

    // Frequency 0x7FF: first fetch at 8 ticks opens the DMG window for the
    // modeled one-tick access slot (2-cycle counter decremented in the same
    // tick); inside it reads return the current byte and writes redirect.
    APU w;
    power_ap(w, false);
    w.write(0x30, 0x5A);
    w.write(0x31, 0x97);
    w.write(0x1A, 0x80);
    w.write(0x1C, 0x20);
    w.write(0x1D, 0xFF);
    w.write(0x1E, 0x87);  // freq 0x7FF, timer = 2 + 6 = 8
    CHECK_EQ(int(w.channel_timer(2)), 8);
    w.tick(7);
    CHECK(!w.wave_access_window());
    CHECK_EQ(int(w.read(0x30)), 0xFF);
    w.tick(1);  // fetch at position 1, window opens
    CHECK_EQ(int(w.wave_position()), 1);
    CHECK(w.wave_access_window());
    CHECK_EQ(int(w.read(0x30)), 0x5A);
    CHECK_EQ(int(w.read(0x3F)), 0x5A);
    w.write(0x35, 0x66);  // write inside the window maps to byte 0
    CHECK_EQ(int(w.read(0x30)), 0x66);
    w.tick(1);  // window closed
    CHECK(!w.wave_access_window());
    CHECK_EQ(int(w.read(0x30)), 0xFF);
    w.write(0x30, 0xEE);  // ignored outside
    CHECK(w.channel_enabled(2));
    w.write(0x1A, 0x00);
    CHECK_EQ(int(w.read(0x30)), 0x66);
    CHECK_EQ(int(w.read(0x31)), 0x97);

    // CGB has no DMG lock: the same active access returns the current byte
    // and redirects writes.
    APU cgb;
    power_ap(cgb, true);
    cgb.write(0x30, 0x5A);
    cgb.write(0x31, 0x97);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x82);
    CHECK_EQ(int(cgb.read(0x30)), 0x5A);
    cgb.write(0x3F, 0x44);
    CHECK_EQ(int(cgb.read(0x31)), 0x44);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(int(cgb.read(0x30)), 0x44);
    CHECK_EQ(int(cgb.read(0x31)), 0x97);
}

// ---------------------------------------------------------------------------
// 7. NR52 power, DAC states and first-tone timing
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_nr52_power_and_dac_states) {
    APU cgb;
    power_ap(cgb, true);
    for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    cgb.write(0x10, 0x00);
    cgb.write(0x11, 0x80);
    cgb.write(0x12, 0xF0);
    cgb.write(0x13, 0x00);
    cgb.write(0x14, 0x86);
    cgb.write(0x16, 0xBC);
    cgb.write(0x17, 0xF0);
    cgb.write(0x19, 0x86);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1E, 0x86);
    cgb.write(0x21, 0xF0);
    cgb.write(0x22, 0x00);
    cgb.write(0x23, 0x80);
    cgb.write(0x24, 0x77);
    cgb.write(0x25, 0xFF);
    CHECK_EQ(int(cgb.read(0x26) & 0x0F), 0x0F);

    // Power off during playback: all channels stop, NR10-NR51 reset, wave
    // RAM kept, PCM taps 0, writes ignored (CGB lengths cleared too).
    cgb.write(0x26, 0x00);
    CHECK_EQ(int(cgb.read(0x26)), 0x70);
    CHECK(!cgb.channel_enabled(0) && !cgb.channel_enabled(1) &&
          !cgb.channel_enabled(2) && !cgb.channel_enabled(3));
    CHECK_EQ(int(cgb.read(0x10)), 0x80);
    CHECK_EQ(int(cgb.read(0x11)), 0x3F);
    CHECK_EQ(int(cgb.read(0x12)), 0x00);
    CHECK_EQ(int(cgb.read(0x13)), 0xFF);
    CHECK_EQ(int(cgb.read(0x14)), 0xBF);
    CHECK_EQ(int(cgb.read(0x1A)), 0x7F);
    CHECK_EQ(int(cgb.read(0x1C)), 0x9F);
    CHECK_EQ(int(cgb.read(0x24)), 0x00);
    CHECK_EQ(int(cgb.read(0x25)), 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x77)), 0x00);
    CHECK_EQ(int(cgb.read(0x30)), 0x10);
    CHECK_EQ(int(cgb.read(0x3F)), 0x1F);
    cgb.write(0x11, 0x80);
    cgb.write(0x12, 0xF0);
    cgb.write(0x14, 0x86);
    cgb.write(0x24, 0x77);
    cgb.write(0x25, 0xFF);
    CHECK_EQ(int(cgb.read(0x11)), 0x3F);
    CHECK_EQ(int(cgb.read(0x14)), 0xBF);
    CHECK_EQ(int(cgb.read(0x24)), 0x00);
    CHECK_EQ(int(cgb.read(0x25)), 0x00);

    // Power on: channels off, registers clear, wave RAM kept; CGB clears
    // the length counters (length 4 before power-off -> trigger reloads 64).
    cgb.write(0x26, 0x80);
    CHECK_EQ(int(cgb.read(0x26)), 0xF0);
    CHECK_EQ(int(cgb.read(0x24)), 0x00);
    CHECK_EQ(int(cgb.read(0x25)), 0x00);
    CHECK_EQ(int(cgb.read(0x30)), 0x10);
    CHECK_EQ(int(cgb.channel_frequency(0)), 0);
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x77)), 0x00);
    cgb.write(0x17, 0xF0);
    cgb.write(0x19, 0xC6);  // CH2 trigger + length enable (length was 4)
    int calls = 0;
    while (cgb.channel_enabled(1) && calls < 400) {
        cgb.clock_frame_sequencer();
        ++calls;
    }
    CHECK_EQ(calls, 127);  // reloaded 64 on CGB

    // DMG keeps lengths across power-off and accepts writes while off.
    APU dmg;
    dmg.set_cgb(false);
    dmg.write(0x26, 0x80);
    dmg.write(0x16, 0xBC);  // length 4
    dmg.write(0x26, 0x00);
    dmg.write(0x16, 0xBE);  // length 2 written while off
    dmg.write(0x26, 0x80);
    dmg.write(0x17, 0xF0);
    dmg.write(0x19, 0xC6);
    dmg.clock_frame_sequencer();  // step 0: 2 -> 1
    dmg.clock_frame_sequencer();  // step 1
    dmg.clock_frame_sequencer();  // step 2: 1 -> 0
    CHECK(!dmg.channel_enabled(1));
    // DMG NR52 off also stops channels; there is no "channel stays on with
    // NR52 off" state (the zombie behaviour applies to NRx2 writes).
    dmg.write(0x26, 0x00);
    dmg.write(0x16, 0x80);
    dmg.write(0x17, 0xF0);
    dmg.write(0x19, 0x86);
    CHECK(!dmg.channel_enabled(1));
    CHECK_EQ(int(dmg.read(0x26)), 0x70);

    // DAC on/off/hang states on CGB CH2.
    APU a;
    power_ap(a, true);
    a.write(0x16, 0x80);
    a.write(0x17, 0x00);  // DAC off
    a.write(0x18, 0x00);
    a.write(0x19, 0x86);  // trigger with DAC off -> stays off
    CHECK(!a.channel_enabled(1));
    CHECK_EQ(int(a.read_pcm(0x76) & 0xF0), 0x00);
    a.write(0x17, 0xF0);  // DAC on alone does not start the channel
    CHECK(!a.channel_enabled(1));
    CHECK_EQ(int(a.read_pcm(0x76) & 0xF0), 0x00);
    a.tick(1);
    CHECK_EQ(int(a.dac_level_q(1)), 15 << 16);

    // Fresh trigger with DAC on: freq 0x600, duty 50%. The sample period is
    // (2048 - 0x600) * 4 = 2048 base dots; the first duty step comes after
    // 2048 + 10 = 2058 base dots (514.5 M-cycles). Position 0 is suppressed
    // analog +15, position 1 is duty-low +15, position 5 is duty-high -15.
    APU b;
    power_ap(b, true);
    b.write(0x16, 0x80);
    b.write(0x17, 0xF0);
    b.tick(1);
    CHECK_EQ(int(b.dac_level_q(1)), 15 << 16);
    b.write(0x18, 0x00);
    b.write(0x19, 0x86);
    CHECK(b.channel_enabled(1));
    CHECK_EQ(int(b.read(0x26) & 0x02), 0x02);
    CHECK_EQ(int(b.read_pcm(0x76) & 0xF0), 0xF0);
    CHECK_EQ(int(b.dac_level_q(1)), 15 << 16);
    b.tick(2057);
    CHECK_EQ(int(b.duty_position(1)), 0);
    CHECK_EQ(int(b.dac_level_q(1)), 15 << 16);
    b.tick(1);  // first duty step -> position 1 (low)
    CHECK_EQ(int(b.duty_position(1)), 1);
    CHECK_EQ(int(b.dac_level_q(1)), 15 << 16);
    b.tick(4 * 2048);  // four more steps -> position 5 (high)
    CHECK_EQ(int(b.duty_position(1)), 5);
    CHECK_EQ(int(b.dac_level_q(1)), -15 << 16);
    // DAC off while active: the fade starts from the current analog level
    // and takes kDacFadeCycles, and the channel stops at once.
    const int32_t before = b.dac_level_q(1);
    b.write(0x17, 0x00);
    CHECK(!b.channel_enabled(1));
    CHECK_EQ(int(b.read(0x26) & 0x02), 0x00);
    CHECK_EQ(int(b.read_pcm(0x76) & 0xF0), 0x00);
    CHECK_EQ(b.dac_fade_remaining(1), APU::kDacFadeCycles);
    b.tick(1);
    CHECK_EQ(b.dac_fade_remaining(1), APU::kDacFadeCycles - 1);
    CHECK(b.dac_level_q(1) > before);
    CHECK(b.dac_level_q(1) < 0);  // linear fade in progress (click)
    b.tick(APU::kDacFadeCycles - 1);
    CHECK_EQ(b.dac_fade_remaining(1), 0);
    CHECK_EQ(b.dac_level_q(1), 0);
    // Re-enabling the DAC after a fade does not restart the channel.
    b.write(0x17, 0xF0);
    CHECK(!b.channel_enabled(1));
    b.tick(1);
    CHECK_EQ(b.dac_level_q(1), 15 << 16);
    b.write(0x19, 0x86);
    CHECK(b.channel_enabled(1));
    CHECK_EQ(int(b.read_pcm(0x76) & 0xF0), 0xF0);  // duty position 5 high
    // Trigger with DAC off again leaves the channel off and PCM taps 0.
    b.write(0x17, 0x00);
    b.write(0x19, 0x86);
    CHECK(!b.channel_enabled(1));
    CHECK_EQ(int(b.read_pcm(0x76) & 0xF0), 0x00);
}

// ---------------------------------------------------------------------------
// 8. Zombie mode and NR43 (noise divisor 0, shifts 14/15)
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_zombie_and_nr43) {
    // Active zombie writes: 0xA8 -> 10 ^ 0x0F = 5, 0xA9 -> 6, 0x07 special.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xA0);  // volume 10, decrease, period 0
        a.write(0x19, 0x86);
        a.write(0x17, 0xA8);  // decrease -> increase, old period 0: 10 ^ 0x0F
        CHECK_EQ(int(a.channel_volume(1)), 5);
        a.write(0x17, 0xA9);  // same increase, old period 0 -> 1: +1
        CHECK_EQ(int(a.channel_volume(1)), 6);
        a.write(0x17, 0x07);  // DAC-off special: volume 0, channel off
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK(!a.channel_enabled(1));
        CHECK_EQ(int(a.read(0x17)), 0x07);
        // Zombie transitions on a stopped envelope still transform volume.
        APU b;
        power_ap(b);
        b.write(0x16, 0x80);
        b.write(0x17, 0x11);  // volume 1, decrease, period 1
        b.write(0x19, 0x86);
        env_clock(b);
        CHECK_EQ(int(b.channel_volume(1)), 0);
        b.write(0x17, 0x09);  // decrease -> increase at stopped volume 0:
                              // 14 - 0 = 14, no automatic +1
        CHECK_EQ(int(b.channel_volume(1)), 14);
        b.write(0x17, 0x09);
        CHECK_EQ(int(b.channel_volume(1)), 14);
        // Writes to NRx2 while NR52 is off are ignored.
        b.write(0x26, 0x00);
        b.write(0x17, 0xF0);
        CHECK_EQ(int(b.read(0x17)), 0x00);
        CHECK_EQ(int(b.channel_volume(1)), 0);
        // NR52=0 clears the channel status bit; the channel does not stay on.
        CHECK_EQ(int(b.read(0x26)), 0x70);
        CHECK(!b.channel_enabled(1));
    }
    // Channel stays enabled at volume 0 (envelope stopped) with NR52 on.
    {
        APU a;
        power_ap(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0x11);
        a.write(0x19, 0x86);
        env_clock(a);
        env_clock(a);
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK(a.channel_enabled(1));
        CHECK_EQ(int(a.read(0x26) & 0x02), 0x02);
    }
    // NR43 divisor 0 = 8 clocks, other divisors, LFSR reset on trigger and
    // first nonzero bit timing (15-bit: 15 clocks, 7-bit: 7 clocks).
    {
        APU a;
        power_ap(a);
        a.write(0x21, 0xF0);  // volume 15, DAC on
        a.write(0x22, 0x00);  // divisor 0, shift 0, 15-bit
        a.write(0x23, 0x80);
        CHECK_EQ(a.channel_timer(3), 8);
        CHECK_EQ(int(a.noise_lfsr()), 0);
        a.tick(7);
        CHECK_EQ(int(a.noise_lfsr()), 0);
        a.tick(1);
        CHECK_EQ(int(a.noise_lfsr()), 0x4000);
        CHECK_EQ(int(a.channel_digital(3)), 0);
        // 15-bit first bit 0 -> 1 after 15 LFSR clocks.
        APU b;
        power_ap(b);
        b.write(0x21, 0xF0);
        b.write(0x22, 0x00);
        b.write(0x23, 0x80);
        b.tick(15 * 8 - 1);
        CHECK((b.noise_lfsr() & 1) == 0);
        CHECK_EQ(int(b.channel_digital(3)), 0);
        b.tick(1);
        CHECK((b.noise_lfsr() & 1) == 1);
        CHECK_EQ(int(b.channel_digital(3)), 15);
        // 7-bit mode: bit 6 receives feedback, bit 0 becomes 1 after 7 clocks.
        APU c;
        power_ap(c);
        c.write(0x21, 0xF0);
        c.write(0x22, 0x08);  // 7-bit, divisor 0
        c.write(0x23, 0x80);
        c.tick(7 * 8 - 1);
        CHECK((c.noise_lfsr() & 1) == 0);
        c.tick(1);
        CHECK((c.noise_lfsr() & 1) == 1);
        CHECK_EQ(int(c.channel_digital(3)), 15);
        // Divisor 1 = 16 clocks; divisor 7 = 112 clocks; shift multiplies.
        APU d;
        power_ap(d);
        d.write(0x21, 0xF0);
        d.write(0x22, 0x01);
        d.write(0x23, 0x80);
        CHECK_EQ(d.channel_timer(3), 16);
        d.write(0x22, 0x07);
        d.write(0x23, 0x80);
        CHECK_EQ(d.channel_timer(3), 112);
        d.write(0x22, 0x10);  // divisor 0, shift 1 -> 16
        d.write(0x23, 0x80);
        CHECK_EQ(d.channel_timer(3), 16);
        // NR43 written mid-run keeps the current timer until reload.
        d.write(0x22, 0x00);
        d.write(0x23, 0x80);  // timer 8
        d.tick(3);
        CHECK_EQ(d.channel_timer(3), 5);
        d.write(0x22, 0x01);  // new divisor 16, timer still 5
        CHECK_EQ(d.channel_timer(3), 5);
        const uint16_t lfsr_before = d.noise_lfsr();
        d.tick(5);  // one clock, then reload with the new divisor
        CHECK(d.noise_lfsr() != lfsr_before);
        CHECK_EQ(d.channel_timer(3), 16);
    }
    // NR43 shifts 14 and 15: timer still expires but the LFSR gets no clocks;
    // output stays 0 and the channel remains enabled.
    {
        for (int shift : {14, 15}) {
            APU a;
            power_ap(a, true);
            a.write(0x21, 0xF0);
            a.write(0x22, uint8_t((shift << 4) | 0));
            a.write(0x23, 0x80);
            const int period = 8 << shift;
            CHECK_EQ(a.channel_timer(3), period);
            CHECK_EQ(int(a.noise_lfsr()), 0);
            a.tick(period - 1);
            CHECK_EQ(int(a.noise_lfsr()), 0);
            a.tick(1);
            CHECK_EQ(int(a.noise_lfsr()), 0);
            CHECK_EQ(int(a.channel_timer(3)), period);
            a.tick(period * 2);
            CHECK_EQ(int(a.noise_lfsr()), 0);
            CHECK_EQ(int(a.channel_digital(3)), 0);
            CHECK(a.channel_enabled(3));
            CHECK_EQ(int(a.read_pcm(0x77) & 0xF0), 0);
        }
        // Control: shift 13 still shifts the LFSR at 8 << 13 clocks.
        APU ctrl;
        power_ap(ctrl);
        ctrl.write(0x21, 0xF0);
        ctrl.write(0x22, 0xD0);  // divisor 0, shift 13
        ctrl.write(0x23, 0x80);
        ctrl.tick(8 << 13);
        CHECK(ctrl.noise_lfsr() != 0);
    }
    // NR43 is fully readable, NR41 is write-only, NR42 readable.
    {
        APU a;
        power_ap(a);
        a.write(0x22, 0xE7);
        CHECK_EQ(int(a.read(0x22)), 0xE7);
        a.write(0x20, 0x2A);
        CHECK_EQ(int(a.read(0x20)), 0xFF);
        a.write(0x21, 0x8C);
        CHECK_EQ(int(a.read(0x21)), 0x8C);
    }
}

// ---------------------------------------------------------------------------
// 9. Output sample rate and save-state layout
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_output_rate_and_save_state) {
    CHECK_EQ(APU::kSampleRate, 44100);
    CHECK_EQ(APU::kBaseClock, 4194304);

    // The core synthesizes at 4.194304 MHz and emits 44.1 kHz stereo frames
    // with a fractional accumulator: frames = floor(cycles * 44100 / 4194304).
    APU a;
    power_ap(a);
    auto frames_for = [](int64_t cycles) -> int64_t {
        return (cycles * 44100) / 4194304;
    };
    a.clear_samples();
    a.tick(95);  // 4,189,500 < 4,194,304: no frame yet
    CHECK(a.samples().empty());
    a.tick(1);   // 96 cycles: 1 frame (2 int16 samples L/R)
    CHECK_EQ(a.samples().size(), size_t(2));
    CHECK_EQ(int64_t(a.samples().size() / 2), frames_for(96));
    a.tick(94);  // total 190 cycles: still 1 frame
    CHECK_EQ(int64_t(a.samples().size() / 2), frames_for(190));
    a.tick(1);   // total 191 cycles: 2 frames
    CHECK_EQ(int64_t(a.samples().size() / 2), frames_for(191));
    a.clear_samples();
    a.tick(123456);
    CHECK_EQ(int64_t(a.samples().size() / 2), frames_for(123456));
    CHECK_EQ(a.samples().size() % 2, size_t(0));

    // Stereo interleaving and panning: CH1 DAC on and inactive outputs
    // digital 0 = analog +15 on the left only (NR51 bit 4); right is 0.
    APU p;
    power_ap(p);
    p.write(0x24, 0x77);
    p.write(0x25, 0x10);  // CH1 left only
    p.write(0x12, 0x08);  // DAC on, volume 0, channel off
    p.clear_samples();
    p.tick(96);
    CHECK_EQ(p.samples().size(), size_t(2));
    CHECK(p.samples()[0] > 0);
    CHECK_EQ(int(p.samples()[1]), 0);

    // Current save-state layout (round 43: GB27 v9 with a 14317-byte blob);
    // APU state (including sweep frequency and fade state) round-trips.
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF26, 0x00);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF10, 0x11);  // sweep pace 1 add shift 1
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF0);
    gb.write(0xFF13, 0x00);
    gb.write(0xFF14, 0x81);  // freq 0x100 -> 0x180 at trigger
    gb.write(0xFF16, 0x80);
    gb.write(0xFF17, 0xF0);
    gb.write(0xFF19, 0x86);
    gb.write(0xFF1A, 0x80);
    gb.write(0xFF1C, 0x20);
    gb.write(0xFF1D, 0x00);
    gb.write(0xFF1E, 0x82);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0xFF);
    for (int i = 0; i < 200; ++i) gb.tick();
    const std::vector<uint8_t> blob = gb.save_state();
    uint32_t version = 0, length = 0;
    CHECK(find_gb27(blob, version, length));
    CHECK_EQ(int(version), 12);
    CHECK_EQ(int(length), 27139);

    GameBoy restored;
    CHECK_MSG(restored.load_rom(rom, &error), error);
    CHECK_MSG(restored.load_state(blob, &error), error);
    CHECK_EQ(int(restored.read(0xFF26)), int(gb.read(0xFF26)));
    CHECK_EQ(int(restored.apu().read(0xFF14)), 0xBF);
    CHECK_EQ(int(restored.apu().channel_frequency(0)),
             int(gb.apu().channel_frequency(0)));
    CHECK_EQ(int(restored.apu().channel_frequency(1)),
             int(gb.apu().channel_frequency(1)));
    CHECK_EQ(int(restored.apu().wave_position()), int(gb.apu().wave_position()));
    CHECK_EQ(int(restored.apu().channel_volume(0)),
             int(gb.apu().channel_volume(0)));
    CHECK_EQ(int(restored.apu().dac_fade_remaining(0)),
             int(gb.apu().dac_fade_remaining(0)));
    CHECK_EQ(restored.apu().noise_lfsr(), gb.apu().noise_lfsr());
    for (int i = 0; i < 500; ++i) {
        gb.tick();
        restored.tick();
    }
    CHECK(restored.apu().samples() == gb.apu().samples());
    CHECK_EQ(int(restored.apu().channel_frequency(0)),
             int(gb.apu().channel_frequency(0)));
}

// ---------------------------------------------------------------------------
// 10. Round-38 test ROMs: markers, negative checks, 0xC010 = 0x5A
// ---------------------------------------------------------------------------
GB_TEST(round38_apu_test_roms) {
    struct Spec {
        const char* file;
        const char* ok;
    };
    const Spec specs[] = {
        {"apu_round38_frame_test.gb", "APU38FS"},
        {"apu_round38_envelope_test.gb", "APU38EN"},
        {"apu_round38_sweep_test.gb", "APU38SW"},
        {"apu_round38_length_test.gb", "APU38LN"},
        {"apu_round38_wave_cgb_test.gb", "APU38W3"},
        {"apu_round38_wave_dmg_test.gb", "APU38WD"},
        {"apu_round38_power_test.gb", "APU38PW"},
        {"apu_round38_zombie_noise_test.gb", "APU38ZN"},
    };
    for (const Spec& spec : specs) {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + spec.file);
        CHECK_MSG(!rom.empty(), std::string("missing test ROM ") + spec.file);
        if (rom.empty()) continue;
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), std::string(spec.file) + ": " + error);
        const bool found = wait_serial(gb, spec.ok, 220);
        const std::string out = serial_string(gb);
        CHECK_MSG(found, std::string(spec.file) + " printed " + out);
        CHECK_MSG(out.find("APU38NO") == std::string::npos,
                  std::string(spec.file) + " printed " + out);
        CHECK_MSG(out.find(spec.ok) != std::string::npos,
                  std::string(spec.file) + " printed " + out);
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    }
}
