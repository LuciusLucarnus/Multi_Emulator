#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/serial.hpp"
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

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void enter_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);  // KEY1 prepare
    gb.cpu_stop();
    finish_stop_wait(gb);
}

void configure_square_ch2(GameBoy& gb) {
    gb.write(0xFF26, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0x22);  // CH2 both sides
    gb.write(0xFF16, 0x80);  // 50% duty
    gb.write(0xFF17, 0xF0);  // volume 15, DAC on, no envelope
    gb.write(0xFF18, 0x00);
    gb.write(0xFF19, 0x80 | 0x06);  // trigger, freq 0x600
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. CGB PCM12/PCM34 registers: channel mapping, direct output, off behavior
// ---------------------------------------------------------------------------

GB_TEST(round13_apu_pcm_registers) {
    APU cgb;
    cgb.set_cgb(true);
    cgb.write(0x26, 0x80);
    cgb.write(0x24, 0x77);
    cgb.write(0x25, 0xFF);

    // APU on but all channels inactive: both registers read 0x00.
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x77)), 0x00);

    // CH1: 50% duty, volume 15 -> duty step 0 is high -> 0xF.
    cgb.write(0x11, 0x80);
    cgb.write(0x12, 0xF0);
    cgb.write(0x13, 0x00);
    cgb.write(0x14, 0x80 | 0x06);
    // CH2: 25% duty, volume 7 -> duty step 0 is high -> 0x7.
    cgb.write(0x16, 0x40);
    cgb.write(0x17, 0x70);
    cgb.write(0x18, 0x00);
    cgb.write(0x19, 0x80 | 0x06);
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x7F);  // high nibble CH2, low CH1

    // PCM is the direct generator output: NR51/NR50 do not affect it.
    cgb.write(0x25, 0x00);
    cgb.write(0x24, 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x7F);
    // Live mapping follows the channels' digital outputs.
    cgb.tick(300);
    const uint8_t pcm12 = uint8_t((cgb.channel_digital(0) & 0x0F) |
                                  ((cgb.channel_digital(1) & 0x0F) << 4));
    CHECK_EQ(int(cgb.read_pcm(0x76)), int(pcm12));

    // CH3: wave RAM byte 0 = 0xF4; after the first fetch the sample is 0x4.
    cgb.write(0x30, 0xF4);
    cgb.write(0x31, 0xE3);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);  // 100%
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x80 | 0x06);  // freq 0x600
    cgb.tick(1029);  // sample period 1024 + 6 trigger delay: no fetch yet
    CHECK_EQ(int(cgb.channel_digital(2)), 0x0);
    cgb.tick(1);  // pos 1 -> sample = low nibble of byte 0 = 0x4
    CHECK_EQ(int(cgb.channel_digital(2)), 0x4);
    CHECK_EQ(int(cgb.read_pcm(0x77) & 0x0F), 0x4);

    // CH4: LFSR resets to 0 on trigger (digital 0), then toggles to volume.
    cgb.write(0x21, 0x70);  // volume 7, DAC on
    cgb.write(0x22, 0x00);  // divisor 8, shift 0
    cgb.write(0x23, 0x80);
    CHECK_EQ(int(cgb.read_pcm(0x77) >> 4), 0x0);
    int guard = 0;
    while (cgb.channel_digital(3) == 0 && guard++ < 1000) cgb.tick(8);
    CHECK(guard < 1000);
    CHECK_EQ(int(cgb.read_pcm(0x77) >> 4), int(cgb.channel_digital(3) & 0x0F));
    CHECK(cgb.channel_digital(3) != 0);
    const uint8_t pcm34 = uint8_t((cgb.channel_digital(2) & 0x0F) |
                                  ((cgb.channel_digital(3) & 0x0F) << 4));
    CHECK_EQ(int(cgb.read_pcm(0x77)), int(pcm34));

    // Disabling a channel's DAC drops its digital tap to 0 immediately,
    // even though the duty position/volume state remains.
    cgb.write(0x12, 0x00);  // CH1 DAC off
    CHECK(!cgb.channel_enabled(0));
    CHECK_EQ(int(cgb.read_pcm(0x76) & 0x0F), 0x00);
    cgb.write(0x17, 0x00);  // CH2 DAC off
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x00);
    // CH3: NR32 mute still outputs digital 0; NR30 off also yields 0.
    cgb.write(0x1C, 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x77) & 0x0F), 0x00);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x77) & 0x0F), 0x00);

    // NR52 power off clears all taps; unknown PCM addresses read 0xFF.
    cgb.write(0x26, 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x76)), 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x77)), 0x00);
    CHECK_EQ(int(cgb.read_pcm(0x75)), 0xFF);

    // DMG has no PCM registers: reads return 0xFF.
    APU dmg;
    dmg.set_cgb(false);
    dmg.write(0x26, 0x80);
    dmg.write(0x11, 0x80);
    dmg.write(0x12, 0xF0);
    dmg.write(0x14, 0x80 | 0x06);
    CHECK_EQ(int(dmg.read_pcm(0x76)), 0xFF);
    CHECK_EQ(int(dmg.read_pcm(0x77)), 0xFF);
}

GB_TEST(round13_apu_pcm_gameboy_io) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!cgb_rom.empty() && !dmg_rom.empty());
    if (cgb_rom.empty() || dmg_rom.empty()) return;

    GameBoy cgb;
    std::string error;
    CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
    CHECK(cgb.is_cgb());
    cgb.write(0xFF26, 0x00);
    cgb.write(0xFF26, 0x80);
    CHECK_EQ(int(cgb.read(0xFF76)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF77)), 0x00);
    cgb.write(0xFF11, 0x80);
    cgb.write(0xFF12, 0xF0);
    cgb.write(0xFF14, 0x80 | 0x06);  // CH1 duty pos 0, volume 15 -> 0xF
    CHECK_EQ(int(cgb.read(0xFF76) & 0x0F), 0x0F);
    // PCM12/PCM34 are read-only: writes are ignored.
    cgb.write(0xFF76, 0x12);
    cgb.write(0xFF77, 0x34);
    CHECK_EQ(int(cgb.read(0xFF76) & 0x0F), 0x0F);
    CHECK_EQ(int(cgb.read(0xFF77)), 0x00);

    GameBoy dmg;
    CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
    CHECK(!dmg.is_cgb());
    dmg.write(0xFF26, 0x80);
    dmg.write(0xFF11, 0x80);
    dmg.write(0xFF12, 0xF0);
    dmg.write(0xFF14, 0x80 | 0x06);
    CHECK_EQ(int(dmg.read(0xFF76)), 0xFF);
    CHECK_EQ(int(dmg.read(0xFF77)), 0xFF);
}

// ---------------------------------------------------------------------------
// 2. Analog output: DAC-off fade, HPF, box filter
// ---------------------------------------------------------------------------

GB_TEST(round13_apu_dac_off_fade) {
    APU a;
    a.write(0x26, 0x80);
    a.write(0x24, 0x77);
    a.write(0x25, 0x22);  // CH2 both
    a.write(0x16, 0x80);  // 50% duty, digital 15 at start -> analog -15
    a.write(0x17, 0xF0);
    a.write(0x18, 0x00);
    a.write(0x19, 0x80 | 0x06);
    // Trigger from inactive suppresses the first sample; advance to duty step 5
    // (the first high step of the 50% pattern) before disabling the DAC.
    a.clear_samples();
    a.tick(5 * 2048 + 10 + 100);
    CHECK(!a.samples().empty());
    const int pre = int(a.samples()[a.samples().size() - 2]);
    CHECK(pre < -1000);

    a.clear_samples();
    a.write(0x17, 0x00);  // DAC off starts the 1024-cycle ramp to analog 0
    CHECK_EQ(a.dac_fade_remaining(1), APU::kDacFadeCycles);
    a.tick(128);  // more than one 44.1 kHz box window, well inside the fade
    CHECK(a.dac_fade_remaining(1) > 0);
    CHECK(!a.samples().empty());
    // No hard jump to 0: the first sample after DAC-off is still clearly
    // negative (the DAC output fades linearly from -15 to 0).
    const int first_after = int(a.samples()[0]);
    CHECK(first_after < -1000);

    // Continue through the end of the ramp; the fade reaches analog 0 and
    // the HPF removes the remaining DC so the tail settles at silence.
    a.tick(APU::kDacFadeCycles + 1000);
    CHECK_EQ(a.dac_fade_remaining(1), 0);
    a.clear_samples();
    a.tick(4194304 / 20);  // 0.05 s
    CHECK(!a.samples().empty());
    const int tail = int(a.samples()[a.samples().size() - 2]);
    CHECK(std::abs(tail) < 100);

    // Mid-fade save-state round trip: the ramp state is part of the state.
    APU b;
    b.write(0x26, 0x80);
    b.write(0x24, 0x77);
    b.write(0x25, 0x22);
    b.write(0x16, 0x80);
    b.write(0x17, 0xF0);
    b.write(0x19, 0x80 | 0x06);
    b.tick(400);
    b.write(0x17, 0x00);
    b.tick(300);
    CHECK(b.dac_fade_remaining(1) > 0);
    const int saved_remaining = b.dac_fade_remaining(1);
    StateIO out;
    b.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    b.clear_samples();
    b.tick(500);
    CHECK_EQ(b.dac_fade_remaining(1), saved_remaining - 500);
    APU restored;
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(restored.dac_fade_remaining(1), saved_remaining);
    restored.clear_samples();
    restored.tick(500);
    CHECK_EQ(restored.dac_fade_remaining(1), b.dac_fade_remaining(1));
    CHECK(b.samples() == restored.samples());
    // Both fades end at silence, with the same sample count per base clock.
    b.tick(APU::kDacFadeCycles + 1000);
    restored.tick(APU::kDacFadeCycles + 1000);
    CHECK_EQ(b.dac_fade_remaining(1), 0);
    CHECK_EQ(restored.dac_fade_remaining(1), 0);
    b.clear_samples();
    restored.clear_samples();
    b.tick(4194304 / 20);
    restored.tick(4194304 / 20);
    CHECK_EQ(b.samples().size(), restored.samples().size());
    for (size_t i = 0; i + 1 < b.samples().size(); i += 2) {
        CHECK(std::abs(int(b.samples()[i])) < 100);
        CHECK(std::abs(int(restored.samples()[i])) < 100);
    }
}

GB_TEST(round13_apu_highpass_dc_and_coeff) {
    // An enabled DAC with an inactive channel emits digital 0 (analog +15).
    // The HPF must remove that DC; the CGB coefficient (0.998943) is more
    // aggressive than the DMG one (0.999958).
    APU dmg, cgb;
    cgb.set_cgb(true);
    for (APU* a : {&dmg, &cgb}) {
        a->write(0x26, 0x80);
        a->write(0x24, 0x77);
        a->write(0x25, 0x88);  // CH4 both
        a->write(0x21, 0x08);  // DAC on, volume 0, not triggered
    }
    dmg.tick(200);
    cgb.tick(200);
    CHECK(!dmg.samples().empty() && !cgb.samples().empty());
    const int first_dmg = int(dmg.samples()[0]);
    const int first_cgb = int(cgb.samples()[0]);
    CHECK(first_dmg > 7000 && first_dmg <= 8192);
    CHECK(first_cgb > 7000 && first_cgb <= 8192);
    dmg.clear_samples();
    cgb.clear_samples();
    dmg.tick(20000);
    cgb.tick(20000);
    const int dmg_mid = int(dmg.samples().back());
    const int cgb_mid = int(cgb.samples().back());
    CHECK(std::abs(cgb_mid) < std::abs(dmg_mid));
    CHECK(std::abs(cgb_mid) < 100);

    dmg.clear_samples();
    cgb.clear_samples();
    dmg.tick(4194304 / 5);  // 0.2 s
    cgb.tick(4194304 / 5);
    CHECK(std::abs(int(dmg.samples().back())) < 100);
    CHECK(std::abs(int(cgb.samples().back())) < 100);
}

GB_TEST(round13_apu_box_filter_modes) {
    // The box-filter window is measured in base-clock cycles. Ticking in
    // 1-, 2- or 4-cycle steps (normal vs CGB double-speed CPU M-cycles) must
    // produce identical samples and the exact 44.1 kHz sample count.
    auto setup = [](APU& a) {
        a.write(0x26, 0x80);
        a.write(0x24, 0x77);
        a.write(0x25, 0x22);
        a.write(0x16, 0x80);
        a.write(0x17, 0xF0);
        a.write(0x18, 0x00);
        a.write(0x19, 0x80 | 0x06);
    };
    APU one, two, four;
    setup(one);
    setup(two);
    setup(four);
    for (int i = 0; i < 4000; ++i) one.tick(1);
    for (int i = 0; i < 2000; ++i) two.tick(2);
    for (int i = 0; i < 1000; ++i) four.tick(4);
    CHECK(!one.samples().empty());
    CHECK(one.samples() == two.samples());
    CHECK(one.samples() == four.samples());
    CHECK_EQ(one.samples().size() / 2,
             size_t((4000LL * APU::kSampleRate) / APU::kBaseClock));

    // Whole-machine check: normal CGB and CGB double speed advance 40000 base
    // clocks in 10000 vs 20000 GameBoy M-cycles; APU audio must be identical.
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy normal, dbl;
    std::string error;
    CHECK_MSG(normal.load_rom(rom, &error), error);
    CHECK_MSG(dbl.load_rom(rom, &error), error);
    enter_double_speed(dbl);
    CHECK(!normal.double_speed());
    CHECK(dbl.double_speed());
    normal.apu().reset();
    normal.apu().apply_post_boot_state();
    dbl.apu().reset();
    dbl.apu().apply_post_boot_state();
    configure_square_ch2(normal);
    configure_square_ch2(dbl);
    normal.clear_audio_samples();
    dbl.clear_audio_samples();
    for (int i = 0; i < 10000; ++i) normal.tick();   // 4 base clocks each
    for (int i = 0; i < 20000; ++i) dbl.tick();      // 2 base clocks each
    CHECK(!normal.audio_samples().empty());
    CHECK(normal.audio_samples() == dbl.audio_samples());
    CHECK_EQ(normal.audio_samples().size() / 2,
             size_t((40000LL * APU::kSampleRate) / APU::kBaseClock));
}

// ---------------------------------------------------------------------------
// 3. Link cable: delay, buffered clock edges, multi-player ring
// ---------------------------------------------------------------------------

GB_TEST(round13_link_cable_delay) {
    TestIrqSink irq_m, irq_s;
    Serial master(&irq_m), slave(&irq_s);
    master.connect(&slave);
    master.set_cable_delay(100);
    CHECK_EQ(master.cable_delay(), 100);
    CHECK_EQ(slave.cable_delay(), 0);

    master.write_sb(0x96);
    slave.write_sb(0x3A);
    slave.write_sc(0x80);
    master.write_sc(0x81);

    // 3 master bits = 1536 serial ticks; with a 100-tick cable delay the
    // slave has only seen 2 of them.
    for (int i = 0; i < 384; ++i) {
        master.tick(4);
        slave.tick(4);
    }
    CHECK_EQ(int(master.read_sb()), 0xB1);
    CHECK_EQ(int(slave.read_sb()), 0xEA);
    CHECK(master.transferring());
    CHECK(slave.transferring());

    // Run up to the master's final bit at 4096 ticks. The last clock edge is
    // still in flight: the master completes, the slave stays pending.
    for (int i = 384; i < 1024; ++i) {
        master.tick(4);
        slave.tick(4);
    }
    CHECK(!master.transferring());
    CHECK(slave.transferring());
    CHECK_EQ(int(master.read_sb()), 0x3A);
    CHECK_EQ(int(master.log().size()), 1);
    CHECK_EQ(int(master.log()[0]), 0x96);
    CHECK_EQ(int(slave.log().size()), 0);
    CHECK_EQ(slave.has_pending_activity(), true);

    // After the remaining 96 ticks the delayed last edge arrives.
    slave.tick(96);
    CHECK(!slave.transferring());
    CHECK_EQ(int(slave.read_sb()), 0x96);
    CHECK_EQ(int(slave.log().size()), 1);
    CHECK_EQ(int(slave.log()[0]), 0x3A);
    CHECK_EQ(irq_m.count, 1);
    CHECK_EQ(irq_s.count, 1);

    // Setting the delay back to 0 restores immediate bit coupling.
    master.disconnect();
    master.set_cable_delay(0);
    master.connect(&slave);
    master.write_sb(0x12);
    slave.write_sb(0x34);
    slave.write_sc(0x80);
    master.write_sc(0x81);
    master.tick(8 * 512);
    CHECK_EQ(int(master.read_sb()), 0x34);
    CHECK_EQ(int(slave.read_sb()), 0x12);
    CHECK(!master.transferring());
    CHECK(!slave.transferring());
}

GB_TEST(round13_link_unarmed_edges_ignored) {
    TestIrqSink irq_m, irq_s;
    Serial master(&irq_m), slave(&irq_s);
    master.connect(&slave);
    slave.write_sb(0x3A);  // SB loaded, but SC.7 not set yet

    // Round 45: Master shifts a whole byte while the slave is not armed.
    // Pan Docs says SC.7 enables the serial port; SameBoy's
    // GB_serial_set_data_bit returns while SC.7 is 0. The edges are ignored
    // and are not buffered for a later arm.
    master.write_sb(0x96);
    master.write_sc(0x81);
    master.tick(8 * 512);
    CHECK(!master.transferring());
    CHECK_EQ(int(master.read_sb()), 0xFF);  // line floats high while unarmed
    CHECK_EQ(int(slave.read_sb()), 0x3A);
    CHECK(!slave.transferring());
    CHECK_EQ(slave.has_pending_activity(), false);
    CHECK_EQ(int(slave.log().size()), 0);
    CHECK_EQ(irq_s.count, 0);

    // Arming the slave after the master finished does not replay anything.
    slave.write_sc(0x80);
    CHECK(slave.transferring());
    CHECK(slave.external_clock_pending());
    CHECK_EQ(int(slave.read_sb()), 0x3A);
    CHECK_EQ(int(slave.read_sc() & 0x80), 0x80);
    slave.tick(8 * 512);
    CHECK(slave.transferring());
    CHECK_EQ(int(slave.log().size()), 0);
    CHECK_EQ(irq_s.count, 0);
    slave.write_sc(0x00);

    // A fresh master byte with the slave armed first exchanges normally.
    master.write_sb(0xA1);
    master.write_sc(0x81);
    slave.write_sb(0x55);
    slave.write_sc(0x80);
    master.tick(8 * 512);
    CHECK(!master.transferring());
    CHECK(!slave.transferring());
    CHECK_EQ(int(slave.read_sb()), 0xA1);
    CHECK(slave.log().size() == 1 && slave.log()[0] == 0x55);
    CHECK_EQ(irq_s.count, 1);
}

GB_TEST(round13_link_multiplayer_ring) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    const uint8_t sent[4] = {0x12, 0x34, 0x56, 0x78};
    std::string error;

    for (int n = 3; n <= 4; ++n) {
        GameBoy gb0, gb1, gb2, gb3;
        GameBoy* devs[4] = {&gb0, &gb1, &gb2, &gb3};
        for (int i = 0; i < n; ++i) {
            CHECK_MSG(devs[i]->load_rom(rom, &error), error);
            devs[i]->clear_serial_log();
            devs[i]->write(0xFF0F, 0x00);
            devs[i]->write(0xFF01, sent[i]);
        }
        if (n == 3) GameBoy::connect_serial_ring({&gb0, &gb1, &gb2});
        else GameBoy::connect_serial_ring({&gb0, &gb1, &gb2, &gb3});
        for (int i = 0; i < n; ++i) {
            CHECK_EQ(devs[i]->serial_cable_delay(), Serial::kDefaultLinkDelay);
        }
        // Slaves arm first, then the master starts the internal clock.
        for (int i = 1; i < n; ++i) devs[i]->write(0xFF02, 0x80);
        devs[0]->write(0xFF02, 0x81);
        CHECK(devs[0]->serial().internal_clock());
        for (int i = 1; i < n; ++i) CHECK(devs[i]->serial().external_clock_pending());

        for (int tick = 0; tick < 1024; ++tick) {
            for (int i = 0; i < n; ++i) devs[i]->tick();
        }
        // The clock master is done; the last edge is still on the cable.
        CHECK(!devs[0]->serial().transferring());
        for (int i = 1; i < n; ++i) CHECK(devs[i]->serial().transferring());
        for (int tick = 0; tick < 2; ++tick) {
            for (int i = 0; i < n; ++i) devs[i]->tick();
        }
        for (int i = 0; i < n; ++i) {
            const int from = (i + n - 1) % n;
            CHECK(!devs[i]->serial().transferring());
            CHECK_EQ(int(devs[i]->read(0xFF02) & 0x80), 0);
            CHECK_EQ(int(devs[i]->read(0xFF01)), int(sent[from]));
            CHECK_EQ(int(devs[i]->read(0xFF0F) & 0x08), 0x08);
            CHECK_EQ(devs[i]->serial_log().size(), 1u);
            CHECK_EQ(int(devs[i]->serial_log()[0]), int(sent[i]));
        }
        for (int i = 0; i < n; ++i) devs[i]->disconnect_serial();
    }
}

// ---------------------------------------------------------------------------
// 4. CGB fast clock with DMG partner, double-speed CGB vs CGB, ROM test
// ---------------------------------------------------------------------------

GB_TEST(round13_link_cgb_fast_with_dmg_partner) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!cgb_rom.empty() && !dmg_rom.empty());
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    // CGB fast clock normal speed = 262144 Hz (16 T/bit, 32 GameBoy ticks per
    // byte). Pan Docs: DMG external clock inputs accept up to 500 kHz.
    GameBoy cgb, dmg;
    CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
    CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
    CHECK(cgb.is_cgb());
    CHECK(!dmg.is_cgb());
    dmg.write(0xFF0F, 0x00);
    cgb.write(0xFF0F, 0x00);
    cgb.set_serial_cable_delay(0);
    dmg.set_serial_cable_delay(0);
    cgb.connect_serial(dmg);
    cgb.write(0xFF01, 0x9A);
    dmg.write(0xFF01, 0x2B);
    dmg.write(0xFF02, 0x80);  // external clock; DMG SC.1 always reads 1
    CHECK_EQ(int(dmg.read(0xFF02) & 0x02), 0x02);
    cgb.write(0xFF02, 0x83);  // internal + fast clock
    CHECK_EQ(int(cgb.read(0xFF02) & 0x03), 0x03);
    CHECK(cgb.serial().internal_clock());
    CHECK(dmg.serial().external_clock_pending());

    for (int i = 0; i < 31; ++i) {
        cgb.tick();
        dmg.tick();
    }
    CHECK(cgb.serial().transferring());
    CHECK(dmg.serial().transferring());
    cgb.tick();
    dmg.tick();
    CHECK(!cgb.serial().transferring());
    CHECK(!dmg.serial().transferring());
    CHECK_EQ(int(cgb.read(0xFF01)), 0x2B);
    CHECK_EQ(int(dmg.read(0xFF01)), 0x9A);
    CHECK_EQ(int(cgb.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(int(dmg.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(int(cgb.serial_log().size()), 1);
    CHECK_EQ(int(cgb.serial_log()[0]), 0x9A);
    CHECK_EQ(int(dmg.serial_log().size()), 1);
    CHECK_EQ(int(dmg.serial_log()[0]), 0x2B);
    cgb.disconnect_serial();

    // CGB fast clock in double speed = 524288 Hz. Pan Docs reports the DMG
    // external-clock limit as 500 kHz; the Game Boy Programming Manual
    // recommends 500 kHz max for non-CGB and 256 kHz for CGB-DMG. The manual
    // only says data may be corrupted above that rate, so the deterministic
    // PolyCore model does not clock the DMG partner: it stays pending while
    // the master completes with 0xFF input (open hardware failure mode).
    GameBoy fast;
    CHECK_MSG(fast.load_rom(cgb_rom, &error), error);
    enter_double_speed(fast);
    CHECK(fast.double_speed());
    GameBoy dmg2;
    CHECK_MSG(dmg2.load_rom(dmg_rom, &error), error);
    dmg2.write(0xFF0F, 0x00);
    fast.write(0xFF0F, 0x00);
    fast.set_serial_cable_delay(0);
    dmg2.set_serial_cable_delay(0);
    fast.connect_serial(dmg2);
    fast.write(0xFF01, 0xC3);
    dmg2.write(0xFF01, 0x5A);
    dmg2.write(0xFF02, 0x80);
    fast.write(0xFF02, 0x83);
    for (int i = 0; i < 32; ++i) {
        fast.tick();
        dmg2.tick();
    }
    CHECK(!fast.serial().transferring());
    CHECK(dmg2.serial().transferring());
    CHECK(dmg2.serial().external_clock_pending());
    CHECK_EQ(int(fast.read(0xFF01)), 0xFF);
    CHECK_EQ(int(dmg2.read(0xFF01)), 0x5A);
    CHECK_EQ(int(fast.serial_log().size()), 1);
    CHECK_EQ(int(fast.serial_log()[0]), 0xC3);
    CHECK_EQ(int(dmg2.serial_log().size()), 0);
    CHECK_EQ(int(fast.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(int(dmg2.read(0xFF0F) & 0x08), 0x00);
}

GB_TEST(round13_link_two_cgb_double_speed) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;
    GameBoy master, slave;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    enter_double_speed(master);
    enter_double_speed(slave);
    CHECK(master.double_speed());
    CHECK(slave.double_speed());
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);
    master.set_serial_cable_delay(0);
    slave.set_serial_cable_delay(0);
    master.connect_serial(slave);
    master.write(0xFF01, 0xA6);
    slave.write(0xFF01, 0x39);
    slave.write(0xFF02, 0x80);
    master.write(0xFF02, 0x83);  // internal + fast clock at double speed
    for (int i = 0; i < 31; ++i) {
        master.tick();
        slave.tick();
    }
    CHECK(master.serial().transferring());
    CHECK(slave.serial().transferring());
    master.tick();
    slave.tick();
    CHECK(!master.serial().transferring());
    CHECK(!slave.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), 0x39);
    CHECK_EQ(int(slave.read(0xFF01)), 0xA6);
    CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(int(master.serial_log().size()), 1);
    CHECK_EQ(int(master.serial_log()[0]), 0xA6);
    CHECK_EQ(int(slave.serial_log().size()), 1);
    CHECK_EQ(int(slave.serial_log()[0]), 0x39);
}

GB_TEST(round13_link_cgb_double_speed_echo_rom) {
    const std::vector<uint8_t> master_rom =
        read_file(rom_dir() + "/link_echo_cgb_master.gb");
    const std::vector<uint8_t> slave_rom =
        read_file(rom_dir() + "/link_echo_cgb_slave.gb");
    CHECK_MSG(!master_rom.empty(), "run `make roms` first (link_echo_cgb_master.gb missing)");
    CHECK_MSG(!slave_rom.empty(), "run `make roms` first (link_echo_cgb_slave.gb missing)");
    if (master_rom.empty() || slave_rom.empty()) return;

    GameBoy master, slave;
    std::string error;
    CHECK_MSG(master.load_rom(master_rom, &error), error);
    CHECK_MSG(slave.load_rom(slave_rom, &error), error);
    CHECK(master.is_cgb());
    CHECK(slave.is_cgb());
    master.connect_serial(slave);

    const uint8_t expected[8] = {0x40, 0x51, 0x62, 0x73, 0x84, 0x95, 0xA6, 0xB7};
    int guard = 0;
    while (guard++ < 800000) {
        master.step_instruction();
        slave.step_instruction();
        if (master.read(0xC011) != 0 && slave.read(0xC011) != 0) break;
    }
    CHECK(guard < 800000);
    CHECK(master.double_speed());
    CHECK(slave.double_speed());
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(int(master.read(0xC011)), 0x5A);
    CHECK_EQ(int(slave.read(0xC011)), 0x5A);
    CHECK_EQ(int(master.read(0xC002)), 0x00);
    CHECK_EQ(int(slave.read(0xC002)), 0x00);
    CHECK_EQ(int(master.read(0xC000)), 8);
    CHECK_EQ(int(slave.read(0xC000)), 8);
    CHECK_EQ(int(master.read(0xC003)), 0xB7);
    CHECK_EQ(int(slave.read(0xC003)), 0xB7);
    CHECK_EQ(master.serial_log().size(), 8u);
    CHECK_EQ(slave.serial_log().size(), 8u);
    for (int i = 0; i < 8; ++i) {
        CHECK_EQ(int(master.serial_log()[size_t(i)]), int(expected[i]));
        CHECK_EQ(int(slave.serial_log()[size_t(i)]), int(expected[i]));
    }
}
