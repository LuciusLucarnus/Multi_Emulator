// Round 18: APU frame-sequencer timing, envelope/sweep edge cases, wave-RAM
// and DAC behavior, plus save-state ROM checksums and the round-18 test ROM.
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

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void reseal(std::vector<uint8_t>& blob) {
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

void power_ap(APU& apu) {
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Frame sequencer: DIV-write falling edge clocks immediately and exactly
// ---------------------------------------------------------------------------

GB_TEST(round18_apu_frame_sequencer_div_write_edge) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (dmg_basic.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    // Wait for DIV-APU (counter bit 12) to become high, then write DIV. The
    // reset creates a falling edge, so the frame sequencer advances at once.
    int guard = 0;
    while ((((gb.timer().system_counter() >> 12) & 1) == 0) && guard++ < 5000) gb.tick();
    CHECK(guard < 5000);
    CHECK_EQ(int((gb.timer().system_counter() >> 12) & 1), 1);
    const int before = gb.apu().frame_step();
    gb.write(0xFF04, 0x00);
    CHECK_EQ(int(gb.apu().frame_step()), (before + 1) & 7);
    CHECK_EQ(int(gb.timer().system_counter()), 0);
    // The following M-cycle must not clock the same edge a second time.
    gb.tick();
    CHECK_EQ(int(gb.apu().frame_step()), (before + 1) & 7);

    // Writing DIV while the DIV-APU bit is low must not clock the sequencer.
    const int low_step = gb.apu().frame_step();
    gb.write(0xFF04, 0x12);
    CHECK_EQ(int(gb.apu().frame_step()), low_step);

    // Double speed uses counter bit 13 (DIV bit 5) for the same immediate edge.
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first (cgb_basic.gb missing)");
    if (!cgb_rom.empty()) {
        GameBoy cgb;
        CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
        cgb.write(0xFF4D, 0x01);
        cgb.cpu_stop();
        finish_stop_wait(cgb);
        CHECK(cgb.double_speed());
        guard = 0;
        while ((((cgb.timer().system_counter() >> 13) & 1) == 0) && guard++ < 10000) cgb.tick();
        CHECK(guard < 10000);
        CHECK_EQ(int((cgb.timer().system_counter() >> 13) & 1), 1);
        const int ds_before = cgb.apu().frame_step();
        cgb.write(0xFF04, 0x00);
        CHECK_EQ(int(cgb.apu().frame_step()), (ds_before + 1) & 7);
        CHECK_EQ(int(cgb.apu().frame_step()), (ds_before + 1) & 7);
    }

    // The split APU tick still produces the same exact sample count per frame.
    gb.clear_audio_samples();
    gb.run_frame();
    CHECK(gb.audio_samples().size() >= 1400);
}

// ---------------------------------------------------------------------------
// 2. Sweep: pace 0 write, reload, overflow and retrigger
// ---------------------------------------------------------------------------

GB_TEST(round18_apu_sweep_pace_zero_and_retrigger) {
    // Writing pace 0 disables iterations immediately. Writing a non-zero
    // pace reloads the timer at once, so the next sweep clock calculates.
    APU a;
    power_ap(a);
    a.write(0x10, 0x11);  // pace 1, add, shift 1
    a.write(0x11, 0x80);
    a.write(0x12, 0xF0);
    a.write(0x13, 0x00);
    a.write(0x14, 0x80 | 0x02);  // freq 0x200 -> trigger calc 0x300
    CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x03);
    a.write(0x10, 0x01);  // pace 0: iterations instantly disabled
    for (int i = 0; i < 40; ++i) {
        a.clock_frame_sequencer();
        CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x03);
        CHECK_EQ(int(a.read(0x26) & 0x01), 0x01);
    }
    a.write(0x10, 0x11);  // pace 1 again: timer reloaded to 1
    int sweep_clocks = 0;
    while ((((a.channel_frequency(0) >> 8) & 0x07)) == 0x03 && sweep_clocks < 20) {
        const int step = a.frame_step();
        a.clock_frame_sequencer();
        if (step == 2 || step == 6) ++sweep_clocks;
    }
    CHECK_EQ(sweep_clocks, 1);
    CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x04);  // 0x300 -> 0x480

    // Trigger with pace 0 and a non-zero shift still performs the immediate
    // overflow check and disables CH1.
    APU b;
    power_ap(b);
    b.write(0x10, 0x01);  // pace 0, add, shift 1
    b.write(0x11, 0x80);
    b.write(0x12, 0xF0);
    b.write(0x13, 0xFF);
    b.write(0x14, 0x80 | 0x07);  // freq 0x7FF -> overflow on trigger
    CHECK_EQ(int(b.read(0x26) & 0x01), 0x00);

    // Retrigger resets the sweep timer: with pace 2 the first sweep clock
    // only decrements the restarted timer, and the calculation happens one
    // sweep clock later.
    APU c;
    power_ap(c);
    c.write(0x10, 0x21);  // pace 2, add, shift 1
    c.write(0x11, 0x80);
    c.write(0x12, 0xF0);
    c.write(0x13, 0x00);
    c.write(0x14, 0x80 | 0x02);  // freq 0x200 -> immediate 0x300
    CHECK_EQ(int(((c.channel_frequency(0) >> 8) & 0x07)), 0x03);
    for (int i = 0; i < 3; ++i) c.clock_frame_sequencer();  // steps 0,1,2; sweep 2->1
    CHECK_EQ(int(((c.channel_frequency(0) >> 8) & 0x07)), 0x03);
    c.write(0x14, 0x80 | 0x02);  // retrigger: shadow/timer reset, calc 0x300
    CHECK_EQ(int(((c.channel_frequency(0) >> 8) & 0x07)), 0x03);
    for (int i = 0; i < 4; ++i) c.clock_frame_sequencer();  // steps 3..6; sweep 2->1
    CHECK_EQ(int(((c.channel_frequency(0) >> 8) & 0x07)), 0x03);
    for (int i = 0; i < 4; ++i) c.clock_frame_sequencer();  // step 7,0,1,2; sweep -> 0x480
    CHECK_EQ(int(((c.channel_frequency(0) >> 8) & 0x07)), 0x04);

    // Clearing negate after a subtraction-mode calculation still disables
    // CH1; a fresh trigger resets the negate-used flag.
    APU d;
    power_ap(d);
    d.write(0x10, 0x19);  // pace 1, negate, shift 1
    d.write(0x11, 0x80);
    d.write(0x12, 0xF0);
    d.write(0x13, 0x00);
    d.write(0x14, 0x80 | 0x01);  // freq 0x100 -> calc 0x80
    CHECK_EQ(int(((d.channel_frequency(0) >> 8) & 0x07)), 0x00);
    d.write(0x10, 0x11);  // clear negate -> obsolete negate quirk off
    CHECK_EQ(int(d.read(0x26) & 0x01), 0x00);
    d.write(0x13, 0x00);
    d.write(0x14, 0x80 | 0x01);  // fresh trigger resets negate-used
    CHECK_EQ(int(d.read(0x26) & 0x01), 0x01);
    d.write(0x10, 0x09);  // negate set without new calculation
    d.write(0x10, 0x11);  // clear negate: stays on because flag was reset
    CHECK_EQ(int(d.read(0x26) & 0x01), 0x01);
}

// ---------------------------------------------------------------------------
// 3. Envelope retrigger and length without length-enable
// ---------------------------------------------------------------------------

GB_TEST(round18_apu_envelope_and_length_without_enable) {
    // Length remains intact and the channel stays on while length is disabled.
    APU len;
    power_ap(len);
    len.write(0x16, 0x80 | 0x3F);  // CH2 length 1
    len.write(0x17, 0xF0);
    len.write(0x18, 0x00);
    len.write(0x19, 0x80 | 0x02);  // trigger, length enable clear
    CHECK_EQ(int(len.read(0x26) & 0x02), 0x02);
    for (int i = 0; i < 1000; ++i) {
        len.clock_frame_sequencer();
        if ((len.read(0x26) & 0x02) == 0) break;
    }
    CHECK_EQ(int(len.read(0x26) & 0x02), 0x02);
    // The stored length is still 1. Enabling length on the next even step does
    // not extra-clock it; the following length step clocks 1 -> 0 and turns
    // the channel off without a trigger.
    CHECK_EQ(int(len.frame_step()), 0);  // 1000 % 8 == 0
    len.write(0x19, 0x40 | 0x02);
    CHECK_EQ(int(len.read(0x26) & 0x02), 0x02);
    len.clock_frame_sequencer();  // step 0 clocks 1 -> 0
    CHECK_EQ(int(len.read(0x26) & 0x02), 0x00);

    // Enabling length on an odd frame-sequencer step clocks immediately (the
    // extra length clock) and disables a length-1 channel without a trigger.
    APU reload;
    power_ap(reload);
    reload.write(0x16, 0x80 | 0x3F);
    reload.write(0x17, 0xF0);
    reload.write(0x19, 0x80 | 0x02);  // trigger, length disabled, length 1
    CHECK_EQ(int(reload.read(0x26) & 0x02), 0x02);
    reload.clock_frame_sequencer();  // step 0: length not clocked, fs_step 1
    CHECK_EQ(int(reload.frame_step()), 1);
    CHECK_EQ(int(reload.read(0x26) & 0x02), 0x02);
    reload.write(0x19, 0x40 | 0x02);  // enable on odd step: 1 -> 0, off
    CHECK_EQ(int(reload.read(0x26) & 0x02), 0x00);

    // Retrigger at the envelope step reloads the timer with period + 1.
    APU q;
    power_ap(q);
    q.write(0x16, 0x80);
    q.write(0x17, 0xF2);  // volume 15, decrease, period 2
    q.write(0x19, 0x80 | 0x02);
    CHECK_EQ(int(q.frame_step()), 0);
    for (int i = 0; i < 7; ++i) q.clock_frame_sequencer();  // fs_step = 7
    CHECK_EQ(int(q.frame_step()), 7);
    q.write(0x19, 0x80 | 0x02);  // trigger at fs_step 7: env_timer 2 + 1
    for (int i = 0; i < 8; ++i) q.clock_frame_sequencer();  // step 7 once
    CHECK_EQ(int(q.channel_volume(1)), 15);
    for (int i = 0; i < 8; ++i) q.clock_frame_sequencer();  // step 7 again
    CHECK_EQ(int(q.channel_volume(1)), 15);
    for (int i = 0; i < 8; ++i) q.clock_frame_sequencer();  // third edge applies
    CHECK_EQ(int(q.channel_volume(1)), 14);

    // Retrigger resets direction, volume and timer after the envelope stopped.
    APU e;
    power_ap(e);
    e.write(0x16, 0x80);
    e.write(0x17, 0xF1);  // volume 15, decrease, period 1
    e.write(0x19, 0x80 | 0x02);
    for (int i = 0; i < 8; ++i) e.clock_frame_sequencer();  // 15 -> 14
    CHECK_EQ(int(e.channel_volume(1)), 14);
    e.write(0x17, 0x21);  // volume 2, decrease, period 1
    e.write(0x19, 0x80 | 0x02);  // retrigger: volume back to 2
    CHECK_EQ(int(e.channel_volume(1)), 2);
    for (int i = 0; i < 8; ++i) e.clock_frame_sequencer();
    CHECK_EQ(int(e.channel_volume(1)), 1);
    for (int i = 0; i < 8; ++i) e.clock_frame_sequencer();
    CHECK_EQ(int(e.channel_volume(1)), 0);
    for (int i = 0; i < 16; ++i) e.clock_frame_sequencer();
    CHECK_EQ(int(e.channel_volume(1)), 0);  // stopped at 0, channel on
    CHECK_EQ(int(e.read(0x26) & 0x02), 0x02);
    e.write(0x19, 0x80 | 0x02);  // retrigger resets it to 2 again
    CHECK_EQ(int(e.channel_volume(1)), 2);
}

// ---------------------------------------------------------------------------
// 4. Wave RAM access and DAC output of an inactive channel
// ---------------------------------------------------------------------------

GB_TEST(round18_apu_wave_ram_and_dac_inactive) {
    // DMG wave RAM: active channel blocks access outside the fetch window;
    // within the window any address maps to the current byte; DAC off frees it.
    APU dmg;
    power_ap(dmg);
    for (int i = 0; i < 16; ++i) dmg.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0xFE);
    dmg.write(0x1E, 0x80 | 0x07);  // 4 T-cycles per sample
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);  // outside the fetch window
    dmg.write(0x35, 0xEE);  // ignored while closed
    dmg.tick(10);  // first fetch: 4-cycle sample period + 6-cycle trigger delay
    CHECK_EQ(int(dmg.wave_position()), 1);
    CHECK(dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0x10);
    CHECK_EQ(int(dmg.read(0x3F)), 0x10);  // any address maps to current byte
    dmg.write(0x3F, 0x99);  // redirects to current byte (byte 0)
    dmg.tick(1);
    CHECK(!dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    dmg.write(0x35, 0xEE);  // ignored while closed
    dmg.write(0x1A, 0x00);  // DAC off stops CH3 and releases wave RAM
    CHECK_EQ(int(dmg.read(0x30)), 0x99);
    CHECK_EQ(int(dmg.read(0x31)), 0x11);

    // CGB: any address hits the byte currently fetched, all the time.
    APU cgb;
    cgb.set_cgb(true);
    power_ap(cgb);
    for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x20 + i));
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x80 | 0x06);
    CHECK_EQ(int(cgb.wave_position()), 0);
    CHECK_EQ(int(cgb.read(0x30)), 0x20);
    CHECK_EQ(int(cgb.read(0x3F)), 0x20);
    cgb.write(0x3F, 0x77);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(int(cgb.read(0x30)), 0x77);
    CHECK_EQ(int(cgb.read(0x31)), 0x21);

    // A disabled channel still outputs digital 0 when its DAC is on. The
    // digital tap is 0 (PCM12 high nibble), and the analog mixer sees +15.
    cgb.clear_samples();
    cgb.write(0x16, 0x80 | 0x3F);  // CH2 50% duty, length 1
    cgb.write(0x17, 0xF0);         // volume 15, DAC on
    cgb.write(0x19, 0x80 | 0x40 | 0x02);  // trigger + length enable, freq 0x200
    CHECK_EQ(int(cgb.read(0x26) & 0x02), 0x02);
    cgb.clock_frame_sequencer();  // step 0: length 1 -> 0, channel off
    CHECK_EQ(int(cgb.read(0x26) & 0x02), 0x00);
    CHECK_EQ(int(cgb.channel_digital(1)), 0);
    CHECK_EQ(int(cgb.read_pcm(0x76) >> 4), 0);
    cgb.clear_samples();
    cgb.tick(4194304 / 20);  // 0.05 s: HPF removes the +15 DC of the inactive DAC
    CHECK(!cgb.samples().empty());
    CHECK(std::abs(int(cgb.samples()[cgb.samples().size() - 2])) < 100);

    // Turning off the DAC of that inactive channel fades from analog +15 to 0.
    cgb.write(0x17, 0x00);
    CHECK_EQ(cgb.dac_fade_remaining(1), APU::kDacFadeCycles);
    cgb.clear_samples();
    cgb.tick(128);
    CHECK(!cgb.samples().empty());
    // The DAC was at +15 DC; fading toward 0 gives a negative transient.
    int cgb_fade_min = 0;
    for (int16_t v : cgb.samples()) {
        if (int(v) < cgb_fade_min) cgb_fade_min = int(v);
    }
    CHECK(cgb_fade_min < -100);
    CHECK(cgb.dac_fade_remaining(1) > 0);
    cgb.tick(APU::kDacFadeCycles + 1000);
    CHECK_EQ(cgb.dac_fade_remaining(1), 0);
    cgb.clear_samples();
    cgb.tick(4194304 / 20);
    CHECK(std::abs(int(cgb.samples()[cgb.samples().size() - 2])) < 100);

    // An inactive channel with DAC on reports digital 0 through channel_digital
    // too (CH1 volume 15 but not triggered).
    APU idle;
    power_ap(idle);
    idle.write(0x11, 0x80);
    idle.write(0x12, 0xF0);
    CHECK(!idle.channel_enabled(0));
    CHECK_EQ(int(idle.channel_digital(0)), 0);
    idle.tick(4194304 / 20);
    idle.clear_samples();
    idle.write(0x12, 0x00);  // DAC off while channel inactive: fade from +15
    CHECK_EQ(idle.dac_fade_remaining(0), APU::kDacFadeCycles);
    idle.tick(128);
    CHECK(!idle.samples().empty());
    int idle_fade_min = 0;
    for (int16_t v : idle.samples()) {
        if (int(v) < idle_fade_min) idle_fade_min = int(v);
    }
    CHECK(idle_fade_min < -100);
}

// ---------------------------------------------------------------------------
// 5. Round-18 test ROM
// ---------------------------------------------------------------------------

GB_TEST(round18_apu_test_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_round18_test.gb");
    CHECK_MSG(!rom.empty(), "missing test ROM apu_round18_test.gb");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (guard++ < 30 && serial_string(gb).find("R18OK") == std::string::npos) {
        gb.run_frame();
    }
    CHECK_MSG(serial_string(gb).find("R18OK") != std::string::npos,
              "apu_round18_test.gb printed " + serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // The test leaves the APU powered and produces audio samples.
    CHECK(gb.apu().powered());
}

// ---------------------------------------------------------------------------
// 6. Save-state version + ROM checksum trailer
// ---------------------------------------------------------------------------

GB_TEST(round18_save_state_rom_checksum) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (dmg_basic.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    for (int i = 0; i < 3; ++i) gb.run_frame();
    const std::vector<uint8_t> state = gb.save_state();
    CHECK_EQ(int(state[4]), 5);  // version field
    CHECK(state.size() >= 28);
    CHECK_EQ(std::memcmp(state.data() + state.size() - 12, "ROM1", 4), 0);
    uint32_t stored_rom = 0;
    std::memcpy(&stored_rom, state.data() + state.size() - 8, 4);
    const uint32_t expected = fnv1a(rom.data(), rom.size());
    CHECK_EQ(stored_rom, expected);
    CHECK_EQ(gb.rom_checksum(), expected);

    // The current state still reloads into the same ROM and saves identically.
    CHECK_MSG(gb.load_state(state, &error), error);
    CHECK(gb.save_state() == state);

    // Same mapper, bank count and RAM size, but one ROM byte differs: reject
    // with a clear ROM-checksum message and leave the target untouched.
    std::vector<uint8_t> other_rom = rom;
    other_rom[0x200] ^= 0x01;
    GameBoy other;
    CHECK_MSG(other.load_rom(other_rom, &error), error);
    other.run_frame();
    const std::vector<uint8_t> before = other.save_state();
    error.clear();
    CHECK(!other.load_state(state, &error));
    CHECK(error.find("different ROM") != std::string::npos);
    CHECK(error.find("ROM checksum") != std::string::npos);
    CHECK(error.find("current ROM checksum") != std::string::npos);
    CHECK(other.save_state() == before);
    CHECK_EQ(other.rom_checksum(), fnv1a(other_rom.data(), other_rom.size()));
    CHECK(other.rom_checksum() != expected);

    // A resealed state whose ROM trailer was tampered with is rejected too.
    std::vector<uint8_t> tampered = state;
    tampered[tampered.size() - 8] ^= 0x01;
    reseal(tampered);
    error.clear();
    CHECK(!gb.load_state(tampered, &error));
    CHECK(error.find("different ROM") != std::string::npos);
    CHECK(gb.save_state() == state);

    // The final checksum covers the ROM trailer as well.
    std::vector<uint8_t> corrupt = state;
    corrupt[state.size() - 11] ^= 0x01;  // inside "ROM1"
    error.clear();
    CHECK(!gb.load_state(corrupt, &error));
    CHECK(error.find("checksum mismatch") != std::string::npos);
}
