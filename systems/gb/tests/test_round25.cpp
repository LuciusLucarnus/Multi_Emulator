// Round 25: APU accuracy against Pan Docs / gbdev / SameBoy (CH3 trigger
// delay and retrigger corruption, wave RAM 3rd-sample mapping, sweep/envelope/
// length/frame-sequencer corners, DC offset/high-pass and analog filter) and
// CGB double-speed timing (STOP wait in the new speed, KEY1, DIV/TIMA and APU
// rates, switching mid-line and repeated switching).
#include <cmath>
#include <cstdint>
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

int ppu_pos(const GameBoy& gb) {
    return gb.ppu().line() * 456 + gb.ppu().dot();
}

void power_ap(APU& apu, bool cgb = false) {
    apu.set_cgb(cgb);
    apu.write(0x26, 0x80);
}

void fill_wave(APU& apu, uint8_t first) {
    for (int i = 0; i < 16; ++i) apu.write(uint8_t(0x30 + i), uint8_t(first + i));
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

std::string serial_string(const GameBoy& gb) {
    return std::string(gb.serial_log().begin(), gb.serial_log().end());
}

bool wait_serial(GameBoy& gb, const std::string& marker, int max_frames = 60) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
}

std::vector<uint8_t> make_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0x00;  // NOP
    rom[0x101] = 0xC3;  // JP 0x0150
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "R25 CGB";
    for (size_t i = 0; i < 7; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;  // CGB flag
    rom[0x147] = 0x00;  // ROM only
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t x = 0;
    for (int a = 0x134; a <= 0x14C; ++a) x = uint8_t(x - rom[size_t(a)] - 1);
    rom[0x14D] = x;
    return rom;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. CH3 trigger delay, old sample buffer, period changes, wave RAM mapping
//    (3rd sample), DMG retrigger corruption and frequencies at both limits
// ---------------------------------------------------------------------------
GB_TEST(round25_apu_wave_trigger_delay_and_ram_access) {
    CHECK_EQ(APU::kWaveTriggerDelay, 6);

    // Trigger sets timer = sample period + 6 base clocks; the old sample
    // buffer keeps playing until the first fetch (pos 1).
    APU cgb;
    power_ap(cgb, true);
    cgb.write(0x30, 0x35);
    cgb.write(0x31, 0x97);
    cgb.write(0x1A, 0x80);  // CH3 DAC on
    cgb.write(0x1C, 0x20);  // 100%
    cgb.write(0x1D, 0xFE);
    cgb.write(0x1E, 0x87);  // freq 0x7FE -> period 4; timer = 4 + 6 = 10
    CHECK_EQ(cgb.channel_timer(2), 10);
    CHECK_EQ(int(cgb.wave_position()), 0);
    CHECK_EQ(int(cgb.channel_digital(2)), 0);  // old buffer from power-on
    cgb.tick(9);
    CHECK_EQ(int(cgb.wave_position()), 0);
    CHECK_EQ(int(cgb.channel_digital(2)), 0);
    cgb.tick(1);
    CHECK_EQ(int(cgb.wave_position()), 1);
    CHECK_EQ(int(cgb.wave_sample()), 0x5);  // low nibble byte 0
    CHECK_EQ(int(cgb.channel_digital(2)), 0x5);
    CHECK_EQ(cgb.channel_timer(2), 4);  // reloaded with the old period

    // A frequency change takes effect at the next timer reload, not now.
    cgb.write(0x1D, 0xFF);
    cgb.write(0x1E, 0x07);  // freq 0x7FF -> period 2, no trigger
    CHECK_EQ(cgb.channel_timer(2), 4);
    cgb.tick(3);
    CHECK_EQ(int(cgb.wave_position()), 1);
    cgb.tick(1);  // fetch pos 2 (byte 1 high nibble = 9), reload with 2
    CHECK_EQ(int(cgb.wave_position()), 2);
    CHECK_EQ(int(cgb.wave_sample()), 0x9);
    CHECK_EQ(cgb.channel_timer(2), 2);
    cgb.tick(1);
    CHECK_EQ(int(cgb.wave_position()), 2);
    cgb.tick(1);
    CHECK_EQ(int(cgb.wave_position()), 3);
    CHECK_EQ(int(cgb.wave_sample()), 0x7);

    // Retrigger: pos resets to 0, the last sample keeps playing for one
    // sample period + 6 clocks before the first new fetch.
    APU ret;
    power_ap(ret, true);
    ret.write(0x30, 0x35);
    ret.write(0x31, 0x97);
    ret.write(0x1A, 0x80);
    ret.write(0x1C, 0x20);
    ret.write(0x1D, 0xFE);
    ret.write(0x1E, 0x87);
    ret.tick(10);
    CHECK_EQ(int(ret.channel_digital(2)), 0x5);
    ret.write(0x1D, 0x00);
    ret.write(0x1E, 0x82);  // freq 0x200 -> period 3072; timer 3072 + 6
    CHECK_EQ(int(ret.wave_position()), 0);
    CHECK_EQ(ret.channel_timer(2), 3078);
    CHECK_EQ(int(ret.channel_digital(2)), 0x5);  // old buffer not refreshed
    ret.tick(3077);
    CHECK_EQ(int(ret.wave_position()), 0);
    CHECK_EQ(int(ret.channel_digital(2)), 0x5);
    ret.tick(1);
    CHECK_EQ(int(ret.wave_position()), 1);
    CHECK_EQ(int(ret.wave_sample()), 0x5);
    ret.tick(3071);
    CHECK_EQ(int(ret.wave_position()), 1);
    ret.tick(1);
    CHECK_EQ(int(ret.wave_position()), 2);
    CHECK_EQ(int(ret.wave_sample()), 0x9);

    // CGB wave RAM access: every address maps to wave_ram_[pos >> 1], so the
    // third sample (pos 2) and fourth sample (pos 3) use FF31 (byte 1).
    APU map;
    power_ap(map, true);
    map.write(0x30, 0x12);
    map.write(0x31, 0x34);
    map.write(0x32, 0x56);
    map.write(0x1A, 0x80);
    map.write(0x1C, 0x20);
    map.write(0x1D, 0xFE);
    map.write(0x1E, 0x87);
    CHECK_EQ(int(map.wave_position()), 0);
    CHECK_EQ(int(map.read(0x30)), 0x12);  // byte 0
    CHECK_EQ(int(map.read(0x3F)), 0x12);
    map.write(0x3F, 0x9A);  // writes byte 0
    CHECK_EQ(int(map.read(0x30)), 0x9A);
    map.tick(10);  // pos 1: sample low nibble byte 0
    CHECK_EQ(int(map.channel_digital(2)), 0xA);
    CHECK_EQ(int(map.read(0x30)), 0x9A);
    map.tick(4);  // pos 2 (third sample): byte 1 = 0x34, high nibble 3
    CHECK_EQ(int(map.wave_position()), 2);
    CHECK_EQ(int(map.channel_digital(2)), 3);
    CHECK_EQ(int(map.read(0x30)), 0x34);
    CHECK_EQ(int(map.read(0x35)), 0x34);  // FF35 (byte 1) is what sample 2 reads
    map.write(0x35, 0x78);                // redirects to byte 1
    CHECK_EQ(int(map.read(0x31)), 0x78);
    map.write(0x1A, 0x00);  // DAC off: normal indexing restored
    CHECK_EQ(int(map.read(0x30)), 0x9A);
    CHECK_EQ(int(map.read(0x31)), 0x78);
    CHECK_EQ(int(map.read(0x32)), 0x56);

    // DMG wave RAM window: outside the one-cycle fetch window reads return
    // 0xFF and writes are ignored; inside it any address maps to the current
    // byte (pos >> 1).
    APU dmg;
    power_ap(dmg, false);
    dmg.write(0x30, 0x12);
    dmg.write(0x31, 0x34);
    dmg.write(0x32, 0x56);
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0xFE);
    dmg.write(0x1E, 0x87);
    CHECK(!dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    dmg.write(0x35, 0xAA);  // ignored while closed
    dmg.tick(9);
    CHECK_EQ(int(dmg.wave_position()), 0);
    CHECK(!dmg.wave_access_window());
    dmg.tick(1);  // pos 1, byte 0: window opens
    CHECK_EQ(int(dmg.wave_position()), 1);
    CHECK(dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0x12);
    CHECK_EQ(int(dmg.read(0x3F)), 0x12);
    dmg.write(0x35, 0xAB);  // redirected to byte 0
    dmg.tick(1);  // window closes again
    CHECK(!dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    dmg.write(0x30, 0x99);  // ignored while closed
    dmg.tick(3);  // next fetch (4-cycle period): pos 2, byte 1
    CHECK_EQ(int(dmg.wave_position()), 2);
    CHECK(dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0x34);
    CHECK_EQ(int(dmg.read(0x35)), 0x34);
    dmg.write(0x30, 0xCD);  // redirected to byte 1
    dmg.tick(1);
    CHECK(!dmg.wave_access_window());
    dmg.write(0x1A, 0x00);
    CHECK_EQ(int(dmg.read(0x30)), 0xAB);
    CHECK_EQ(int(dmg.read(0x31)), 0xCD);
    CHECK_EQ(int(dmg.read(0x32)), 0x56);

    // DMG retrigger corruption: source byte is the byte the channel is about
    // to read, ((pos + 1) >> 1) & 15. At timer == 3 there is no corruption.
    APU no_corrupt;
    power_ap(no_corrupt, false);
    fill_wave(no_corrupt, 0x10);
    no_corrupt.write(0x1A, 0x80);
    no_corrupt.write(0x1C, 0x20);
    no_corrupt.write(0x1D, 0xFF);
    no_corrupt.write(0x1E, 0x87);  // freq 0x7FF -> timer 2 + 6 = 8
    no_corrupt.tick(5);
    CHECK_EQ(no_corrupt.channel_timer(2), 3);
    no_corrupt.write(0x1E, 0x87);  // retrigger at timer 3: no corruption
    no_corrupt.write(0x1A, 0x00);
    for (int i = 0; i < 4; ++i) {
        CHECK_EQ(int(no_corrupt.read(uint8_t(0x30 + i))), 0x10 + i);
    }

    // At pos 3 (byte 0 is current, byte 1 is next because pos 3 -> sample 4
    // high nibble of byte 1), the source is idx 2 = byte 2 (0x12). This
    // distinguishes it from the old pos >> 1 = 1 (byte 1, 0x11) rule.
    APU pos3;
    power_ap(pos3, false);
    fill_wave(pos3, 0x10);
    pos3.write(0x1A, 0x80);
    pos3.write(0x1C, 0x20);
    pos3.write(0x1D, 0xFF);
    pos3.write(0x1E, 0x87);
    pos3.tick(12);  // fetches pos 1, 2, 3 at ticks 8, 10, 12; timer 2
    CHECK_EQ(int(pos3.wave_position()), 3);
    CHECK_EQ(pos3.channel_timer(2), 2);
    pos3.write(0x1E, 0x87);  // corrupts byte 0 with byte 2
    pos3.write(0x1A, 0x00);
    CHECK_EQ(int(pos3.read(0x30)), 0x12);
    CHECK_EQ(int(pos3.read(0x31)), 0x11);
    CHECK_EQ(int(pos3.read(0x32)), 0x12);
    CHECK_EQ(int(pos3.read(0x33)), 0x13);

    // A source byte >= 4 copies its aligned 4-byte group to bytes 0..3.
    // At pos 7 the next byte is idx 4 -> bytes 4..7 (0x14..0x17) replace 0..3.
    APU group;
    power_ap(group, false);
    fill_wave(group, 0x10);
    group.write(0x1A, 0x80);
    group.write(0x1C, 0x20);
    group.write(0x1D, 0xFF);
    group.write(0x1E, 0x87);
    group.tick(20);  // pos 7, timer 2
    CHECK_EQ(int(group.wave_position()), 7);
    CHECK_EQ(group.channel_timer(2), 2);
    group.write(0x1E, 0x87);
    group.write(0x1A, 0x00);
    for (int i = 0; i < 4; ++i) {
        CHECK_EQ(int(group.read(uint8_t(0x30 + i))), 0x14 + i);
    }
    CHECK_EQ(int(group.read(0x34)), 0x14);  // source group itself unchanged
    CHECK_EQ(int(group.read(0x37)), 0x17);

    // CGB never corrupts wave RAM on retrigger, even at timer <= 2.
    APU cgb_ret;
    power_ap(cgb_ret, true);
    fill_wave(cgb_ret, 0x10);
    cgb_ret.write(0x1A, 0x80);
    cgb_ret.write(0x1C, 0x20);
    cgb_ret.write(0x1D, 0xFF);
    cgb_ret.write(0x1E, 0x87);
    cgb_ret.tick(8);  // pos 1, timer 2
    CHECK_EQ(cgb_ret.channel_timer(2), 2);
    cgb_ret.write(0x1E, 0x87);
    cgb_ret.write(0x1A, 0x00);
    for (int i = 0; i < 16; ++i) {
        CHECK_EQ(int(cgb_ret.read(uint8_t(0x30 + i))), 0x10 + i);
    }

    // Frequency limits: freq 0 (period 4096, timer 4102) and freq 0x7FF
    // (period 2); 32 fetches wrap pos back to 0 and read byte 0's high nibble.
    APU edge;
    power_ap(edge, true);
    edge.write(0x30, 0xAB);
    edge.write(0x3F, 0xCD);
    edge.write(0x1A, 0x80);
    edge.write(0x1C, 0x20);
    edge.write(0x1D, 0x00);
    edge.write(0x1E, 0x80);  // freq 0
    CHECK_EQ(edge.channel_timer(2), 4102);
    edge.tick(4101);
    CHECK_EQ(int(edge.wave_position()), 0);
    edge.tick(1);
    CHECK_EQ(int(edge.wave_position()), 1);
    CHECK_EQ(int(edge.wave_sample()), 0xB);  // low nibble byte 0
    edge.write(0x1D, 0xFF);
    edge.write(0x1E, 0x87);  // freq 0x7FF
    CHECK_EQ(edge.channel_timer(2), 8);
    edge.tick(8);
    CHECK_EQ(int(edge.wave_position()), 1);
    edge.tick(2);  // pos 2; byte 1 high nibble 0? wave byte 1 is 0
    // 30 more fetches to complete 32 positions: pos 2 -> 0 after 30 steps.
    for (int i = 0; i < 30; ++i) edge.tick(2);
    CHECK_EQ(int(edge.wave_position()), 0);
    CHECK_EQ(int(edge.wave_sample()), 0xA);  // high nibble byte 0 = 0xAB
}

// ---------------------------------------------------------------------------
// 2. Sweep overflow/clamp corners, envelope bounds, length maximums and the
//    frame-sequencer cadence (steps and real DIV-APU edges in both speeds)
// ---------------------------------------------------------------------------
GB_TEST(round25_apu_sweep_envelope_length_rules) {
    // Sweep with individual shift 0 still performs the overflow check at
    // each sweep clock; on overflow CH1 is disabled and the frequency is not
    // written back (still 0x700 in NR14).
    APU sw;
    power_ap(sw, false);
    sw.write(0x10, 0x10);  // pace 1, add, shift 0
    sw.write(0x11, 0x80);
    sw.write(0x12, 0xF0);
    sw.write(0x13, 0x00);
    sw.write(0x14, 0x80 | 0x07);  // freq 0x700
    CHECK(sw.channel_enabled(0));
    CHECK_EQ(int(((sw.channel_frequency(0) >> 8) & 0x07)), 0x07);  // trigger skips shift-0 calc
    sw.clock_frame_sequencer();  // step 0
    sw.clock_frame_sequencer();  // step 1
    CHECK(sw.channel_enabled(0));
    sw.clock_frame_sequencer();  // step 2: 0x700 + 0x700 > 0x7FF -> off
    CHECK(!sw.channel_enabled(0));
    CHECK_EQ(int(((sw.channel_frequency(0) >> 8) & 0x07)), 0x07);
    CHECK_EQ(int(sw.read(0x26) & 0x01), 0x00);
    // Register writes do not re-enable it; a fresh low-freq trigger does.
    sw.write(0x10, 0x00);
    CHECK(!sw.channel_enabled(0));
    sw.write(0x13, 0x00);
    sw.write(0x14, 0x80 | 0x00);
    CHECK(sw.channel_enabled(0));

    // Negate mode never underflows: delta <= shadow / 2 for shift >= 1, and
    // shift 0 computes 0 without writing it back (step 0 discards fits).
    APU neg;
    power_ap(neg, false);
    neg.write(0x10, 0x09);  // pace 0? shift 1, negate, pace 0 -> trigger
    neg.write(0x10, 0x19);  // pace 1, negate, shift 1
    neg.write(0x11, 0x80);
    neg.write(0x12, 0xF0);
    neg.write(0x13, 0x00);
    neg.write(0x14, 0x80 | 0x01);  // freq 0x100 -> 0x100 - 0x80 = 0x80
    CHECK(neg.channel_enabled(0));
    CHECK_EQ(int(((neg.channel_frequency(0) >> 8) & 0x07)), 0x00);  // 0x080 high bits 0

    APU neg0;
    power_ap(neg0, false);
    neg0.write(0x10, 0x18);  // pace 1, negate, shift 0
    neg0.write(0x11, 0x80);
    neg0.write(0x12, 0xF0);
    neg0.write(0x13, 0x00);
    neg0.write(0x14, 0x80 | 0x01);  // freq 0x100
    for (int i = 0; i < 3; ++i) neg0.clock_frame_sequencer();  // step 2 calc
    CHECK(neg0.channel_enabled(0));
    CHECK_EQ(int(((neg0.channel_frequency(0) >> 8) & 0x07)), 0x01);  // 0x100 unchanged

    // Envelope: period 0 never changes the volume; decreasing stops at 0 and
    // increasing stops at 15; the channel remains enabled in both cases.
    APU env;
    power_ap(env, false);
    env.write(0x16, 0x80);
    env.write(0x17, 0xE1);  // volume 14, decrease, period 1
    env.write(0x19, 0x86);
    for (int i = 0; i < 14 * 8; ++i) env.clock_frame_sequencer();
    CHECK_EQ(int(env.channel_volume(1)), 0);
    CHECK(env.channel_enabled(1));
    for (int i = 0; i < 16 * 8; ++i) env.clock_frame_sequencer();
    CHECK_EQ(int(env.channel_volume(1)), 0);
    CHECK(env.channel_enabled(1));

    APU env0;
    power_ap(env0, false);
    env0.write(0x16, 0x80);
    env0.write(0x17, 0xE0);  // volume 14, decrease, period 0
    env0.write(0x19, 0x86);
    for (int i = 0; i < 16 * 8; ++i) env0.clock_frame_sequencer();
    CHECK_EQ(int(env0.channel_volume(1)), 14);
    CHECK(env0.channel_enabled(1));

    APU inc;
    power_ap(inc, false);
    inc.write(0x16, 0x80);
    inc.write(0x17, 0x09);  // volume 0, raise, period 1
    inc.write(0x19, 0x86);
    for (int i = 0; i < 16 * 8; ++i) inc.clock_frame_sequencer();
    CHECK_EQ(int(inc.channel_volume(1)), 15);
    for (int i = 0; i < 8 * 8; ++i) inc.clock_frame_sequencer();
    CHECK_EQ(int(inc.channel_volume(1)), 15);
    CHECK(inc.channel_enabled(1));

    // Length maximums: CH1 reloads 64 when NR11 load is 0, CH3 reloads 256
    // when NR31 is 0. Length clocks only on even frame-sequencer steps.
    APU len;
    power_ap(len, false);
    len.write(0x11, 0x00);  // length 64
    len.write(0x12, 0xF0);
    len.write(0x14, 0x80 | 0x40 | 0x06);
    int steps = 0;
    while (len.channel_enabled(0) && steps < 400) {
        len.clock_frame_sequencer();
        ++steps;
    }
    CHECK_EQ(steps, 127);  // 64 length clocks at steps 0,2,...,126

    APU l3;
    power_ap(l3, false);
    l3.write(0x1A, 0x80);
    l3.write(0x1B, 0x00);  // length 256
    l3.write(0x1C, 0x20);
    l3.write(0x1E, 0x80 | 0x40 | 0x06);
    steps = 0;
    while (l3.channel_enabled(2) && steps < 700) {
        l3.clock_frame_sequencer();
        ++steps;
    }
    CHECK_EQ(steps, 511);  // 256 length clocks at steps 0,2,...,510

    // Frame-sequencer assignment: length on steps 0/2/4/6, sweep on 2/6,
    // envelope on 7.
    APU fs;
    power_ap(fs, false);
    fs.write(0x10, 0x00);  // CH1 sweep off (sweep steps are checked above)
    fs.write(0x11, 0x80);
    fs.write(0x12, 0xF1);  // CH1 vol 15, decrease, period 1
    fs.write(0x13, 0x00);
    fs.write(0x14, 0x82);  // freq 0x200
    fs.write(0x16, 0xBE);  // CH2 length 2
    fs.write(0x17, 0xF0);
    fs.write(0x19, 0xC6);  // trigger + length enable, freq 0x600
    fs.clock_frame_sequencer();  // step 0: CH2 length 2 -> 1
    CHECK(fs.channel_enabled(1));
    fs.clock_frame_sequencer();  // step 1
    fs.clock_frame_sequencer();  // step 2: CH2 length 1 -> 0 (length step)
    CHECK(!fs.channel_enabled(1));
    CHECK_EQ(int(fs.channel_volume(0)), 15);
    for (int i = 0; i < 5; ++i) fs.clock_frame_sequencer();  // steps 3..7
    CHECK_EQ(int(fs.channel_volume(0)), 14);  // envelope at step 7

    // Real-time DIV-APU edges through the machine: 512 Hz in normal speed
    // (DIV bit 4 falling every 8192 base dots) and in double speed (DIV bit 5
    // falling every 16384 CPU clocks = 8192 base dots).
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF04, 0x00);  // reset DIV; fs_prev_ low
    const int start_step = gb.apu().frame_step();
    for (int i = 0; i < 2047; ++i) gb.tick();
    CHECK_EQ(int(gb.apu().frame_step()), start_step);
    gb.tick();  // 8192 base clocks
    CHECK_EQ(int(gb.apu().frame_step()), (start_step + 1) & 7);

    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
    CHECK(gb.double_speed());
    CHECK(!gb.stop_waiting());
    CHECK_EQ(int(gb.apu().frame_step()), (start_step + 1) & 7);  // 8 FS ticks = same phase
    for (int i = 0; i < 4093; ++i) gb.tick();
    CHECK_EQ(int(gb.apu().frame_step()), (start_step + 1) & 7);
    gb.tick();  // pause left counter 8 -> 4094 ticks to the next 16384 edge
    CHECK_EQ(int(gb.apu().frame_step()), (start_step + 2) & 7);
}

// ---------------------------------------------------------------------------
// 3. DC offset, high-pass (DMG vs CGB), all-DACs-off silence, sample rate and
//    the analog first-order RC low-pass model (DMG/CGB cutoffs)
// ---------------------------------------------------------------------------
GB_TEST(round25_apu_dc_hpf_lpf) {
    auto make_dc = [](APU& a, bool cgb) {
        power_ap(a, cgb);
        a.write(0x24, 0x77);
        a.write(0x25, 0x88);  // CH4 both sides
        a.write(0x21, 0x08);  // volume 0, DAC on, period 0 -> digital 0
        a.write(0x22, 0x00);
        a.write(0x23, 0x80);
    };

    // DC input: digital 0 maps to analog +15 (-15 at digital 15), master
    // volume 8x. First sample is full positive; the HPF then removes DC.
    APU dc_dmg;
    make_dc(dc_dmg, false);
    dc_dmg.tick(200);
    CHECK(!dc_dmg.samples().empty());
    CHECK(int(dc_dmg.samples()[0]) > 7000 && int(dc_dmg.samples()[0]) <= 8192);

    APU dc_cgb;
    make_dc(dc_cgb, true);
    dc_cgb.tick(200);
    CHECK(!dc_cgb.samples().empty());
    CHECK(int(dc_cgb.samples()[0]) > 7000 && int(dc_cgb.samples()[0]) <= 8192);

    // Pan Docs coefficients per 4.194304 MHz cycle: DMG 0.999958 (tau ~5.7 ms)
    // and CGB 0.998943 (tau ~0.23 ms, much more aggressive). After 4096 more
    // base cycles the DMG residual is still large, the CGB residual tiny.
    dc_dmg.clear_samples();
    dc_dmg.tick(4096);
    CHECK(!dc_dmg.samples().empty());
    const int res_dmg = int(dc_dmg.samples()[dc_dmg.samples().size() - 2]);
    CHECK(res_dmg > 5000 && res_dmg < 7800);

    dc_cgb.clear_samples();
    dc_cgb.tick(4096);
    CHECK(!dc_cgb.samples().empty());
    const int res_cgb = int(dc_cgb.samples()[dc_cgb.samples().size() - 2]);
    CHECK(std::abs(res_cgb) < 400);
    CHECK(std::abs(res_cgb) * 5 < std::abs(res_dmg));

    // All DACs off: the master is disconnected, output is exactly 0 and the
    // high-pass capacitor is not charged while silent. After the DAC-off
    // fade (1024 cycles, documented assumption) all samples are zero.
    APU off;
    power_ap(off, false);
    off.write(0x24, 0x77);
    off.write(0x25, 0xFF);
    off.write(0x16, 0x80);
    off.write(0x17, 0xF0);
    off.write(0x19, 0x86);  // CH2 active
    off.write(0x1A, 0x80);
    off.write(0x1C, 0x20);
    off.write(0x1E, 0x86);
    off.write(0x21, 0x08);
    off.write(0x23, 0x80);
    off.clear_samples();
    off.tick(1000);
    // Turn every DAC off (CH1/CH2/CH3/CH4).
    off.write(0x12, 0x00);
    off.write(0x17, 0x00);
    off.write(0x1A, 0x00);
    off.write(0x21, 0x00);
    off.clear_samples();
    off.tick(10000);
    CHECK(off.samples().size() > 200);
    bool tail_zero = true;
    for (size_t i = 40; i < off.samples().size(); ++i) {
        if (off.samples()[i] != 0) tail_zero = false;
    }
    CHECK(tail_zero);
    CHECK_EQ(off.samples().back(), 0);
    // Even with VIN selected in NR50 the master stays disconnected while all
    // DACs are off: output remains exactly 0.
    off.set_vin_level(15);
    off.write(0x24, 0xF7);  // left VIN on, max master volume
    off.clear_samples();
    off.tick(2000);
    CHECK(!off.samples().empty());
    bool vin_silent = true;
    for (int16_t v : off.samples()) {
        if (v != 0) vin_silent = false;
    }
    CHECK(vin_silent);
    // Re-enabling a silent DAC (digital 0) produces a positive sample again
    // (the capacitor was not updated during the all-DACs-off period).
    off.clear_samples();
    off.write(0x21, 0x08);
    off.write(0x22, 0x00);
    off.write(0x23, 0x80);
    off.tick(200);
    CHECK(!off.samples().empty());
    CHECK(int(off.samples()[0]) > 2000);

    // Sample cadence: 44.1 kHz from the 4.194304 MHz base clock, one second of
    // base clock yields exactly 44100 stereo frames.
    APU cadence;
    cadence.tick(APU::kBaseClock);
    CHECK_EQ(int(cadence.samples().size() / 2), APU::kSampleRate);

    // Analog low-pass model: a full-scale 50% CH3 square wave passes lower
    // frequencies nearly unattenuated, while the first-order RC pole rolls
    // off highs (6 dB/octave, not a brick wall). The measured ratios also
    // include each model's HPF (CGB's 0.998943 coefficient attenuates 1 kHz
    // more than the DMG 0.999958 coefficient), so compare absolute levels and
    // ranges rather than a direct ratio inequality. Expected model values:
    // DMG fc=33 kHz -> ~0.91 at 10 kHz, ~0.79 at 20 kHz;
    // CGB fc=24 kHz -> ~1.02 (HPF-shifted low reference) and ~0.84 at 20 kHz;
    // the CGB 20 kHz absolute RMS is lower than the DMG one.
    auto measure_rms = [](bool cgb, uint16_t freq) {
        APU a;
        a.set_cgb(cgb);
        a.write(0x26, 0x80);
        a.write(0x24, 0x77);
        a.write(0x25, 0x44);  // CH3 both sides
        for (int i = 0; i < 16; ++i) a.write(uint8_t(0x30 + i), 0xF0);
        a.write(0x1A, 0x80);
        a.write(0x1C, 0x20);  // 100%
        a.write(0x1D, uint8_t(freq & 0xFF));
        a.write(0x1E, uint8_t(0x80 | ((freq >> 8) & 0x07)));
        a.tick(APU::kBaseClock / 20);  // 0.05 s
        const auto& s = a.samples();
        const int frames = int(s.size() / 2);
        double sum = 0.0;
        int used = 0;
        for (int i = 200; i < frames; ++i) {  // skip HPF/filter transient
            const double v = double(s[size_t(i) * 2]);
            sum += v * v;
            ++used;
        }
        return used > 0 ? std::sqrt(sum / double(used)) : 0.0;
    };
    const double rms_low = measure_rms(false, 1000);   // ~1.0 kHz
    const double rms_10k = measure_rms(false, 1943);   // ~9.99 kHz
    const double rms_20k = measure_rms(false, 1996);   // ~20.17 kHz
    CHECK(rms_low > 7000.0);
    CHECK(rms_10k / rms_low > 0.86 && rms_10k / rms_low < 0.96);
    CHECK(rms_20k / rms_low > 0.72 && rms_20k / rms_low < 0.86);
    CHECK(rms_10k > rms_20k);
    const double cgb_low = measure_rms(true, 1000);
    const double cgb_10k = measure_rms(true, 1943);
    const double cgb_20k = measure_rms(true, 1996);
    CHECK(cgb_low > 6000.0 && cgb_low < rms_low);  // aggressive CGB HPF
    CHECK(cgb_10k / cgb_low > 0.92);
    CHECK(cgb_20k / cgb_low > 0.75 && cgb_20k / cgb_low < 0.92);
    CHECK(cgb_20k < rms_20k);  // lower CGB LPF corner
    CHECK(cgb_20k > cgb_low * 0.5);  // non-ideal one-pole rolloff
}

// ---------------------------------------------------------------------------
// 4. Double speed: speed flips at STOP, wait in the new speed, KEY1/DIV/TIMA/
//    APU rates over equal base-clock intervals, switch mid-line, repeated
//    switching and save-state in the middle of a double->normal wait
// ---------------------------------------------------------------------------
GB_TEST(round25_double_speed_switch_midline_and_repeated) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;

    // Mid-line switch (line 10, dot 100) normal -> double.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF40, 0x00);
    gb.write(0xFF40, 0x91);  // LCD on, PPU line 0 dot 0
    for (int i = 0; i < 1165; ++i) gb.tick();  // 4660 dots = line 10 dot 100
    CHECK_EQ(int(gb.ppu().line()), 10);
    CHECK_EQ(int(gb.ppu().dot()), 100);
    const int pos0 = ppu_pos(gb);
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(gb.stop_switching());
    CHECK(gb.double_speed());  // new speed active at STOP
    CHECK(gb.serial().double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    CHECK_EQ(gb.timer().system_counter(), 0);
    CHECK_EQ(int(gb.read(0xFF04)), 0);
    const uint32_t ic_wait = gb.instruction_count();
    for (int i = 0; i < 32769; ++i) {
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(gb.timer().system_counter(), ((i + 1) * 4) & 0xFFFF);
    }
    CHECK(gb.stop_waiting());
    CHECK_EQ(ppu_pos(gb), (pos0 + 32769 * 2) % 70224);
    CHECK_EQ(gb.instruction_count(), ic_wait);
    CHECK_EQ(gb.step_instruction(), 4);  // 32770th wait M-cycle
    CHECK(!gb.stop_waiting());
    CHECK(!gb.stop_switching());
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    CHECK_EQ(gb.timer().system_counter(), 8);
    CHECK_EQ(int(gb.read(0xFF04)), 0);
    CHECK_EQ(ppu_pos(gb), (pos0 + 32770 * 2) % 70224);
    CHECK_EQ(int(gb.ppu().line()), 153);
    CHECK_EQ(int(gb.ppu().dot()), 432);
    CHECK_EQ(gb.instruction_count(), ic_wait);
    // Next instruction runs at double speed: 1 M-cycle = 4 CPU T, 2 dots.
    const int pos_after_wait = ppu_pos(gb);
    CHECK_EQ(gb.step_instruction(), 4);
    CHECK_EQ(gb.instruction_count(), ic_wait + 1);
    CHECK_EQ(ppu_pos(gb), (pos_after_wait + 2) % 70224);
    CHECK_EQ(gb.timer().system_counter(), 12);

    // Repeated switch double -> normal while mid-line.
    const int pos1 = ppu_pos(gb);
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(gb.stop_switching());
    CHECK(!gb.double_speed());  // new speed active at STOP
    CHECK(!gb.serial().double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);
    CHECK_EQ(gb.timer().system_counter(), 0);
    for (int i = 0; i < 32769; ++i) {
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF04)), (((i + 1) * 4) >> 8) & 0xFF);
    }
    CHECK(gb.stop_waiting());
    CHECK_EQ(ppu_pos(gb), (pos1 + 32769 * 4) % 70224);
    CHECK_EQ(gb.step_instruction(), 4);
    CHECK(!gb.stop_waiting());
    CHECK(!gb.stop_switching());
    CHECK(!gb.double_speed());
    CHECK_EQ(ppu_pos(gb), (pos1 + 32770 * 4) % 70224);
    CHECK_EQ(int(gb.ppu().line()), 133);
    CHECK_EQ(int(gb.ppu().dot()), 186);
    CHECK_EQ(gb.timer().system_counter(), 8);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);

    // Switch normal -> double again (third switch): mid-line continuity holds.
    const int pos2 = ppu_pos(gb);
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    for (int i = 0; i < 32770; ++i) CHECK_EQ(gb.step_instruction(), 4);
    CHECK(!gb.stop_waiting());
    CHECK(gb.double_speed());
    CHECK_EQ(ppu_pos(gb), (pos2 + 32770 * 2) % 70224);
    CHECK_EQ(gb.timer().system_counter(), 8);
    CHECK_EQ(int(gb.read(0xFF04)), 0);

    // CPU/timer/DIV rates over the same 1024 base-clock dots:
    // normal: 256 M-cycles * 4 T = 1024 T, TIMA/16 = 64 increments, DIV = 4;
    // double: 512 M-cycles * 4 T = 2048 T, TIMA/16 = 128 increments, DIV = 8;
    // both advance the PPU by exactly 1024 dots.
    GameBoy nrm;
    CHECK_MSG(nrm.load_rom(rom, &error), error);
    nrm.write(0xFF40, 0x00);
    nrm.write(0xFF40, 0x91);
    nrm.write(0xFF04, 0x00);
    nrm.write(0xFF07, 0x00);
    nrm.write(0xFF05, 0x00);
    nrm.write(0xFF07, 0x05);  // timer enabled, 16 T per TIMA increment
    const int nrm_pos = ppu_pos(nrm);
    for (int i = 0; i < 256; ++i) nrm.tick();
    CHECK_EQ(int(nrm.read(0xFF05)), 64);
    CHECK_EQ(int(nrm.read(0xFF04)), 4);
    CHECK_EQ(int(nrm.timer().system_counter()), 1024);
    CHECK_EQ((ppu_pos(nrm) - nrm_pos + 70224) % 70224, 1024);

    GameBoy dbl;
    CHECK_MSG(dbl.load_rom(rom, &error), error);
    dbl.write(0xFF40, 0x00);
    dbl.write(0xFF40, 0x91);
    dbl.write(0xFF4D, 0x01);
    dbl.cpu_stop();
    finish_stop_wait(dbl);
    CHECK(dbl.double_speed());
    CHECK_EQ(dbl.timer().system_counter(), 8);
    dbl.write(0xFF07, 0x00);
    dbl.write(0xFF05, 0x00);
    dbl.write(0xFF07, 0x05);
    const int dbl_pos = ppu_pos(dbl);
    for (int i = 0; i < 512; ++i) dbl.tick();
    CHECK_EQ(int(dbl.read(0xFF05)), 128);
    CHECK_EQ(int(dbl.read(0xFF04)), 8);
    CHECK_EQ(int(dbl.timer().system_counter()), 2056);  // 8 left by speed-switch pause + 2048
    CHECK_EQ((ppu_pos(dbl) - dbl_pos + 70224) % 70224, 1024);

    // APU rate during the speed switch: the 4096 wait M-cycles of the double
    // speed machine cover 8192 base dots (2 per M-cycle), the same base-clock
    // interval as 2048 normal M-cycles. Sample counts and audio are identical.
    auto configure_beep = [](GameBoy& m) {
        m.write(0xFF26, 0x00);
        m.write(0xFF26, 0x80);
        m.write(0xFF24, 0x77);
        m.write(0xFF25, 0x22);  // CH2 both sides
        m.write(0xFF16, 0x80);  // 50% duty, length load 0
        m.write(0xFF17, 0xF0);  // volume 15, period 0 (no envelope change)
        m.write(0xFF18, 0x00);
        m.write(0xFF19, 0x86);  // trigger, freq 0x600
    };
    GameBoy a_norm;
    GameBoy a_dbl;
    CHECK_MSG(a_norm.load_rom(rom, &error), error);
    CHECK_MSG(a_dbl.load_rom(rom, &error), error);
    configure_beep(a_norm);
    configure_beep(a_dbl);
    a_norm.write(0xFF04, 0x00);
    a_dbl.write(0xFF4D, 0x01);
    a_dbl.cpu_stop();
    CHECK(a_dbl.double_speed());
    a_norm.clear_audio_samples();
    a_dbl.clear_audio_samples();
    for (int i = 0; i < 2048; ++i) a_norm.tick();
    for (int i = 0; i < 4096; ++i) {
        CHECK_EQ(a_dbl.step_instruction(), 4);  // still inside 32770 wait
    }
    CHECK(a_dbl.stop_waiting());
    CHECK(a_dbl.double_speed());
    CHECK(a_norm.audio_samples().size() > 160);
    CHECK_EQ(a_norm.audio_samples().size(), a_dbl.audio_samples().size());
    CHECK(a_norm.audio_samples() == a_dbl.audio_samples());

    // Save-state in the middle of a double -> normal wait: version stays 5,
    // the remaining wait M-cycles and the new (normal) speed survive.
    GameBoy sv;
    CHECK_MSG(sv.load_rom(rom, &error), error);
    sv.write(0xFF4D, 0x01);
    sv.cpu_stop();
    finish_stop_wait(sv);
    CHECK(sv.double_speed());
    sv.write(0xFF4D, 0x01);
    sv.cpu_stop();
    CHECK(!sv.double_speed());
    CHECK(sv.stop_waiting());
    CHECK(sv.stop_switching());
    for (int i = 0; i < 1000; ++i) CHECK_EQ(sv.step_instruction(), 4);
    const int sv_pos = ppu_pos(sv);
    const std::vector<uint8_t> state = sv.save_state();
    CHECK_EQ(int(state[4]), 5);
    for (int i = 0; i < 777; ++i) sv.step_instruction();
    CHECK_MSG(sv.load_state(state, &error), error);
    CHECK(!sv.double_speed());
    CHECK(sv.stop_waiting());
    CHECK(sv.stop_switching());
    CHECK_EQ(int(sv.read(0xFF4D) & 0x81), 0x00);
    CHECK_EQ(sv.timer().system_counter(), 4000);  // 1000 wait M-cycles x 4 T
    int remaining = 0;
    while (sv.stop_waiting() && remaining < 40000) {
        CHECK_EQ(sv.step_instruction(), 4);
        ++remaining;
    }
    CHECK_EQ(remaining, 31770);  // 32770 - 1000
    CHECK(!sv.double_speed());
    CHECK(!sv.stop_switching());
    CHECK_EQ(int(sv.read(0xFF4D) & 0x81), 0x00);
    CHECK_EQ(ppu_pos(sv), (sv_pos + 31770 * 4) % 70224);
}

// ---------------------------------------------------------------------------
// 5. Round-25 test ROMs: APU wave RAM 3rd-sample quirk and double-speed
//    mid-line / repeated switches, CPU and timer rates, APU rate per frame
// ---------------------------------------------------------------------------
GB_TEST(round25_apu_and_double_speed_test_roms) {
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_round25_test.gb");
        CHECK_MSG(!rom.empty(), "missing test ROM apu_round25_test.gb");
        if (rom.empty()) return;
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(gb.is_cgb());
        CHECK_MSG(wait_serial(gb, "APU25OK", 30),
                  "apu_round25_test.gb printed " + serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        // ROM turned CH3 off; its FF35 write at sample 2 went to wave byte 1.
        CHECK_EQ(int(gb.apu().read(0x30)), 0x35);
        CHECK_EQ(int(gb.apu().read(0x31)), 0x6A);
        CHECK_EQ(int(gb.apu().read(0x32)), 0x4C);
    }
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/double_speed_round25_test.gb");
        CHECK_MSG(!rom.empty(), "missing test ROM double_speed_round25_test.gb");
        if (rom.empty()) return;
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(gb.is_cgb());
        CHECK_MSG(wait_serial(gb, "DSW25OK", 90),
                  "double_speed_round25_test.gb printed " + serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(gb.double_speed());
        CHECK((gb.read(0xFF4D) & 0x80) != 0);
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0);
        const int norm_loops = int(gb.read(0xC000)) | (int(gb.read(0xC001)) << 8);
        const int dbl_loops = int(gb.read(0xC005)) | (int(gb.read(0xC006)) << 8);
        CHECK(norm_loops > 1000);
        CHECK(dbl_loops > norm_loops * 9 / 5 && dbl_loops < norm_loops * 11 / 5);
        const int norm_tima = int(gb.read(0xC002));
        const int dbl_tima = int(gb.read(0xC007));
        CHECK(norm_tima > 90 && norm_tima < 135);
        CHECK(dbl_tima > 190 && dbl_tima < 252);
        CHECK(dbl_tima > norm_tima * 3 / 2);
        const int ly_nd = int(gb.read(0xC004));
        const int ly_dn = int(gb.read(0xC008));
        const int ly_nd2 = int(gb.read(0xC009));
        CHECK(ly_nd >= 147 && ly_nd <= 151);
        CHECK(ly_dn >= 136 && ly_dn <= 141);
        CHECK(ly_nd2 >= 147 && ly_nd2 <= 151);
    }
}
